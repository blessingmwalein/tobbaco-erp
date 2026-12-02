import type { Permission } from "./permissions";

/**
 * Effective permissions — ONE implementation shared by the API (real RBAC), the web app and the mock layer, so the
 * browser can never disagree with the server about what a user may do.
 *
 *   union of the permissions of every role the user holds  +  per-user grants  −  per-user denies.
 * An inactive user holds nothing. Unknown role ids contribute nothing.
 */
export interface RbacRole {
  id: string;
  permissions: readonly Permission[];
}

export interface RbacUser {
  active: boolean;
  roleIds: readonly string[];
  permissionOverrides: { grant: readonly Permission[]; deny: readonly Permission[] };
}

export function computeEffectivePermissions(user: RbacUser | undefined | null, roles: readonly RbacRole[]): Set<Permission> {
  const set = new Set<Permission>();
  if (!user || !user.active) return set;
  const byId = new Map(roles.map((r) => [r.id, r] as const));
  for (const id of user.roleIds) for (const p of byId.get(id)?.permissions ?? []) set.add(p);
  for (const p of user.permissionOverrides.grant) set.add(p);
  for (const p of user.permissionOverrides.deny) set.delete(p);
  return set;
}

/** The role every installation must keep at least one active holder of (otherwise nobody can fix access). */
export const SYSTEM_ADMIN_ROLE_ID = "system-admin";
