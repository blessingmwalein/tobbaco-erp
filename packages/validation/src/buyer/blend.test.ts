import { describe, expect, it } from "vitest";
import {
  approveBlendSchema,
  baleMatchesLine,
  cancelBlendSchema,
  collectionTotals,
  eligibleQuerySchema,
  checkBlendApproval,
  checkBlendTransition,
  checkCanDispatch,
  checkCollectScan,
  checkSwap,
  collectBaleSchema,
  collectionProgress,
  createBlendSchema,
  oldestFirst,
  pickingSummary,
  planReservations,
  rejectBlendSchema,
  shortageMessage,
  sortForPicking,
  statusAfterCollection,
  swapBaleSchema,
  updateBlendSchema,
  type CollectFacts,
  type SwapFacts,
  type StockCandidate,
} from "./blend";

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const day = (n: number) => new Date(`2026-10-${String(n).padStart(2, "0")}T08:00:00Z`);
const bale = (barcode: string, grade: string, receivedAt: Date | null, key = barcode, component: string | null = null): StockCandidate => ({ id: `id-${key}`, barcode, grade, component, receivedAt });

describe("the recipe", () => {
  it("needs a name, a company and at least one grade with at least one bale", () => {
    expect(createBlendSchema.safeParse({ name: "Blend 1", processingCompanyId: id, lines: [{ grade: "L4OMA", bales: 40 }] }).success).toBe(true);
    expect(createBlendSchema.safeParse({ name: "", processingCompanyId: id, lines: [{ grade: "L4OMA", bales: 40 }] }).success).toBe(false);
    expect(createBlendSchema.safeParse({ name: "B", processingCompanyId: "nope", lines: [{ grade: "L4OMA", bales: 40 }] }).success).toBe(false);
    expect(createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [] }).success).toBe(false);
    expect(createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "L4OMA", bales: 0 }] }).success).toBe(false);
    expect(createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "L4OMA", bales: 2.5 }] }).success).toBe(false);
    expect(createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "  ", bales: 3 }] }).success).toBe(false);
  });

  it("each grade appears once, whatever its case", () => {
    const r = createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "L4OMA", bales: 1 }, { grade: " l4oma ", bales: 2 }] });
    expect(r.success).toBe(false);
    expect(!r.success && r.error.issues[0]?.message).toContain("Each grade can appear once");
  });

  it("trims names and grades, and an edit may change any field", () => {
    expect(createBlendSchema.parse({ name: " Blend ", processingCompanyId: id, notes: "  ", lines: [{ grade: " L4OMA ", bales: 3 }] })).toMatchObject({ name: "Blend", notes: undefined, lines: [{ grade: "L4OMA", bales: 3 }] });
    expect(updateBlendSchema.safeParse({}).success).toBe(true);
    expect(updateBlendSchema.safeParse({ lines: [] }).success).toBe(false);
  });

  it("the other bodies need what they say", () => {
    expect(approveBlendSchema.safeParse({}).success).toBe(true);
    expect(rejectBlendSchema.safeParse({ note: "no" }).success).toBe(false);
    expect(rejectBlendSchema.safeParse({ note: "Add more L3OK" }).success).toBe(true);
    expect(cancelBlendSchema.safeParse({ reason: "" }).success).toBe(false);
    expect(collectBaleSchema.parse({ barcode: "111089477 " }).barcode).toBe("111089477 "); // a blank check character is never trimmed
    expect(swapBaleSchema.safeParse({ baleId: id }).success).toBe(true);
    expect(swapBaleSchema.safeParse({ baleId: "nope" }).success).toBe(false);
  });
});

describe("checkBlendTransition", () => {
  const ok = (a: Parameters<typeof checkBlendTransition>[0], s: Parameters<typeof checkBlendTransition>[1]) => checkBlendTransition(a, s).ok;

  it("follows draft → waiting for approval → approved → picking → collected → sent", () => {
    expect(ok("edit", "DRAFT")).toBe(true);
    expect(ok("submit", "DRAFT")).toBe(true);
    expect(ok("approve", "PENDING_APPROVAL")).toBe(true);
    expect(ok("reject", "PENDING_APPROVAL")).toBe(true);
    expect(ok("print", "APPROVED")).toBe(true);
    expect(ok("print", "PICKING")).toBe(true);
    expect(ok("collect", "APPROVED")).toBe(true);
    expect(ok("collect", "PICKING")).toBe(true);
    expect(ok("dispatch", "COLLECTED")).toBe(true);
  });

  it("cannot skip a step", () => {
    expect(ok("approve", "DRAFT")).toBe(false);
    expect(ok("edit", "PENDING_APPROVAL")).toBe(false);
    expect(ok("print", "PENDING_APPROVAL")).toBe(false);
    expect(ok("collect", "PENDING_APPROVAL")).toBe(false);
    expect(ok("collect", "COLLECTED")).toBe(false);
    expect(ok("dispatch", "PICKING")).toBe(false);
    expect(ok("swap", "COLLECTED")).toBe(false);
  });

  it("can be cancelled until it is sent, never after", () => {
    for (const s of ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PICKING", "COLLECTED"] as const) expect(ok("cancel", s), s).toBe(true);
    for (const s of ["DISPATCHED", "CANCELLED"] as const) {
      const v = checkBlendTransition("cancel", s);
      expect(v.ok).toBe(false);
      expect(!v.ok && v.code).toBe("BLEND_CLOSED");
    }
  });

  it("a collection can be undone until the blend is sent", () => {
    expect(ok("uncollect", "PICKING")).toBe(true);
    expect(ok("uncollect", "COLLECTED")).toBe(true);
    expect(ok("uncollect", "DISPATCHED")).toBe(false);
  });
});

describe("checkBlendApproval", () => {
  it("someone else's blend can be approved", () => {
    expect(checkBlendApproval({ approverId: id, createdById: other, eligibleApproverIds: [id, other] })).toEqual({ ok: true, selfApproved: false });
  });

  it("you cannot approve your own blend while another approver exists", () => {
    const v = checkBlendApproval({ approverId: id, createdById: id, eligibleApproverIds: [id, other] });
    expect(!v.ok && v.code).toBe("SELF_APPROVAL_NOT_ALLOWED");
  });

  it("the only possible approver may approve their own blend, recorded as self-approved", () => {
    expect(checkBlendApproval({ approverId: id, createdById: id, eligibleApproverIds: [id] })).toEqual({ ok: true, selfApproved: true });
    expect(checkBlendApproval({ approverId: id, createdById: id, eligibleApproverIds: [] })).toEqual({ ok: true, selfApproved: true });
  });
});

describe("oldestFirst", () => {
  it("puts the earliest received first and breaks ties by barcode", () => {
    const out = oldestFirst([bale("C", "G", day(5)), bale("B", "G", day(1)), bale("A", "G", day(1)), bale("D", "G", day(3))]);
    expect(out.map((b) => b.barcode)).toEqual(["A", "B", "D", "C"]);
  });

  it("treats an unknown receipt date as the newest", () => {
    expect(oldestFirst([bale("A", "G", null), bale("B", "G", day(9))]).map((b) => b.barcode)).toEqual(["B", "A"]);
  });

  it("does not change its input", () => {
    const input = [bale("B", "G", day(2)), bale("A", "G", day(1))];
    oldestFirst(input);
    expect(input.map((b) => b.barcode)).toEqual(["B", "A"]);
  });
});

describe("planReservations", () => {
  const stock = [
    bale("L4-3", "L4OMA", day(3)), bale("L4-1", "L4OMA", day(1)), bale("L4-2", "L4OMA", day(2)),
    bale("L3-1", "L3OK", day(1)), bale("L3-2", "L3OK", day(2)),
  ];

  it("reserves the oldest bales of each grade", () => {
    const plan = planReservations([{ id: "a", grade: "L4OMA", bales: 2 }, { id: "b", grade: "l3ok", bales: 1 }], stock);
    expect(plan).toEqual({ ok: true, picks: [{ lineId: "a", grade: "L4OMA", component: null, baleIds: ["id-L4-1", "id-L4-2"] }, { lineId: "b", grade: "l3ok", component: null, baleIds: ["id-L3-1"] }] });
  });

  it("is all or nothing, and names every short grade at once", () => {
    const plan = planReservations([{ id: "a", grade: "L4OMA", bales: 5 }, { id: "b", grade: "L3OK", bales: 1 }, { id: "c", grade: "L2F", bales: 2 }], stock);
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.shortages).toEqual([{ grade: "L4OMA", needed: 5, available: 3 }, { grade: "L2F", needed: 2, available: 0 }]);
    expect(plan.message).toBe("Not enough stock to approve this blend: L4OMA needs 5, 3 available; L2F needs 2, none available");
  });

  it("needs exactly what is there: the last bale is enough, one more is a shortage", () => {
    expect(planReservations([{ id: "a", grade: "L3OK", bales: 2 }], stock).ok).toBe(true);
    expect(planReservations([{ id: "a", grade: "L3OK", bales: 3 }], stock).ok).toBe(false);
  });

  it("never plans the same bale twice and is the same every time", () => {
    const lines = [{ id: "a", grade: "L4OMA", bales: 2 }, { id: "b", grade: "L3OK", bales: 2 }];
    const first = planReservations(lines, stock);
    const again = planReservations(lines, [...stock].reverse());
    expect(first).toEqual(again);
    if (first.ok) {
      const all = first.picks.flatMap((p) => p.baleIds);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it("with no lines nothing is planned and nothing is short", () => {
    expect(planReservations([], stock)).toEqual({ ok: true, picks: [] });
  });

  it("shortageMessage words one and many", () => {
    expect(shortageMessage([{ grade: "G", needed: 4, available: 1 }])).toContain("G needs 4, 1 available");
  });
});

describe("tobacco components in a blend", () => {
  const stock = [
    bale("A1", "L4OMA", day(1), "A1", "LAMINA"), bale("A2", "L4OMA", day(2), "A2", "LAMINA"), bale("A3", "L4OMA", day(3), "A3", "FINES"),
    bale("A4", "L4OMA", day(4), "A4", null), bale("B1", "L3OK", day(1), "B1", "LAMINA"),
  ];

  it("a recipe line may name a component; the same grade can appear once per component", () => {
    const ok = createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "L4OMA", component: "lamina", bales: 2 }, { grade: "L4OMA", component: "FINES", bales: 1 }, { grade: "L4OMA", bales: 1 }] });
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.lines.map((l) => l.component)).toEqual(["LAMINA", "FINES", undefined]);
    const dup = createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "L4OMA", component: "LAMINA", bales: 1 }, { grade: " l4oma ", component: " lamina", bales: 2 }] });
    expect(dup.success).toBe(false);
    expect(createBlendSchema.safeParse({ name: "B", processingCompanyId: id, lines: [{ grade: "L4OMA", component: null, bales: 1 }, { grade: "L4OMA", component: "", bales: 1 }] }).success).toBe(false); // both mean "any"
  });

  it("a line with a component draws only on that grade AND component, oldest first", () => {
    const plan = planReservations([{ id: "a", grade: "L4OMA", component: "LAMINA", bales: 2 }], stock);
    expect(plan).toEqual({ ok: true, picks: [{ lineId: "a", grade: "L4OMA", component: "LAMINA", baleIds: ["id-A1", "id-A2"] }] });
  });

  it("bales not classified yet are not eligible for a line that asks for a component", () => {
    const plan = planReservations([{ id: "a", grade: "L4OMA", component: "FINES", bales: 2, componentLabel: "Fines" }], stock);
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.shortages).toEqual([{ grade: "L4OMA", component: "FINES", componentLabel: "Fines", needed: 2, available: 1 }]);
    expect(plan.message).toBe("Not enough stock to approve this blend: L4OMA · Fines needs 2, 1 available");
  });

  it("a line with no component takes any bale of the grade, classified or not", () => {
    const plan = planReservations([{ id: "a", grade: "L4OMA", bales: 4 }], stock);
    expect(plan.ok && plan.picks[0]?.baleIds).toEqual(["id-A1", "id-A2", "id-A3", "id-A4"]);
  });

  it("an any-component line never uses up the bales a component line needs, and no bale serves two lines", () => {
    // listed first, but the LAMINA line is filled first: the any-line then takes the next oldest
    const plan = planReservations([{ id: "any", grade: "L4OMA", bales: 2 }, { id: "lam", grade: "L4OMA", component: "LAMINA", bales: 2 }], stock);
    expect(plan).toEqual({
      ok: true,
      picks: [
        { lineId: "any", grade: "L4OMA", component: null, baleIds: ["id-A3", "id-A4"] },
        { lineId: "lam", grade: "L4OMA", component: "LAMINA", baleIds: ["id-A1", "id-A2"] },
      ],
    });
    const short = planReservations([{ id: "any", grade: "L4OMA", bales: 3 }, { id: "lam", grade: "L4OMA", component: "LAMINA", bales: 2 }], stock);
    expect(short.ok).toBe(false); // 4 bales, 5 asked for
    if (!short.ok) expect(short.shortages).toEqual([{ grade: "L4OMA", needed: 3, available: 2 }]);
  });

  it("is the same whatever order the stock arrives in", () => {
    const lines = [{ id: "any", grade: "L4OMA", bales: 1 }, { id: "lam", grade: "L4OMA", component: "LAMINA", bales: 1 }];
    expect(planReservations(lines, stock)).toEqual(planReservations(lines, [...stock].reverse()));
  });

  it("baleMatchesLine ignores case and spaces", () => {
    expect(baleMatchesLine({ grade: "l4oma", component: " lamina " }, { grade: "L4OMA", component: "LAMINA" })).toBe(true);
    expect(baleMatchesLine({ grade: "L4OMA", component: null }, { grade: "L4OMA", component: "LAMINA" })).toBe(false);
    expect(baleMatchesLine({ grade: "L4OMA", component: null }, { grade: "L4OMA" })).toBe(true);
    expect(baleMatchesLine({ grade: "L3OK", component: "LAMINA" }, { grade: "L4OMA", component: "LAMINA" })).toBe(false);
  });

  it("a swap keeps the line's component", () => {
    const facts = (component: string | null, replacement: string | null): SwapFacts => ({
      blendStatus: "APPROVED",
      reservation: { collected: false, released: false, grade: "L4OMA", component, componentLabel: "Lamina" },
      replacement: { grade: "L4OMA", component: replacement, inStock: true, onDeck: true, reservedBy: null },
    });
    expect(checkSwap(facts("LAMINA", "lamina"))).toEqual({ ok: true });
    const v = checkSwap(facts("LAMINA", "FINES"));
    expect(!v.ok && v.code).toBe("COMPONENT_MISMATCH");
    expect(!v.ok && v.message).toContain("Lamina");
    expect(checkSwap(facts("LAMINA", null)).ok).toBe(false);
    expect(checkSwap(facts(null, "FINES"))).toEqual({ ok: true }); // the line takes any component
  });
});

describe("eligible bales query", () => {
  it("needs a grade; the component is optional and upper-cased", () => {
    expect(eligibleQuerySchema.parse({ grade: " L4OMA ", component: "lamina" })).toEqual({ grade: "L4OMA", component: "LAMINA" });
    expect(eligibleQuerySchema.parse({ grade: "L4OMA" })).toEqual({ grade: "L4OMA", component: undefined });
    expect(eligibleQuerySchema.safeParse({ component: "LAMINA" }).success).toBe(false);
  });
});

describe("checkSwap", () => {
  const base: SwapFacts = { blendStatus: "APPROVED", reservation: { collected: false, released: false, grade: "L4OMA" }, replacement: { grade: "l4oma", inStock: true, onDeck: true, reservedBy: null } };
  type Over = { blendStatus?: SwapFacts["blendStatus"]; reservation?: Partial<SwapFacts["reservation"]>; replacement?: Partial<SwapFacts["replacement"]> };
  const code = (over: Over) => {
    const v = checkSwap({ blendStatus: over.blendStatus ?? base.blendStatus, reservation: { ...base.reservation, ...over.reservation }, replacement: { ...base.replacement, ...over.replacement } });
    return v.ok ? "ok" : v.code;
  };

  it("accepts a same-grade bale in stock on a deck that nobody holds", () => {
    expect(code({})).toBe("ok");
    expect(code({ blendStatus: "PICKING" })).toBe("ok");
  });

  it("refuses in a fixed order", () => {
    expect(code({ blendStatus: "COLLECTED" })).toBe("BLEND_WRONG_STATE");
    expect(code({ reservation: { released: true } })).toBe("RESERVATION_RELEASED");
    expect(code({ reservation: { collected: true } })).toBe("ALREADY_COLLECTED");
    expect(code({ replacement: { grade: "L3OK" } })).toBe("GRADE_MISMATCH");
    expect(code({ replacement: { inStock: false } })).toBe("BALE_NOT_IN_STOCK");
    expect(code({ replacement: { onDeck: false } })).toBe("BALE_NOT_ON_DECK");
    expect(code({ replacement: { reservedBy: "BLD-MZ-2026-0002" } })).toBe("BALE_RESERVED");
  });
});

describe("checkCollectScan", () => {
  const base: CollectFacts = { blendStatus: "PICKING", barcodeValid: true, baleKnown: true, reservation: { forThisBlend: true, otherBlend: null, collected: false }, baleInStock: true };
  const code = (over: Partial<CollectFacts>) => {
    const v = checkCollectScan({ ...base, ...over });
    return v.ok ? "ok" : v.code;
  };

  it("accepts a reserved, uncollected bale of this blend", () => {
    expect(code({})).toBe("ok");
    expect(code({ blendStatus: "APPROVED" })).toBe("ok");
  });

  it("refuses in the documented order", () => {
    expect(code({ blendStatus: "COLLECTED" })).toBe("BLEND_WRONG_STATE");
    expect(code({ barcodeValid: false, baleKnown: false })).toBe("INVALID_BARCODE");
    expect(code({ baleKnown: false, reservation: null })).toBe("UNKNOWN_BALE");
    expect(code({ reservation: null })).toBe("NOT_RESERVED");
    expect(code({ reservation: { forThisBlend: false, otherBlend: "BLD-2", collected: false } })).toBe("RESERVED_FOR_ANOTHER_BLEND");
    expect(code({ reservation: { forThisBlend: true, otherBlend: null, collected: true } })).toBe("ALREADY_COLLECTED");
    expect(code({ baleInStock: false })).toBe("BALE_NOT_IN_STOCK");
  });

  it("names the other blend", () => {
    const v = checkCollectScan({ ...base, reservation: { forThisBlend: false, otherBlend: "BLD-MZ-2026-0007", collected: false } });
    expect(!v.ok && v.message).toContain("BLD-MZ-2026-0007");
  });
});

describe("collection progress and dispatch", () => {
  it("counts what is collected", () => {
    expect(collectionProgress([{ collected: true }, { collected: false }, { collected: true }])).toEqual({ total: 3, collected: 2, remaining: 1, complete: false });
    expect(collectionProgress([{ collected: true }]).complete).toBe(true);
  });

  it("nothing reserved is never complete", () => {
    expect(collectionProgress([]).complete).toBe(false);
  });

  it("the blend is being picked until the last bale, then collected", () => {
    expect(statusAfterCollection({ complete: false })).toBe("PICKING");
    expect(statusAfterCollection({ complete: true })).toBe("COLLECTED");
  });

  it("goes to the factory only when collected, with every bale collected", () => {
    const done = collectionProgress([{ collected: true }, { collected: true }]);
    expect(checkCanDispatch({ status: "COLLECTED", progress: done }).ok).toBe(true);
    expect(checkCanDispatch({ status: "PICKING", progress: done })).toMatchObject({ ok: false, code: "BLEND_WRONG_STATE" });
    expect(checkCanDispatch({ status: "COLLECTED", progress: collectionProgress([{ collected: true }, { collected: false }]) })).toMatchObject({ ok: false, code: "NOT_ALL_COLLECTED" });
    expect(checkCanDispatch({ status: "COLLECTED", progress: collectionProgress([]) })).toMatchObject({ ok: false, code: "NOTHING_RESERVED" });
  });
});

describe("the picking instructions", () => {
  const row = (barcode: string, deckCode: string | null, bayCode: string | null = "B1", grade = "L4OMA", massKg = "100.0") => ({ barcode, deckCode, bayCode, palletLabel: null, grade, growerNo: null, lotNo: null, massKg });

  it("sorts by location for walking: bay, then deck (D2 before D10), then barcode; no deck last", () => {
    const sorted = sortForPicking([row("Z", null), row("B", "D10"), row("C", "D2"), row("A", "D2"), row("D", "D1", "B2")]);
    expect(sorted.map((b) => b.barcode)).toEqual(["A", "C", "B", "D", "Z"]);
  });

  it("is the same whatever order it is given", () => {
    const rows = [row("B", "D2"), row("A", "D2"), row("C", "D1")];
    expect(sortForPicking(rows)).toEqual(sortForPicking([...rows].reverse()));
  });

  it("totals bales, kilograms (no drift), decks to visit and each grade", () => {
    const s = pickingSummary([row("A", "D1", "B1", "L4OMA", "0.1"), row("B", "D1", "B1", "L4OMA", "0.2"), row("C", "D2", "B1", "l3ok", "99.9"), row("D", null, null, "L3OK", "1.0")]);
    expect(s.bales).toBe(4);
    expect(s.massKg).toBe("101.2");
    expect(s.decks).toBe(2);
    expect(s.byGrade).toEqual([{ grade: "l3ok", bales: 2, massKg: "100.9" }, { grade: "L4OMA", bales: 2, massKg: "0.3" }]);
  });

  it("totals each component too, the unclassified last", () => {
    const withComponent = (barcode: string, component: string | null, massKg: string) => ({ ...row(barcode, "D1", "B1", "L4OMA", massKg), component });
    const s = pickingSummary([withComponent("A", "Lamina", "10.0"), withComponent("B", null, "5.5"), withComponent("C", "lamina", "0.1"), withComponent("D", "Fines", "2.0")]);
    expect(s.byComponent).toEqual([{ component: "Fines", bales: 1, massKg: "2.0" }, { component: "Lamina", bales: 2, massKg: "10.1" }, { component: null, bales: 1, massKg: "5.5" }]);
  });

  it("reserved, collected and outstanding add up, in bales and kilograms", () => {
    const t = collectionTotals([{ massKg: "0.1", collected: true }, { massKg: "0.2", collected: true }, { massKg: "99.9" }, { massKg: "1.0", collected: false }]);
    expect(t).toEqual({ reserved: { bales: 4, massKg: "101.2" }, collected: { bales: 2, massKg: "0.3" }, outstanding: { bales: 2, massKg: "100.9" } });
    expect(collectionTotals([])).toEqual({ reserved: { bales: 0, massKg: "0.0" }, collected: { bales: 0, massKg: "0.0" }, outstanding: { bales: 0, massKg: "0.0" } });
  });

  it("an empty sheet is all zero", () => {
    expect(pickingSummary([])).toEqual({ bales: 0, massKg: "0.0", decks: 0, byGrade: [], byComponent: [] });
  });
});
