import { z } from "zod";
import { ticketValueCents, type Bale, type Deduction, type DeductionSource, type Sale } from "@tobacco/shared";
import { erpIsoDateSchema } from "./registers";

/**
 * The grower's sales sheet (Manual 08): one processed sale laid out as tickets, deductions and net, with where the money stands.
 * Port of `selectSalesSheets` (apps/web/src/mock/domain/payments.ts) as a pure function of the rows it needs, so the server builds the
 * same sheet from a database query that the browser's mock layer builds from its own store. Not a report: it is printed per grower.
 */
export interface SalesSheetTicket {
  barcode: string;
  group: number;
  lot: string;
  buyer: string;
  grade: string;
  timbGrade: string;
  priceCents: number;
  mass: number;
  valueCents: number;
  saleCode?: string;
}

export interface SalesSheet {
  sale: Sale;
  growerName: string;
  district?: number;
  delivery?: string;
  gross: number;
  deductions: Array<{ sequence: number; source: DeductionSource; creditorName: string; description: string; amountCents: number; currency: string }>;
  deductionsCents: number;
  netCents: number;
  tickets: SalesSheetTicket[];
  paymentStatus: string;
  paymentRefs: string[];
}

export interface SalesSheetInput {
  sale: Sale;
  grower?: { firstName: string; surname: string; district?: number } | null;
  /** The delivery note's number. */
  delivery?: string | null;
  /** The sale's bales (ejected ones are dropped here). */
  bales: readonly Bale[];
  deductions: readonly Deduction[];
  /** The grower's payment lines in the sale's pay batch. */
  paymentLines: ReadonlyArray<{ status: string; confirmationRef?: string | null }>;
}

/** A bale with a sale code (not bought) or no price is worth nothing on the sheet. */
export const ticketValue = (b: Pick<Bale, "saleCode" | "priceCents" | "mass">): number => (b.saleCode || !b.priceCents ? 0 : ticketValueCents(b.priceCents, b.mass));

export function paymentStatusText(lines: ReadonlyArray<{ status: string }>): string {
  if (lines.length === 0) return "No payment schedule yet";
  if (lines.every((l) => l.status === "PAID")) return "Paid";
  return lines.some((l) => l.status === "PAID") ? "Partly paid" : "Unpaid";
}

export function buildSalesSheet(i: SalesSheetInput): SalesSheet {
  const tickets: SalesSheetTicket[] = i.bales
    .filter((b) => !b.ejected)
    .sort((a, b) => a.group - b.group || a.lot.localeCompare(b.lot, undefined, { numeric: true }))
    .map((b) => ({
      barcode: b.ticketBarcode ?? b.scaleBarcode,
      group: b.group,
      lot: b.lot,
      buyer: b.buyerCode ?? "—",
      grade: b.buyerGrade ?? "—",
      timbGrade: b.timbGrade ?? "—",
      priceCents: b.priceCents ?? 0,
      mass: b.mass,
      valueCents: ticketValue(b),
      ...(b.saleCode ? { saleCode: b.saleCode } : {}),
    }));
  // A sale processed from a historical import has no bales: its stored value stands.
  const gross = i.sale.historical ? i.sale.historical.usdValueCents : tickets.reduce((a, t) => a + t.valueCents, 0);
  const lines = [...i.deductions].filter((d) => d.saleId === i.sale.id).sort((a, b) => a.sequence - b.sequence);
  const deductionsCents = lines.reduce((a, d) => a + d.amountCents, 0);
  return {
    sale: i.sale,
    growerName: i.grower ? `${i.grower.firstName} ${i.grower.surname}` : i.sale.growerNo,
    ...(i.grower?.district !== undefined ? { district: i.grower.district } : {}),
    ...(i.delivery ? { delivery: i.delivery } : {}),
    gross,
    deductions: lines.map((d) => ({ sequence: d.sequence, source: d.source, creditorName: d.creditorName, description: d.description, amountCents: d.amountCents, currency: d.currency })),
    deductionsCents,
    netCents: gross - deductionsCents,
    tickets,
    paymentStatus: paymentStatusText(i.paymentLines),
    paymentRefs: i.paymentLines.map((l) => l.confirmationRef).filter((r): r is string => Boolean(r)),
  };
}

/** The most sheets one request returns: a sale day is a few hundred growers, never thousands. */
export const MAX_SALES_SHEETS = 1_000;

/** `refNo` / `batchNo` of 0 mean "all" (the form's default, as in the mock). */
export const salesSheetsQuerySchema = z.object({
  saleDate: erpIsoDateSchema,
  sellingPointId: z.string().trim().min(1).max(40),
  refNo: z.coerce.number().int().min(0).default(0),
  batchNo: z.coerce.number().int().min(0).default(0),
});
export type SalesSheetsQuery = z.infer<typeof salesSheetsQuerySchema>;
