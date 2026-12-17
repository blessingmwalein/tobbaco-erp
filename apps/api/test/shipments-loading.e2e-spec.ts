import { buildTicketBarcode } from "@tobacco/shared";
import { LedgerService } from "../src/modules/ledger/ledger.service";
import { parseShipmentJson } from "../src/modules/shipments/shipments.parser";
import { API, bearer, boot, describeDb, loginBuyer, type Harness } from "./helpers";
import { makeImportedBale as makeBale, makePurchase } from "./fixtures";

/**
 * Shipments created in the system by the dispatch clerk: create → scan onto the truck (capacity) → dispatch → split the rest →
 * export. Real Postgres: capacity, one-bale-one-shipment and the ledger are enforced by the database, not just the service.
 */
describeDb("buyer shipments created by the dispatch clerk", () => {
  let h: Harness;
  let mz: string;
  let main: string;
  let clerk: string;
  let viewer: string;
  let finance: string;
  let manager: string;
  let ktAdmin: string;

  const as = async (email: string) => bearer(await loginBuyer(h, email));
  const post = (t: string, p: string, b: object = {}) => h.http().post(`${API}${p}`).set("Authorization", t).send(b);
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const patch = (t: string, p: string, b: object) => h.http().patch(`${API}${p}`).set("Authorization", t).send(b);
  const code = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;

  /** A purchase of `n` bales, each EXPECTED, with valid ticket barcodes starting at `from`. */
  async function purchaseOf(n: number, from: number, org = mz) {
    const p = await makePurchase(h.prisma, org);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: n } });
    const bales = [];
    for (let i = 0; i < n; i++) bales.push(await makeBale(h.prisma, org, p.id, buildTicketBarcode(from + i)));
    return { p, bales, codes: bales.map((b) => b.barcode) };
  }
  const draft = async (purchaseId: string, over: object = {}) => {
    const res = await post(clerk, "/buyer/shipments", { purchaseId, destinationWarehouseId: main, truckRegistration: "abc 1234", driverName: "T. Moyo", driverNationalId: "63-123456 A 12", maxBales: 4, ...over }).expect(201);
    return res.body as { id: string; reference: string; status: string; maxBales: number; loadedBales: number; remainingOnPurchase: number };
  };
  const scan = (shipmentId: string, barcode: string) => post(clerk, `/buyer/shipments/${shipmentId}/scan`, { barcode });
  const statusOf = async (barcode: string) => (await h.prisma.bale.findFirstOrThrow({ where: { barcode } })).status;

  beforeAll(async () => {
    h = await boot();
    mz = h.seed.mzId;
    main = (await h.prisma.warehouse.findFirstOrThrow({ where: { buyerOrganisationId: mz, code: "MAIN" } })).id;
    [clerk, viewer, finance, manager, ktAdmin] = await Promise.all(["dispatch@moroz-demo.test", "viewer@moroz-demo.test", "finance@moroz-demo.test", "warehouse@moroz-demo.test", "admin@kt-demo.test"].map(as));
  });
  afterAll(async () => {
    await h?.close();
  });

  it("only the dispatch clerk (and the warehouse manager) can create a shipment; viewer and finance cannot", async () => {
    const { p } = await purchaseOf(2, 2_000_000);
    const body = { purchaseId: p.id, destinationWarehouseId: main, truckRegistration: "AB1", driverName: "D", driverNationalId: "1", maxBales: 2 };
    await post(viewer, "/buyer/shipments", body).expect(403);
    await post(finance, "/buyer/shipments", body).expect(403);
    await post(manager, "/buyer/shipments", body).expect(201);
  });

  it("creates a DRAFT with a reference, normalised plate and capacity, and refuses a bad form", async () => {
    const { p } = await purchaseOf(6, 2_000_100);
    const s = await draft(p.id);
    expect(s).toMatchObject({ status: "DRAFT", maxBales: 4, loadedBales: 0, remainingOnPurchase: 6 });
    expect(s.reference).toMatch(/^SHP-MZ-\d{4}-\d{4}$/);
    expect((await get(clerk, `/buyer/shipments/${s.id}/loading`).expect(200)).body.truckRegistration).toBe("ABC1234");
    await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: main, truckRegistration: "X", driverName: "D", driverNationalId: "1", maxBales: 0 }).expect(422);
    await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: main, truckRegistration: "X", driverName: "D", maxBales: 3 }).expect(422); // no driver ID
    const procWarehouse = await h.prisma.warehouse.findFirstOrThrow({ where: { buyerOrganisationId: mz, kind: "PROCESSING" } });
    expect(code(await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: procWarehouse.id, truckRegistration: "X", driverName: "D", driverNationalId: "1", maxBales: 3 }).expect(422))).toBe("INVALID_LOCATION");
  });

  it("another company's purchase does not exist for this clerk", async () => {
    const kt = await purchaseOf(1, 2_000_200, h.seed.ktId);
    await post(clerk, "/buyer/shipments", { purchaseId: kt.p.id, destinationWarehouseId: main, truckRegistration: "X", driverName: "D", driverNationalId: "1", maxBales: 1 }).expect(404);
  });

  describe("scanning bales onto the truck", () => {
    it("refuses in the documented order and reserves without dispatching", async () => {
      const a = await purchaseOf(6, 2_001_000);
      const other = await purchaseOf(1, 2_001_100);
      const kt = await purchaseOf(1, 2_001_200, h.seed.ktId);
      const s1 = await draft(a.p.id);
      const s2 = await draft(a.p.id);

      const wrongCheck = a.codes[0]!.slice(0, 9) + (a.codes[0]!.endsWith("A") ? "B" : "A");
      expect(code(await scan(s1.id, wrongCheck).expect(422))).toBe("INVALID_BARCODE");
      expect(code(await scan(s1.id, kt.codes[0]!).expect(422))).toBe("UNKNOWN_BALE"); // another company's bale is invisible
      expect(code(await scan(s1.id, other.codes[0]!).expect(422))).toBe("WRONG_PURCHASE");

      const ok = await scan(s1.id, a.codes[0]!).expect(201);
      expect(ok.body).toMatchObject({ loadedBales: 1, maxBales: 4, full: false, remainingOnPurchase: 5 });
      expect(await statusOf(a.codes[0]!)).toBe("EXPECTED"); // reserved, NOT dispatched

      expect(code(await scan(s1.id, a.codes[0]!).expect(409))).toBe("ALREADY_ON_THIS_SHIPMENT");
      const onOther = await scan(s2.id, a.codes[0]!).expect(409);
      expect(code(onOther)).toBe("ALREADY_ON_ANOTHER_SHIPMENT");
      expect(onOther.body.error.message).toContain(s1.reference);

      await h.prisma.bale.update({ where: { id: a.bales[5]!.id }, data: { status: "IN_STOCK" } });
      expect(code(await scan(s1.id, a.codes[5]!).expect(409))).toBe("BALE_NOT_AVAILABLE");
      await h.prisma.bale.update({ where: { id: a.bales[5]!.id }, data: { status: "EXPECTED" } }); // put it back: the ledger projection is checked later in this file
    });

    it("stops at the truck's capacity, takes a bale off and loads it again, and the limit cannot drop below what is loaded", async () => {
      const a = await purchaseOf(6, 2_002_000);
      const s = await draft(a.p.id, { maxBales: 3 });
      for (const c of a.codes.slice(0, 2)) await scan(s.id, c).expect(201);
      const third = await scan(s.id, a.codes[2]!).expect(201);
      expect(third.body).toMatchObject({ loadedBales: 3, full: true, remainingOnPurchase: 3 });
      expect(code(await scan(s.id, a.codes[3]!).expect(409))).toBe("TRUCK_FULL");

      expect(code(await patch(clerk, `/buyer/shipments/${s.id}`, { maxBales: 2 }).expect(422))).toBe("CAPACITY_BELOW_LOADED");
      await patch(clerk, `/buyer/shipments/${s.id}`, { maxBales: 4 }).expect(200);
      await scan(s.id, a.codes[3]!).expect(201); // the extra seat is usable

      const loaded = (await get(clerk, `/buyer/shipments/${s.id}/loading`)).body;
      const target = loaded.bales.find((b: { barcode: string }) => b.barcode === a.codes[3]);
      const after = await post(clerk, `/buyer/shipments/${s.id}/remove-bale`, { baleId: target.id }).expect(201);
      expect(after.body.loadedBales).toBe(3);
      await scan(s.id, a.codes[3]!).expect(201);
    });
  });

  describe("dispatch, the remaining bales and the export (100 bought, a truck of 4)", () => {
    let purchaseId: string;
    let codes: string[];
    let first: { id: string; reference: string };

    it("cannot be exported while it is still being loaded", async () => {
      const a = await purchaseOf(6, 2_003_000);
      purchaseId = a.p.id;
      codes = a.codes;
      first = await draft(purchaseId);
      for (const c of codes.slice(0, 4)) await scan(first.id, c).expect(201);
      expect(code(await get(clerk, `/buyer/shipments/${first.id}/export?format=csv`).expect(409))).toBe("SHIPMENT_NOT_DISPATCHED");
    });

    it("dispatches through the ledger: bales DISPATCHED with events, the stored status equals the one derived from the events, purchase Partially dispatched", async () => {
      const res = await post(clerk, `/buyer/shipments/${first.id}/dispatch`).expect(201);
      expect(res.body.shipment).toMatchObject({ status: "IN_TRANSIT", loadedBales: 4 });
      expect(res.body.remainingOnPurchase).toBe(2);
      for (const c of codes.slice(0, 4)) expect(await statusOf(c)).toBe("DISPATCHED");
      expect(await statusOf(codes[4]!)).toBe("EXPECTED");
      const events = await h.prisma.baleEvent.findMany({ where: { type: "DISPATCHED", refType: "SHIPMENT", refId: first.id } });
      expect(events).toHaveLength(4);
      expect(await h.app.get(LedgerService).reconcileProjection(mz)).toEqual([]);
      expect((await h.prisma.purchase.findUniqueOrThrow({ where: { id: purchaseId } })).receivingStatus).toBe("PARTIALLY_DISPATCHED");
    });

    it("a dispatched shipment can no longer be changed", async () => {
      expect(code(await scan(first.id, codes[4]!).expect(409))).toBe("SHIPMENT_NOT_DRAFT");
      expect(code(await post(clerk, `/buyer/shipments/${first.id}/cancel`, { reason: "too late" }).expect(409))).toBe("CANNOT_CANCEL");
      await patch(clerk, `/buyer/shipments/${first.id}`, { driverName: "X" }).expect(409);
      expect(code(await post(clerk, `/buyer/shipments/${first.id}/dispatch`).expect(409))).toBe("CANNOT_DISPATCH");
    });

    it("loads the remaining bales on a second shipment; once all are dispatched the purchase is In progress and nothing is left to ship", async () => {
      const second = await draft(purchaseId);
      for (const c of codes.slice(4)) await scan(second.id, c).expect(201);
      await post(clerk, `/buyer/shipments/${second.id}/dispatch`).expect(201);
      expect((await h.prisma.purchase.findUniqueOrThrow({ where: { id: purchaseId } })).receivingStatus).toBe("IN_PROGRESS");
      expect((await get(clerk, `/buyer/shipments/${second.id}/loading`)).body.remainingOnPurchase).toBe(0);
      expect(code(await post(clerk, "/buyer/shipments", { purchaseId, destinationWarehouseId: main, truckRegistration: "X", driverName: "D", driverNationalId: "1", maxBales: 2 }).expect(409))).toBe("PURCHASE_FULLY_ASSIGNED");
      expect(await h.app.get(LedgerService).reconcileProjection(mz)).toEqual([]);
    });

    it("exports CSV and JSON (audited); the JSON round-trips through the importer's parser; a viewer cannot export", async () => {
      const csv = await get(clerk, `/buyer/shipments/${first.id}/export?format=csv`).expect(200);
      expect(csv.headers["content-type"]).toContain("text/csv");
      expect(csv.headers["content-disposition"]).toContain(`shipment_${first.reference}.csv`);
      const lines = csv.text.replace(/^﻿/, "").split("\r\n").filter(Boolean);
      expect(lines).toHaveLength(5); // header + 4 bales
      expect(lines[1]).toContain("ABC1234");

      const json = await get(clerk, `/buyer/shipments/${first.id}/export?format=json`).expect(200);
      const parsed = parseShipmentJson(JSON.stringify(json.body));
      expect(parsed.issues).toEqual([]);
      expect(parsed.rows.map((r) => r.barcode).sort()).toEqual([...codes.slice(0, 4)].sort());
      expect(parsed.metadata.shipment).toMatchObject({ vehicle: "ABC1234", driver: "T. Moyo", bale_count: 4 });

      await get(viewer, `/buyer/shipments/${first.id}/export?format=csv`).expect(403);
      expect(await h.prisma.auditLog.count({ where: { action: "buyer.shipment.exported", entityId: first.id } })).toBe(2);
    });

    it("the rest of the pipeline works on a clerk-made shipment: arrive, start receiving, receive a bale, projection still balances", async () => {
      await post(manager, `/buyer/shipments/${first.id}/arrive`, { receivingWarehouseId: main }).expect(201);
      const session = await post(manager, "/receiving/sessions", { shipmentId: first.id, reference: `RCV-${first.reference}` }).expect(201);
      await post(manager, `/receiving/sessions/${session.body.id}/scans`, { barcode: codes[0] }).expect(201);
      expect(await statusOf(codes[0]!)).toBe("IN_STOCK");
      expect(await h.app.get(LedgerService).reconcileProjection(mz)).toEqual([]);
    });
  });

  it("cancelling a draft frees its bales for another shipment; the reason is required", async () => {
    const a = await purchaseOf(2, 2_004_000);
    const s = await draft(a.p.id);
    for (const c of a.codes) await scan(s.id, c).expect(201);
    expect(code(await post(clerk, `/buyer/shipments/${s.id}/cancel`, { reason: "no" }).expect(422))).toBe("VALIDATION_FAILED"); // the reason is too short: a validation message
    await post(clerk, `/buyer/shipments/${s.id}/cancel`, { reason: "Wrong truck" }).expect(201);
    expect(await h.prisma.buyerShipmentBale.count({ where: { shipmentId: s.id } })).toBe(0);
    expect((await get(clerk, `/buyer/shipments/${s.id}/loading`)).body.status).toBe("CANCELLED");
    const again = await draft(a.p.id);
    await scan(again.id, a.codes[0]!).expect(201);
  });

  it("a shipment still being loaded does not count as dispatched on the purchase", async () => {
    const a = await purchaseOf(2, 2_005_000);
    const s = await draft(a.p.id);
    await scan(s.id, a.codes[0]!).expect(201);
    const detail = (await get(clerk, `/buyer/purchases/${a.p.id}`).expect(200)).body;
    expect(detail.notYetDispatchedBales).toBe(2);
    expect(detail.shipmentCount).toBe(0);
    expect(detail.bales.find((b: { barcode: string }) => b.barcode === a.codes[0]).lifecycle).toBe("NOT_DISPATCHED");
  });

  describe("two clerks at once", () => {
    it("one bale scanned onto two shipments at the same instant lands on exactly one", async () => {
      const a = await purchaseOf(1, 2_006_000);
      const [s1, s2] = [await draft(a.p.id), await draft(a.p.id)];
      const results = await Promise.all([scan(s1.id, a.codes[0]!), scan(s2.id, a.codes[0]!)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await h.prisma.buyerShipmentBale.count({ where: { baleId: a.bales[0]!.id } })).toBe(1);
    });

    it("two different bales for the last seat: one is loaded, the other is told the truck is full, and the count never exceeds the limit", async () => {
      const a = await purchaseOf(3, 2_007_000);
      const s = await draft(a.p.id, { maxBales: 1 });
      const results = await Promise.all([scan(s.id, a.codes[0]!), scan(s.id, a.codes[1]!)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await h.prisma.buyerShipmentBale.count({ where: { shipmentId: s.id } })).toBe(1);
      expect((await h.prisma.buyerShipment.findUniqueOrThrow({ where: { id: s.id } })).expectedBales).toBe(1);
    });

    it("the database itself refuses a shipment loaded beyond its capacity", async () => {
      const a = await purchaseOf(1, 2_008_000);
      const s = await draft(a.p.id, { maxBales: 1 });
      await expect(h.prisma.buyerShipment.update({ where: { id: s.id }, data: { expectedBales: 2 } })).rejects.toThrow(/loaded_within_capacity/);
    });
  });

  it("another company cannot see or touch the shipment", async () => {
    const a = await purchaseOf(1, 2_009_000);
    const s = await draft(a.p.id);
    await get(ktAdmin, `/buyer/shipments/${s.id}/loading`).expect(404);
    await post(ktAdmin, `/buyer/shipments/${s.id}/scan`, { barcode: a.codes[0] }).expect(404);
  });
});
