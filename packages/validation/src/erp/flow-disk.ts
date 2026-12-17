import { z } from "zod";
import { ticketValueCents } from "@tobacco/shared";
import { erpIsoDateSchema } from "./registers";

/**
 * The Flow Disk the ERP hands a buyer after the sale: every bale the buyer bought on one sale day, one row each, in the layout the Buyer
 * Portal's importer already reads (apps/api/src/modules/flowdisk/flowdisk.parser.ts — `flowdisk-v0`). Pure: the server feeds it rows
 * from the database, and a test reads the file back through that importer, so the two can never drift apart.
 *
 * What is NOT in the file yet: the buyer's invoice (charges, grade summary, payable totals). The importer treats those lines as
 * optional, and the rules that price them are not decided (docs/research/unresolved-business-questions.md, UQ-52). The format itself is
 * known only from the floor system's samples, so the importer calls it unverified (`formatVerified: false`); so does this.
 */
export interface FlowDiskBale {
  /** The 10-character ticket barcode (the bale's identity at the buyer). */
  barcode: string;
  growerNo: string;
  /** Delivery group then lot: only used to put the rows in selling order. */
  group: number;
  lot: string;
  massKg: number;
  /** US cents per kg, as captured on the floor. */
  priceCents: number;
  buyerGrade: string;
  timbGrade: string;
}

export interface FlowDiskInput {
  floorName: string;
  buyerCode: string;
  buyerName: string;
  /** The sale day, yyyy-mm-dd. */
  saleDate: string;
  /** The day's exchange rate (Start of Day), when one was posted. */
  exchangeRate?: string | null;
  bales: FlowDiskBale[];
}

export interface FlowDiskFile {
  filename: string;
  content: string;
  baleCount: number;
  /** Totals as shown in the importer: kg with one decimal, USD with two. */
  totalMassKg: string;
  totalUsdValue: string;
}

export const FLOW_DISK_COLUMNS = ["BuyerGrade", "GrowerNr", "LotNr", "Mass", "UscKg", "UsdValue", "Barcode", "TimbGrade"] as const;

/** `MZ_20260606.csv` — buyer code, sale day, as the floor names its files. */
export const flowDiskFilename = (buyerCode: string, saleDate: string): string => `${buyerCode.toUpperCase()}_${saleDate.replace(/-/g, "")}.csv`;

const oneLine = (v: string): string => v.replace(/[\r\n]+/g, " ").trim();
const cell = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const cents = (c: number): string => (c / 100).toFixed(2);
const naturalLot = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });

/** Selling order: by grower, then the delivery group, then the lot as a number (so lot 10 follows lot 9). */
export function sortForFlowDisk<T extends Pick<FlowDiskBale, "growerNo" | "group" | "lot">>(bales: T[]): T[] {
  return [...bales].sort((a, b) => a.growerNo.localeCompare(b.growerNo, undefined, { numeric: true }) || a.group - b.group || naturalLot(a.lot, b.lot));
}

export function buildFlowDisk(input: FlowDiskInput): FlowDiskFile {
  const rows = sortForFlowDisk(input.bales);
  let massKg = 0;
  let valueCents = 0;
  const lines = rows.map((b) => {
    const value = ticketValueCents(b.priceCents, b.massKg);
    massKg += b.massKg;
    valueCents += value;
    return [b.buyerGrade, b.growerNo, b.lot, (Math.round(b.massKg * 100) / 100).toFixed(2).replace(/0$/, ""), b.priceCents.toFixed(2), cents(value), b.barcode, b.timbGrade].map((v) => cell(oneLine(v))).join(",");
  });
  const metadata = [
    `# Floor: ${oneLine(input.floorName)}`,
    `# Buyer: ${oneLine(input.buyerName)} - ${input.buyerCode.toUpperCase()}`,
    `# From: ${input.saleDate}`,
    `# To: ${input.saleDate}`,
    ...(input.exchangeRate ? [`# Exchange Rate: ${oneLine(input.exchangeRate)}`] : []),
  ];
  return {
    filename: flowDiskFilename(input.buyerCode, input.saleDate),
    content: [...metadata, FLOW_DISK_COLUMNS.join(","), ...lines].join("\n") + "\n",
    baleCount: rows.length,
    totalMassKg: massKg.toFixed(1),
    totalUsdValue: cents(valueCents),
  };
}

/**
 * Which of a buyer's bales on one sale day may go in the file. A bale whose sale is still a Draft means the day is not final for that
 * buyer (the file would be incomplete), so the whole file waits; a rejected sale code (RO, RH, CO by default) is never dispatched and
 * so never listed; a bale with no price or grade in an already-balanced sale is a data fault the clerk must see, not skip.
 * Eligibility (sale Balanced or Processed) is the owner-unverified default: UQ-52.
 */
export interface FlowDiskSelection {
  bales: FlowDiskBale[];
  rejected: number;
  /** Bales of a balanced sale that lack a ticket barcode, price or grade. */
  incomplete: number;
  unbalancedSaleRefs: number[];
}

/** One of the buyer's bales as the database holds it: the capture fields may still be empty on a Draft sale. */
export interface FlowDiskCandidate {
  barcode: string | null;
  growerNo: string;
  group: number;
  lot: string;
  massKg: number;
  priceCents: number | null;
  buyerGrade: string | null;
  timbGrade: string | null;
  saleCode: string | null;
  saleRef: number;
  saleStatus: "DRAFT" | "BALANCED" | "PROCESSED";
}

export function selectFlowDiskBales(rows: readonly FlowDiskCandidate[], rejectedSaleCodes: readonly string[]): FlowDiskSelection {
  const rejectedSet = new Set(rejectedSaleCodes.map((c) => c.trim().toUpperCase()));
  const out: FlowDiskSelection = { bales: [], rejected: 0, incomplete: 0, unbalancedSaleRefs: [] };
  const unbalanced = new Set<number>();
  for (const r of rows) {
    if (r.saleCode && rejectedSet.has(r.saleCode.trim().toUpperCase())) {
      out.rejected += 1;
      continue;
    }
    if (r.saleStatus === "DRAFT") {
      unbalanced.add(r.saleRef);
      continue;
    }
    if (!r.barcode || !r.buyerGrade || !r.timbGrade || r.priceCents === null || !(r.priceCents > 0) || !(r.massKg > 0)) {
      out.incomplete += 1;
      continue;
    }
    out.bales.push({ barcode: r.barcode, growerNo: r.growerNo, group: r.group, lot: r.lot, massKg: r.massKg, priceCents: r.priceCents, buyerGrade: r.buyerGrade, timbGrade: r.timbGrade });
  }
  out.unbalancedSaleRefs = [...unbalanced].sort((a, b) => a - b);
  return out;
}

// ── the screen and the routes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const flowDiskQuerySchema = z.object({ saleDate: erpIsoDateSchema, sellingPointId: z.string().trim().min(1).max(40) });
export type FlowDiskQuery = z.infer<typeof flowDiskQuerySchema>;

export const generateFlowDiskSchema = flowDiskQuerySchema.extend({ buyerCode: z.string().trim().min(1).max(20) }).strict();
export type GenerateFlowDiskBody = z.infer<typeof generateFlowDiskSchema>;

/** One buyer's day as the Flow Disk screen lists it. */
export interface FlowDiskBuyerRow {
  buyerCode: string;
  buyerName: string;
  /** Bales that would go in the file. */
  bales: number;
  massKg: string;
  usdValue: string;
  /** Bales left out because their sale code is a rejected one (the floor never dispatches those). */
  rejected: number;
  /** Bales of a balanced sale missing a barcode, price or grade: the file is refused until the capture is fixed. */
  incomplete: number;
  /** Refs of this buyer's sales that are not balanced yet: the file is refused until they are (it would be incomplete). */
  unbalancedSaleRefs: number[];
  /** The latest time this file was generated for this day, if ever. */
  lastGeneratedAt?: string;
}

export interface ErpFlowDiskList {
  saleDate: string;
  sellingPointId: string;
  buyers: FlowDiskBuyerRow[];
}

/** What `POST /erp/flow-disk/generate` returns: the file's text and how to tell, later, that it is the one that was handed out. */
export interface ErpFlowDiskGenerated extends FlowDiskFile {
  sha256: string;
  generatedAt: string;
}
