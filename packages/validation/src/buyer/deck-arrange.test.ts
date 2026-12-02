import { describe, expect, it } from "vitest";
import { arrangeAllSchema, arrangeScanSchema, chooseDeck, compareDecks, deckAccepts, deckSchema, deckUpdateSchema, describePlacement, gradeKey, sameGrade, type DeckState } from "./deck-arrange";

const deck = (code: string, over: Partial<DeckState> = {}): DeckState => ({ id: code, code, bayCode: "B1", palletLabel: null, grade: null, capacity: 10, count: 0, contents: [], ...over });
const holding = (code: string, grade: string, count: number, over: Partial<DeckState> = {}) => deck(code, { contents: [grade], count, ...over });

describe("grades", () => {
  it("compare without regard to case or spaces", () => {
    expect(gradeKey(" l4oma ")).toBe("L4OMA");
    expect(sameGrade("L4OMA", "l4oma")).toBe(true);
    expect(sameGrade("L4OMA", "L4OMB")).toBe(false);
    expect(sameGrade(null, "")).toBe(true);
  });
});

describe("compareDecks", () => {
  it("orders by bay, then deck, counting numbers as numbers", () => {
    const sorted = [deck("D10"), deck("D2"), deck("D1", { bayCode: "B2" }), deck("D1")].sort(compareDecks).map((d) => `${d.bayCode}/${d.code}`);
    expect(sorted).toEqual(["B1/D1", "B1/D2", "B1/D10", "B2/D1"]);
  });
});

describe("deckAccepts", () => {
  it("takes the grade it holds while it has room, and any grade when it is empty", () => {
    expect(deckAccepts(holding("D1", "L4OMA", 9), "l4oma").ok).toBe(true);
    expect(deckAccepts(deck("D1"), "L4OMA").ok).toBe(true);
  });

  it("refuses when full, with the count", () => {
    const v = deckAccepts(holding("D1", "L4OMA", 10), "L4OMA");
    expect(!v.ok && v.code).toBe("DECK_FULL");
    expect(!v.ok && v.message).toContain("10 of 10");
  });

  it("has no limit when it has no capacity", () => {
    expect(deckAccepts(holding("D1", "L4OMA", 5000, { capacity: null }), "L4OMA").ok).toBe(true);
  });

  it("refuses another grade: one it holds, or one it is set aside for", () => {
    expect(deckAccepts(holding("D1", "L4OMA", 3), "L3OK")).toMatchObject({ ok: false, code: "DECK_GRADE_MISMATCH" });
    expect(deckAccepts(deck("D1", { grade: "L3OK" }), "L4OMA")).toMatchObject({ ok: false, code: "DECK_GRADE_MISMATCH" });
    expect(deckAccepts(deck("D1", { grade: "l3ok" }), "L3OK").ok).toBe(true);
  });

  it("refuses a deck that already holds a mix, even of the same grade", () => {
    expect(deckAccepts(deck("D1", { contents: ["L4OMA", "L3OK"], count: 4 }), "L4OMA")).toMatchObject({ ok: false, code: "DECK_MIXED" });
  });
});

describe("chooseDeck", () => {
  it("keeps a grade together: the deck that already holds it comes before an earlier empty deck", () => {
    const c = chooseDeck("L4OMA", [deck("D1"), holding("D2", "L4OMA", 4)]);
    expect(c).toMatchObject({ kind: "SAME_GRADE", overflow: false });
    expect(c.deck?.code).toBe("D2");
  });

  it("carries on to the next deck when the grade's deck is full, and says so", () => {
    const c = chooseDeck("L4OMA", [holding("D1", "L4OMA", 10), deck("D2")]);
    expect(c).toMatchObject({ kind: "EMPTY", overflow: true });
    expect(c.deck?.code).toBe("D2");
  });

  it("fills the grade's earliest deck with room", () => {
    const c = chooseDeck("L4OMA", [holding("D1", "L4OMA", 10), holding("D3", "L4OMA", 2), holding("D2", "L4OMA", 7)]);
    expect(c.deck?.code).toBe("D2");
    expect(c).toMatchObject({ kind: "SAME_GRADE", overflow: true });
  });

  it("starts a grade on a deck set aside for it before any other empty deck", () => {
    const c = chooseDeck("L3OK", [deck("D1"), deck("D2", { grade: "L3OK" })]);
    expect(c).toMatchObject({ kind: "ASSIGNED", overflow: false });
    expect(c.deck?.code).toBe("D2");
  });

  it("never uses a deck set aside for another grade, or one holding another grade", () => {
    const c = chooseDeck("L3OK", [deck("D1", { grade: "L4OMA" }), holding("D2", "L4OMA", 1), deck("D3")]);
    expect(c.deck?.code).toBe("D3");
  });

  it("gives no deck when every deck is full, taken or set aside — and says why", () => {
    const none = chooseDeck("L3OK", [holding("D1", "L4OMA", 1), deck("D2", { grade: "L4OMA" })]);
    expect(none.deck).toBeNull();
    expect("reason" in none && none.reason).toContain("No deck is free for grade L3OK");
    const full = chooseDeck("L4OMA", [holding("D1", "L4OMA", 10)]);
    expect("reason" in full && full.reason).toContain("Every deck for grade L4OMA is full");
  });

  it("orders decks across bays", () => {
    const c = chooseDeck("L4OMA", [deck("D1", { bayCode: "B2" }), deck("D9", { bayCode: "B1" })]);
    expect(c.deck?.bayCode).toBe("B1");
  });

  it("an empty list of decks gives no deck", () => {
    expect(chooseDeck("L4OMA", []).deck).toBeNull();
  });

  it("arranging bales one by one fills decks in order and overflows exactly at capacity", () => {
    const decks = [deck("D1", { capacity: 3 }), deck("D2", { capacity: 3 }), deck("D3", { capacity: 3 })];
    const placed: string[] = [];
    for (let i = 0; i < 7; i++) {
      const c = chooseDeck("L4OMA", decks);
      if (!c.deck) throw new Error("no deck");
      placed.push(c.deck.code);
      c.deck.count += 1;
      if (!c.deck.contents.length) c.deck.contents = ["L4OMA"];
    }
    expect(placed).toEqual(["D1", "D1", "D1", "D2", "D2", "D2", "D3"]);
  });

  it("two grades arranged alternately never share a deck", () => {
    const decks = [deck("D1", { capacity: 4 }), deck("D2", { capacity: 4 }), deck("D3", { capacity: 4 })];
    const byGrade: Record<string, Set<string>> = { A: new Set(), B: new Set() };
    for (let i = 0; i < 6; i++) {
      const grade = i % 2 ? "B" : "A";
      const c = chooseDeck(grade, decks);
      if (!c.deck) throw new Error("no deck");
      byGrade[grade]!.add(c.deck.code);
      c.deck.count += 1;
      if (!c.deck.contents.length) c.deck.contents = [grade];
    }
    expect([...byGrade.A!].some((d) => byGrade.B!.has(d))).toBe(false);
  });
});

describe("describePlacement", () => {
  it("names the deck, its bay and pallet, and the overflow", () => {
    expect(describePlacement({ code: "D2", bayCode: "B1", palletLabel: "P3" }, false)).toBe("Deck D2 (bay B1), pallet P3");
    expect(describePlacement({ code: "D2", bayCode: "", palletLabel: null }, true)).toContain("carries on here");
  });
});

describe("request bodies", () => {
  it("a deck needs a code; capacity is a positive whole number or none; grade and pallet are optional", () => {
    expect(deckSchema.safeParse({ code: "D1" }).success).toBe(true);
    expect(deckSchema.parse({ code: " D1 ", capacityBales: 40, grade: " l4oma ", palletLabel: "P1" })).toMatchObject({ code: "D1", capacityBales: 40, grade: "l4oma", palletLabel: "P1" });
    expect(deckSchema.safeParse({ code: "" }).success).toBe(false);
    expect(deckSchema.safeParse({ code: "D1", capacityBales: 0 }).success).toBe(false);
    expect(deckSchema.safeParse({ code: "D1", capacityBales: 2.5 }).success).toBe(false);
    expect(deckSchema.parse({ code: "D1", grade: "" }).grade).toBeNull();
  });

  it("an update changes any field and null clears one", () => {
    expect(deckUpdateSchema.safeParse({}).success).toBe(true);
    expect(deckUpdateSchema.parse({ capacityBales: null, grade: null, active: false })).toEqual({ capacityBales: null, grade: null, active: false });
    expect(deckUpdateSchema.safeParse({ capacityBales: -1 }).success).toBe(false);
  });

  it("scanning needs a barcode (never trimmed) and may name a deck", () => {
    expect(arrangeScanSchema.parse({ barcode: "111089477 " }).barcode).toBe("111089477 ");
    expect(arrangeScanSchema.safeParse({ barcode: "" }).success).toBe(false);
    expect(arrangeScanSchema.safeParse({ barcode: "1", rowId: "nope" }).success).toBe(false);
    expect(arrangeAllSchema.safeParse({}).success).toBe(true);
  });
});
