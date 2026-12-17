import { buildTicketBarcode } from "@tobacco/shared";
import { LedgerService } from "../src/modules/ledger/ledger.service";
import { API, bearer, boot, describeDb, loginBuyer, type Harness } from "./helpers";
import { makeImportedBale as makeBale, makePurchase } from "./fixtures";

/**
 * Missing bales: report → investigate → resolve → approve (second sign-off), what an approval does to the stock and to receiving /
 * closing, the one-un-approved-record-per-bale index, tenant isolation, and the reports and letterhead that show it. Real Postgres.
 * Written with the feature; run in the end-to-end pass.
 */
describeDb("missing bales: investigation and approval", () => {
  let h: Harness;
  let mz: string;
  let main: string;
  let clerk: string, manager: string, supervisor: string, admin: string, viewer: string, ktAdmin: string;

  const as = async (email: string) => bearer(await loginBuyer(h, email));
  const post = (t: string, p: string, b: object = {}) => h.http().post(`${API}${p}`).set("Authorization", t).send(b);
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const code = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;
  let seq = 3_000_000;

  /** A purchase of `n` bales, `shipped` of them on a dispatched, arrived shipment with a receiving session open. */
  async function arrivedShipment(n: number, shipped = n) {
    const p = await makePurchase(h.prisma, mz);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: n } });
    const from = (seq += 100);
    const bales = [];
    for (let i = 0; i < n; i++) bales.push(await makeBale(h.prisma, mz, p.id, buildTicketBarcode(from + i)));
    const s = (await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: main, truckRegistration: "SHORT 1", driverName: "D", driverNationalId: "1", maxBales: shipped }).expect(201)).body as { id: string; reference: string };
    for (const b of bales.slice(0, shipped)) await post(clerk, `/buyer/shipments/${s.id}/scan`, { barcode: b.barcode }).expect(201);
    await post(clerk, `/buyer/shipments/${s.id}/dispatch`).expect(201);
    await post(manager, `/buyer/shipments/${s.id}/arrive`, { receivingWarehouseId: main }).expect(201);
    const session = (await post(manager, "/receiving/sessions", { shipmentId: s.id, reference: `RCV-${from}` }).expect(201)).body as { id: string };
    const scanIn = (barcode: string) => post(manager, `/receiving/sessions/${session.id}/scans`, { barcode });
    const confirm = () => post(manager, `/receiving/sessions/${session.id}/confirm`);
    return { p, bales, s, session, scanIn, confirm };
  }
  const raise = (token: string, body: object) => post(token, "/buyer/shortfalls/raise", body);
  const open = async (purchaseId: string) => (await get(manager, `/buyer/shortfalls?purchaseId=${purchaseId}`).expect(200)).body.items as Array<{ id: string; status: string; bale: { barcode: string }; reason: string }>;
  const statusOf = async (barcode: string) => (await h.prisma.bale.findFirstOrThrow({ where: { barcode } })).status;

  beforeAll(async () => {
    h = await boot();
    mz = h.seed.mzId;
    main = (await h.prisma.warehouse.findFirstOrThrow({ where: { buyerOrganisationId: mz, code: "MAIN" } })).id;
    [clerk, manager, supervisor, admin, viewer, ktAdmin] = await Promise.all(["dispatch@moroz-demo.test", "warehouse@moroz-demo.test", "supervisor@moroz-demo.test", "admin@moroz-demo.test", "viewer@moroz-demo.test", "admin@kt-demo.test"].map(as));
  });
  afterAll(async () => {
    await h?.close();
  });

  it("only people who flag exceptions can report; only investigators investigate and only approvers approve", async () => {
    const a = await arrivedShipment(2, 2);
    const body = { purchaseId: a.p.id, shipmentId: a.s.id };
    await raise(clerk, body).expect(403);
    await raise(viewer, body).expect(403);
    await raise(manager, body).expect(201);
    const [item] = await open(a.p.id);
    await post(viewer, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "OTHER", note: "looked around" }).expect(403);
    await post(clerk, `/buyer/shortfalls/${item!.id}/approve`).expect(403);
    await get(viewer, `/buyer/shortfalls/${item!.id}`).expect(200); // anyone who can see receiving can read
  });

  it("nothing is missing while the truck is still loading or on the road", async () => {
    const p = await makePurchase(h.prisma, mz);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: 2 } });
    const bales = [await makeBale(h.prisma, mz, p.id, buildTicketBarcode((seq += 100))), await makeBale(h.prisma, mz, p.id, buildTicketBarcode((seq += 1)))];
    const s = (await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: main, truckRegistration: "LOAD 1", driverName: "D", driverNationalId: "1", maxBales: 2 }).expect(201)).body as { id: string };
    await post(clerk, `/buyer/shipments/${s.id}/scan`, { barcode: bales[0]!.barcode }).expect(201);
    expect(code(await raise(manager, { purchaseId: p.id, shipmentId: s.id }).expect(409))).toBe("SHIPMENT_STILL_LOADING");
    await post(clerk, `/buyer/shipments/${s.id}/dispatch`).expect(201);
    expect(code(await raise(manager, { purchaseId: p.id, shipmentId: s.id }).expect(409))).toBe("TRUCK_NOT_ARRIVED");
  });

  it("confirming receiving says what to do; a reported bale blocks until a supervisor investigates, resolves and a second person approves; then LOST is written off", async () => {
    const a = await arrivedShipment(3);
    await a.scanIn(a.bales[0]!.barcode).expect(201);
    await a.scanIn(a.bales[1]!.barcode).expect(201);

    const before = await a.confirm().expect(409);
    expect(code(before)).toBe("RECONCILIATION_UNRESOLVED");
    expect(before.body.error.message).toContain("not received and not reported");

    expect((await raise(manager, { purchaseId: a.p.id, shipmentId: a.s.id, note: "Truck arrived one short" }).expect(201)).body).toEqual({ raised: 1, alreadyReported: 0 });
    expect((await raise(manager, { purchaseId: a.p.id, shipmentId: a.s.id }).expect(201)).body).toEqual({ raised: 0, alreadyReported: 1 });
    const [item] = await open(a.p.id);
    expect(item).toMatchObject({ status: "OPEN", reason: "NOT_RECEIVED" });
    expect((await a.confirm().expect(409)).body.error.message).toContain("waiting for a supervisor");

    // out of order
    expect(code(await post(supervisor, `/buyer/shortfalls/${item!.id}/resolve`, { outcome: "LOST", resolutionNote: "gone for good" }).expect(409))).toBe("SHORTFALL_WRONG_STATE");
    expect(code(await post(admin, `/buyer/shortfalls/${item!.id}/approve`).expect(409))).toBe("SHORTFALL_WRONG_STATE");
    // too little said
    await post(supervisor, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "LOST_IN_TRANSIT", note: "ok" }).expect(422);

    await post(supervisor, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "LOST_IN_TRANSIT", note: "Fell off at the weighbridge, driver confirms" }).expect(201);
    await post(supervisor, `/buyer/shortfalls/${item!.id}/resolve`, { outcome: "LOST", resolutionNote: "Not recovered after a search of the route" }).expect(201);
    // the one who resolved it cannot approve it, while others could
    expect(code(await post(supervisor, `/buyer/shortfalls/${item!.id}/approve`).expect(409))).toBe("SELF_APPROVAL_NOT_ALLOWED");
    expect(await statusOf(a.bales[2]!.barcode)).toBe("DISPATCHED"); // nothing changes until approval
    await a.confirm().expect(409);

    const approved = (await post(admin, `/buyer/shortfalls/${item!.id}/approve`, { approvalNote: "Agreed" }).expect(201)).body;
    expect(approved).toMatchObject({ status: "APPROVED", outcome: "LOST", selfApproved: false, reason: "LOST_IN_TRANSIT" });
    expect(await statusOf(a.bales[2]!.barcode)).toBe("EXCEPTION");
    expect((await h.prisma.buyerShipmentBale.findFirstOrThrow({ where: { baleId: a.bales[2]!.id } })).status).toBe("MISSING");
    expect(await h.app.get(LedgerService).reconcileProjection(mz)).toEqual([]); // the write-off went through the ledger
    expect(code(await post(admin, `/buyer/shortfalls/${item!.id}/reopen`, { note: "changed my mind" }).expect(409))).toBe("SHORTFALL_APPROVED");

    await a.confirm().expect(201); // received + written off = dispatched
    expect((await h.prisma.buyerShipment.findUniqueOrThrow({ where: { id: a.s.id } })).status).toBe("CONFIRMED");

    // the written-off bale cannot be received any more; the refusal says why
    const late = await a.scanIn(a.bales[2]!.barcode);
    expect(late.status).toBeGreaterThanOrEqual(400);
    const summary = (await get(manager, `/buyer/reconciliations/${a.p.id}`).expect(200)).body.summary;
    expect(summary).toMatchObject({ missingBales: 1, missingPendingBales: 0, missingApprovedBales: 1, outstandingBales: 0 });
  });

  it("a FOUND bale is not written off and still has to be received; a reviewer can send a resolution back", async () => {
    const a = await arrivedShipment(2);
    await a.scanIn(a.bales[0]!.barcode).expect(201);
    await raise(manager, { purchaseId: a.p.id, shipmentId: a.s.id }).expect(201);
    const [item] = await open(a.p.id);
    await post(supervisor, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "NOT_RECEIVED", note: "Left at the loading bay" }).expect(201);
    await post(supervisor, `/buyer/shortfalls/${item!.id}/resolve`, { outcome: "FOUND", resolutionNote: "Found at the loading bay" }).expect(201);
    await post(admin, `/buyer/shortfalls/${item!.id}/reopen`, { note: "Check the second bay as well" }).expect(201);
    expect((await get(admin, `/buyer/shortfalls/${item!.id}`).expect(200)).body).toMatchObject({ status: "INVESTIGATING", outcome: null });
    await post(supervisor, `/buyer/shortfalls/${item!.id}/resolve`, { outcome: "FOUND", resolutionNote: "Found in the second bay" }).expect(201);
    await post(admin, `/buyer/shortfalls/${item!.id}/approve`).expect(201);
    expect(await statusOf(a.bales[1]!.barcode)).toBe("DISPATCHED"); // not written off
    await a.confirm().expect(409); // still has to be scanned in
    await a.scanIn(a.bales[1]!.barcode).expect(201);
    await a.confirm().expect(201);
  });

  it("when nobody else could approve, the supervisor may approve their own resolution and it is recorded", async () => {
    const a = await arrivedShipment(2);
    await a.scanIn(a.bales[0]!.barcode).expect(201);
    await raise(manager, { purchaseId: a.p.id, shipmentId: a.s.id }).expect(201);
    const [item] = await open(a.p.id);
    await post(supervisor, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "LOST_IN_TRANSIT", note: "Lost on the road" }).expect(201);
    await post(supervisor, `/buyer/shortfalls/${item!.id}/resolve`, { outcome: "LOST", resolutionNote: "Not found anywhere" }).expect(201);
    const others = ["admin@moroz-demo.test", "warehouse@moroz-demo.test"];
    await h.prisma.buyerUser.updateMany({ where: { email: { in: others } }, data: { active: false } });
    try {
      const done = (await post(supervisor, `/buyer/shortfalls/${item!.id}/approve`).expect(201)).body;
      expect(done).toMatchObject({ status: "APPROVED", selfApproved: true });
    } finally {
      await h.prisma.buyerUser.updateMany({ where: { email: { in: others } }, data: { active: true } });
    }
  });

  it("bales never dispatched are reported once the rest has gone, and two people reporting at once make one record", async () => {
    const a = await arrivedShipment(3, 2);
    await a.scanIn(a.bales[0]!.barcode).expect(201);
    await a.scanIn(a.bales[1]!.barcode).expect(201);
    const res = await Promise.all([raise(manager, { purchaseId: a.p.id }), raise(supervisor, { purchaseId: a.p.id })]);
    expect(res.map((r) => r.status).sort()).toEqual([201, 201]);
    const rows = await open(a.p.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: "NOT_DISPATCHED", bale: { barcode: a.bales[2]!.barcode } });
    expect(await h.prisma.baleShortfall.count({ where: { baleId: a.bales[2]!.id, status: { not: "APPROVED" } } })).toBe(1);
  });

  it("another company cannot see or act on a record", async () => {
    const a = await arrivedShipment(2);
    await a.scanIn(a.bales[0]!.barcode).expect(201);
    await raise(manager, { purchaseId: a.p.id, shipmentId: a.s.id }).expect(201);
    const [item] = await open(a.p.id);
    await get(ktAdmin, `/buyer/shortfalls/${item!.id}`).expect(404);
    await post(ktAdmin, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "OTHER", note: "peeking at another company" }).expect(404);
    expect((await get(ktAdmin, "/buyer/shortfalls").expect(200)).body.items.every((i: { id: string }) => i.id !== item!.id)).toBe(true);
    await raise(ktAdmin, { purchaseId: a.p.id }).expect(404);
  });

  describe("reports and letterhead", () => {
    it("the Sales Reconciliation report counts bought, dispatched, received and missing by reason, with the notes", async () => {
      const a = await arrivedShipment(3);
      await a.scanIn(a.bales[0]!.barcode).expect(201);
      await a.scanIn(a.bales[1]!.barcode).expect(201);
      await raise(manager, { purchaseId: a.p.id, shipmentId: a.s.id }).expect(201);
      const [item] = await open(a.p.id);
      await post(supervisor, `/buyer/shortfalls/${item!.id}/investigate`, { reason: "LOST_IN_TRANSIT", note: "Fell off near Marondera" }).expect(201);

      const report = (await get(manager, `/buyer/reports/sales-reconciliation?search=${encodeURIComponent(a.p.reference)}&pageSize=100`).expect(200)).body;
      const row = report.rows.find((r: { reference: string }) => r.reference === a.p.reference);
      expect(row).toMatchObject({ boughtBales: 3, dispatchedBales: 3, receivedBales: 2, missing: 1, lostInTransit: 1, awaitingApproval: 1, writtenOff: 0 });
      expect(row.result).toContain("Awaiting approval");
      expect(row.notes).toContain("Fell off near Marondera");

      const missing = (await get(manager, `/buyer/reports/missing-bales?purchaseId=${a.p.id}`).expect(200)).body;
      expect(missing.rows).toHaveLength(1);
      expect(missing.rows[0]).toMatchObject({ barcode: a.bales[2]!.barcode, reason: "Lost in transit", investigation: "Investigating", note: "Fell off near Marondera" });

      const dispatched = (await get(manager, `/buyer/reports/dispatched-shipments?purchaseId=${a.p.id}`).expect(200)).body;
      expect(dispatched.rows[0]).toMatchObject({ reference: a.s.reference, bales: 3, receivedBales: 2, outstanding: 1 });
    });

    it("exports carry the company letterhead: PDF and Excel open, the CSV has it above the table, plain=1 does not", async () => {
      const binary = (res: any, cb: (e: Error | null, b?: Buffer) => void) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); };
      const dl = (q: string) => h.http().get(`${API}/buyer/reports/sales-reconciliation/export?${q}`).set("Authorization", admin).buffer(true).parse(binary as never);
      const csv = ((await dl("format=csv").expect(200)).body as Buffer).toString("utf8").slice(1).split("\r\n");
      expect(csv[0]).toBe("MOROZ TOBACCO");
      expect(csv.some((l) => l.startsWith("Sale / purchase,"))).toBe(true);
      const bare = ((await dl("format=csv&plain=1").expect(200)).body as Buffer).toString("utf8").slice(1);
      expect(bare.startsWith("Sale / purchase,")).toBe(true);
      expect(((await dl("format=pdf").expect(200)).body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
      expect(((await dl("format=xlsx").expect(200)).body as Buffer).subarray(0, 2).toString()).toBe("PK");
    });

    it("the company profile keeps a tax number and a logo (PNG or JPEG only), which the letterhead then prints", async () => {
      await h.http().patch(`${API}/buyer/company`).set("Authorization", admin).send({ name: "MOROZ TOBACCO", taxNo: "10012345" }).expect(200);
      expect((await get(admin, "/buyer/company").expect(200)).body).toMatchObject({ taxNo: "10012345", hasLogo: false });
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
      await post(admin, "/buyer/company/logo", { filename: "logo.png", dataBase64: png.toString("base64") }).expect(201);
      expect((await get(admin, "/buyer/company").expect(200)).body.hasLogo).toBe(true);
      expect((await get(viewer, "/buyer/company/logo").expect(200)).headers["content-type"]).toBe("image/png");
      expect(code(await post(admin, "/buyer/company/logo", { filename: "evil.png", dataBase64: Buffer.from("<svg onload=alert(1)>").toString("base64") }).expect(422))).toBe("INVALID_LOGO");
      await post(viewer, "/buyer/company/logo", { filename: "logo.png", dataBase64: png.toString("base64") }).expect(403);
      await get(ktAdmin, "/buyer/company/logo").expect(404); // another company has no logo of its own, and cannot read this one
      await h.http().delete(`${API}/buyer/company/logo`).set("Authorization", admin).expect(200);
      expect((await get(admin, "/buyer/company").expect(200)).body.hasLogo).toBe(false);
    });
  });
});
