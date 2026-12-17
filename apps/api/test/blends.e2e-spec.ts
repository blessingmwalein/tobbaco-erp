import { buildTicketBarcode } from "@tobacco/shared";
import { API, bearer, boot, describeDb, loginBuyer, type Harness } from "./helpers";
import { makeBale, makePurchase } from "./fixtures";

/**
 * Factory blends: recipe → approval (reserves the OLDEST bales, all or nothing) → swap → picking instructions → scan to collect → dispatch,
 * with the roles, the locking of a reserved bale, two blends competing for the last bales, and tenant isolation. Real Postgres. Written with
 * the feature; run in the end-to-end pass.
 */
describeDb("factory blends", () => {
  let h: Harness;
  let mz: string;
  let company: string;
  let warehouseId: string;
  let bayId: string;
  let deckId: string;
  let ops: string, supervisor: string, manager: string, admin: string, viewer: string, clerk: string, ktAdmin: string;
  let seq = 6_000_000;
  let gradeSeq = 0;

  const as = async (email: string) => bearer(await loginBuyer(h, email));
  const post = (t: string, p: string, b: object = {}) => h.http().post(`${API}${p}`).set("Authorization", t).send(b);
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const patch = (t: string, p: string, b: object) => h.http().patch(`${API}${p}`).set("Authorization", t).send(b);
  const code = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;
  const BASE = "/buyer/processing/blends";
  const binary = (res: any, cb: (e: Error | null, b?: Buffer) => void) => { const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks))); };

  /** `n` bales of a grade in stock on the test deck, received on consecutive days (the first is the oldest). */
  async function stock(grade: string, n: number, dayOffset = 0) {
    const p = await makePurchase(h.prisma, mz);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: n } });
    const from = (seq += 200);
    const out = [];
    for (let i = 0; i < n; i++) {
      const b = await makeBale(h.prisma, mz, p.id, buildTicketBarcode(from + i));
      await h.prisma.bale.update({ where: { id: b.id }, data: { status: "IN_STOCK", buyerGrade: grade, receivedAt: new Date(Date.UTC(2026, 9, 1 + dayOffset + i)), currentWarehouseId: warehouseId, currentBayId: bayId, currentRowId: deckId } });
      out.push({ id: b.id, barcode: b.barcode });
    }
    return out;
  }
  const newGrade = () => `BG${(gradeSeq += 1)}`;
  const draft = async (lines: Array<{ grade: string; bales: number }>, token = ops) => (await post(token, BASE, { name: "Test blend", processingCompanyId: company, lines }).expect(201)).body as { id: string; reference: string; status: string };
  const approved = async (lines: Array<{ grade: string; bales: number }>) => {
    const b = await draft(lines);
    await post(ops, `${BASE}/${b.id}/submit`).expect(201);
    return { ...b, view: (await post(supervisor, `${BASE}/${b.id}/approve`).expect(201)).body };
  };
  const statusOf = async (barcode: string) => (await h.prisma.bale.findFirstOrThrow({ where: { barcode } })).status;
  const reservedBarcodes = (view: { reservations: Array<{ barcode: string }> }) => view.reservations.map((r) => r.barcode).sort();

  beforeAll(async () => {
    h = await boot();
    mz = h.seed.mzId;
    [ops, supervisor, manager, admin, viewer, clerk, ktAdmin] = await Promise.all(["operations@moroz-demo.test", "supervisor@moroz-demo.test", "warehouse@moroz-demo.test", "admin@moroz-demo.test", "viewer@moroz-demo.test", "dispatch@moroz-demo.test", "admin@kt-demo.test"].map(as));
    const wh = (await post(manager, "/warehouses", { code: "BLEND", name: "Blend test warehouse" }).expect(201)).body as { id: string };
    warehouseId = wh.id;
    bayId = ((await post(manager, `/warehouses/${wh.id}/bays`, { code: "B1" }).expect(201)).body as { id: string }).id;
    deckId = ((await post(manager, `/warehouses/bays/${bayId}/rows`, { code: "D1", palletLabel: "P1" }).expect(201)).body as { id: string }).id;
    company = ((await post(admin, "/buyer/processing/companies", { name: `Delta Processors ${Date.now()}` }).expect(201)).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("only preparers prepare, only approvers approve, only collectors collect; everyone with processing access reads", async () => {
    const g = newGrade();
    await stock(g, 2);
    const body = { name: "B", processingCompanyId: company, lines: [{ grade: g, bales: 1 }] };
    await post(viewer, BASE, body).expect(403);
    await post(clerk, BASE, body).expect(403);
    const b = await draft([{ grade: g, bales: 1 }]);
    await get(viewer, `${BASE}/${b.id}`).expect(200);
    await post(ops, `${BASE}/${b.id}/submit`).expect(201);
    await post(ops, `${BASE}/${b.id}/approve`).expect(403); // the operations officer prepares, a supervisor approves
    await post(viewer, `${BASE}/${b.id}/approve`).expect(403);
    await post(supervisor, `${BASE}/${b.id}/approve`).expect(201);
    await post(supervisor, `${BASE}/${b.id}/collect`, { barcode: "111089477 " }).expect(403); // the supervisor does not scan
    await get(supervisor, `${BASE}/${b.id}/picking-sheet`).expect(403);
  });

  it("the recipe: a grade once, at least one bale, an active factory; the stock list excludes what a blend holds", async () => {
    const g = newGrade();
    await stock(g, 3);
    await post(ops, BASE, { name: "B", processingCompanyId: company, lines: [{ grade: g, bales: 1 }, { grade: g.toLowerCase(), bales: 1 }] }).expect(422);
    await post(ops, BASE, { name: "B", processingCompanyId: company, lines: [{ grade: g, bales: 0 }] }).expect(422);
    await post(ops, BASE, { name: "B", processingCompanyId: company, lines: [] }).expect(422);
    expect(((await get(ops, `${BASE}/stock`).expect(200)).body as Array<{ grade: string; available: number }>).find((s) => s.grade === g)?.available).toBe(3);
    await approved([{ grade: g, bales: 2 }]);
    expect(((await get(ops, `${BASE}/stock`).expect(200)).body as Array<{ grade: string; available: number }>).find((s) => s.grade === g)?.available).toBe(1);
  });

  it("approval reserves the OLDEST bales of each grade, in the order they were received", async () => {
    const g = newGrade();
    const bales = await stock(g, 5); // bales[0] is the oldest
    const b = await approved([{ grade: g, bales: 2 }]);
    expect(b.view.status).toBe("APPROVED");
    expect(reservedBarcodes(b.view)).toEqual([bales[0]!.barcode, bales[1]!.barcode].sort());
    expect(b.view.lines[0]).toMatchObject({ bales: 2, reserved: 2, collected: 0 });
    const second = await approved([{ grade: g, bales: 2 }]);
    expect(reservedBarcodes(second.view)).toEqual([bales[2]!.barcode, bales[3]!.barcode].sort()); // the next oldest, never the same bales
  });

  it("is all or nothing: a short grade refuses the approval, names every shortage and reserves nothing", async () => {
    const [a, c] = [newGrade(), newGrade()];
    await stock(a, 5);
    await stock(c, 1);
    const blend = await draft([{ grade: a, bales: 2 }, { grade: c, bales: 4 }]);
    await post(ops, `${BASE}/${blend.id}/submit`).expect(201);
    const refused = await post(supervisor, `${BASE}/${blend.id}/approve`).expect(409);
    expect(code(refused)).toBe("INSUFFICIENT_STOCK");
    expect(refused.body.error.message).toContain(`${c} needs 4, 1 available`);
    const view = (await get(ops, `${BASE}/${blend.id}`).expect(200)).body;
    expect(view.status).toBe("PENDING_APPROVAL");
    expect(view.reservations).toHaveLength(0);
    expect(await h.prisma.blendReservation.count({ where: { blendId: blend.id } })).toBe(0);
  });

  it("the preparer does not approve their own blend while another approver exists; a blend can be sent back and resubmitted", async () => {
    const g = newGrade();
    await stock(g, 2);
    const mine = await draft([{ grade: g, bales: 1 }], manager);
    await post(manager, `${BASE}/${mine.id}/submit`).expect(201);
    expect(code(await post(manager, `${BASE}/${mine.id}/approve`).expect(409))).toBe("SELF_APPROVAL_NOT_ALLOWED");
    await post(supervisor, `${BASE}/${mine.id}/reject`, { note: "no" }).expect(422);
    await post(supervisor, `${BASE}/${mine.id}/reject`, { note: "Ask for two bales, not one" }).expect(201);
    const back = (await get(ops, `${BASE}/${mine.id}`).expect(200)).body;
    expect(back).toMatchObject({ status: "DRAFT", sentBackNote: "Ask for two bales, not one" });
    await patch(manager, `${BASE}/${mine.id}`, { lines: [{ grade: g, bales: 2 }] }).expect(200);
    await post(manager, `${BASE}/${mine.id}/submit`).expect(201);
    expect((await post(admin, `${BASE}/${mine.id}/approve`, { note: "Fine" }).expect(201)).body.status).toBe("APPROVED");
    expect(code(await patch(manager, `${BASE}/${mine.id}`, { name: "late edit" }).expect(409))).toBe("BLEND_WRONG_STATE");
  });

  it("a reserved bale can be swapped for the next oldest of the same grade, until it is collected", async () => {
    const g = newGrade();
    const bales = await stock(g, 4);
    const b = await approved([{ grade: g, bales: 2 }]);
    const swapped = (await post(supervisor, `${BASE}/${b.id}/swap`, { baleId: bales[0]!.id, reason: "Cannot find it" }).expect(201)).body;
    expect(reservedBarcodes(swapped)).toEqual([bales[1]!.barcode, bales[2]!.barcode].sort());
    await post(ops, `${BASE}/${b.id}/swap`, { baleId: bales[1]!.id }).expect(403);
    await post(ops, `${BASE}/${b.id}/collect`, { barcode: bales[1]!.barcode }).expect(201);
    expect(code(await post(supervisor, `${BASE}/${b.id}/swap`, { baleId: bales[1]!.id }).expect(409))).toBe("ALREADY_COLLECTED");
    expect(await h.prisma.blendReservation.count({ where: { baleId: bales[0]!.id, releasedAt: { not: null } } })).toBe(1); // the swapped-out bale is history, not deleted
  });

  it("the picking instructions are a PDF for the staff who collect; printing starts the picking", async () => {
    const g = newGrade();
    await stock(g, 3);
    const b = await approved([{ grade: g, bales: 3 }]);
    await get(viewer, `${BASE}/${b.id}/picking-sheet`).expect(403);
    const sheet = await get(ops, `${BASE}/${b.id}/picking-sheet`).buffer(true).parse(binary as never).expect(200);
    expect((sheet.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(sheet.headers["content-disposition"].toLowerCase()).toContain(b.reference.toLowerCase());
    const view = (await get(ops, `${BASE}/${b.id}`).expect(200)).body;
    expect(view.status).toBe("PICKING");
    expect(view.pickingPrintedAt).not.toBeNull();
    const draftBlend = await draft([{ grade: g, bales: 1 }]);
    expect(code(await get(ops, `${BASE}/${draftBlend.id}/picking-sheet`).expect(409))).toBe("BLEND_WRONG_STATE");
  });

  it("collection refuses, with the reason, a bad barcode, an unknown bale, an unreserved bale, another blend's bale and a second scan; the last scan completes it", async () => {
    const [g1, g2] = [newGrade(), newGrade()];
    const mine = await stock(g1, 2);
    const other = await stock(g2, 1);
    const spare = await stock(g1, 1, 20); // newer than the two the blend reserves (the oldest go first)
    const b = await approved([{ grade: g1, bales: 2 }]);
    const otherBlend = await approved([{ grade: g2, bales: 1 }]);
    const wrongCheck = mine[0]!.barcode.slice(0, 9) + (mine[0]!.barcode.endsWith("A") ? "B" : "A");
    expect(code(await post(ops, `${BASE}/${b.id}/collect`, { barcode: wrongCheck }).expect(422))).toBe("INVALID_BARCODE");
    expect(code(await post(ops, `${BASE}/${b.id}/collect`, { barcode: buildTicketBarcode(9_999_999) }).expect(422))).toBe("UNKNOWN_BALE");
    expect(code(await post(ops, `${BASE}/${b.id}/collect`, { barcode: spare[0]!.barcode }).expect(409))).toBe("NOT_RESERVED");
    const foreign = await post(ops, `${BASE}/${b.id}/collect`, { barcode: other[0]!.barcode }).expect(409);
    expect(code(foreign)).toBe("RESERVED_FOR_ANOTHER_BLEND");
    expect(foreign.body.error.message).toContain(otherBlend.reference);

    expect((await post(ops, `${BASE}/${b.id}/collect`, { barcode: mine[0]!.barcode }).expect(201)).body).toMatchObject({ progress: { collected: 1, total: 2, complete: false }, status: "PICKING" });
    expect(code(await post(ops, `${BASE}/${b.id}/collect`, { barcode: mine[0]!.barcode }).expect(409))).toBe("ALREADY_COLLECTED");
    expect(code(await post(ops, `${BASE}/${b.id}/dispatch`).expect(409))).toBe("BLEND_WRONG_STATE"); // not collected yet
    expect((await post(ops, `${BASE}/${b.id}/collect`, { barcode: mine[1]!.barcode }).expect(201)).body).toMatchObject({ progress: { complete: true }, status: "COLLECTED" });
    await post(ops, `${BASE}/${b.id}/uncollect`, { baleId: mine[1]!.id }).expect(201);
    expect((await get(ops, `${BASE}/${b.id}`).expect(200)).body.status).toBe("PICKING");
  });

  it("a reserved bale cannot be moved or dispatched directly while its blend holds it", async () => {
    const g = newGrade();
    const bales = await stock(g, 1);
    await approved([{ grade: g, bales: 1 }]);
    const move = await post(manager, "/movements", { barcode: bales[0]!.barcode, warehouseId, bayId, rowId: deckId, reason: "Manual test move" });
    expect(code(move)).toBe("BALE_RESERVED");
    const direct = await post(ops, "/buyer/processing/dispatches", { processingCompanyId: company, dispatchDate: "2026-12-02", reason: "Direct", baleIds: [bales[0]!.id] });
    expect(code(direct)).toBe("BALE_RESERVED");
    expect(await statusOf(bales[0]!.barcode)).toBe("IN_STOCK");
  });

  it("dispatch sends exactly the collected bales to the factory with a dispatch note, releases the reservations, and cannot happen twice", async () => {
    const g = newGrade();
    const bales = await stock(g, 3);
    const b = await approved([{ grade: g, bales: 2 }]);
    for (const x of bales.slice(0, 2)) await post(ops, `${BASE}/${b.id}/collect`, { barcode: x.barcode }).expect(201);
    await post(viewer, `${BASE}/${b.id}/dispatch`).expect(403);
    const sent = (await post(ops, `${BASE}/${b.id}/dispatch`, { notes: "Truck ABC 1234" }).expect(201)).body as { blend: { status: string; dispatch: { id: string; reference: string } }; dispatch: { id: string; reference: string } };
    expect(sent.blend.status).toBe("DISPATCHED");
    for (const x of bales.slice(0, 2)) expect(await statusOf(x.barcode)).toBe("DISPATCHED");
    expect(await statusOf(bales[2]!.barcode)).toBe("IN_STOCK"); // the third was never in the blend
    const dispatch = (await get(ops, `/buyer/processing/dispatches/${sent.dispatch.id}`).expect(200)).body;
    expect(dispatch).toMatchObject({ totalBales: 2, reason: expect.stringContaining(b.reference) });
    expect(await h.prisma.blendReservation.count({ where: { blendId: b.id, releasedAt: null } })).toBe(0);
    const note = await get(viewer, `/buyer/processing/dispatches/${sent.dispatch.id}/note`).buffer(true).parse(binary as never).expect(200);
    expect((note.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect(code(await post(ops, `${BASE}/${b.id}/dispatch`).expect(409))).toBe("BLEND_CLOSED");
    expect(code(await post(ops, `${BASE}/${b.id}/cancel`, { reason: "too late" }).expect(409))).toBe("BLEND_CLOSED");
  });

  it("cancelling releases the reserved bales for other blends", async () => {
    const g = newGrade();
    await stock(g, 2);
    const first = await approved([{ grade: g, bales: 2 }]);
    const waiting = await draft([{ grade: g, bales: 2 }]);
    await post(ops, `${BASE}/${waiting.id}/submit`).expect(201);
    expect(code(await post(supervisor, `${BASE}/${waiting.id}/approve`).expect(409))).toBe("INSUFFICIENT_STOCK");
    await post(ops, `${BASE}/${first.id}/cancel`, { reason: "Order withdrawn" }).expect(201);
    expect((await post(supervisor, `${BASE}/${waiting.id}/approve`).expect(201)).body.status).toBe("APPROVED");
  });

  it("two blends approved at the same moment for the last bales: exactly one gets them", async () => {
    const g = newGrade();
    await stock(g, 3);
    const [a, b] = [await draft([{ grade: g, bales: 3 }]), await draft([{ grade: g, bales: 3 }])];
    for (const x of [a, b]) await post(ops, `${BASE}/${x.id}/submit`).expect(201);
    const results = await Promise.all([post(supervisor, `${BASE}/${a.id}/approve`), post(admin, `${BASE}/${b.id}/approve`)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await h.prisma.blendReservation.count({ where: { releasedAt: null, bale: { buyerGrade: g } } })).toBe(3); // never a bale held twice
  });

  it("another company cannot see or act on a blend", async () => {
    const g = newGrade();
    await stock(g, 1);
    const b = await draft([{ grade: g, bales: 1 }]);
    await get(ktAdmin, `${BASE}/${b.id}`).expect(404);
    await post(ktAdmin, `${BASE}/${b.id}/submit`).expect(404);
    expect(((await get(ktAdmin, BASE).expect(200)).body.items as Array<{ id: string }>).some((x) => x.id === b.id)).toBe(false);
  });
});
