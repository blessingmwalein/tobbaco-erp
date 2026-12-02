import { Inject, Injectable } from "@nestjs/common";
import { buyerPermissionsFor, computeEffectivePermissions, type BuyerRoleId, type Permission } from "@tobacco/shared";
import type { BuyerPrincipal, Principal, StaffPrincipal } from "../../common/principal";
import { PrismaService } from "../../database/prisma.service";

/** Loads the caller FRESH from the database: deactivated users/organisations and role changes take effect immediately. */
@Injectable()
export class PrincipalService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async loadBuyer(userId: string): Promise<BuyerPrincipal | null> {
    const u = await this.prisma.buyerUser.findUnique({ where: { id: userId }, include: { organisation: true } });
    if (!u || !u.active || u.organisation.status !== "ACTIVE") return null;
    const roles = u.roles as BuyerRoleId[];
    return {
      type: "BUYER",
      id: u.id,
      name: u.name,
      email: u.email,
      organisationId: u.buyerOrganisationId,
      organisationCode: u.organisation.code,
      organisationName: u.organisation.name,
      roles,
      permissions: buyerPermissionsFor(roles),
    };
  }

  /** Roles, grants/denies and selling points are read on EVERY request, so a change by an administrator applies immediately. */
  async loadStaff(userId: string): Promise<StaffPrincipal | null> {
    const u = await this.prisma.staffUser.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } }, sellingPoints: true },
    });
    if (!u || !u.active) return null;
    const roles = u.roles.map((r) => ({ id: r.role.id, permissions: r.role.permissions as Permission[] }));
    const permissions = computeEffectivePermissions(
      { active: u.active, roleIds: roles.map((r) => r.id), permissionOverrides: { grant: u.permissionGrants as Permission[], deny: u.permissionDenies as Permission[] } },
      roles,
    );
    return {
      type: "STAFF",
      id: u.id,
      name: u.name,
      email: u.email,
      roleIds: roles.map((r) => r.id).sort(),
      permissions,
      sellingPointIds: u.sellingPoints.map((s) => s.sellingPointId).sort(),
    };
  }

  load(type: "STAFF" | "BUYER", id: string): Promise<Principal | null> {
    return type === "BUYER" ? this.loadBuyer(id) : this.loadStaff(id);
  }
}

/** What the web client receives about the signed-in user. */
export interface PublicPrincipal {
  type: "STAFF" | "BUYER";
  id: string;
  name: string;
  email: string;
  organisation?: { id: string; code: string; name: string };
  roles?: string[];
  permissions?: string[];
  /** ERP staff: selling points the user may work at (empty = all). */
  sellingPointIds?: string[];
}

export function toPublicPrincipal(p: Principal): PublicPrincipal {
  if (p.type === "STAFF") {
    return { type: "STAFF", id: p.id, name: p.name, email: p.email, roles: [...p.roleIds], permissions: [...p.permissions].sort(), sellingPointIds: [...p.sellingPointIds] };
  }
  return {
    type: "BUYER",
    id: p.id,
    name: p.name,
    email: p.email,
    organisation: { id: p.organisationId, code: p.organisationCode, name: p.organisationName },
    roles: [...p.roles],
    permissions: [...p.permissions].sort(),
  };
}
