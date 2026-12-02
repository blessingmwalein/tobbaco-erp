import { z } from "zod";
import { checkTicketBarcode, nextTicketBarcode, type DeliveryNoteState } from "@tobacco/shared";
import { reasonSchema } from "../schemas";
import { compareGroupLot, type RuleFailure } from "./receiving";

/**
 * Ticket printing (Manual 04) and the floor summary (Manual 05) — the PURE rules. No I/O: the services load the records, ask these
 * functions what to do, and apply the answer. Port of apps/web/src/mock/domain/{tickets,floor-summary}.ts, same rules and messages.
 */

// ── ticket printing ─────────────────────────────────────────────
/** Bales of a delivery in the order barcodes are allocated: group, then lot. Does not mutate its input. */
export const ticketOrder = <T extends { group: number; lot: string }>(bales: readonly T[]): T[] => [...bales].sort(compareGroupLot);

/** A typed ticket barcode: 10 characters, 9 digits + a check character (surrounding spaces ignored). */
export function parseTicketBarcode(raw: string): { ok: true; barcode: string } | { ok: false } {
  const v = raw.trim();
  return checkTicketBarcode(v).valid ? { ok: true, barcode: v } : { ok: false };
}

/** `count` consecutive barcodes starting at `start` (each next one carries its own check character). */
export function barcodeRun(start: string, count: number): { barcodes: string[]; next: string } {
  const barcodes: string[] = [];
  let cur = start;
  for (let i = 0; i < count; i++) {
    barcodes.push(cur);
    cur = nextTicketBarcode(cur);
  }
  return { barcodes, next: cur };
}

/** Why a delivery that is not waiting for tickets cannot be worked on here; `null` when it is. */
export function notWaitingForTickets(state: DeliveryNoteState, docNo: string): string | null {
  if (state === "TICKETS_PRINTING") return null;
  const what = state === "OPEN" ? "still Open (complete the delivery at receiving first)" : state === "CHECKED" ? "already Checked (tickets confirmed)" : "Laid";
  return `Delivery ${docNo} is ${what} — it is not waiting for tickets.`;
}

/** The 1-based line of the first bale without a barcode, or null when every bale has one (BALE_NO_BARCODE). */
export function firstMissingBarcode(bales: ReadonlyArray<{ ticketBarcode?: string | null }>): number | null {
  const i = bales.findIndex((b) => !b.ticketBarcode);
  return i < 0 ? null : i + 1;
}

/**
 * "After you confirm a delivery, your next barcode is saved automatically." Returns the barcode to store as the user's next one, or
 * `undefined` when their saved one is already ahead of this run (a roll is never wound backwards).
 */
export function nextBarcodeAfterConfirm(lastBarcode: string, saved: string | undefined): string | undefined {
  const next = nextTicketBarcode(lastBarcode);
  const savedCheck = saved ? checkTicketBarcode(saved) : undefined;
  const nextCheck = checkTicketBarcode(next);
  if (!savedCheck || !savedCheck.valid || (nextCheck.valid && nextCheck.base > savedCheck.base)) return next;
  return undefined;
}

export type ReverseDecision = { ok: true } | { ok: false; message: string };

/** Reverse Printing Status (supervisor): Checked → Tickets Printing. What it does to the barcodes is not documented (UQ-19). */
export function planReverse(state: DeliveryNoteState, docNo: string): ReverseDecision {
  if (state === "LAID") return { ok: false, message: `Delivery ${docNo} is already Laid (floor summary complete); printing status can no longer be reversed.` };
  if (state !== "CHECKED") return { ok: false, message: `Only a Checked delivery can be reversed (${docNo} is not Checked).` };
  return { ok: true };
}

export type InterruptDecision = { ok: true; reallocateFrom: number; count: number } | { ok: false; message: string };

/**
 * Interrupted Ticket (details undocumented, UQ-11): the bales AFTER the last printed barcode are re-allocated from the new start barcode.
 * `bales` must be in ticket order.
 */
export function planInterrupted(bales: ReadonlyArray<{ ticketBarcode?: string | null }>, lastPrinted: string): InterruptDecision {
  const idx = bales.findIndex((b) => b.ticketBarcode === lastPrinted);
  if (idx < 0) return { ok: false, message: `Barcode ${lastPrinted} is not one of this delivery's allocated barcodes.` };
  const count = bales.length - (idx + 1);
  if (count === 0) return { ok: false, message: "Every ticket on this delivery was already printed — nothing to re-allocate. Confirm ticket printing instead." };
  return { ok: true, reallocateFrom: idx + 1, count };
}

// ── floor summary ───────────────────────────────────────────────
/** The row typed at the scanner: required, a whole number of 1 or more. */
export function parseFloorRow(row: string | number | undefined): { ok: true; row: number } | { ok: false; failure: RuleFailure } {
  const s = String(row ?? "").trim();
  if (s === "") return { ok: false, failure: { key: "FLOOR_ROW_REQUIRED" } };
  if (!/^\d{1,9}$/.test(s) || Number(s) < 1) return { ok: false, failure: { key: "FLOOR_ROW_INTEGER" } };
  return { ok: true, row: Number(s) };
}

export interface ScanFacts {
  /** The business date (Africa/Harare). */
  today: string;
  barcode: string;
  rawRow: string | number | undefined;
  /** The selling point being scanned at. */
  sellingPointId: string;
  /** The active receiving sale date there, if any. */
  active?: { date: string; canScanFloorSummary: boolean };
  /** The non-ejected bale carrying the barcode, and the delivery it is on — absent when the barcode is unknown. */
  bale?: { alreadyScanned: boolean; floorRow?: number | null };
  note?: { state: DeliveryNoteState; sellingPointId: string; sellingPointName: string };
}

/**
 * Check order (Manual 05 messages): active sale date → scanning on → row → known ticket → [duplicate: our flagged addition, checked
 * before the delivery state so a re-scan of a finished delivery says "already scanned"] → delivery Checked → selling point.
 */
export function checkScan(f: ScanFacts): RuleFailure | { row: number } {
  if (!f.active || f.active.date !== f.today) return { key: "FLOOR_ADD_SALE_DATE" };
  if (!f.active.canScanFloorSummary) return { key: "FLOOR_SCANNING_OFF" };
  const row = parseFloorRow(f.rawRow);
  if (!row.ok) return row.failure;
  if (!f.bale || !f.note) return { key: "FLOOR_BALE_NOT_FOUND", params: { barcode: f.barcode } };
  if (f.bale.alreadyScanned) return { key: "FLOOR_DUPLICATE_SCAN", params: { barcode: f.barcode, row: f.bale.floorRow ?? "?" } };
  if (f.note.state !== "CHECKED") return { key: "FLOOR_NOT_ON_FLOOR" };
  if (f.note.sellingPointId !== f.sellingPointId) return { key: "FLOOR_OTHER_SELLING_POINT", params: { sellingPoint: f.note.sellingPointName } };
  return { row: row.row };
}

/** The numbers recorded when the last bale of a delivery is scanned. `scannedRow` is the row just scanned (a bale without one uses it). */
export function summariseDelivery(bales: ReadonlyArray<{ group: number; floorRow?: number | null }>, scannedRow: number, booked: number) {
  const rows = bales.map((b) => b.floorRow ?? scannedRow);
  const groups = bales.map((b) => b.group);
  return { lowestRow: Math.min(...rows), groupFirst: Math.min(...groups), groupLast: Math.max(...groups), totalBales: bales.length, unbooked: Math.max(0, bales.length - booked) };
}

// ── request schemas ─────────────────────────────────────────────
const gdnId = z.string().trim().min(1, "Choose a delivery").max(60);
const barcodeText = z.string().trim().min(1, "Enter a barcode").max(20);

export const setStartBarcodeBodySchema = z.object({ gdnId, startBarcode: barcodeText });
export type SetStartBarcodeBody = z.infer<typeof setStartBarcodeBodySchema>;

export const gdnBodySchema = z.object({ gdnId });
export type GdnBody = z.infer<typeof gdnBodySchema>;

export const printTicketsBodySchema = z.object({ gdnId, reason: z.string().max(500).optional() });
export type PrintTicketsBody = z.infer<typeof printTicketsBodySchema>;

export const reversePrintingBodySchema = z.object({ gdnId, reason: reasonSchema.shape.reason });
export type ReversePrintingBody = z.infer<typeof reversePrintingBodySchema>;

export const interruptedTicketBodySchema = z.object({ gdnId, lastPrintedBarcode: barcodeText, newStartBarcode: barcodeText });
export type InterruptedTicketBody = z.infer<typeof interruptedTicketBodySchema>;

export const splitSaleNoteBodySchema = z.object({ gdnId, note: z.string().max(500) });
export type SplitSaleNoteBody = z.infer<typeof splitSaleNoteBodySchema>;

export const scanTicketBodySchema = z.object({
  row: z.union([z.number(), z.string().max(20)]),
  barcode: barcodeText,
  sellingPointId: z.string().trim().min(1).max(20).optional(),
  saleRoom: z.string().trim().min(1).max(20).optional(),
});
export type ScanTicketBody = z.infer<typeof scanTicketBodySchema>;

export const checkFloorSummaryQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date as yyyy-mm-dd"),
  growerNo: z.string().trim().min(1).max(20),
});
export type CheckFloorSummaryQuery = z.infer<typeof checkFloorSummaryQuerySchema>;
