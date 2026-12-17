import { ROLES } from "@tobacco/shared";
import { SNAPSHOT_AUDIENCE, type SnapshotAudience } from "../src/modules/erp/common/snapshot-audience";
import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow } from "./erp-flow.helpers";

/**
 * Internal ERP — the floor snapshots, per role, on a real database (stage I6). The web waits for EVERY snapshot before it opens, so
 * none of them may refuse a signed-in user (ADR-0011): each returns its collections EMPTY to staff outside its audience
 * (`snapshot-audience.ts`) and full content to everyone inside it. Checked here for every shipped role, with real rows in the tables,
 * so a role that gains or loses a permission is caught by name instead of by a locked-out floor clerk.
 */
const SNAPSHOTS: Array<{ path: string; audience: SnapshotAudience; collections: string[] }> = [
  { path: "/erp/receiving/snapshot", audience: "receiving", collections: ["transporterNotes", "deliveryNotes", "bales", "scaleReadings"] },
  { path: "/erp/tickets/snapshot", audience: "tickets", collections: ["ticketEvents"] },
  { path: "/erp/floor-summary/snapshot", audience: "floorSummary", collections: ["floorSummaries", "floorScans", "sales", "priceBatches"] },
  { path: "/erp/approvals/snapshot", audience: "approvals", collections: ["approvals"] },
  { path: "/erp/deductions/snapshot", audience: "deductions", collections: ["deductions", "payBatches", "internalInvoices", "merchantLoans", "growerCharges"] },
  { path: "/erp/payments/snapshot", audience: "payments", collections: ["schedules", "lines", "transactions"] },
  { path: "/erp/dispatch/snapshot", audience: "dispatch", collections: ["dispatchNotes", "shipmentExports"] },
];

const inAudience = (roleId: string, audience: SnapshotAudience): boolean => {
  const role = ROLES.find((r) => r.id === roleId)!;
  return role.permissions.some((p) => (SNAPSHOT_AUDIENCE[audience] as readonly string[]).includes(p));
};

describeDb("ERP floor snapshots per role", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_009_001 });
    await f.setSaleDate();
    // Real rows in the tables the snapshots read: a received, ticketed, captured, balanced sale.
    await f.balancedSale({ bales: 2 });
    for (const r of ROLES) tokens.set(r.id, await f.as(r.id));
  });
  afterAll(async () => {
    await h?.close();
  });

  const body = async (roleId: string, path: string) => (await f.get(tokens.get(roleId)!, path).expect(200)).body as Record<string, unknown>;

  it("every role gets a 200 from every floor snapshot, each collection an array (none of them refuses)", async () => {
    for (const r of ROLES) {
      for (const s of SNAPSHOTS) {
        const b = await body(r.id, s.path);
        for (const c of s.collections) expect({ role: r.id, path: s.path, collection: c, isArray: Array.isArray(b[c]) }).toEqual({ role: r.id, path: s.path, collection: c, isArray: true });
      }
    }
  });

  it("staff outside a snapshot's audience get every collection of it empty", async () => {
    const leaks: string[] = [];
    for (const r of ROLES) {
      for (const s of SNAPSHOTS.filter((x) => !inAudience(r.id, x.audience))) {
        const b = await body(r.id, s.path);
        for (const c of s.collections) if ((b[c] as unknown[]).length > 0) leaks.push(`${r.id} ${s.path} ${c}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it("staff inside the audience see the sale day's rows", async () => {
    const floor = ROLES.filter((r) => inAudience(r.id, "receiving")).map((r) => r.id);
    expect(floor.length).toBeGreaterThan(0);
    for (const id of floor) {
      const r = await body(id, "/erp/receiving/snapshot");
      expect({ role: id, notes: (r.deliveryNotes as unknown[]).length > 0, bales: (r.bales as unknown[]).length > 0 }).toEqual({ role: id, notes: true, bales: true });
    }
    for (const id of ROLES.filter((r) => inAudience(r.id, "floorSummary")).map((r) => r.id)) {
      const fs = await body(id, "/erp/floor-summary/snapshot");
      expect({ role: id, sales: (fs.sales as unknown[]).length > 0 }).toEqual({ role: id, sales: true });
    }
  });

  it("the working window: finished work older than ERP_FLOOR_WINDOW_DAYS drops out of the lists, unfinished work stays however old", async () => {
    const d = await f.balancedSale({ bales: 1 });
    const longAgo = new Date(`${new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10)}T00:00:00.000Z`);
    const listed = async (path: string, collection: string, id: string) => ((await body("system-admin", path))[collection] as Array<{ id: string }>).some((x) => x.id === id);

    // Both are 40 days old. The delivery is laid (finished) so it drops out; the sale is only Balanced (not processed), so it stays.
    await h.prisma.deliveryNote.update({ where: { id: d.gdnId }, data: { sellingDate: longAgo } });
    await h.prisma.sale.update({ where: { id: d.saleId }, data: { saleDate: longAgo } });
    expect(await listed("/erp/receiving/snapshot", "deliveryNotes", d.gdnId)).toBe(false);
    expect(await listed("/erp/floor-summary/snapshot", "sales", d.saleId)).toBe(true);

    // Once the sale is processed (and released) it is finished too, so it drops out.
    await h.prisma.sale.update({ where: { id: d.saleId }, data: { status: "PROCESSED", released: true } });
    expect(await listed("/erp/floor-summary/snapshot", "sales", d.saleId)).toBe(false);

    // A delivery that was never finished stays, however old.
    await h.prisma.deliveryNote.update({ where: { id: d.gdnId }, data: { state: "OPEN" } });
    expect(await listed("/erp/receiving/snapshot", "deliveryNotes", d.gdnId)).toBe(true);
  });

  it("a role with no floor permission still opens (the TIMB clerk gets empty receiving, floor and dispatch, but is let in)", async () => {
    expect(inAudience("timb-clerk", "receiving")).toBe(false);
    expect(await body("timb-clerk", "/erp/receiving/snapshot")).toEqual({ transporterNotes: [], deliveryNotes: [], bales: [], scaleReadings: [] });
    expect(await body("timb-clerk", "/erp/dispatch/snapshot")).toEqual({ dispatchNotes: [], shipmentExports: [] });
  });

  it("a ticket clerk's own roll position is returned to them whatever their audience is", async () => {
    const own = await body("ticket-clerk", "/erp/tickets/snapshot");
    expect(Object.keys(own).sort()).toEqual(["nextBarcode", "ticketEvents"]);
    // the TIMB clerk is outside the tickets audience: no events, and no roll (they never set one)
    expect(await body("timb-clerk", "/erp/tickets/snapshot")).toEqual({ ticketEvents: [], nextBarcode: null });
  });

  it("without a token every snapshot is a 401, and the bell too", async () => {
    for (const s of SNAPSHOTS) await h.http().get(`${API}${s.path}`).expect(401);
    await h.http().get(`${API}/erp/notifications`).expect(401);
  });
});
