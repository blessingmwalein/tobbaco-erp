import type { StaffPrincipal } from "../../../common/principal";
import { AppError } from "../../../common/app-error";
import type { Tx } from "../../../database/prisma.service";

/**
 * Selling-point scope (docs/security/rbac-model.md). A staff user with NO selling points works at every selling point; otherwise only
 * at the ones assigned to them. The mock layer never enforced this; the server does, in the service layer, wherever a record belongs
 * to a selling point (sale dates, Start of Day, and every later module).
 */
export function mayWorkAt(principal: StaffPrincipal, sellingPointId: string): boolean {
  return principal.sellingPointIds.length === 0 || principal.sellingPointIds.includes(sellingPointId);
}

export function assertSellingPoint(principal: StaffPrincipal, sellingPointId: string): void {
  if (!mayWorkAt(principal, sellingPointId)) {
    throw AppError.forbidden(`Your account is not set up to work at selling point ${sellingPointId}.`, "SELLING_POINT_FORBIDDEN", { sellingPointId });
  }
}

/** Serialises every change that must be consistent per selling point (one active sale date, one Start of Day per day). */
export async function lockSellingPoint(tx: Tx, sellingPointId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM selling_points WHERE id = ${sellingPointId} FOR UPDATE`;
}
