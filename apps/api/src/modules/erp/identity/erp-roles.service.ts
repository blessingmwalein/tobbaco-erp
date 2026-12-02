import { Inject, Injectable } from "@nestjs/common";
import { ALL_PERMISSIONS, SYSTEM_ADMIN_ROLE_ID, computeEffectivePermissions, type Permission, type RoleDef } from "@tobacco/shared";
import type { SaveRoleInput } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { toRoleDef } from "../erp-dto";
import { failText, notFoundText } from "../common/erp-error";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "item";

/** Roles are data. Port of `saveRole` / `deleteRole` (apps/web/src/mock/domain/admin.ts) — same rules, same messages. */
@Injectable()
export class ErpRolesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(): Promise<RoleDef[]> {
    const rows = await this.prisma.role.findMany({ orderBy: [{ isDemoOnly: "asc" }, { isSystem: "desc" }, { name: "asc" }] });
    return rows.map(toRoleDef);
  }

  async save(actor: StaffPrincipal, input: SaveRoleInput, meta: RequestMeta): Promise<RoleDef> {
    const permissions = ALL_PERMISSIONS.filter((p) => input.permissions.includes(p)); // canonical order, de-duplicated
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM roles WHERE id = ${SYSTEM_ADMIN_ROLE_ID} FOR UPDATE`;
      const clash = await tx.role.findFirst({ where: { name: { equals: input.name, mode: "insensitive" }, ...(input.id ? { id: { not: input.id } } : {}) }, select: { id: true } });
      if (clash) throw failText(`A role named “${input.name}” already exists`, "name");

      const existing = input.id ? await tx.role.findUnique({ where: { id: input.id } }) : null;
      if (input.id && !existing) throw notFoundText("Role not found");

      if (existing) {
        if (existing.isSystem && !input.confirmSystemEdit) throw failText("System roles are protected. Confirm explicitly that you want to change a system role.");
        if (existing.id === SYSTEM_ADMIN_ROLE_ID && !(permissions.includes("admin.users") && permissions.includes("admin.roles"))) {
          throw failText("The System Administrator role must keep user and role administration, or nobody could fix access.");
        }
        const previous = { name: existing.name, description: existing.description, permissions: existing.permissions };
        const updated = await tx.role.update({ where: { id: existing.id }, data: { name: input.name, description: input.description, permissions } });
        // Never let an administrator lock themselves out of role administration (checked against what the database now says).
        if (!(await this.hasPermission(tx, actor.id, "admin.roles"))) throw failText("That change would remove your own role-administration access");
        await this.audit.record(
          tx,
          actor,
          { action: "role.update", entityType: "Role", entityId: updated.id, entityRef: updated.name, previous, next: { name: updated.name, description: updated.description, permissions: updated.permissions }, reason: updated.isSystem ? "System role changed with explicit confirmation" : undefined },
          meta,
        );
        return toRoleDef(updated);
      }

      let id = `custom-${slug(input.name)}`;
      for (let n = 2; await tx.role.findUnique({ where: { id }, select: { id: true } }); n++) id = `custom-${slug(input.name)}-${n}`;
      const created = await tx.role.create({ data: { id, name: input.name, description: input.description, permissions, isSystem: false, source: "Custom role" } });
      await this.audit.record(tx, actor, { action: "role.create", entityType: "Role", entityId: id, entityRef: created.name, next: { name: created.name, permissions } }, meta);
      return toRoleDef(created);
    });
  }

  async remove(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const role = await tx.role.findUnique({ where: { id }, include: { holders: { include: { staffUser: { select: { name: true } } } } } });
      if (!role) throw notFoundText("Role not found");
      if (role.isSystem || role.isDemoOnly) throw failText("Only custom roles can be deleted. System and demo roles are protected.");
      if (role.holders.length > 0) throw failText(`Role is still assigned to ${role.holders.length} user(s): ${role.holders.map((h) => h.staffUser.name).join(", ")}`);
      await tx.role.delete({ where: { id } });
      await this.audit.record(tx, actor, { action: "role.delete", entityType: "Role", entityId: role.id, entityRef: role.name, previous: { name: role.name, permissions: role.permissions } }, meta);
    });
  }

  private async hasPermission(tx: Tx, userId: string, permission: Permission): Promise<boolean> {
    const u = await tx.staffUser.findUnique({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    if (!u) return false;
    const roles = u.roles.map((r) => ({ id: r.role.id, permissions: r.role.permissions as Permission[] }));
    return computeEffectivePermissions({ active: u.active, roleIds: roles.map((r) => r.id), permissionOverrides: { grant: u.permissionGrants as Permission[], deny: u.permissionDenies as Permission[] } }, roles).has(permission);
  }
}
