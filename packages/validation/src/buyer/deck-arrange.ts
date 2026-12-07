import { z } from "zod";
import { uuidSchema } from "./common";

/**
 * Stock Management decks — the PURE rules (no I/O). Received bales are arranged on DECKS by grade: a deck holds one grade at a time and a
 * number of bales (its capacity); when it is full the next bales of that grade go on the next deck. The pallet at the bottom of a deck is
 * a label only. The arranger loads the decks, asks these functions, and applies the answer under a row lock.
 */

/** Grades are compared without regard to case or stray spaces ("l4oma " is "L4OMA"). */
export const gradeKey = (grade: string | null | undefined): string => (grade ?? "").trim().toUpperCase();
export const sameGrade = (a: string | null | undefined, b: string | null | undefined): boolean => gradeKey(a) === gradeKey(b);

export interface DeckState {
  id: string;
  /** The deck's code (e.g. D12) and its bay's (e.g. B2): together they give the order decks fill in. */
  code: string;
  bayCode: string;
  palletLabel: string | null;
  /** The grade set aside for the deck in setup; null: it takes the grade of the first bale put on it. */
  grade: string | null;
  /** Bales it holds before it is full; null: no limit. */
  capacity: number | null;
  /** Bales on it now. */
  count: number;
  /** The distinct grades of the bales on it (empty when it is empty; more than one only for stock placed before decks held one grade). */
  contents: string[];
}

/** Decks fill in bay order, then deck order, counting numbers as numbers (D2 before D10). */
export function compareDecks(a: Pick<DeckState, "bayCode" | "code">, b: Pick<DeckState, "bayCode" | "code">): number {
  const num = { numeric: true, sensitivity: "base" } as const;
  return a.bayCode.localeCompare(b.bayCode, "en", num) || a.code.localeCompare(b.code, "en", num);
}

export type DeckVerdict = { ok: true } | { ok: false; code: "DECK_FULL" | "DECK_GRADE_MISMATCH" | "DECK_MIXED"; message: string };

const space = (d: Pick<DeckState, "capacity" | "count">) => d.capacity === null || d.count < d.capacity;

/** May a bale of this grade go on this deck? Full, set aside for another grade, or holding another grade: no. */
export function deckAccepts(deck: DeckState, grade: string): DeckVerdict {
  if (deck.grade && !sameGrade(deck.grade, grade)) {
    return { ok: false, code: "DECK_GRADE_MISMATCH", message: `Deck ${deck.code} is set aside for grade ${deck.grade}, not ${grade}` };
  }
  if (deck.contents.length > 1) {
    return { ok: false, code: "DECK_MIXED", message: `Deck ${deck.code} holds more than one grade already, so nothing more can be added to it` };
  }
  if (deck.contents.length === 1 && !sameGrade(deck.contents[0], grade)) {
    return { ok: false, code: "DECK_GRADE_MISMATCH", message: `Deck ${deck.code} holds grade ${deck.contents[0]}, not ${grade}` };
  }
  if (!space(deck)) return { ok: false, code: "DECK_FULL", message: `Deck ${deck.code} is full (${deck.count} of ${deck.capacity} bales)` };
  return { ok: true };
}

export type DeckChoice<T extends DeckState = DeckState> =
  | {
      deck: T;
      /** Why this deck: it already holds the grade, it is set aside for it, or it is the next empty deck. */
      kind: "SAME_GRADE" | "ASSIGNED" | "EMPTY";
      /** The grade filled a deck and carried on to this one. */
      overflow: boolean;
    }
  | { deck: null; reason: string };

/**
 * The deck a bale of this grade belongs on. First a deck that already holds the grade and has room (so a grade stays together), then an
 * empty deck set aside for the grade, then the next empty deck. Within each, the earliest deck wins. When the grade's decks are full it
 * carries on to the next empty one (`overflow`); when there is none the answer is no deck, with the reason.
 */
export function chooseDeck<T extends DeckState>(grade: string, decks: readonly T[]): DeckChoice<T> {
  const ordered = [...decks].sort(compareDecks);
  const holding = ordered.filter((d) => d.contents.length === 1 && sameGrade(d.contents[0], grade));
  const overflow = holding.some((d) => !space(d));
  const accepting = ordered.filter((d) => deckAccepts(d, grade).ok);
  const same = accepting.find((d) => d.contents.length === 1);
  if (same) return { deck: same, kind: "SAME_GRADE", overflow };
  const empty = accepting.filter((d) => d.contents.length === 0);
  const assigned = empty.find((d) => d.grade && sameGrade(d.grade, grade));
  if (assigned) return { deck: assigned, kind: "ASSIGNED", overflow };
  const free = empty.find((d) => !d.grade);
  if (free) return { deck: free, kind: "EMPTY", overflow };
  return {
    deck: null,
    reason: holding.length
      ? `Every deck for grade ${grade} is full and there is no empty deck to carry on to`
      : `No deck is free for grade ${grade}: every deck is full, holds another grade or is set aside for another grade`,
  };
}

/** What the screen says for a placement: where it went and whether it spilled over from a full deck. */
export function describePlacement(deck: Pick<DeckState, "code" | "bayCode" | "palletLabel">, overflow: boolean): string {
  const where = `Deck ${deck.code}${deck.bayCode ? ` (bay ${deck.bayCode})` : ""}${deck.palletLabel ? `, pallet ${deck.palletLabel}` : ""}`;
  return overflow ? `${where}: the grade's earlier deck is full, so it carries on here` : where;
}

// ── request bodies ──────────────────────────────────────────────
const optionalLabel = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

/** Set up a deck in a bay. */
export const deckSchema = z.object({
  code: z.string().trim().min(1, "Deck code is required").max(40),
  capacityBales: z.number({ error: "Capacity must be a whole number of bales" }).int("Capacity must be a whole number of bales").positive("Capacity must be at least 1").max(100_000).nullable().optional(),
  grade: optionalLabel(40),
  palletLabel: optionalLabel(40),
});
export type DeckInput = z.output<typeof deckSchema>;

/** Change a deck: any field; `null` clears the capacity, the grade or the pallet label. */
export const deckUpdateSchema = deckSchema.partial().extend({ active: z.boolean().optional() });
export type DeckUpdateInput = z.output<typeof deckUpdateSchema>;

/** Scan one received bale to put it on a deck. `rowId` overrides the suggestion (the worker chose another deck). */
export const arrangeScanSchema = z.object({ barcode: z.string().min(1, "Scan or type a barcode").max(40), rowId: uuidSchema.optional() });
export type ArrangeScanInput = z.output<typeof arrangeScanSchema>;

/** Arrange every received bale that has no deck yet, by grade. Without `warehouseId` the shipment's destination warehouse is used. */
export const arrangeAllSchema = z.object({ warehouseId: uuidSchema.optional(), bayId: uuidSchema.optional() });
export type ArrangeAllInput = z.output<typeof arrangeAllSchema>;
