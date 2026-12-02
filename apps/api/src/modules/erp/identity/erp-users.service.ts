import { Inject, Injectable } from "@nestjs/common";
import { SYSTEM_ADMIN_ROLE_ID, computeEffectivePermissions, type AppUser, type Permission } from "@tobacco/shared";
import type { SaveUserInput, SetUserActiveInput } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { AuthService } from "../../auth/auth.service";
import { STAFF_INCLUDE, toAppUser, type StaffRow } from "../erp-dto";
import { failText, notFoundText } from "../common/erp-error";

export interface ActivationLink {
  /** "activation" for an invited user who has no password yet (valid 7 days); "reset" for an activated user who forgot it (valid 1 hour). */
  kind: "activation" | "reset";
  /** One-time link the administrator gives to the user. Never stored in clear and never written to the audit log. */
  url: string;
  expiresAt: string;
  /** True when the mailbox driver accepted the email too (SMTP is not implemented yet, so normally false in production). */
  emailed: boolean;
}

export interface SaveUserResult {
  user: AppUser;
  /** Present when a new user was invited. */
  activation?: ActivationLink;
}

const snapshot = (u: StaffRow) => ({
  name: u.name,
  email: u.email,
  roles: u.roles.map((r) => r.roleId).sort(),
  sellingPoints: u.sellingPoints.map((s) => s.sellingPointId).sort(),
  grant: u.permissionGrants,
  deny: u.permissionDenies,
  active: u.active,
});

/**
 * Staff users (ERP). Port of `saveUser` / `setUserActive` in apps/web/src/mock/domain/admin.ts with the same rules and messages:
 * at least one active System Administrator must remain, nobody deactivates themselves or removes their own user-administration access.
 * The rules run inside ONE transaction that first locks the System Administrator role row, so two administrators demoting each other
 * at the same moment cannot both pass the "someone must remain" check.
 */
@Injectable()
export class ErpUsersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async list(): Promise<AppUser[]> {
    const rows = await this.prisma.staffUser.findMany({ orderBy: { name: "asc" }, include: STAFF_INCLUDE });
    return rows.map((u) => toAppUser(u));
  }

  /** Colleagues' names for "captured by …" — no email, no overrides. */
  async directory(): Promise<AppUser[]> {
    const rows = await this.prisma.staffUser.findMany({ orderBy: { name: "asc" }, include: STAFF_INCLUDE });
    return rows.map((u) => toAppUser(u, { directory: true }));
  }

  async get(id: string): Promise<AppUser> {
    const u = await this.prisma.staffUser.findUnique({ where: { id }, include: STAFF_INCLUDE });
    if (!u) throw notFoundText("User not found");
    return toAppUser(u);
  }

  async save(actor: StaffPrincipal, input: SaveUserInput, meta: RequestMeta): Promise<SaveUserResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockAdminRole(tx);
      const existing = input.id ? await tx.staffUser.findUnique({ where: { id: input.id }, include: STAFF_INCLUDE }) : null;
      if (input.id && !existing) throw notFoundText("User not found");

      const roles = await tx.role.findMany({ where: { id: { in: input.roleIds } } });
      for (const r of input.roleIds) if (!roles.some((x) => x.id === r)) throw failText(`Unknown role: ${r}`, "roleIds");
      if (input.sellingPointIds.length > 0) {
        const sps = await tx.sellingPoint.findMany({ where: { id: { in: input.sellingPointIds } }, select: { id: true } });
        for (const s of input.sellingPointIds) if (!sps.some((x) => x.id === s)) throw failText(`Unknown selling point: ${s}`, "sellingPointIds");
      }
      const clash = await tx.staffUser.findFirst({ where: { email: { equals: input.email, mode: "insensitive" }, ...(input.id ? { id: { not: input.id } } : {}) }, select: { id: true } });
      if (clash) throw failText(`Another user already uses ${input.email}`, "email");

      const nextEffective = computeEffectivePermissions(
        { active: input.active, roleIds: input.roleIds, permissionOverrides: { grant: input.grant as Permission[], deny: input.deny as Permission[] } },
        roles.map((r) => ({ id: r.id, permissions: r.permissions as Permission[] })),
      );

      if (existing) {
        const wasAdmin = existing.active && existing.roles.some((r) => r.roleId === SYSTEM_ADMIN_ROLE_ID);
        const stillAdmin = input.active && input.roleIds.includes(SYSTEM_ADMIN_ROLE_ID);
        if (existing.id === actor.id && !input.active) throw failText("You cannot deactivate your own account");
        if (wasAdmin && !stillAdmin && (await this.otherActiveAdmins(tx, existing.id)) === 0) throw failText("At least one active System Administrator must remain");
        if (existing.id === actor.id && !nextEffective.has("admin.users")) throw failText("You cannot remove your own user-administration access");
        const previous = snapshot(existing);
        const updated = await tx.staffUser.update({
          where: { id: existing.id },
          data: {
            name: input.name,
            email: input.email,
            active: input.active,
            permissionGrants: input.grant,
            permissionDenies: input.deny,
            roles: { deleteMany: {}, create: input.roleIds.map((roleId) => ({ roleId })) },
            sellingPoints: { deleteMany: {}, create: input.sellingPointIds.map((sellingPointId) => ({ sellingPointId })) },
          },
          include: STAFF_INCLUDE,
        });
        await this.audit.record(tx, actor, { action: "user.update", entityType: "User", entityId: updated.id, entityRef: updated.email, previous, next: snapshot(updated) }, meta);
        return { row: updated, created: false };
      }

      const created = await tx.staffUser.create({
        data: {
          name: input.name,
          email: input.email,
          active: input.active,
          passwordHash: null, // set by the user when they activate the account
          permissionGrants: input.grant,
          permissionDenies: input.deny,
          roles: { create: input.roleIds.map((roleId) => ({ roleId })) },
          sellingPoints: { create: input.sellingPointIds.map((sellingPointId) => ({ sellingPointId })) },
        },
        include: STAFF_INCLUDE,
      });
      await this.audit.record(tx, actor, { action: "user.create", entityType: "User", entityId: created.id, entityRef: created.email, next: snapshot(created) }, meta);
      return { row: created, created: true };
    });

    const user = toAppUser(result.row);
    if (!result.created || !result.row.active) return { user };
    return { user, activation: await this.issueLink(actor, result.row, meta) };
  }

  async setActive(actor: StaffPrincipal, id: string, input: SetUserActiveInput, meta: RequestMeta): Promise<AppUser> {
    const row = await this.prisma.$transaction(async (tx) => {
      await this.lockAdminRole(tx);
      const user = await tx.staffUser.findUnique({ where: { id }, include: STAFF_INCLUDE });
      if (!user) throw notFoundText("User not found");
      if (user.active === input.active) return user;
      if (!input.active) {
        if (user.id === actor.id) throw failText("You cannot deactivate your own account");
        if (user.roles.some((r) => r.roleId === SYSTEM_ADMIN_ROLE_ID) && (await this.otherActiveAdmins(tx, user.id)) === 0) {
          throw failText("At least one active System Administrator must remain");
        }
      }
      const updated = await tx.staffUser.update({ where: { id }, data: { active: input.active }, include: STAFF_INCLUDE });
      await this.audit.record(
        tx,
        actor,
        { action: input.active ? "user.reactivate" : "user.deactivate", entityType: "User", entityId: user.id, entityRef: user.email, previous: { active: user.active }, next: { active: updated.active }, reason: input.reason },
        meta,
      );
      return updated;
    });
    if (!input.active) await this.auth.revokeAllSessions("STAFF", id); // a deactivated user is signed out everywhere, immediately
    return toAppUser(row);
  }

  /**
   * A fresh one-time link for a user, handed over by an administrator (SMTP is not implemented, so this is how people get in):
   * an ACTIVATION link for an invited user who has no password yet, a PASSWORD-RESET link for an activated user who forgot it.
   * Issuing a new link invalidates the previous one.
   */
  async reissueActivation(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<ActivationLink> {
    const user = await this.prisma.staffUser.findUnique({ where: { id }, include: STAFF_INCLUDE });
    if (!user) throw notFoundText("User not found");
    if (!user.active) throw failText("Reactivate the user before sending a link");
    return this.issueLink(actor, user, meta);
  }

  // ── internals ───────────────────────────────────────────────────────────
  private async issueLink(actor: StaffPrincipal, user: StaffRow, meta: RequestMeta): Promise<ActivationLink> {
    const kind = user.passwordHash ? "reset" : "activation";
    const link = kind === "reset" ? await this.auth.issueStaffReset(user) : await this.auth.issueStaffActivation(user);
    // The audit row says a link was issued — never the link itself.
    await this.audit.record(
      undefined,
      actor,
      { action: kind === "reset" ? "user.reset-link" : "user.activation-link", entityType: "User", entityId: user.id, entityRef: user.email, reason: link.emailed ? "Link created and emailed" : "Link created (no mail server — handed over by the administrator)" },
      meta,
    );
    return { kind, url: link.url, expiresAt: link.expiresAt.toISOString(), emailed: link.emailed };
  }

  /** Serialises every change that can affect "who administers the system" (row lock held until the transaction ends). */
  private async lockAdminRole(tx: Tx): Promise<void> {
    await tx.$queryRaw`SELECT id FROM roles WHERE id = ${SYSTEM_ADMIN_ROLE_ID} FOR UPDATE`;
  }

  private otherActiveAdmins(tx: Tx, exceptId: string): Promise<number> {
    return tx.staffUser.count({ where: { active: true, id: { not: exceptId }, roles: { some: { roleId: SYSTEM_ADMIN_ROLE_ID } } } });
  }
}
