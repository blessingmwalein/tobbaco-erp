import { z } from "zod";
import { formatMessage, type DispatchState } from "@tobacco/shared";
import { reasonSchema } from "../schemas";
import { toCsvText } from "./payments";
import type { RuleFailure } from "./receiving";

/**
 * Floor Dispatch (Manual 09) — the PURE rules. Port of apps/web/src/mock/domain/dispatch.ts.
 *
 * Documented: Initiate Dispatch → scan bales (Save Bale / Remove Bale / Done) → Post → Generate Shipment File. A bale is refused if its
 * sale isn't released, its buyer packs at a different warehouse, it has a rejected sale code (RO, RH, CO) or it is already on another
 * dispatch note. A draft note can be cancelled with a reason; notes are never deleted. Not documented (UQ-12 / UQ-24): the shipment
 * file's columns, whether a posted note can be reset after the file was generated (we refuse), the mobile dispatch app.
 */

/** Demo-format shipment file columns (the real warehouse format is undocumented — UQ-12). */
export const SHIPMENT_FILE_COLUMNS = ["Dispatch_Reference", "Dispatch_Date", "Destination_Warehouse", "Buyer", "Ticket_Barcode", "Scale_Barcode", "Grower_No", "Lot", "Group", "Mass_Kg", "TIMB_Grade", "Buyer_Grade", "Price_USc_per_kg"] as const;

// ── which bales may go on a note ────────────────────────────────
export interface DispatchBaleFacts {
  /** What was typed or scanned. */
  barcode: string;
  /** The non-ejected bale carrying that ticket barcode — absent when unknown. */
  bale?: {
    ticketBarcode?: string | null;
    scaleBarcode: string;
    saleCode?: string | null;
    /** The dispatch note the bale is already on, if any. */
    onNote?: { id: string; ref: string } | null;
    saleReleased: boolean;
    /** Where the buyer on the bale packs (null/undefined = no buyer or no warehouse set). */
    buyerPackingWarehouse?: string | null;
  };
  note: { id: string; warehouseCode: string };
  rejectedSaleCodes: readonly string[];
  /** When re-checking a note that is being posted, a bale already ON THIS note is fine. */
  allowOnThisNote?: boolean;
}

/**
 * Every refusal rule in one place — used by scanning and by the re-validation at posting.
 * Order: not found → already on a note → sale not released → rejected sale code → wrong warehouse. `null` = may be dispatched.
 */
export function checkBaleForDispatch(f: DispatchBaleFacts): RuleFailure | null {
  const code = f.barcode.trim();
  if (!f.bale) return { key: "DISPATCH_NOT_FOUND_BALE", params: { barcode: code } };
  const b = f.bale;
  const label = b.ticketBarcode ?? b.scaleBarcode;
  if (b.onNote && !(f.allowOnThisNote && b.onNote.id === f.note.id)) return { key: "DISPATCH_ALREADY_ON_NOTE", params: { barcode: label, ref: b.onNote.ref || "another dispatch note" } };
  if (!b.saleReleased) return { key: "DISPATCH_NOT_RELEASED", params: { barcode: label } };
  const saleCode = (b.saleCode ?? "").trim().toUpperCase();
  if (saleCode && f.rejectedSaleCodes.includes(saleCode)) return { key: "DISPATCH_REJECTED_CODE", params: { barcode: label, code: saleCode } };
  const packsAt = b.buyerPackingWarehouse ?? undefined;
  if (packsAt !== f.note.warehouseCode) return { key: "DISPATCH_WRONG_WAREHOUSE", params: { barcode: label, warehouse: packsAt ?? "no warehouse set" } };
  return null;
}

// ── numbering ───────────────────────────────────────────────────
/** FLDN/2026/09/0001. The number restarts each month (the reference carries the year and month — assumption, UQ-13). */
export const dispatchRef = (businessDate: string, n: number): string => `FLDN/${businessDate.slice(0, 4)}/${businessDate.slice(5, 7)}/${String(n).padStart(4, "0")}`;
/** The counter's scope: one counter per month. */
export const dispatchScope = (businessDate: string): string => businessDate.slice(0, 7);
export const dispatchId = (businessDate: string, n: number): string => `fldn-${businessDate.slice(0, 7).replace("-", "")}-${String(n).padStart(4, "0")}`;

// ── state rules ─────────────────────────────────────────────────
type NoteFacts = { state: DispatchState; baleCount: number; loadingDone: boolean };

export const checkCanScan = (state: DispatchState): string | null => (state === "DRAFT" ? null : "Bales can only be scanned onto a draft dispatch note.");

export const checkCanRemove = (state: DispatchState): RuleFailure | null => (state === "DRAFT" ? null : { key: "DISPATCH_REMOVE_ONLY_DRAFT" });

/** "Done" — the truck is loaded. The note stays Draft until it is posted. */
export function checkCanFinishLoading(n: Pick<NoteFacts, "state" | "baleCount">): string | null {
  if (n.state !== "DRAFT") return "Only a draft dispatch note can be marked as loaded.";
  if (n.baleCount === 0) return "Scan at least one bale before marking the load as done.";
  return null;
}

/**
 * Posting: draft, at least one bale, "Done" clicked (or explicitly confirmed without), and — `problems` being the refusals of every bale
 * re-checked at this moment — a valid note. `null` = may post.
 */
export function checkCanPost(n: NoteFacts & { confirmWithoutDone?: boolean; problems: readonly string[] }): string | null {
  if (n.state !== "DRAFT") return "Only a draft dispatch note can be posted.";
  if (n.baleCount === 0) return "Add at least one bale before posting the dispatch note.";
  if (!n.loadingDone && !n.confirmWithoutDone) return "Click Done when the truck is loaded, then post the dispatch note.";
  if (n.problems.length > 0) return `The dispatch note is not valid: ${n.problems[0]}${n.problems.length > 1 ? ` (+${n.problems.length - 1} more)` : ""}`;
  return null;
}

/** The text of a refusal as the clerk reads it (used to build the post-time problem list). */
export const refusalText = (f: RuleFailure): string => formatMessage(f.key, f.params ?? {});

export const checkCanCancel = (state: DispatchState): string | null => (state === "DRAFT" ? null : "Only a draft dispatch note can be cancelled. Posted notes are kept; a supervisor can reset a posted note to draft first.");

/** Blocking a reset once a shipment file exists is OUR assumption (UQ-12 / UQ-24). */
export function checkCanReset(state: DispatchState, hasShipmentFile: boolean): string | null {
  if (state !== "POSTED") return "Only a posted dispatch note can be reset to draft.";
  if (hasShipmentFile) return "A shipment file was already generated for this note, so it cannot be reset to draft (assumption — UQ-12).";
  return null;
}

// ── the shipment file ───────────────────────────────────────────
export interface ShipmentBale {
  buyerCode?: string | null;
  ticketBarcode?: string | null;
  scaleBarcode: string;
  growerNo: string;
  lot: string;
  group: number;
  mass: number;
  timbGrade?: string | null;
  buyerGrade?: string | null;
  priceCents?: number | null;
}

export const shipmentRows = (note: { ref: string; dispatchDate?: string | null; warehouseCode: string }, bales: readonly ShipmentBale[]): string[][] =>
  bales.map((b) => [note.ref, note.dispatchDate ?? "", note.warehouseCode, b.buyerCode ?? "", b.ticketBarcode ?? "", b.scaleBarcode, b.growerNo, b.lot, String(b.group), String(b.mass), b.timbGrade ?? "", b.buyerGrade ?? "", b.priceCents == null ? "" : String(b.priceCents)]);

/** History is never overwritten: the first file is `FLDN_2026_09_0001.csv`, the next `…_v2.csv`. */
export const shipmentFilename = (ref: string, previousFiles: number): string => {
  const base = ref.replaceAll("/", "_");
  return previousFiles === 0 ? `${base}.csv` : `${base}_v${previousFiles + 1}.csv`;
};

export const shipmentCsv = (rows: ReadonlyArray<readonly string[]>): string => toCsvText(SHIPMENT_FILE_COLUMNS, rows);

// ── request schemas ─────────────────────────────────────────────
const barcode = z.string().trim().min(1, "Enter a barcode").max(20);
const id = z.string().trim().min(1).max(80);

export const scanDispatchBodySchema = z.object({ barcode });
export type ScanDispatchBody = z.infer<typeof scanDispatchBodySchema>;

export const removeDispatchBaleBodySchema = z.object({ baleId: id });
export type RemoveDispatchBaleBody = z.infer<typeof removeDispatchBaleBodySchema>;

export const postDispatchBodySchema = z.object({ confirmWithoutDone: z.boolean().optional() });
export type PostDispatchBody = z.infer<typeof postDispatchBodySchema>;

export const dispatchReasonBodySchema = z.object({ reason: reasonSchema.shape.reason });
export type DispatchReasonBody = z.infer<typeof dispatchReasonBodySchema>;
