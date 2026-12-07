import { describe, expect, it } from "vitest";
import { ALL_BUYER_PERMISSIONS, BUYER_ROLES, BUYER_ROLE_IDS, buyerPermissionsFor, buyerRoleIdsWith } from "./index";

const can = (role: (typeof BUYER_ROLE_IDS)[number], perm: (typeof ALL_BUYER_PERMISSIONS)[number]) => buyerPermissionsFor([role]).has(perm);

describe("buyer roles (brief §2)", () => {
  it("defines the five roles from the brief, plus the Warehouse Supervisor and the Dispatch Clerk", () => {
    expect(BUYER_ROLES.map((r) => r.name)).toEqual(["Buyer Administrator", "Warehouse Manager", "Warehouse Supervisor", "Dispatch Clerk", "Operations Officer", "Finance Officer", "Viewer"]);
  });

  it("Warehouse Supervisor investigates and approves missing bales but cannot run receiving scans, move stock or touch shipments and users", () => {
    for (const p of ["buyer.shortfall.investigate", "buyer.shortfall.approve", "buyer.receiving.exceptions", "buyer.receiving.view"] as const) expect(can("WAREHOUSE_SUPERVISOR", p), p).toBe(true);
    for (const p of ["buyer.receiving.scan", "buyer.warehouse.move", "buyer.shipments.manage", "buyer.users.manage", "buyer.flowdisk.import", "buyer.dispatch.create"] as const) expect(can("WAREHOUSE_SUPERVISOR", p), p).toBe(false);
  });

  it("factory blends: staff prepare and collect, only a supervisor, the manager or the administrator approve", () => {
    const holders = (p: (typeof ALL_BUYER_PERMISSIONS)[number]) => BUYER_ROLES.filter((r) => r.permissions.includes(p)).map((r) => r.id).sort();
    expect(holders("buyer.blend.approve")).toEqual(["BUYER_ADMINISTRATOR", "WAREHOUSE_MANAGER", "WAREHOUSE_SUPERVISOR"]);
    expect(holders("buyer.blend.manage")).toEqual(["BUYER_ADMINISTRATOR", "OPERATIONS_OFFICER", "WAREHOUSE_MANAGER", "WAREHOUSE_SUPERVISOR"]);
    expect(holders("buyer.blend.collect")).toEqual(["BUYER_ADMINISTRATOR", "OPERATIONS_OFFICER", "WAREHOUSE_MANAGER"]);
    for (const role of ["DISPATCH_CLERK", "FINANCE_OFFICER", "VIEWER"] as const) for (const p of ["buyer.blend.manage", "buyer.blend.approve", "buyer.blend.collect"] as const) expect(can(role, p), `${role} ${p}`).toBe(false);
  });

  it("tobacco components: the Warehouse Manager, the Supervisor and the Administrator set or correct a bale's component; nobody else", () => {
    expect(buyerRoleIdsWith("buyer.component.assign").sort()).toEqual(["BUYER_ADMINISTRATOR", "WAREHOUSE_MANAGER", "WAREHOUSE_SUPERVISOR"]);
    expect(buyerRoleIdsWith("buyer.warehouse.manage").sort()).toEqual(["BUYER_ADMINISTRATOR", "WAREHOUSE_MANAGER"]); // the list of components is configured with the warehouse set-up
  });

  it("only the Supervisor, the Warehouse Manager and the Administrator can approve a missing-bale outcome", () => {
    const approvers = BUYER_ROLES.filter((r) => r.permissions.includes("buyer.shortfall.approve")).map((r) => r.id).sort();
    expect(approvers).toEqual(["BUYER_ADMINISTRATOR", "WAREHOUSE_MANAGER", "WAREHOUSE_SUPERVISOR"]);
    for (const role of ["DISPATCH_CLERK", "OPERATIONS_OFFICER", "FINANCE_OFFICER", "VIEWER"] as const) {
      expect(can(role, "buyer.shortfall.investigate"), role).toBe(false);
      expect(can(role, "buyer.shortfall.approve"), role).toBe(false);
    }
  });

  it("Buyer Administrator holds every permission", () => {
    expect(new Set(buyerPermissionsFor(["BUYER_ADMINISTRATOR"]))).toEqual(new Set(ALL_BUYER_PERMISSIONS));
  });

  it("Warehouse Manager: receive, scan, manage warehouse locations and transfers, and receive processed cartons back — but not direct dispatch or users", () => {
    for (const p of ["buyer.receiving.scan", "buyer.warehouse.manage", "buyer.warehouse.move", "buyer.returns.receive"] as const) expect(can("WAREHOUSE_MANAGER", p)).toBe(true);
    for (const p of ["buyer.dispatch.create", "buyer.users.manage"] as const) expect(can("WAREHOUSE_MANAGER", p)).toBe(false);
  });

  it("only the roles that handle the cartons can record processed tobacco coming back; the Supervisor and Viewer read only", () => {
    expect(buyerRoleIdsWith("buyer.returns.receive").sort()).toEqual(["BUYER_ADMINISTRATOR", "OPERATIONS_OFFICER", "WAREHOUSE_MANAGER"]);
  });

  it("Dispatch Clerk: creates shipments, scans bales onto the truck and exports — and nothing else that changes data", () => {
    expect([...buyerPermissionsFor(["DISPATCH_CLERK"])].sort()).toEqual(["buyer.dashboard.view", "buyer.purchases.view", "buyer.receiving.view", "buyer.shipments.manage", "buyer.shipments.scan"]);
    for (const p of ["buyer.flowdisk.import", "buyer.receiving.scan", "buyer.warehouse.move", "buyer.dispatch.create", "buyer.invoices.view", "buyer.users.manage", "buyer.reports.export"] as const) expect(can("DISPATCH_CLERK", p), p).toBe(false);
  });

  it("Warehouse Manager can also load and dispatch a truck; Operations, Finance and Viewer cannot", () => {
    for (const p of ["buyer.shipments.manage", "buyer.shipments.scan"] as const) {
      expect(can("WAREHOUSE_MANAGER", p)).toBe(true);
      expect(can("BUYER_ADMINISTRATOR", p)).toBe(true);
      for (const role of ["OPERATIONS_OFFICER", "FINANCE_OFFICER", "VIEWER"] as const) expect(can(role, p), `${role} ${p}`).toBe(false);
    }
  });

  it("Operations Officer: dispatch and returns — but cannot run receiving sessions or manage users", () => {
    for (const p of ["buyer.dispatch.create", "buyer.returns.receive", "buyer.processing.companies"] as const) expect(can("OPERATIONS_OFFICER", p)).toBe(true);
    for (const p of ["buyer.receiving.scan", "buyer.users.manage", "buyer.flowdisk.import"] as const) expect(can("OPERATIONS_OFFICER", p)).toBe(false);
  });

  it("Finance Officer: purchases, invoices and financial summaries — but cannot touch stock", () => {
    for (const p of ["buyer.purchases.view", "buyer.invoices.view", "buyer.reports.export"] as const) expect(can("FINANCE_OFFICER", p)).toBe(true);
    for (const p of ["buyer.receiving.scan", "buyer.warehouse.move", "buyer.dispatch.create", "buyer.users.manage"] as const) expect(can("FINANCE_OFFICER", p)).toBe(false);
  });

  it("Viewer is read-only: no permission that changes anything", () => {
    const mutating = ALL_BUYER_PERMISSIONS.filter((p) => /import|scan|exceptions|correct|manage|move|companies|create|receive|export|investigate|approve|blend/.test(p));
    for (const p of mutating) expect(can("VIEWER", p), p).toBe(false);
    expect(can("VIEWER", "buyer.purchases.view")).toBe(true);
  });

  it("unknown role ids grant nothing; multiple roles union their permissions", () => {
    expect(buyerPermissionsFor(["NOT_A_ROLE"]).size).toBe(0);
    const both = buyerPermissionsFor(["FINANCE_OFFICER", "WAREHOUSE_MANAGER"]);
    expect(both.has("buyer.invoices.view") && both.has("buyer.receiving.scan")).toBe(true);
  });

  it("every permission key is in the buyer.* namespace (never overlaps the internal ERP permissions)", () => {
    expect(ALL_BUYER_PERMISSIONS.every((p) => p.startsWith("buyer."))).toBe(true);
  });
});
