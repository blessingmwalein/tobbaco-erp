import { DeckArranger } from "./deck-arranger.service";

type Row = { id: string; code: string; capacityBales: number | null; grade: string | null; palletLabel: string | null; bay: { id: string; code: string } };
const row = (code: string, over: Partial<Row> = {}, bay = { id: "bay1", code: "B1" }): Row => ({ id: `row-${bay.code}-${code}`, code, capacityBales: 2, grade: null, palletLabel: null, bay, ...over });

/** A fake transaction over a few decks and what is already on them: { rowId: { grade: count } }. */
function setup(rows: Row[], onDecks: Record<string, Record<string, number>> = {}, opts: { kind?: "STANDARD" | "PROCESSING"; cartons?: Record<string, Record<string, number>> } = {}) {
  const locks: unknown[][] = [];
  const findMany = jest.fn(async (args: { where: { active?: boolean; bay: { id?: string } } }) => rows.filter((r) => (!args.where.bay.id || r.bay.id === args.where.bay.id)));
  const tx = {
    warehouse: { findUnique: async () => ({ id: "w1", name: "Main", kind: opts.kind ?? "STANDARD", active: true }) },
    warehouseRow: { findMany },
    $queryRaw: async (...args: unknown[]) => { locks.push(args); return []; },
    bale: {
      groupBy: async () => Object.entries(onDecks).flatMap(([rowId, grades]) => Object.entries(grades).map(([buyerGrade, n]) => ({ currentRowId: rowId, buyerGrade, _count: { _all: n } }))),
    },
    carton: {
      groupBy: async () => Object.entries(opts.cartons ?? {}).flatMap(([rowId, grades]) => Object.entries(grades).map(([grade, n]) => ({ currentRowId: rowId, grade, _count: { _all: n } }))),
    },
  };
  const placed: Array<{ baleId: string; rowId: string | null; label: string; deckVerified?: boolean }> = [];
  const ledger = { place: async (_ctx: unknown, baleId: string, to: { rowId: string | null; label: string }, input: { deckVerified?: boolean }) => { placed.push({ baleId, rowId: to.rowId, label: to.label, deckVerified: input.deckVerified }); } };
  const arranger = new DeckArranger(ledger as never);
  const ctx = { tx } as never;
  const ref = { type: "RECEIVING_SESSION" as const, id: "s1", label: "RCV-1" };
  return { arranger, ctx, tx: tx as never, placed, locks, findMany, ref };
}
const bale = (barcode: string, buyerGrade: string | null) => ({ id: `id-${barcode}`, barcode, buyerGrade });

describe("DeckArranger.arrange", () => {
  it("keeps a grade together and carries on to the next deck when one is full", async () => {
    const d1 = row("D1"), d2 = row("D2"), d3 = row("D3");
    const t = setup([d1, d2, d3]);
    const placements = await t.arranger.arrange(t.ctx, [bale("A1", "L4OMA"), bale("A2", "L4OMA"), bale("A3", "L4OMA"), bale("B1", "L3OK")], { warehouseId: "w1", ref: t.ref, reason: "r" });
    // grades go in alphabetical order (L3OK, then L4OMA): L3OK takes D1; L4OMA fills D2 and carries on to D3
    expect(t.placed.map((p) => `${p.baleId}→${p.rowId}`)).toEqual([`id-B1→${d1.id}`, `id-A1→${d2.id}`, `id-A2→${d2.id}`, `id-A3→${d3.id}`]);
    expect(placements.map((p) => p.overflow)).toEqual([false, false, false, true]);
    expect(placements[3]).toMatchObject({ kind: "EMPTY", count: 1, capacity: 2, grade: "L4OMA" });
    expect(t.placed.every((p) => p.deckVerified)).toBe(true); // the arranger locked and checked: the ledger need not again
  });

  it("arranges by grade whatever order the bales come in, so each grade takes decks one after the other", async () => {
    const d1 = row("D1"), d2 = row("D2");
    const t = setup([d1, d2]);
    await t.arranger.arrange(t.ctx, [bale("B1", "L3OK"), bale("A1", "L4OMA"), bale("B2", "L3OK"), bale("A2", "L4OMA")], { warehouseId: "w1", ref: t.ref, reason: "r" });
    const decksOf = (prefix: string) => new Set(t.placed.filter((p) => p.baleId.startsWith(`id-${prefix}`)).map((p) => p.rowId));
    expect(decksOf("B")).toEqual(new Set([d1.id])); // L3OK first
    expect(decksOf("A")).toEqual(new Set([d2.id]));
  });

  it("counts what is already on the decks", async () => {
    const d1 = row("D1"), d2 = row("D2");
    const t = setup([d1, d2], { [d1.id]: { L4OMA: 1 } });
    await t.arranger.arrange(t.ctx, [bale("A1", "L4OMA"), bale("A2", "L4OMA")], { warehouseId: "w1", ref: t.ref, reason: "r" });
    expect(t.placed.map((p) => p.rowId)).toEqual([d1.id, d2.id]); // one place left on D1, then D2
  });

  it("never puts a grade on a deck holding another, or set aside for another", async () => {
    const d1 = row("D1"), d2 = row("D2", { grade: "L4OMA" }), d3 = row("D3");
    const t = setup([d1, d2, d3], { [d1.id]: { L3OK: 1 } });
    await t.arranger.arrange(t.ctx, [bale("X1", "L2F")], { warehouseId: "w1", ref: t.ref, reason: "r" });
    expect(t.placed[0]!.rowId).toBe(d3.id);
  });

  it("says which grade has no deck and how many bales, when the decks run out", async () => {
    const t = setup([row("D1")]);
    await expect(t.arranger.arrange(t.ctx, [bale("A1", "L4OMA"), bale("A2", "L4OMA"), bale("A3", "L4OMA")], { warehouseId: "w1", ref: t.ref, reason: "r" })).rejects.toMatchObject({
      code: "NO_DECK_AVAILABLE",
      message: expect.stringContaining("1 bale of L4OMA could not be arranged"),
    });
  });

  it("locks every candidate deck before it reads the counts", async () => {
    const t = setup([row("D1"), row("D2")]);
    await t.arranger.arrange(t.ctx, [bale("A1", "L4OMA")], { warehouseId: "w1", ref: t.ref, reason: "r" });
    expect(t.locks).toHaveLength(1);
  });

  it("a starting deck skips the decks before it in fill order", async () => {
    const d1 = row("D1"), d2 = row("D2"), d3 = row("D3");
    const t = setup([d1, d2, d3]);
    await t.arranger.arrange(t.ctx, [bale("A1", "L4OMA")], { warehouseId: "w1", startingRowId: d2.id, ref: t.ref, reason: "r" });
    expect(t.placed[0]!.rowId).toBe(d2.id);
  });

  it("refuses a starting deck that is not in the warehouse", async () => {
    const t = setup([row("D1")]);
    await expect(t.arranger.arrange(t.ctx, [bale("A1", "L4OMA")], { warehouseId: "w1", startingRowId: "nope", ref: t.ref, reason: "r" })).rejects.toMatchObject({ code: "INVALID_LOCATION" });
  });

  it("a bale with no grade is arranged like any other grade, together", async () => {
    const d1 = row("D1");
    const t = setup([d1]);
    const out = await t.arranger.arrange(t.ctx, [bale("N1", null), bale("N2", null)], { warehouseId: "w1", ref: t.ref, reason: "r" });
    expect(out.map((p) => p.deck.id)).toEqual([d1.id, d1.id]);
  });

  it("orders decks across bays by bay, then deck, counting numbers as numbers", async () => {
    const b1 = { id: "bay1", code: "B1" }, b2 = { id: "bay2", code: "B2" };
    const d10 = row("D10", { capacityBales: 1 }, b1), d2 = row("D2", { capacityBales: 1 }, b1), e1 = row("D1", { capacityBales: 1 }, b2);
    const t = setup([e1, d10, d2]);
    await t.arranger.arrange(t.ctx, [bale("A1", "G"), bale("A2", "G"), bale("A3", "G")], { warehouseId: "w1", ref: t.ref, reason: "r" });
    expect(t.placed.map((p) => p.rowId)).toEqual([d2.id, d10.id, e1.id]);
  });
});

describe("DeckArranger.arrangeOnto", () => {
  it("puts the bale on the deck the worker chose when it accepts the grade", async () => {
    const d1 = row("D1"), d2 = row("D2");
    const t = setup([d1, d2]);
    const p = await t.arranger.arrangeOnto(t.ctx, bale("A1", "L4OMA"), d2.id, { warehouseId: "w1", ref: t.ref, reason: "r" });
    expect(p).toMatchObject({ kind: "CHOSEN", overflow: false, count: 1 });
    expect(t.placed[0]!.rowId).toBe(d2.id);
  });

  it("refuses a full deck, a deck of another grade, and a deck that is not there", async () => {
    const d1 = row("D1"), d2 = row("D2"), d3 = row("D3", { grade: "L2F" });
    const t = setup([d1, d2, d3], { [d1.id]: { L4OMA: 2 }, [d2.id]: { L3OK: 1 } });
    const scope = { warehouseId: "w1", ref: t.ref, reason: "r" };
    await expect(t.arranger.arrangeOnto(t.ctx, bale("A1", "L4OMA"), d1.id, scope)).rejects.toMatchObject({ code: "DECK_FULL" });
    await expect(t.arranger.arrangeOnto(t.ctx, bale("A1", "L4OMA"), d2.id, scope)).rejects.toMatchObject({ code: "DECK_GRADE_MISMATCH" });
    await expect(t.arranger.arrangeOnto(t.ctx, bale("A1", "L4OMA"), d3.id, scope)).rejects.toMatchObject({ code: "DECK_GRADE_MISMATCH" });
    await expect(t.arranger.arrangeOnto(t.ctx, bale("A1", "L4OMA"), "nope", scope)).rejects.toMatchObject({ code: "INVALID_LOCATION" });
    expect(t.placed).toHaveLength(0);
  });
});

describe("DeckArranger for processed warehouses", () => {
  it("arranges in a processed warehouse and refuses a standard one for cartons (and the other way round)", async () => {
    const d1 = row("D1");
    const processed = setup([d1], {}, { kind: "PROCESSING" });
    await processed.arranger.arrange(processed.ctx, [bale("C1", "PL1")], { warehouseId: "w1", kind: "PROCESSING", ref: processed.ref, reason: "r" });
    expect(processed.placed).toHaveLength(1);
    await expect(processed.arranger.arrange(processed.ctx, [bale("C1", "PL1")], { warehouseId: "w1", ref: processed.ref, reason: "r" })).rejects.toMatchObject({ code: "WRONG_WAREHOUSE_KIND" });
    const standard = setup([d1]);
    await expect(standard.arranger.arrange(standard.ctx, [bale("C1", "PL1")], { warehouseId: "w1", kind: "PROCESSING", ref: standard.ref, reason: "r" })).rejects.toMatchObject({ code: "WRONG_WAREHOUSE_KIND" });
  });

  it("counts the cartons already on a deck towards its capacity", async () => {
    const d1 = row("D1"), d2 = row("D2");
    const t = setup([d1, d2], {}, { kind: "PROCESSING", cartons: { [d1.id]: { PL1: 2 } } }); // D1 holds two PL1 cartons: full (capacity 2)
    await t.arranger.arrange(t.ctx, [bale("C1", "PL1")], { warehouseId: "w1", kind: "PROCESSING", ref: t.ref, reason: "r" });
    expect(t.placed[0]!.rowId).toBe(d2.id);
  });

  it("a deck holding cartons of one grade never takes another grade", async () => {
    const d1 = row("D1", { capacityBales: 10 }), d2 = row("D2", { capacityBales: 10 });
    const t = setup([d1, d2], {}, { kind: "PROCESSING", cartons: { [d1.id]: { PL1: 1 } } });
    await t.arranger.arrange(t.ctx, [bale("C2", "PL2")], { warehouseId: "w1", kind: "PROCESSING", ref: t.ref, reason: "r" });
    expect(t.placed[0]!.rowId).toBe(d2.id);
  });

  it("places through the callback when one is given (cartons are stored, not moved)", async () => {
    const d1 = row("D1");
    const t = setup([d1], {}, { kind: "PROCESSING" });
    const stored: string[] = [];
    await t.arranger.arrange(t.ctx, [bale("C1", "PL1"), bale("C2", "PL1")], { warehouseId: "w1", kind: "PROCESSING", ref: t.ref, reason: "r", place: async (item, loc) => { stored.push(`${item.barcode}→${loc.rowId}`); } });
    expect(stored).toEqual([`C1→${d1.id}`, `C2→${d1.id}`]);
    expect(t.placed).toHaveLength(0); // the ledger's bale placement was not used
  });
});
