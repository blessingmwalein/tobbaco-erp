import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { chooseDeck, compareDecks, deckAccepts, gradeKey, type DeckState } from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { TenantTx } from "../../database/prisma.service";
import { LedgerService, type LedgerCtx, type RefInput, type ResolvedLocation } from "./ledger.service";

/** A deck as loaded for arranging: the pure state plus where it is. */
export interface LoadedDeck extends DeckState {
  bayId: string;
  active: boolean;
}

export interface ArrangeBale {
  id: string;
  barcode: string;
  buyerGrade: string | null;
}

export interface Placement {
  baleId: string;
  barcode: string;
  grade: string;
  deck: { id: string; code: string; bayId: string; bayCode: string; palletLabel: string | null };
  /** Why this deck: it already held the grade, was set aside for it, or was the next empty one. */
  kind: "SAME_GRADE" | "ASSIGNED" | "EMPTY" | "CHOSEN";
  /** The grade's earlier deck was full and it carried on to this one. */
  overflow: boolean;
  /** Bales on the deck after this one, and its capacity (null: no limit). */
  count: number;
  capacity: number | null;
}

export interface ArrangeScope {
  warehouseId: string;
  /** The kind of warehouse the decks are in: bales go in a STANDARD one (the default), processed cartons in a PROCESSING one. */
  kind?: "STANDARD" | "PROCESSING";
  /** Only the decks of this bay. */
  bayId?: string;
  /** Only this deck and the ones after it, in fill order. */
  startingRowId?: string;
}

/**
 * Arranges received bales on decks by grade. A grade stays together on one deck until it is full, then carries on to the next; a deck
 * holds one grade at a time. Concurrency: every candidate deck is locked (`FOR UPDATE`, in id order, so two arrangers cannot deadlock)
 * BEFORE the counts are read, so two people arranging at once can neither overfill a deck nor mix two grades on it; the placements
 * then go through the ledger like any other move. The rules themselves are pure (`@tobacco/validation` buyer/deck-arrange.ts).
 */
@Injectable()
export class DeckArranger {
  constructor(@Inject(LedgerService) private readonly ledger: LedgerService) {}

  /** The decks in scope with their current load, locked for the rest of the transaction. */
  async loadDecks(tx: TenantTx, scope: ArrangeScope, opts: { lock?: boolean; includeInactive?: boolean } = {}): Promise<{ decks: LoadedDeck[]; warehouse: { id: string; name: string; kind: ResolvedLocation["kind"] } }> {
    const warehouse = await tx.warehouse.findUnique({ where: { id: scope.warehouseId } });
    if (!warehouse || (!warehouse.active && !opts.includeInactive)) throw AppError.unprocessable("INVALID_LOCATION", "Choose an active warehouse");
    const expected = scope.kind ?? "STANDARD";
    if (warehouse.kind !== expected && !opts.includeInactive) throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", expected === "PROCESSING" ? "Processed cartons are arranged in a processed warehouse" : "Purchased bales are arranged in a standard buyer warehouse");
    const rows = await tx.warehouseRow.findMany({
      where: { ...(opts.includeInactive ? {} : { active: true }), bay: { warehouseId: warehouse.id, ...(opts.includeInactive ? {} : { active: true }), ...(scope.bayId ? { id: scope.bayId } : {}) } },
      include: { bay: { select: { id: true, code: true } } },
    });
    if (opts.lock !== false && rows.length) {
      const ids = rows.map((r) => r.id).sort();
      await tx.$queryRaw`SELECT id FROM warehouse_rows WHERE id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`;
    }
    // what is on a deck: bales (buyer grade) and cartons (processed grade) both count towards its capacity and its one grade
    const ids = rows.map((r) => r.id);
    const [balesHere, cartonsHere] = rows.length
      ? await Promise.all([
          tx.bale.groupBy({ by: ["currentRowId", "buyerGrade"], where: { currentRowId: { in: ids } }, _count: { _all: true } }),
          tx.carton.groupBy({ by: ["currentRowId", "grade"], where: { currentRowId: { in: ids } }, _count: { _all: true } }),
        ])
      : [[], []];
    const grouped = [...balesHere.map((g) => ({ currentRowId: g.currentRowId, grade: g.buyerGrade, n: g._count._all })), ...cartonsHere.map((g) => ({ currentRowId: g.currentRowId, grade: g.grade, n: g._count._all }))];
    const load = new Map<string, { count: number; contents: string[] }>();
    for (const g of grouped) {
      const entry = load.get(g.currentRowId!) ?? { count: 0, contents: [] };
      entry.count += g.n;
      if (!entry.contents.some((c) => gradeKey(c) === gradeKey(g.grade))) entry.contents.push(g.grade);
      load.set(g.currentRowId!, entry);
    }
    let decks: LoadedDeck[] = rows
      .map((r) => ({ id: r.id, code: r.code, active: r.active, bayId: r.bay.id, bayCode: r.bay.code, palletLabel: r.palletLabel, grade: r.grade, capacity: r.capacityBales, count: load.get(r.id)?.count ?? 0, contents: load.get(r.id)?.contents ?? [] }))
      .sort(compareDecks);
    if (scope.startingRowId) {
      const start = decks.find((d) => d.id === scope.startingRowId);
      if (!start) throw AppError.unprocessable("INVALID_LOCATION", "Select a starting deck in the chosen warehouse");
      decks = decks.filter((d) => compareDecks(d, start) >= 0);
    }
    return { decks, warehouse: { id: warehouse.id, name: warehouse.name, kind: warehouse.kind } };
  }

  private location(warehouse: { id: string; name: string; kind: ResolvedLocation["kind"] }, deck: LoadedDeck): ResolvedLocation {
    return { warehouseId: warehouse.id, bayId: deck.bayId, rowId: deck.id, kind: warehouse.kind, label: `${warehouse.name} › ${deck.bayCode} › ${deck.code}` };
  }

  /**
   * Put each bale on the deck its grade belongs on, grades together (sorted by grade, then barcode, so each grade takes the decks one
   * after the other). All or nothing: if a grade has no deck left, nothing is placed and the error says which grade and how many bales.
   */
  async arrange(ctx: LedgerCtx, bales: readonly ArrangeBale[], scope: ArrangeScope & { ref: RefInput; reason: string; /** Place an item on a deck some other way (cartons are stored, not moved like bales). */ place?: (item: ArrangeBale, location: ResolvedLocation) => Promise<void> }): Promise<Placement[]> {
    const { decks, warehouse } = await this.loadDecks(ctx.tx, scope);
    const queue = [...bales].sort((a, b) => gradeKey(a.buyerGrade).localeCompare(gradeKey(b.buyerGrade)) || a.barcode.localeCompare(b.barcode));
    const out: Placement[] = [];
    for (const [i, bale] of queue.entries()) {
      const grade = bale.buyerGrade ?? "";
      const choice = chooseDeck(grade, decks);
      if (!choice.deck) {
        const left = queue.slice(i).filter((b) => gradeKey(b.buyerGrade) === gradeKey(grade)).length;
        throw AppError.conflict("NO_DECK_AVAILABLE", `${choice.reason}. ${left} bale${left === 1 ? "" : "s"} of ${grade || "no grade"} could not be arranged: add a deck or free one, then try again`);
      }
      const deck = choice.deck;
      await (scope.place ? scope.place(bale, this.location(warehouse, deck)) : this.ledger.place(ctx, bale.id, this.location(warehouse, deck), { reason: scope.reason, ref: scope.ref, deckVerified: true }));
      deck.count += 1;
      if (!deck.contents.some((c) => gradeKey(c) === gradeKey(grade))) deck.contents.push(grade);
      out.push({ baleId: bale.id, barcode: bale.barcode, grade, deck: { id: deck.id, code: deck.code, bayId: deck.bayId, bayCode: deck.bayCode, palletLabel: deck.palletLabel }, kind: choice.kind, overflow: choice.overflow, count: deck.count, capacity: deck.capacity });
    }
    return out;
  }

  /** The worker chose a deck: it must accept the bale's grade and have room. */
  async arrangeOnto(ctx: LedgerCtx, bale: ArrangeBale, rowId: string, scope: ArrangeScope & { ref: RefInput; reason: string; place?: (item: ArrangeBale, location: ResolvedLocation) => Promise<void> }): Promise<Placement> {
    const { decks, warehouse } = await this.loadDecks(ctx.tx, { ...scope, bayId: undefined, startingRowId: undefined });
    const deck = decks.find((d) => d.id === rowId);
    if (!deck) throw AppError.unprocessable("INVALID_LOCATION", "That deck is not in the receiving warehouse, or is not active");
    const verdict = deckAccepts(deck, bale.buyerGrade ?? "");
    if (!verdict.ok) throw AppError.conflict(verdict.code, verdict.message);
    await (scope.place ? scope.place(bale, this.location(warehouse, deck)) : this.ledger.place(ctx, bale.id, this.location(warehouse, deck), { reason: scope.reason, ref: scope.ref, deckVerified: true }));
    return { baleId: bale.id, barcode: bale.barcode, grade: bale.buyerGrade ?? "", deck: { id: deck.id, code: deck.code, bayId: deck.bayId, bayCode: deck.bayCode, palletLabel: deck.palletLabel }, kind: "CHOSEN", overflow: false, count: deck.count + 1, capacity: deck.capacity };
  }
}
