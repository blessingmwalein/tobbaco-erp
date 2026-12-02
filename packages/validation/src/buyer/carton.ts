import { z } from "zod";
import { CODE39_MOD43 } from "@tobacco/shared";
import { gradeKey } from "./deck-arrange";
import { pageQuerySchema, uuidSchema } from "./common";
import type { Verdict } from "./shortfall";

/**
 * Processed cartons — the PURE rules (no I/O). Processed tobacco comes back from the factory in cartons against a dispatch. The system
 * gives every carton its own barcode (`C` + 8 digits + a Code 39 check character) and prints it as a label; staff stick the label on and
 * scan the carton, which puts it on a deck in a processed warehouse. A dispatch's mass reconciliation compares what was sent with what
 * came back. The service loads the records, asks these functions, and applies the answer.
 */

// ── the carton barcode ──────────────────────────────────────────
export const CARTON_BARCODE_PREFIX = "C";
export const CARTON_BARCODE_LENGTH = 10;
export const MAX_CARTON_SERIAL = 99_999_999;

/** `C` + the serial as 8 digits + the Code 39 modulo-43 check character: 10 characters, the same length as a bale ticket. */
export function buildCartonBarcode(serial: number): string {
  if (!Number.isInteger(serial) || serial < 1 || serial > MAX_CARTON_SERIAL) throw new RangeError(`A carton serial is a whole number from 1 to ${MAX_CARTON_SERIAL}`);
  const base = `${CARTON_BARCODE_PREFIX}${String(serial).padStart(8, "0")}`;
  return base + CODE39_MOD43.compute(base);
}

export type CartonBarcodeCheck = { valid: true; barcode: string; serial: number } | { valid: false; reason: "LENGTH" | "NOT_A_CARTON" | "CHECK_CHARACTER" };

/**
 * Check a scanned carton barcode WITHOUT trimming (a check character can be a space): only line endings are removed. A 9-character value
 * whose check character should be a blank is accepted, like a bale ticket. A bale ticket (all digits) is "not a carton".
 */
export function checkCartonBarcode(raw: string): CartonBarcodeCheck {
  const s = raw.replace(/[\r\n]+/g, "");
  if (s.length !== CARTON_BARCODE_LENGTH && s.length !== CARTON_BARCODE_LENGTH - 1) return { valid: false, reason: "LENGTH" };
  const base = s.slice(0, 9);
  if (!/^C\d{8}$/.test(base)) return { valid: false, reason: "NOT_A_CARTON" };
  const expected = CODE39_MOD43.compute(base);
  const actual = s.length === CARTON_BARCODE_LENGTH ? s.charAt(9) : " ";
  if (actual !== expected) return { valid: false, reason: "CHECK_CHARACTER" };
  return { valid: true, barcode: base + actual, serial: Number(base.slice(1)) };
}

// ── mass ────────────────────────────────────────────────────────
const tenthsOf = (kg: string): number => Math.round(Number(kg) * 10);
const fromTenths = (t: number): string => (t / 10).toFixed(1);

/**
 * Split a total mass over `cartons` cartons in tenths of a kilogram, so the parts add up to the total exactly: each carton gets the same
 * share and the first few get one extra tenth. The weights are nominal until each carton is weighed when it is scanned.
 */
export function distributeMass(totalKg: string, cartons: number): string[] {
  if (!Number.isInteger(cartons) || cartons < 1) throw new RangeError("At least one carton");
  const total = tenthsOf(totalKg);
  const each = Math.floor(total / cartons);
  const extra = total - each * cartons;
  return Array.from({ length: cartons }, (_, i) => fromTenths(each + (i < extra ? 1 : 0)));
}

export interface MassReconciliation {
  lossKg: string;
  /** Percent of what was sent, one decimal; null when nothing was sent. */
  lossPct: string | null;
  yieldPct: string | null;
}

/** What was lost in processing: sent minus returned (negative when more came back than went), and the yield. Sums in tenths, no drift. */
export function reconcileMass(input: { sentKg: string; returnedKg: string }): MassReconciliation {
  const sent = tenthsOf(input.sentKg);
  const back = tenthsOf(input.returnedKg);
  const loss = sent - back;
  const pct = (t: number) => ((t * 100) / sent).toFixed(1);
  return { lossKg: fromTenths(loss), lossPct: sent > 0 ? pct(loss) : null, yieldPct: sent > 0 ? pct(back) : null };
}

/** Add decimal kilogram strings exactly (tenths). */
export const sumKg = (values: readonly string[]): string => fromTenths(values.reduce((n, v) => n + tenthsOf(v), 0));

// ── request bodies ──────────────────────────────────────────────
const kg = z
  .string({ error: "Enter the mass in kg" })
  .trim()
  .regex(/^\d{1,8}(\.\d)?$/, "Enter the mass in kg with at most one decimal")
  .refine((v) => Number(v) > 0, "The mass must be more than 0");

export const MAX_CARTONS_PER_RECEIPT = 5000;

export const receiptLineSchema = z.object({
  grade: z.string({ error: "Enter the grade" }).trim().min(1, "Enter the grade").max(40),
  cartons: z.number({ error: "Enter how many cartons" }).int("Cartons must be a whole number").min(1, "At least 1 carton").max(MAX_CARTONS_PER_RECEIPT),
  /** The net mass of ALL the cartons of this grade. */
  massKg: kg,
});

/** Receive processed tobacco against a dispatch: the processed warehouse and, per processed grade, how many cartons and how many kg. */
export const createReceiptSchema = z
  .object({
    dispatchId: uuidSchema,
    warehouseId: uuidSchema,
    notes: z.string().trim().max(1000).optional().transform((v) => (v ? v : undefined)),
    lines: z.array(receiptLineSchema).min(1, "Add at least one grade").max(60),
  })
  .refine((v) => new Set(v.lines.map((l) => gradeKey(l.grade))).size === v.lines.length, { path: ["lines"], message: "Each grade can appear once: add the cartons to one line" })
  .refine((v) => v.lines.reduce((n, l) => n + l.cartons, 0) <= MAX_CARTONS_PER_RECEIPT, { path: ["lines"], message: `A receipt holds at most ${MAX_CARTONS_PER_RECEIPT} cartons: split it` })
  .refine((v) => v.lines.every((l) => Number(l.massKg) * 10 >= l.cartons), { path: ["lines"], message: "Each carton must weigh at least 0.1 kg" });
export type CreateReceiptInput = z.output<typeof createReceiptSchema>;
export type CreateReceiptFormInput = z.input<typeof createReceiptSchema>;

/** Scan one carton to put it on a deck; `massKg` records its actual weight; `rowId` overrides the suggested deck. */
export const scanCartonSchema = z.object({ barcode: z.string().min(1, "Scan or type a barcode").max(40), massKg: kg.optional(), rowId: uuidSchema.optional() });
export type ScanCartonInput = z.output<typeof scanCartonSchema>;

export const arrangeCartonsSchema = z.object({ bayId: uuidSchema.optional(), startingRowId: uuidSchema.optional() });
export type ArrangeCartonsInput = z.output<typeof arrangeCartonsSchema>;

export const closeDispatchSchema = z.object({ explanation: z.string({ error: "Say why it is being closed" }).trim().min(5, "Say why it is being closed").max(1000) });
export type CloseDispatchInput = z.output<typeof closeDispatchSchema>;

export const cancelReceiptSchema = z.object({ reason: z.string({ error: "A reason is required" }).trim().min(3, "A reason is required").max(1000) });
export type CancelReceiptInput = z.output<typeof cancelReceiptSchema>;

export const receiptQuerySchema = pageQuerySchema.extend({ status: z.enum(["OPEN", "CONFIRMED", "CANCELLED"]).optional(), dispatchId: uuidSchema.optional() });
export type ReceiptQuery = z.output<typeof receiptQuerySchema>;

export const cartonQuerySchema = pageQuerySchema.extend({
  warehouseId: uuidSchema.optional(),
  grade: z.string().trim().max(40).optional(),
  status: z.enum(["EXPECTED", "IN_STOCK", "DISPATCHED", "EXCEPTION"]).optional(),
  receiptId: uuidSchema.optional(),
});
export type CartonQuery = z.output<typeof cartonQuerySchema>;

// ── scanning and closing ────────────────────────────────────────
export interface CartonScanFacts {
  /** The receipt is still open (cartons waiting to be stored). */
  receiptOpen: boolean;
  barcodeValid: boolean;
  /** The barcode names no carton of this company. */
  known: boolean;
  /** The carton belongs to this receipt (else its reference is given). */
  belongsHere: boolean;
  otherReceipt: string | null;
  cartonStatus: "EXPECTED" | "IN_STOCK" | "DISPATCHED" | "EXCEPTION" | null;
}

/** May this scan put a carton on a deck? The refusal order is fixed so the worker always hears the first thing that is wrong. */
export function checkCartonScan(f: CartonScanFacts): Verdict {
  if (!f.receiptOpen) return { ok: false, code: "RECEIPT_CLOSED", message: "This receipt is complete or cancelled: no more cartons can be scanned into it" };
  if (!f.barcodeValid) return { ok: false, code: "INVALID_BARCODE", message: "That is not a carton barcode, or its check character is wrong: scan it again" };
  if (!f.known) return { ok: false, code: "UNKNOWN_CARTON", message: "No carton of this company has that barcode" };
  if (!f.belongsHere) return { ok: false, code: "WRONG_RECEIPT", message: `That carton belongs to receipt ${f.otherReceipt ?? "another receipt"}` };
  if (f.cartonStatus === "IN_STOCK") return { ok: false, code: "ALREADY_STORED", message: "That carton is already on a deck" };
  if (f.cartonStatus !== "EXPECTED") return { ok: false, code: "CARTON_NOT_EXPECTED", message: "That carton is no longer waiting to be stored" };
  return { ok: true };
}

export interface ReceiptProgress {
  total: number;
  stored: number;
  remaining: number;
  complete: boolean;
}

export function receiptProgress(cartons: ReadonlyArray<{ status: string }>): ReceiptProgress {
  const stored = cartons.filter((c) => c.status === "IN_STOCK").length;
  return { total: cartons.length, stored, remaining: cartons.length - stored, complete: cartons.length > 0 && stored === cartons.length };
}

/** May the dispatch be closed as fully processed? At least one receipt, none still open, and an explanation of any loss is given by the caller. */
export function checkCanCloseDispatch(f: { dispatchStatus: string; confirmedReceipts: number; openReceipts: number }): Verdict {
  if (f.dispatchStatus === "CLOSED") return { ok: false, code: "DISPATCH_CLOSED", message: "This dispatch is already closed" };
  if (f.openReceipts > 0) return { ok: false, code: "RECEIPT_OPEN", message: `${f.openReceipts} receipt${f.openReceipts === 1 ? " is" : "s are"} still being stored: scan every carton onto a deck first` };
  if (f.confirmedReceipts === 0) return { ok: false, code: "NOTHING_RECEIVED", message: "Nothing has been received from the factory for this dispatch yet" };
  return { ok: true };
}

/** Cartons grouped by processed grade (case-insensitive), for the receipt lines and the stock view. */
export function groupByGrade<T extends { grade: string; massKg: string }>(cartons: readonly T[]): Array<{ grade: string; cartons: number; massKg: string; items: T[] }> {
  const groups = new Map<string, { grade: string; items: T[] }>();
  for (const c of cartons) {
    const g = groups.get(gradeKey(c.grade)) ?? { grade: c.grade, items: [] };
    g.items.push(c);
    groups.set(gradeKey(c.grade), g);
  }
  return [...groups.values()].sort((a, b) => gradeKey(a.grade).localeCompare(gradeKey(b.grade))).map((g) => ({ grade: g.grade, cartons: g.items.length, massKg: sumKg(g.items.map((i) => i.massKg)), items: g.items }));
}
