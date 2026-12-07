import { ALL_BUYER_PERMISSIONS, type BuyerPermission } from "./permissions";

/**
 * The five buyer-organisation roles from the brief (§2). A user holds one or more roles; effective permissions are the
 * union. Roles are fixed in code for now (the buyer administrator assigns them); a custom-role editor can follow.
 */
export const BUYER_ROLE_IDS = ["BUYER_ADMINISTRATOR", "WAREHOUSE_MANAGER", "WAREHOUSE_SUPERVISOR", "DISPATCH_CLERK", "OPERATIONS_OFFICER", "FINANCE_OFFICER", "VIEWER"] as const;
export type BuyerRoleId = (typeof BUYER_ROLE_IDS)[number];

export interface BuyerRoleDef {
  id: BuyerRoleId;
  name: string;
  description: string;
  permissions: BuyerPermission[];
}

const p = (...x: BuyerPermission[]): BuyerPermission[] => x;

export const BUYER_ROLES: BuyerRoleDef[] = [
  {
    id: "BUYER_ADMINISTRATOR",
    name: "Buyer Administrator",
    description: "Full access to company purchases, inventory, users and operations.",
    permissions: [...ALL_BUYER_PERMISSIONS],
  },
  {
    id: "WAREHOUSE_MANAGER",
    name: "Warehouse Manager",
    description: "Receive bales, scan, manage warehouse locations and transfers.",
    permissions: p(
      "buyer.dashboard.view",
      "buyer.purchases.view",
      "buyer.flowdisk.import", // assumption: the person who receives also loads the manifest (brief is silent)
      "buyer.receiving.view",
      "buyer.receiving.scan",
      "buyer.receiving.exceptions",
      "buyer.shipments.manage", // the warehouse manager can also load and dispatch a truck
      "buyer.shipments.scan",
      "buyer.shortfall.investigate", // the manager can also investigate and approve missing bales
      "buyer.shortfall.approve",
      "buyer.blend.manage", // ... and run the factory blends end to end
      "buyer.blend.approve",
      "buyer.blend.collect",
      "buyer.returns.receive", // sends a blend to the factory, so also receives the processed cartons back and stores them
      "buyer.warehouse.view",
      "buyer.warehouse.manage",
      "buyer.warehouse.move",
      "buyer.component.assign", // classifies bales by tobacco component at receiving and corrects it later
      "buyer.processing.view",
      "buyer.traceability.view",
      "buyer.reports.view",
      "buyer.reports.export",
    ),
  },
  {
    id: "WAREHOUSE_SUPERVISOR",
    name: "Warehouse Supervisor",
    description: "Investigates missing bales and approves the outcome. Reviews warehouse stock, exceptions and reports.",
    permissions: p(
      "buyer.dashboard.view",
      "buyer.purchases.view",
      "buyer.receiving.view",
      "buyer.receiving.exceptions",
      "buyer.shortfall.investigate",
      "buyer.shortfall.approve",
      "buyer.blend.manage", // the supervisor approves the blend and reserves the bales
      "buyer.blend.approve",
      "buyer.warehouse.view",
      "buyer.component.assign", // the supervisor can correct a bale's component
      "buyer.processing.view",
      "buyer.traceability.view",
      "buyer.reports.view",
      "buyer.reports.export",
    ),
  },
  {
    id: "DISPATCH_CLERK",
    name: "Dispatch Clerk",
    description: "Create shipments, scan bales onto the truck, dispatch and export the shipment file.",
    permissions: p(
      "buyer.dashboard.view",
      "buyer.purchases.view",
      "buyer.receiving.view", // sees the shipment list; cannot receive
      "buyer.shipments.manage",
      "buyer.shipments.scan",
    ),
  },
  {
    id: "OPERATIONS_OFFICER",
    name: "Operations Officer",
    description: "Dispatch bales to processing companies and manage returns.",
    permissions: p(
      "buyer.dashboard.view",
      "buyer.purchases.view",
      "buyer.receiving.view",
      "buyer.warehouse.view",
      "buyer.warehouse.move",
      "buyer.processing.view",
      "buyer.processing.companies",
      "buyer.dispatch.create",
      "buyer.blend.manage", // prepares a blend and sends it to the factory once collected
      "buyer.blend.collect",
      "buyer.returns.receive",
      "buyer.traceability.view",
      "buyer.reports.view",
      "buyer.reports.export",
    ),
  },
  {
    id: "FINANCE_OFFICER",
    name: "Finance Officer",
    description: "View purchases, invoices and financial summaries.",
    permissions: p(
      "buyer.dashboard.view",
      "buyer.purchases.view",
      "buyer.invoices.view",
      "buyer.flowdisk.import", // assumption: finance loads the Flow Disk and invoice (brief is silent)
      "buyer.receiving.view",
      "buyer.traceability.view",
      "buyer.reports.view",
      "buyer.reports.export",
    ),
  },
  {
    id: "VIEWER",
    name: "Viewer",
    description: "Read-only access to permitted information.",
    permissions: p(
      "buyer.dashboard.view",
      "buyer.purchases.view",
      "buyer.receiving.view",
      "buyer.warehouse.view",
      "buyer.processing.view",
      "buyer.traceability.view",
      "buyer.reports.view",
    ),
  },
];

export const BUYER_ROLE_BY_ID: Record<BuyerRoleId, BuyerRoleDef> = Object.fromEntries(
  BUYER_ROLES.map((r) => [r.id, r]),
) as Record<BuyerRoleId, BuyerRoleDef>;

/** The roles that carry a permission (e.g. who could approve a missing-bale outcome). */
export function buyerRoleIdsWith(permission: BuyerPermission): BuyerRoleId[] {
  return BUYER_ROLES.filter((r) => r.permissions.includes(permission)).map((r) => r.id);
}

export function buyerPermissionsFor(roleIds: readonly string[]): Set<BuyerPermission> {
  const set = new Set<BuyerPermission>();
  for (const id of roleIds) {
    const role = BUYER_ROLE_BY_ID[id as BuyerRoleId];
    if (role) for (const perm of role.permissions) set.add(perm);
  }
  return set;
}
