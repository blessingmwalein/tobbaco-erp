/**
 * Buyer Portal permissions — a separate namespace (`buyer.*`) from the internal ERP permissions.
 * Enforced by the API (guards); the UI only hides/disables. Buyer users can never hold staff permissions.
 */
export const BUYER_PERMISSION_GROUPS = [
  {
    group: "Overview",
    permissions: [["buyer.dashboard.view", "View the dashboard"]],
  },
  {
    group: "Purchases",
    permissions: [
      ["buyer.purchases.view", "View purchases, manifests and the purchase register"],
      ["buyer.invoices.view", "View buyer invoices and financial summaries"],
      ["buyer.flowdisk.import", "Import Flow Disk files and invoice documents"],
    ],
  },
  {
    group: "Shipments",
    permissions: [
      ["buyer.shipments.manage", "Create, edit, dispatch, cancel and export shipments"],
      ["buyer.shipments.scan", "Scan bales onto a shipment's truck"],
    ],
  },
  {
    group: "Receiving",
    permissions: [
      ["buyer.receiving.view", "View receiving sessions and reconciliation"],
      ["buyer.receiving.scan", "Run receiving sessions: scan, assign locations, confirm"],
      ["buyer.receiving.exceptions", "Flag exceptions and record explanations"],
      ["buyer.receiving.correct", "Authorise corrections to a received bale"],
    ],
  },
  {
    group: "Missing bales",
    permissions: [
      ["buyer.shortfall.investigate", "Investigate missing bales: record where they went and why, and mark them found or lost"],
      ["buyer.shortfall.approve", "Approve a resolved missing-bale investigation so the purchase can close"],
    ],
  },
  {
    group: "Warehouse",
    permissions: [
      ["buyer.warehouse.view", "View warehouses, bays, rows and inventory"],
      ["buyer.warehouse.manage", "Create and edit warehouses, bays and rows"],
      ["buyer.warehouse.move", "Move and transfer bales between locations"],
      ["buyer.component.assign", "Set or change the tobacco component of bales (Lamina, Fines, ...); every change is recorded"],
    ],
  },
  {
    group: "Processing",
    permissions: [
      ["buyer.processing.view", "View processing companies, dispatches and returns"],
      ["buyer.processing.companies", "Manage processing companies"],
      ["buyer.dispatch.create", "Dispatch bales to a processing company"],
      ["buyer.returns.receive", "Receive processed tobacco and reconcile returns"],
    ],
  },
  {
    group: "Factory blends",
    permissions: [
      ["buyer.blend.manage", "Create and edit blends, submit them for approval, print the picking instructions and cancel a blend"],
      ["buyer.blend.approve", "Approve a blend (this reserves the bales), send it back, and swap a reserved bale"],
      ["buyer.blend.collect", "Scan the reserved bales to confirm collection and dispatch the blend to the factory"],
    ],
  },
  {
    group: "Traceability and reports",
    permissions: [
      ["buyer.traceability.view", "View bale traceability timelines"],
      ["buyer.reports.view", "View reports"],
      ["buyer.reports.export", "Export reports (PDF / Excel)"],
      ["buyer.audit.view", "View the company audit history"],
    ],
  },
  {
    group: "Administration",
    permissions: [
      ["buyer.users.manage", "Manage the company's users and roles"],
      ["buyer.company.manage", "Edit the company profile"],
    ],
  },
] as const;

type PermissionEntry = (typeof BUYER_PERMISSION_GROUPS)[number]["permissions"][number];
export type BuyerPermission = PermissionEntry[0];

export const ALL_BUYER_PERMISSIONS: BuyerPermission[] = BUYER_PERMISSION_GROUPS.flatMap((g) =>
  g.permissions.map((p) => p[0] as BuyerPermission),
);

export const BUYER_PERMISSION_LABELS: Record<string, string> = Object.fromEntries(
  BUYER_PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => [p[0], p[1]])),
);
