import { z } from "zod";
import { Decimal, formatMessage, parseDecimal, type DeductionSource } from "@tobacco/shared";
import type { RuleFailure } from "./receiving";

/**
 * Stop orders and deductions (Manual 07) — the PURE rules. Port of apps/web/src/mock/domain/stop-orders.ts.
 *
 * Documented order of deductions for every balanced sale:
 *   1 statutory & floor charges (grower charges) · 2 internal invoices · 3 merchant loans · 4 TIMB invoices · 5 TIMB stop orders.
 * The balance becomes the grower's payout; the sale moves to Processed and gets a pay batch number.
 *
 * NOT DOCUMENTED (no formula is invented): how each charge is computed (UQ-05), what happens when deductions exceed the sale value
 * (UQ-22 — we cap at the sale value and say so), how pay batch numbers are assigned (UQ-06), what Amount 1/2/3 of a stop order mean
 * (UQ-07 — Amount 1 is treated as the amount to deduct). Floor charges use the ILLUSTRATIVE fixed amounts stored per grower and are
 * flagged as demo amounts on every line they produce.
 */

export const SOURCE_SEQUENCE: Record<DeductionSource, number> = {
  GROWER_CHARGE: 1,
  INTERNAL_INVOICE: 2,
  MERCHANT_LOAN: 3,
  TIMB_INVOICE: 4,
  TIMB_STOP_ORDER: 5,
};

export interface PlanSale {
  id: string;
  refNo: number;
  growerNo: string;
  saleDate: string;
}

export interface PlanCharge {
  code: string;
  name: string;
  creditorCode: string;
  currency: string;
  order: number;
  active: boolean;
  /** The illustrative amount for THIS grower, if any. */
  amountCents?: number | null;
}

export interface PlanInvoice {
  id: string;
  creditorCode: string;
  description: string;
  amountCents: number;
  currency: string;
  status: "OPEN" | "SETTLED";
}

export interface PlanLoan {
  id: string;
  creditorCode: string;
  balanceCents: number;
  currency: string;
  status: "OPEN" | "SETTLED";
}

export interface PlanStopOrder {
  id: string;
  creditorCode: string;
  stopOrderNo: number;
  priority: number;
  amount1Cents: number;
  paidAmountCents: number;
  fileDate: string;
  timbFile: string;
}

export interface PlannedLine {
  source: DeductionSource;
  sequence: number;
  creditorCode: string;
  creditorName: string;
  description: string;
  currency: string;
  amountCents: number;
  isDemoAmount?: boolean;
  /** What the line settles (so the run can update it). */
  ref?: { kind: "invoice" | "loan" | "stopOrder"; id: string };
}

export interface SalePlan {
  saleId: string;
  refNo: number;
  growerNo: string;
  saleDate: string;
  grossCents: number;
  lines: PlannedLine[];
  totalCents: number;
  netCents: number;
  /** True when deductions would exceed the gross value and were limited (UQ-22). */
  capped: boolean;
  warnings: string[];
}

export interface PlanInput {
  sale: PlanSale;
  grossCents: number;
  charges: readonly PlanCharge[];
  /** The grower's invoices, loans and stop orders (the planner picks the open / unpaid ones). */
  invoices: readonly PlanInvoice[];
  loans: readonly PlanLoan[];
  stopOrders: readonly PlanStopOrder[];
  creditorNames: ReadonlyMap<string, string>;
}

/** What Stop Order Processing WOULD deduct for one balanced sale (no mutation). */
export function planSaleDeductions(input: PlanInput): SalePlan {
  const { sale, grossCents: gross } = input;
  const name = (code: string) => input.creditorNames.get(code) ?? `Creditor ${code}`;
  const candidates: PlannedLine[] = [];
  const warnings: string[] = [];

  // 1. Statutory charges and floor charges (grower charges) — illustrative fixed amounts.
  for (const c of [...input.charges].filter((x) => x.active).sort((a, b) => a.order - b.order)) {
    if (!c.amountCents) continue;
    candidates.push({ source: "GROWER_CHARGE", sequence: 1, creditorCode: c.creditorCode, creditorName: c.name, description: c.name, currency: c.currency, amountCents: c.amountCents, isDemoAmount: true });
  }

  // 2. Internal invoices
  for (const inv of input.invoices.filter((i) => i.status === "OPEN")) {
    if (inv.currency !== "USD") {
      warnings.push(`Internal invoice ${inv.id} is in ${inv.currency}; only USD deductions are posted in Phase 1.`);
      continue;
    }
    candidates.push({ source: "INTERNAL_INVOICE", sequence: 2, creditorCode: inv.creditorCode, creditorName: name(inv.creditorCode), description: inv.description, currency: inv.currency, amountCents: inv.amountCents, ref: { kind: "invoice", id: inv.id } });
  }

  // 3. Merchant loans
  for (const loan of input.loans.filter((l) => l.status === "OPEN")) {
    if (loan.currency !== "USD") {
      warnings.push(`Merchant loan ${loan.id} is in ${loan.currency}; only USD deductions are posted in Phase 1.`);
      continue;
    }
    candidates.push({ source: "MERCHANT_LOAN", sequence: 3, creditorCode: loan.creditorCode, creditorName: name(loan.creditorCode), description: `Merchant loan ${loan.id}`, currency: loan.currency, amountCents: loan.balanceCents, ref: { kind: "loan", id: loan.id } });
  }

  // 4. TIMB invoices — not modelled (no documented source/format).

  // 5. TIMB stop orders. The date in the stop-order file name links stop orders to that day's sales (Manual 07).
  const stopOrders = input.stopOrders.filter((s) => s.paidAmountCents < s.amount1Cents).sort((a, b) => a.priority - b.priority || a.stopOrderNo - b.stopOrderNo);
  for (const so of stopOrders) {
    if (so.fileDate !== sale.saleDate) {
      warnings.push(`${formatMessage("STOP_NOT_DEDUCTED")}: ${so.timbFile} is dated ${so.fileDate} but sale ${sale.refNo} is ${sale.saleDate} — import the file for the correct day, then process again.`);
      continue;
    }
    candidates.push({
      source: "TIMB_STOP_ORDER",
      sequence: 5,
      creditorCode: so.creditorCode,
      creditorName: name(so.creditorCode),
      description: `Stop order #${so.stopOrderNo}`,
      currency: "USD",
      amountCents: so.amount1Cents - so.paidAmountCents,
      ref: { kind: "stopOrder", id: so.id },
    });
  }

  // Cap at the gross value (UQ-22: behaviour when deductions exceed the value is undocumented).
  let remaining = gross;
  let capped = false;
  const lines: PlannedLine[] = [];
  for (const c of candidates) {
    const amount = Math.min(c.amountCents, Math.max(remaining, 0));
    if (amount < c.amountCents) {
      capped = true;
      warnings.push(`Deduction “${c.description}” for ${sale.growerNo} limited to ${(amount / 100).toFixed(2)} of ${(c.amountCents / 100).toFixed(2)} because deductions cannot exceed the sale value (UQ-22: undocumented).`);
    }
    if (amount <= 0) continue;
    remaining -= amount;
    lines.push({ ...c, amountCents: amount });
  }
  const total = lines.reduce((a, l) => a + l.amountCents, 0);
  return { saleId: sale.id, refNo: sale.refNo, growerNo: sale.growerNo, saleDate: sale.saleDate, grossCents: gross, lines, totalCents: total, netCents: gross - total, capped, warnings };
}

// ── settling what was deducted ──────────────────────────────────
/** An invoice's remaining amount and status after `deducted` was taken. */
export const settleInvoice = (amountCents: number, deducted: number) => {
  const left = amountCents - deducted;
  return { amountCents: left, status: left <= 0 ? ("SETTLED" as const) : ("OPEN" as const) };
};

/** A loan's remaining balance and status after `deducted` was taken. */
export const settleLoan = (balanceCents: number, deducted: number) => {
  const left = balanceCents - deducted;
  return { balanceCents: left, status: left <= 0 ? ("SETTLED" as const) : ("OPEN" as const) };
};

// ── the run's preconditions and checklist ───────────────────────
export const latestDate = (dates: readonly string[]): string => [...dates].sort().at(-1)!;

/** Sale dates that have no posted Start of Day with a positive exchange rate. `rateByDate` holds the POSTED rates. */
export const datesWithoutRate = (dates: readonly string[], rateByDate: ReadonlyMap<string, string>): string[] => [...new Set(dates)].sort().filter((d) => !(Number(rateByDate.get(d)) > 0));

/**
 * "Stop Order Processing" wizard (Manual 07, Step 3). Checks, in order: pending approvals → Start of Day with an exchange rate for
 * every sale date → at least one Balanced sale. `null` = may run.
 */
export function checkProcessingPreconditions(p: { pendingApprovals: number; balancedSaleDates: readonly string[]; rateByDate: ReadonlyMap<string, string> }): RuleFailure | null {
  if (p.pendingApprovals > 0) return { key: "PENDING_APPROVALS", params: { count: p.pendingApprovals } };
  if (datesWithoutRate(p.balancedSaleDates, p.rateByDate).length > 0) return { key: "NO_EXCHANGE_RATE" };
  if (p.balancedSaleDates.length === 0) return { key: "NO_BALANCED_SALES" };
  return null;
}

export interface ProcessingChecklist {
  sellingPointId: string;
  balancedSaleIds: string[];
  saleDates: string[];
  datesWithoutRate: string[];
  pendingApprovals: number;
  stopOrderFileImported: boolean;
  stopOrdersForDates: number;
  plans: SalePlan[];
  warnings: string[];
  blockers: string[];
  totals: { grossCents: number; deductionsCents: number; netCents: number };
}

export function buildChecklist(p: { sellingPointId: string; plans: readonly SalePlan[]; pendingApprovals: number; rateByDate: ReadonlyMap<string, string>; stopOrdersForDates: number }): ProcessingChecklist {
  const saleDates = [...new Set(p.plans.map((x) => x.saleDate))].sort();
  const missing = datesWithoutRate(saleDates, p.rateByDate);
  const blockers: string[] = [];
  if (p.pendingApprovals > 0) blockers.push(formatMessage("PENDING_APPROVALS", { count: p.pendingApprovals }));
  if (missing.length > 0) blockers.push(formatMessage("NO_EXCHANGE_RATE"));
  if (p.plans.length === 0) blockers.push(formatMessage("NO_BALANCED_SALES"));
  return {
    sellingPointId: p.sellingPointId,
    balancedSaleIds: p.plans.map((x) => x.saleId),
    saleDates,
    datesWithoutRate: missing,
    pendingApprovals: p.pendingApprovals,
    stopOrderFileImported: p.stopOrdersForDates > 0,
    stopOrdersForDates: p.stopOrdersForDates,
    plans: [...p.plans],
    warnings: p.plans.flatMap((x) => x.warnings),
    blockers,
    totals: { grossCents: p.plans.reduce((a, x) => a + x.grossCents, 0), deductionsCents: p.plans.reduce((a, x) => a + x.totalCents, 0), netCents: p.plans.reduce((a, x) => a + x.netCents, 0) },
  };
}

// ── money and request schemas ───────────────────────────────────
/** Largest amount an invoice or loan may carry (keeps whole cents inside a 32-bit column). */
export const MAX_DEBT_CENTS = 1_000_000_000;

/** "25.50" → 2550. Null when it is not a positive decimal or is larger than `MAX_DEBT_CENTS`. */
export function usdTextToCents(text: string): number | null {
  const d = parseDecimal(text);
  if (!d || d.lte(0)) return null;
  const cents = d.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return cents.lte(0) || cents.gt(MAX_DEBT_CENTS) ? null : cents.toNumber();
}

const growerNo = z.string().trim().min(1, "Grower number is required").max(20);
const creditorCode = z.string().trim().min(1, "Creditor is required").max(20);

export const addInternalInvoiceBodySchema = z.object({ growerNo, creditorCode, description: z.string().max(200), amount: z.string().max(30) });
export type AddInternalInvoiceBody = z.infer<typeof addInternalInvoiceBodySchema>;

export const addMerchantLoanBodySchema = z.object({ growerNo, creditorCode, balance: z.string().max(30) });
export type AddMerchantLoanBody = z.infer<typeof addMerchantLoanBodySchema>;

export const saveGrowerChargeBodySchema = z.object({ name: z.string().max(80), order: z.number().int().min(0).max(1000), active: z.boolean() });
export type SaveGrowerChargeBody = z.infer<typeof saveGrowerChargeBodySchema>;

export const runProcessingBodySchema = z.object({ sellingPointId: z.string().trim().min(1).max(20) });
export type RunProcessingBody = z.infer<typeof runProcessingBodySchema>;
