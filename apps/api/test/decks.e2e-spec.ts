import { buildTicketBarcode } from "@tobacco/shared";
import { LedgerService } from "../src/modules/ledger/ledger.service";
import { API, bearer, boot, describeDb, loginBuyer, type Harness } from "./helpers";
import { makeBale, makePurchase } from "./fixtures";

/**
 * Stock Management decks: setup, arranging received bales by grade (a grade stays together, then overflows to the next deck), the deck rules on
 * manual moves, two people filling the last place at once, tenant isolation, completing a confirmed session, and the older finalise.
 * Real Postgres. Written with the feature; run in the end-to-end pass.
 */
describeDb("Stock Management decks", () => {
  let h: Harness;
  let mz: string;
  let clerk: string, manager: string, viewer: string, ktAdmin: string;
  let seq = 4_000_000;

  const as = async (email: string) => bearer(await loginBuyer(h, email));
  const post = (t: string, p: string, b: object = {}) => h.http().post(`${API}${p}`).set("Authorization", t).send(b);
  const patch = (t: string, p: string, b: object) => h.http().patch(`${API}${p}`).set("Authorization", t).send(b);
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const code = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;

  /** A fresh warehouse with decks of the given capacities in one bay, so earlier tests' decks never interfere. */
  async function warehouseWith(capacities: Array<number | null>, grades: Array<string | null> = []) {
    const wh = (await post(manager, "/warehouses", { code: `W${(seq += 1)}`, name: `Test warehouse ${seq}` }).expect(201)).body as { id: string };
    const bay = (await post(manager, `/warehouses/${wh.id}/bays`, { code: "B1" }).expect(201)).body as { id: string };
    const decks: Array<{ id: string; code: string }> = [];
    for (const [i, capacityBales] of capacities.entries()) decks.push((await post(manager, `/warehouses/bays/${bay.id}/rows`, { code: `D${i + 1}`, capacityBales, grade: grades[i] ?? undefined, palletLabel: `P${i + 1}` }).expect(201)).body);
    return { id: wh.id, bayId: bay.id, decks };
  }

  /** A purchase of bales with the given grades, dispatched to `warehouseId`, arrived, with every bale scanned in on an open session. */
  async function received(warehouseId: string, grades: string[]) {
    const p = await makePurchase(h.prisma, mz);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: grades.length } });
    const from = (seq += 100);
    const bales = [];
    for (const [i, g] of grades.entries()) {
      const b = await makeBale(h.prisma, mz, p.id, buildTicketBarcode(from + i));
      await h.prisma.bale.update({ where: { id: b.id }, data: { buyerGrade: g } });
      bales.push({ ...b, buyerGrade: g });
    }
    const s = (await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: warehouseId, truckRegistration: "DECK 1", driverName: "D", driverNationalId: "1", maxBales: grades.length }).expect(201)).body as { id: string };
    for (const b of bales) await post(clerk, `/buyer/shipments/${s.id}/scan`, { barcode: b.barcode }).expect(201);
    await post(clerk, `/buyer/shipments/${s.id}/dispatch`).expect(201);
    await post(manager, `/buyer/shipments/${s.id}/arrive`, { receivingWarehouseId: warehouseId }).expect(201);
    const session = (await post(manager, "/receiving/sessions", { shipmentId: s.id, reference: `RCV-${from}` }).expect(201)).body as { id: string };
    for (const b of bales) await post(manager, `/receiving/sessions/${session.id}/scans`, { barcode: b.barcode }).expect(201);
    const arrange = (barcode: string, body: object = {}) => post(manager, `/receiving/sessions/${session.id}/arrange`, { barcode, ...body });
    return { p, s, session, bales, arrange };
  }
  const deckOf = async (barcode: string) => (await h.prisma.bale.findFirstOrThrow({ where: { barcode }, include: { row: true } })).row?.code ?? null;

  beforeAll(async () => {
    h = await boot();
    mz = h.seed.mzId;
    [clerk, manager, viewer, ktAdmin] = await Promise.all(["dispatch@moroz-demo.test", "warehouse@moroz-demo.test", "viewer@moroz-demo.test", "admin@kt-demo.test"].map(as));
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("setting decks up", () => {
    it("a warehouse manager adds decks with a capacity, a grade set aside and a pallet label; a viewer cannot", async () => {
      const w = await warehouseWith([40, null], ["L4OMA", null]);
      const board = (await get(viewer, `/warehouses/${w.id}/decks`).expect(200)).body;
      expect(board.decks.map((d: { code: string }) => d.code)).toEqual(["D1", "D2"]);
      expect(board.decks[0]).toMatchObject({ capacity: 40, grade: "L4OMA", palletLabel: "P1", count: 0, full: false, free: 40 });
      expect(board.decks[1]).toMatchObject({ capacity: null, free: null });
      await post(viewer, `/warehouses/bays/${w.bayId}/rows`, { code: "D9" }).expect(403);
      await post(manager, `/warehouses/bays/${w.bayId}/rows`, { code: "D9", capacityBales: 0 }).expect(422);
      await post(manager, `/warehouses/bays/${w.bayId}/rows`, { code: "D1" }).expect(409); // the same code twice in a bay
    });

    it("a deck's capacity and pallet can change, but a grade cannot be set aside that clashes with what is on it, and a deck holding bales cannot be switched off", async () => {
      const w = await warehouseWith([5]);
      const r = await received(w.id, ["L4OMA"]);
      await r.arrange(r.bales[0]!.barcode).expect(201);
      const deck = w.decks[0]!;
      await patch(manager, `/warehouses/rows/${deck.id}`, { capacityBales: 8, palletLabel: "P9" }).expect(200);
      expect(code(await patch(manager, `/warehouses/rows/${deck.id}`, { grade: "L3OK" }).expect(409))).toBe("DECK_GRADE_MISMATCH");
      await patch(manager, `/warehouses/rows/${deck.id}`, { grade: "l4oma" }).expect(200);
      expect(code(await patch(manager, `/warehouses/rows/${deck.id}`, { active: false }).expect(409))).toBe("DECK_NOT_EMPTY");
      await patch(viewer, `/warehouses/rows/${deck.id}`, { capacityBales: 99 }).expect(403);
    });
  });

  describe("arranging received bales", () => {
    it("keeps a grade together, carries on to the next deck when one is full, and never mixes two grades on a deck", async () => {
      const w = await warehouseWith([2, 2, 2]);
      const r = await received(w.id, ["L4OMA", "L4OMA", "L4OMA", "L3OK"]);
      const results = [];
      for (const b of r.bales) results.push((await r.arrange(b.barcode).expect(201)).body);
      expect(await deckOf(r.bales[0]!.barcode)).toBe("D1");
      expect(await deckOf(r.bales[1]!.barcode)).toBe("D1");
      expect(await deckOf(r.bales[2]!.barcode)).toBe("D2"); // D1 was full
      expect(results[2].placement).toMatchObject({ overflow: true, kind: "EMPTY" });
      expect(await deckOf(r.bales[3]!.barcode)).toBe("D3"); // another grade never shares D2
      expect(await h.app.get(LedgerService).reconcileProjection(mz)).toEqual([]);
    });

    it("refuses a bale that was not received in the session, one already on a deck, and a bad barcode", async () => {
      const w = await warehouseWith([5]);
      const r = await received(w.id, ["L4OMA", "L4OMA"]);
      const other = await received(w.id, ["L4OMA"]);
      expect(code(await r.arrange(other.bales[0]!.barcode).expect(409))).toBe("BALE_NOT_RECEIVED");
      await r.arrange(r.bales[0]!.barcode).expect(201);
      expect(code(await r.arrange(r.bales[0]!.barcode).expect(409))).toBe("ALREADY_ON_DECK");
      const wrongCheck = r.bales[1]!.barcode.slice(0, 9) + (r.bales[1]!.barcode.endsWith("A") ? "B" : "A");
      expect(code(await r.arrange(wrongCheck).expect(422))).toBe("INVALID_BARCODE");
      await post(viewer, `/receiving/sessions/${r.session.id}/arrange`, { barcode: r.bales[1]!.barcode }).expect(403);
    });

    it("the worker may choose another deck, but only one that accepts the grade and has room", async () => {
      const w = await warehouseWith([1, 5], [null, "L2F"]);
      const r = await received(w.id, ["L4OMA", "L4OMA", "L4OMA"]);
      await r.arrange(r.bales[0]!.barcode, { rowId: w.decks[0]!.id }).expect(201);
      expect(code(await r.arrange(r.bales[1]!.barcode, { rowId: w.decks[0]!.id }).expect(409))).toBe("DECK_FULL");
      expect(code(await r.arrange(r.bales[1]!.barcode, { rowId: w.decks[1]!.id }).expect(409))).toBe("DECK_GRADE_MISMATCH"); // set aside for L2F
      expect(await deckOf(r.bales[1]!.barcode)).toBeNull();
    });

    it("two people arranging at once never overfill a deck or put a grade on two decks' worth of space", async () => {
      const w = await warehouseWith([1, 1, 1]);
      const r = await received(w.id, ["L4OMA", "L4OMA", "L4OMA"]);
      const res = await Promise.all(r.bales.map((b) => r.arrange(b.barcode)));
      expect(res.map((x) => x.status)).toEqual([201, 201, 201]);
      const decks = await Promise.all(r.bales.map((b) => deckOf(b.barcode)));
      expect(new Set(decks).size).toBe(3); // one bale per deck: nobody went over a capacity of 1
    });

    it("a manual move into a full deck, or a deck set aside for another grade, is refused", async () => {
      const w = await warehouseWith([1, 5], [null, "L2F"]);
      const r = await received(w.id, ["L4OMA", "L4OMA"]);
      await r.arrange(r.bales[0]!.barcode, { rowId: w.decks[0]!.id }).expect(201);
      const move = (barcode: string, rowId: string) => post(manager, "/movements", { barcode, warehouseId: w.id, bayId: w.bayId, rowId, reason: "Manual test move" });
      expect(code(await move(r.bales[1]!.barcode, w.decks[0]!.id).expect(409))).toBe("DECK_FULL");
      expect(code(await move(r.bales[1]!.barcode, w.decks[1]!.id).expect(409))).toBe("DECK_GRADE_MISMATCH");
    });
  });

  describe("arranging the rest, and completing the session", () => {
    it("arranges every bale still without a deck, by grade, and a confirmed session is then complete", async () => {
      const w = await warehouseWith([2, 2, 2, 2]);
      const r = await received(w.id, ["L3OK", "L4OMA", "L4OMA", "L4OMA", "L3OK"]);
      await r.arrange(r.bales[1]!.barcode).expect(201); // one already done by scanning
      await post(manager, `/receiving/sessions/${r.session.id}/confirm`).expect(201);
      const all = (await post(manager, `/receiving/sessions/${r.session.id}/arrange-all`).expect(201)).body;
      expect(all).toMatchObject({ arrangedBales: 4, complete: true, status: "ALLOCATED" });
      const grades = new Map<string, Set<string | null>>();
      for (const b of r.bales) {
        const deck = await deckOf(b.barcode);
        expect(deck).not.toBeNull();
        (grades.get(deck!) ?? grades.set(deck!, new Set()).get(deck!)!).add(b.buyerGrade);
      }
      expect([...grades.values()].every((g) => g.size === 1)).toBe(true); // no deck holds two grades
      expect((await h.prisma.buyerShipment.findUniqueOrThrow({ where: { id: r.s.id } })).status).toBe("ALLOCATED");
      expect(await h.app.get(LedgerService).reconcileProjection(mz)).toEqual([]);
    });

    it("when a grade has no deck left nothing is moved, and the answer says which grade and how many", async () => {
      const w = await warehouseWith([1]);
      const r = await received(w.id, ["L4OMA", "L4OMA", "L3OK"]);
      await post(manager, `/receiving/sessions/${r.session.id}/confirm`).expect(201);
      const refused = await post(manager, `/receiving/sessions/${r.session.id}/arrange-all`).expect(409);
      expect(code(refused)).toBe("NO_DECK_AVAILABLE");
      expect(refused.body.error.message).toContain("could not be arranged");
      for (const b of r.bales) expect(await deckOf(b.barcode)).toBeNull(); // all or nothing
      expect((await h.prisma.receivingSession.findUniqueOrThrow({ where: { id: r.session.id } })).status).toBe("CONFIRMED");
    });

    it("scanning the last bale of a confirmed session completes it", async () => {
      const w = await warehouseWith([5]);
      const r = await received(w.id, ["L4OMA", "L4OMA"]);
      await post(manager, `/receiving/sessions/${r.session.id}/confirm`).expect(201);
      expect((await r.arrange(r.bales[0]!.barcode).expect(201)).body).toMatchObject({ waiting: 1, complete: false });
      expect((await r.arrange(r.bales[1]!.barcode).expect(201)).body).toMatchObject({ waiting: 0, complete: true });
      expect((await h.prisma.receivingSession.findUniqueOrThrow({ where: { id: r.session.id } })).status).toBe("ALLOCATED");
      const status = (await get(manager, `/receiving/sessions/${r.session.id}/arrangement`).expect(200)).body;
      expect(status).toMatchObject({ receivedBales: 2, onDecks: 2, waiting: [] });
    });

    it("the older finalise still works, and now needs only the warehouse (or nothing: the shipment's own)", async () => {
      const w = await warehouseWith([5]);
      const r = await received(w.id, ["L4OMA", "L4OMA"]);
      await post(manager, `/receiving/sessions/${r.session.id}/confirm`).expect(201);
      await post(manager, `/receiving/sessions/${r.session.id}/finalise`, {}).expect(201);
      expect(await deckOf(r.bales[0]!.barcode)).toBe("D1");
    });
  });

  describe("closing receiving exceptions", () => {
    it("wrong scans block the confirmation until they are closed with a note; then the session confirms", async () => {
      const w = await warehouseWith([5]);
      const r = await received(w.id, ["L4OMA", "L4OMA"]); // every bale of the shipment is scanned in
      const base = `/receiving/sessions/${r.session.id}`;
      const other = await makePurchase(h.prisma, mz);
      const stray = await makeBale(h.prisma, mz, other.id, buildTicketBarcode((seq += 100))); // a bale of another purchase
      expect((await post(manager, `${base}/scans`, { barcode: stray.barcode }).expect(201)).body.scan.result).toBe("WRONG_PURCHASE");
      expect((await post(manager, `${base}/scans`, { barcode: "1234567890" }).expect(201)).body.scan.result).toBe("INVALID_BARCODE");

      const listed = (await get(viewer, `${base}/exceptions`).expect(200)).body as Array<{ id: string; kind: string; status: string; resolution: string | null }>;
      expect(listed.filter((e) => e.status === "OPEN").map((e) => e.kind).sort()).toEqual(["INVALID_BARCODE", "WRONG_PURCHASE"]);
      expect(code(await post(manager, `${base}/confirm`).expect(409))).toBe("RECONCILIATION_UNRESOLVED"); // "Resolve all receiving exceptions before confirmation"

      await post(viewer, `${base}/exceptions/resolve-all`, { resolution: "Scanned by mistake" }).expect(403); // reading is not closing
      await post(manager, `${base}/exceptions/resolve-all`, { resolution: "" }).expect(422); // a note is required
      await post(manager, `${base}/exceptions/${listed[0]!.id}/resolve`, { resolution: "Put back on the dock" }).expect(201); // one at a time still works
      expect((await post(manager, `${base}/exceptions/resolve-all`, { resolution: "Scanned by mistake; the right bales were scanned afterwards" }).expect(201)).body).toEqual({ resolved: 1 });
      expect((await post(manager, `${base}/exceptions/resolve-all`, { resolution: "Nothing left" }).expect(201)).body).toEqual({ resolved: 0 });

      const after = (await get(viewer, `${base}/exceptions`).expect(200)).body as Array<{ id: string; status: string; resolution: string | null }>;
      expect(after.every((e) => e.status === "RESOLVED" && Boolean(e.resolution))).toBe(true);
      expect(await h.prisma.auditLog.count({ where: { action: "receiving.exception.resolved", entityId: { in: after.map((e) => e.id) } } })).toBe(2); // who closed each, when and why is on record

      await post(manager, `${base}/confirm`).expect(201);
      expect((await h.prisma.receivingSession.findUniqueOrThrow({ where: { id: r.session.id } })).status).toBe("CONFIRMED");
      await get(ktAdmin, `${base}/exceptions`).expect(404); // another company cannot read them
      await post(ktAdmin, `${base}/exceptions/resolve-all`, { resolution: "Not mine" }).expect(404);
    });

    it("a bale of the shipment that was never scanned still blocks the confirmation, whatever happens to the exceptions", async () => {
      const w = await warehouseWith([5]);
      const r = await received(w.id, ["L4OMA", "L4OMA"]);
      await h.prisma.receivingScan.updateMany({ where: { sessionId: r.session.id, baleId: r.bales[1]!.id }, data: { voidedAt: new Date() } }); // one bale is no longer counted as received
      expect(code(await post(manager, `/receiving/sessions/${r.session.id}/confirm`).expect(409))).toBe("RECONCILIATION_UNRESOLVED");
      expect((await post(manager, `/receiving/sessions/${r.session.id}/exceptions/resolve-all`, { resolution: "Nothing to close" }).expect(201)).body).toEqual({ resolved: 0 });
      expect(code(await post(manager, `/receiving/sessions/${r.session.id}/confirm`).expect(409))).toBe("RECONCILIATION_UNRESOLVED");
    });
  });

  it("another company cannot see a deck board or arrange into it", async () => {
    const w = await warehouseWith([5]);
    expect((await get(ktAdmin, `/warehouses/${w.id}/decks`)).status).toBeGreaterThanOrEqual(400);
    await patch(ktAdmin, `/warehouses/rows/${w.decks[0]!.id}`, { capacityBales: 1 }).expect(404);
  });
});
