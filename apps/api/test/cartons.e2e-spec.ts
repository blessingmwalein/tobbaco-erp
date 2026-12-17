import { buildTicketBarcode } from "@tobacco/shared";
import { checkCartonBarcode } from "@tobacco/validation";
import { API, bearer, boot, describeDb, loginBuyer, type Harness } from "./helpers";
import { makeBale, makePurchase } from "./fixtures";

/**
 * Processed cartons back from the factory: a receipt against a dispatch (counts and kg by processed grade) → every carton gets its own
 * barcode and a label sheet → each carton is scanned onto a deck in a processed warehouse (one grade per deck, capacity, overflow) → the
 * receipt completes by itself → mass reconciliation (sent against returned, loss) → the dispatch is closed. Also the roles, concurrent
 * scans, barcode uniqueness and tenant isolation. Real Postgres. Written with the feature; run in the end-to-end pass.
 */
describeDb("processed cartons", () => {
  let h: Harness;
  let mz: string;
  let company: string;
  let stdWarehouse: string, stdBay: string, stdDeck: string;
  let ops: string, supervisor: string, manager: string, admin: string, viewer: string, ktAdmin: string;
  let seq = 7_000_000;
  let n = 0;

  const as = async (email: string) => bearer(await loginBuyer(h, email));
  const post = (t: string, p: string, b: object = {}) => h.http().post(`${API}${p}`).set("Authorization", t).send(b);
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const patch = (t: string, p: string, b: object) => h.http().patch(`${API}${p}`).set("Authorization", t).send(b);
  const code = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;
  const P = "/buyer/processing";
  const binary = (res: any, cb: (e: Error | null, b?: Buffer) => void) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); };

  type Receipt = { id: string; reference: string; status: string; cartons: number; stored: number; massKg: string; cartonList: Array<{ id: string; barcode: string; grade: string; massKg: string; status: string }>; progress: { total: number; stored: number; remaining: number; complete: boolean } };
  type Warehouse = { id: string; bayId: string; decks: Array<{ id: string; code: string }> };

  /** A processed warehouse with one bay and decks of the given capacities (null: no limit). */
  async function processedWarehouse(capacities: Array<number | null>, grades: Array<string | null> = []): Promise<Warehouse> {
    const wh = (await post(manager, "/warehouses", { code: `PW${(n += 1)}${Date.now() % 1000}`, name: `Processed ${n}`, kind: "PROCESSING" }).expect(201)).body as { id: string };
    const bay = (await post(manager, `/warehouses/${wh.id}/bays`, { code: "B1" }).expect(201)).body as { id: string };
    const decks: Warehouse["decks"] = [];
    for (const [i, capacityBales] of capacities.entries()) decks.push((await post(manager, `/warehouses/bays/${bay.id}/rows`, { code: `D${i + 1}`, capacityBales, grade: grades[i] ?? undefined, palletLabel: `P${i + 1}` }).expect(201)).body as { id: string; code: string });
    return { id: wh.id, bayId: bay.id, decks };
  }
  const board = async (warehouseId: string) => (await get(manager, `/warehouses/${warehouseId}/decks`).expect(200)).body as { decks: Array<{ id: string; code: string; count: number; contents: string[]; full: boolean }> };

  /** A dispatch to the factory of `bales` bales (taken from stock), by the operations officer. */
  async function dispatchOf(bales = 3) {
    const p = await makePurchase(h.prisma, mz);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: bales } });
    const from = (seq += 100);
    const ids: string[] = [];
    for (let i = 0; i < bales; i++) {
      const b = await makeBale(h.prisma, mz, p.id, buildTicketBarcode(from + i));
      await h.prisma.bale.update({ where: { id: b.id }, data: { status: "IN_STOCK", buyerGrade: "RAW", receivedAt: new Date(Date.UTC(2026, 9, 1 + i)), currentWarehouseId: stdWarehouse, currentBayId: stdBay, currentRowId: stdDeck } });
      ids.push(b.id);
    }
    const d = (await post(ops, `${P}/dispatches`, { processingCompanyId: company, dispatchDate: "2026-12-02", reason: `Carton test ${(n += 1)}`, baleIds: ids }).expect(201)).body as { id: string; reference: string; totalMassKg: string };
    return d;
  }
  const receive = async (dispatchId: string, warehouseId: string, lines: Array<{ grade: string; cartons: number; massKg: string }>, token = ops) => (await post(token, `${P}/receipts`, { dispatchId, warehouseId, lines }).expect(201)).body as Receipt;
  const scan = (token: string, receiptId: string, barcode: string, extra: object = {}) => post(token, `${P}/receipts/${receiptId}/scan`, { barcode, ...extra });
  const reload = async (id: string) => (await get(ops, `${P}/receipts/${id}`).expect(200)).body as Receipt;
  const dispatchStatus = async (id: string) => (await h.prisma.dispatch.findUniqueOrThrow({ where: { id } })).status;

  beforeAll(async () => {
    h = await boot();
    mz = h.seed.mzId;
    [ops, supervisor, manager, admin, viewer, ktAdmin] = await Promise.all(["operations@moroz-demo.test", "supervisor@moroz-demo.test", "warehouse@moroz-demo.test", "admin@moroz-demo.test", "viewer@moroz-demo.test", "admin@kt-demo.test"].map(as));
    const wh = (await post(manager, "/warehouses", { code: "CSTD", name: "Carton test stock warehouse" }).expect(201)).body as { id: string };
    stdWarehouse = wh.id;
    stdBay = ((await post(manager, `/warehouses/${wh.id}/bays`, { code: "B1" }).expect(201)).body as { id: string }).id;
    stdDeck = ((await post(manager, `/warehouses/bays/${stdBay}/rows`, { code: "D1" }).expect(201)).body as { id: string }).id;
    company = ((await post(admin, `${P}/companies`, { name: `Carton Processors ${Date.now()}` }).expect(201)).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("the operations officer, the warehouse manager and the administrator receive; the supervisor and viewer only read", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([null]);
    const body = { dispatchId: d.id, warehouseId: w.id, lines: [{ grade: "P1", cartons: 2, massKg: "10.0" }] };
    for (const t of [supervisor, viewer]) await post(t, `${P}/receipts`, body).expect(403);
    const byManager = await receive(d.id, w.id, body.lines, manager);
    await scan(manager, byManager.id, byManager.cartonList[0]!.barcode).expect(201); // the manager stores the cartons too
    const r = await receive(d.id, w.id, body.lines, admin);
    for (const t of [supervisor, viewer]) await get(t, `${P}/receipts/${r.id}`).expect(200);
    for (const t of [supervisor, viewer]) {
      await get(t, `${P}/receipts/${r.id}/labels`).expect(403);
      await scan(t, r.id, r.cartonList[0]!.barcode).expect(403);
      await post(t, `${P}/reconciliation/${d.id}/close`, { explanation: "Nothing more to come" }).expect(403);
    }
  });

  it("a receipt gives every carton its own barcode (valid check character), and the kg of each grade add up exactly", async () => {
    const d = await dispatchOf(3);
    const w = await processedWarehouse([null, null]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 3, massKg: "100.0" }, { grade: "P2", cartons: 4, massKg: "12.5" }]);
    expect(r).toMatchObject({ status: "OPEN", cartons: 7, stored: 0, massKg: "112.5" });
    expect(r.cartonList).toHaveLength(7);
    for (const c of r.cartonList) { expect(checkCartonBarcode(c.barcode).valid).toBe(true); expect(c.status).toBe("EXPECTED"); }
    expect(new Set(r.cartonList.map((c) => c.barcode)).size).toBe(7);
    const kg = (g: string) => r.cartonList.filter((c) => c.grade === g).map((c) => Math.round(Number(c.massKg) * 10)).reduce((a, b) => a + b, 0);
    expect(kg("P1")).toBe(1000); // 100.0 kg over 3 cartons: 33.4 + 33.3 + 33.3, no drift
    expect(kg("P2")).toBe(125);
    expect(await dispatchStatus(d.id)).toBe("DISPATCHED"); // nothing is back until a carton is on a deck
  });

  it("the receipt is checked: a processed warehouse, a grade once, at least 0.1 kg a carton, an open dispatch", async () => {
    const d = await dispatchOf(1);
    const w = await processedWarehouse([null]);
    const ok = { dispatchId: d.id, warehouseId: w.id };
    await post(ops, `${P}/receipts`, { ...ok, lines: [{ grade: "P1", cartons: 1, massKg: "5.0" }, { grade: "p1", cartons: 1, massKg: "5.0" }] }).expect(422);
    await post(ops, `${P}/receipts`, { ...ok, lines: [{ grade: "P1", cartons: 0, massKg: "5.0" }] }).expect(422);
    await post(ops, `${P}/receipts`, { ...ok, lines: [{ grade: "P1", cartons: 10, massKg: "0.5" }] }).expect(422);
    await post(ops, `${P}/receipts`, { ...ok, lines: [] }).expect(422);
    expect(code(await post(ops, `${P}/receipts`, { dispatchId: d.id, warehouseId: stdWarehouse, lines: [{ grade: "P1", cartons: 1, massKg: "5.0" }] }).expect(422))).toBe("WRONG_WAREHOUSE_KIND");
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 1, massKg: "5.0" }]);
    await scan(ops, r.id, r.cartonList[0]!.barcode).expect(201);
    await post(ops, `${P}/reconciliation/${d.id}/close`, { explanation: "All of it is back" }).expect(201);
    expect(code(await post(ops, `${P}/receipts`, { ...ok, lines: [{ grade: "P1", cartons: 1, massKg: "5.0" }] }).expect(409))).toBe("DISPATCH_CLOSED");
  });

  it("two receipts never share a barcode, even when created at the same moment", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([null]);
    const lines = [{ grade: "P1", cartons: 25, massKg: "125.0" }];
    const made = await Promise.all([post(ops, `${P}/receipts`, { dispatchId: d.id, warehouseId: w.id, lines }), post(admin, `${P}/receipts`, { dispatchId: d.id, warehouseId: w.id, lines })]);
    expect(made.map((m) => m.status)).toEqual([201, 201]);
    const all = made.flatMap((m) => (m.body as Receipt).cartonList.map((c) => c.barcode));
    expect(all).toHaveLength(50);
    expect(new Set(all).size).toBe(50);
  });

  it("the label sheet is a PDF for the staff who receive; printing it is recorded", async () => {
    const d = await dispatchOf(1);
    const w = await processedWarehouse([null]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 22, massKg: "66.0" }]); // more than one page of 21 labels
    expect((await get(ops, `${P}/receipts/${r.id}`).expect(200)).body.labelsPrintedAt).toBeNull();
    await get(viewer, `${P}/receipts/${r.id}/labels`).expect(403);
    const sheet = await get(ops, `${P}/receipts/${r.id}/labels`).buffer(true).parse(binary as never).expect(200);
    expect((sheet.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(sheet.headers["content-disposition"]).toContain(r.reference);
    expect((await reload(r.id)).cartonList.length).toBe(22);
    expect((await get(ops, `${P}/receipts/${r.id}`).expect(200)).body.labelsPrintedAt).not.toBeNull();
  });

  it("scanning refuses, with the reason, a bad barcode, an unknown carton, another receipt's carton and a second scan", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([null]);
    const a = await receive(d.id, w.id, [{ grade: "P1", cartons: 2, massKg: "10.0" }]);
    const b = await receive(d.id, w.id, [{ grade: "P1", cartons: 1, massKg: "5.0" }]);
    const bc = a.cartonList[0]!.barcode;
    const wrongCheck = bc.slice(0, 9) + (bc.endsWith("A") ? "B" : "A");
    expect(code(await scan(ops, a.id, wrongCheck).expect(422))).toBe("INVALID_BARCODE");
    expect(code(await scan(ops, a.id, "NOT A CARTON").expect(422))).toBe("INVALID_BARCODE");
    const foreign = await scan(ops, a.id, b.cartonList[0]!.barcode).expect(409);
    expect(code(foreign)).toBe("WRONG_RECEIPT");
    expect(foreign.body.error.message).toContain(b.reference);
    const first = await scan(ops, a.id, bc).expect(201);
    expect(first.body).toMatchObject({ complete: false, progress: { total: 2, stored: 1, remaining: 1 }, placement: { grade: "P1" } });
    expect(code(await scan(ops, a.id, bc).expect(409))).toBe("ALREADY_STORED");
  });

  it("deck rules: a deck holds one grade, a full deck overflows to the next, a new grade takes an empty deck", async () => {
    const d = await dispatchOf(3);
    const w = await processedWarehouse([2, 2, 2]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 3, massKg: "30.0" }, { grade: "P2", cartons: 1, massKg: "10.0" }]);
    const p1 = r.cartonList.filter((c) => c.grade === "P1");
    const p2 = r.cartonList.filter((c) => c.grade === "P2");
    const placed = [];
    for (const c of p1) placed.push((await scan(ops, r.id, c.barcode).expect(201)).body.placement);
    expect(placed.map((x) => x.deck.code)).toEqual(["D1", "D1", "D2"]); // D1 filled, the third carton overflowed
    expect(placed[2]).toMatchObject({ overflow: true });
    const other = (await scan(ops, r.id, p2[0]!.barcode).expect(201)).body.placement;
    expect(other.deck.code).toBe("D3"); // not D2: that deck already holds P1
    const b = await board(w.id);
    expect(b.decks.map((x) => [x.code, x.count, x.contents])).toEqual([["D1", 2, ["P1"]], ["D2", 1, ["P1"]], ["D3", 1, ["P2"]]]);
  });

  it("a deck set aside for a grade takes only that grade; with no deck left the scan is refused and the carton stays waiting", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([1], ["P9"]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 1, massKg: "5.0" }]);
    const refused = await scan(ops, r.id, r.cartonList[0]!.barcode);
    expect(refused.status).toBeGreaterThanOrEqual(409);
    expect((await reload(r.id)).cartonList[0]!.status).toBe("EXPECTED");
  });

  it("the last carton on a deck completes the receipt and the dispatch becomes partly returned", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([null]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 2, massKg: "8.0" }]);
    await scan(ops, r.id, r.cartonList[0]!.barcode).expect(201);
    expect((await reload(r.id)).status).toBe("OPEN");
    expect(await dispatchStatus(d.id)).toBe("DISPATCHED"); // one carton is not yet a returned delivery
    const last = await scan(ops, r.id, r.cartonList[1]!.barcode).expect(201);
    expect(last.body).toMatchObject({ complete: true, progress: { complete: true, stored: 2 } });
    const done = await reload(r.id);
    expect(done.status).toBe("CONFIRMED");
    expect(await dispatchStatus(d.id)).toBe("PARTIALLY_RETURNED"); // the delivery is complete: now the dispatch is (partly) returned
    expect(code(await scan(ops, r.id, r.cartonList[1]!.barcode).expect(409))).toBe("RECEIPT_CLOSED");
  });

  it("the same carton scanned twice at once is stored once; a deck with one place left is never overfilled", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([1, 1]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 3, massKg: "9.0" }]);
    const same = await Promise.all([scan(ops, r.id, r.cartonList[0]!.barcode), scan(admin, r.id, r.cartonList[0]!.barcode)]);
    expect(same.map((x) => x.status).sort()).toEqual([201, 409]);
    const two = await Promise.all([scan(ops, r.id, r.cartonList[1]!.barcode), scan(admin, r.id, r.cartonList[2]!.barcode)]);
    expect(two.filter((x) => x.status === 201).length).toBeLessThanOrEqual(1); // only one place is left on the two decks of capacity 1
    const b = await board(w.id);
    for (const deck of b.decks) expect(deck.count).toBeLessThanOrEqual(1);
  });

  it("arrange-all puts the remaining cartons on decks in one go", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([3, 3]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 4, massKg: "20.0" }]);
    await scan(ops, r.id, r.cartonList[0]!.barcode).expect(201);
    const all = (await post(ops, `${P}/receipts/${r.id}/arrange-all`).expect(201)).body;
    expect(all).toMatchObject({ arranged: 3, complete: true });
    expect((await reload(r.id)).status).toBe("CONFIRMED");
    expect((await board(w.id)).decks.map((x) => x.count)).toEqual([3, 1]);
  });

  it("a receipt can be cancelled with a reason until a carton is on a deck", async () => {
    const d = await dispatchOf(1);
    const w = await processedWarehouse([null]);
    const keep = await receive(d.id, w.id, [{ grade: "P1", cartons: 2, massKg: "6.0" }]);
    await scan(ops, keep.id, keep.cartonList[0]!.barcode).expect(201);
    expect(code(await post(ops, `${P}/receipts/${keep.id}/cancel`, { reason: "Wrong count" }).expect(409))).toBe("CARTONS_STORED");
    const gone = await receive(d.id, w.id, [{ grade: "P1", cartons: 2, massKg: "6.0" }]);
    await post(ops, `${P}/receipts/${gone.id}/cancel`, { reason: "x" }).expect(422);
    await post(viewer, `${P}/receipts/${gone.id}/cancel`, { reason: "Wrong count" }).expect(403);
    await post(ops, `${P}/receipts/${gone.id}/cancel`, { reason: "Wrong count" }).expect(201);
    expect((await reload(gone.id)).status).toBe("CANCELLED");
    expect(code(await scan(ops, gone.id, gone.cartonList[0]!.barcode).expect(409))).toBe("RECEIPT_CLOSED");
  });

  it("mass reconciliation: sent against returned, the loss in kg and per cent, and the unstored cartons", async () => {
    const d = await dispatchOf(3);
    const sent = Number((await get(ops, `${P}/dispatches/${d.id}`).expect(200)).body.totalMassKg);
    const w = await processedWarehouse([null]);
    const back = Math.round(sent * 0.9 * 10) / 10;
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 2, massKg: back.toFixed(1) }]);
    await scan(ops, r.id, r.cartonList[0]!.barcode).expect(201);
    const rec = (await get(viewer, `${P}/reconciliation/${d.id}`).expect(200)).body;
    expect(rec).toMatchObject({ sentBales: 3, receipts: 1, cartons: 2, unstoredCartons: 1, closedAt: null });
    expect(Number(rec.sentKg)).toBeCloseTo(sent, 1);
    const stored = Number(r.cartonList[0]!.massKg); // only the carton scanned onto a deck counts as returned; the other is "unstored"
    expect(Number(rec.returnedKg)).toBeCloseTo(stored, 1);
    expect(Number(rec.lossKg)).toBeCloseTo(sent - stored, 1);
    expect(Number(rec.lossPct)).toBeCloseTo(((sent - stored) / sent) * 100, 0);
    const list = (await get(viewer, `${P}/reconciliation`).expect(200)).body.items as Array<{ dispatch: { id: string } }>;
    expect(list.some((x) => x.dispatch.id === d.id)).toBe(true);
  });

  it("closing a dispatch needs everything stored and an explanation, accounts for the bales, and can happen once", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([null]);
    expect(code(await post(ops, `${P}/reconciliation/${d.id}/close`, { explanation: "Nothing came back" }).expect(409))).toBe("NOTHING_RECEIVED");
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 2, massKg: "8.0" }]);
    expect(code(await post(ops, `${P}/reconciliation/${d.id}/close`, { explanation: "All back" }).expect(409))).toBe("RECEIPT_OPEN");
    await post(ops, `${P}/receipts/${r.id}/arrange-all`).expect(201);
    await post(ops, `${P}/reconciliation/${d.id}/close`, { explanation: "no" }).expect(422);
    await post(viewer, `${P}/reconciliation/${d.id}/close`, { explanation: "All back" }).expect(403);
    const closed = (await post(ops, `${P}/reconciliation/${d.id}/close`, { explanation: "All of it is back; the loss is dust" }).expect(201)).body;
    expect(closed).toMatchObject({ closeExplanation: "All of it is back; the loss is dust" });
    expect(closed.closedAt).not.toBeNull();
    expect(await dispatchStatus(d.id)).toBe("CLOSED");
    expect(await h.prisma.dispatchBale.count({ where: { dispatchId: d.id, status: "OUTSTANDING" } })).toBe(0);
    expect(code(await post(admin, `${P}/reconciliation/${d.id}/close`, { explanation: "Closing again" }).expect(409))).toBe("DISPATCH_CLOSED");
  });

  it("processed stock: cartons in stock by grade, by warehouse, and the carton list with its place", async () => {
    const d = await dispatchOf(2);
    const w = await processedWarehouse([null, null]);
    const r = await receive(d.id, w.id, [{ grade: "S1", cartons: 3, massKg: "30.0" }, { grade: "S2", cartons: 1, massKg: "5.0" }]);
    expect(((await get(viewer, `${P}/cartons/stock`, ).query({ warehouseId: w.id }).expect(200)).body as unknown[]).length).toBe(0); // expected cartons are not stock
    await post(ops, `${P}/receipts/${r.id}/arrange-all`).expect(201);
    const stock = (await get(viewer, `${P}/cartons/stock`).query({ warehouseId: w.id }).expect(200)).body as Array<{ grade: string; cartons: number; massKg: string }>;
    expect(stock.find((s) => s.grade === "S1")).toMatchObject({ cartons: 3, massKg: "30.0" });
    expect(stock.find((s) => s.grade === "S2")).toMatchObject({ cartons: 1, massKg: "5.0" });
    const list = (await get(viewer, `${P}/cartons`).query({ warehouseId: w.id, status: "IN_STOCK", pageSize: 100 }).expect(200)).body as { items: Array<{ grade: string; deckCode: string | null; bayCode: string | null }>; total: number };
    expect(list.total).toBe(4);
    expect(list.items.every((c) => c.deckCode && c.bayCode)).toBe(true);
    const one = (await get(viewer, `${P}/cartons`).query({ warehouseId: w.id, grade: "s2" }).expect(200)).body as { total: number };
    expect(one.total).toBe(1); // the grade filter ignores case
  });

  it("a deck holding cartons cannot be switched off or given a clashing grade", async () => {
    const d = await dispatchOf(1);
    const w = await processedWarehouse([null]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 1, massKg: "5.0" }]);
    await scan(ops, r.id, r.cartonList[0]!.barcode).expect(201);
    expect(code(await patch(manager, `/warehouses/rows/${w.decks[0]!.id}`, { active: false }).expect(409))).toBe("DECK_NOT_EMPTY");
    await patch(manager, `/warehouses/rows/${w.decks[0]!.id}`, { grade: "P7" }).expect(409);
  });

  it("the two processing reports list the dispatch and the stock, and export", async () => {
    const d = await dispatchOf(1);
    const w = await processedWarehouse([null]);
    const r = await receive(d.id, w.id, [{ grade: "R1", cartons: 2, massKg: "6.0" }]);
    await post(ops, `${P}/receipts/${r.id}/arrange-all`).expect(201);
    const rec = (await get(viewer, "/buyer/reports/processing-reconciliation").query({ search: d.reference }).expect(200)).body as { rows: Array<{ reference: string; cartons: number }> };
    expect(rec.rows.find((x) => x.reference === d.reference)).toMatchObject({ cartons: 2 });
    const stock = (await get(viewer, "/buyer/reports/processed-stock").query({ grade: "R1" }).expect(200)).body as { rows: Array<{ grade: string; cartons: number }> };
    expect(stock.rows.find((x) => x.grade === "R1")?.cartons).toBe(2);
    await get(viewer, "/buyer/reports/processed-stock/export").query({ format: "csv" }).expect(403); // reading is open to a viewer, downloading is not
    const csv = await get(admin, "/buyer/reports/processed-stock/export").query({ format: "csv", grade: "R1" }).buffer(true).parse(binary as never).expect(200);
    expect((csv.body as Buffer).toString("utf8")).toContain("R1");
  });

  it("another company cannot see, scan or close anything of this company", async () => {
    const d = await dispatchOf(1);
    const w = await processedWarehouse([null]);
    const r = await receive(d.id, w.id, [{ grade: "P1", cartons: 1, massKg: "5.0" }]);
    await get(ktAdmin, `${P}/receipts/${r.id}`).expect(404);
    await scan(ktAdmin, r.id, r.cartonList[0]!.barcode).expect(404);
    await get(ktAdmin, `${P}/reconciliation/${d.id}`).expect(404);
    await post(ktAdmin, `${P}/reconciliation/${d.id}/close`, { explanation: "Not mine to close" }).expect(404);
    expect(((await get(ktAdmin, `${P}/receipts`).expect(200)).body.items as Array<{ id: string }>).some((x) => x.id === r.id)).toBe(false);
    expect(((await get(ktAdmin, `${P}/cartons`).expect(200)).body.items as Array<{ barcode: string }>).some((c) => c.barcode === r.cartonList[0]!.barcode)).toBe(false);
  });
});
