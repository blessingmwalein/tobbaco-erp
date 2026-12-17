import { z } from "zod";
import { Decimal, centsToDecimalString, parseDecimal, type PaymentLineStatus, type PaymentScheduleStatus } from "@tobacco/shared";
import { erpIsoDateSchema } from "./registers";
import type { RuleFailure } from "./receiving";

/**
 * Grower payment (Manual 08) — the PURE rules. Port of apps/web/src/mock/domain/payments.ts.
 *
 * SAFEGUARDS (brief Part 5, Module 10):
 *  - Downloading a CSV NEVER marks growers paid.
 *  - A line becomes PAID only through a verified confirmation (reference + the exact scheduled amount), audited.
 *  - CloudPay is a MOCK here: it records "submitted (mock — nothing sent)" and never marks anything paid.
 *  - Schedules and payment transactions are never edited or deleted — corrections are new transactions.
 *  - Duplicate schedules for the same pay batch + currency are refused.
 *
 * NOT DOCUMENTED (nothing invented): how a grower's net is split between USD and local currency (UQ-04) — a USD schedule pays the USD
 * net, a local-currency schedule pays that net converted at the Start-of-Day rate, shown as UNVERIFIED; the bank CSV's Transaction_Type,
 * Debit_Account and Company_Name values (settings); the date format; how payments are confirmed (UQ-23).
 */

/** The 13 documented bank-file columns, in order (Manual 08, Step 2). */
export const BANK_CSV_COLUMNS = ["Transaction_Type", "Beneficiary", "Currency", "Credit_Account", "transaction_date", "Amount", "Debit_Account", "Company_Name", "Batch_Reference", "Transaction_Id", "Bank_Code", "Bank", "Branch_Code"] as const;

/** A refusal is either a catalogue message (verbatim) or a plain sentence. */
export type PaymentRefusal = RuleFailure | { text: string };

/** Schedule status derived from its lines. */
export function deriveScheduleStatus(lineStatuses: readonly PaymentLineStatus[]): PaymentScheduleStatus {
  if (lineStatuses.length === 0) return "GENERATED";
  const paid = lineStatuses.filter((s) => s === "PAID").length;
  if (paid === lineStatuses.length) return "PAID";
  if (paid > 0) return "PARTIALLY_PAID";
  if (lineStatuses.some((s) => s === "SUBMITTED")) return "SUBMITTED";
  if (lineStatuses.every((s) => s === "FAILED")) return "FAILED";
  return "GENERATED";
}

/** A sale's net payout: its gross value less every deduction posted against it. */
export const saleNetCents = (grossCents: number, deductionCents: readonly number[]): number => grossCents - deductionCents.reduce((a, d) => a + d, 0);

// ── generating a schedule ───────────────────────────────────────
export interface PaymentSale {
  id: string;
  growerNo: string;
  payBatchNo: number;
  netCents: number;
}

export interface BankAccountInfo {
  accountName: string;
  accountNo: string;
  bankCode: string;
  bankName: string;
  branchCode: string;
}

export interface ExistingSchedule {
  payBatchNo: number;
  currency: string;
  status: PaymentScheduleStatus;
  ref: string;
}

export interface PlanScheduleInput {
  invoicesDate: string;
  /** 0 = every unpaid processed sale on that date. */
  batchNo: number;
  /** Already upper-cased. */
  currency: string;
  localCurrency: string;
  hasReceivingSaleDate: boolean;
  /** The POSTED Start of Day for the date, if any. */
  startOfDay: { exchangeRate: string } | null;
  /** PROCESSED sales of the selling point and date that carry a pay batch number. */
  candidateSales: readonly PaymentSale[];
  existing: readonly ExistingSchedule[];
  /** The growers' bank accounts IN THIS CURRENCY. */
  accounts: ReadonlyMap<string, BankAccountInfo>;
  growerNames: ReadonlyMap<string, string>;
  settings: { debitAccount: string; companyName: string; transactionType: string };
}

export interface PlannedPaymentLine {
  id: string;
  growerNo: string;
  beneficiary: string;
  currency: string;
  creditAccount: string;
  amountCents: number;
  debitAccount: string;
  companyName: string;
  batchReference: string;
  transactionId: string;
  bankCode: string;
  bank: string;
  branchCode: string;
  transactionType: string;
  transactionDate: string;
}

export interface PlannedSchedule {
  id: string;
  ref: string;
  payBatchNo: number;
  currency: string;
  invoicesDate: string;
  csvFilename: string;
  lines: PlannedPaymentLine[];
  excluded: Array<{ growerNo: string; name: string; reason: string }>;
}

export type SchedulePlan = { ok: true; schedules: PlannedSchedule[]; excluded: Array<{ growerNo: string; name: string; reason: string; payBatchNo: number }> } | { ok: false; refusal: PaymentRefusal };

const refuse = (refusal: PaymentRefusal): SchedulePlan => ({ ok: false, refusal });

/** Documented checks, in order; then one schedule per unpaid pay batch. All-or-nothing: any refusal produces no schedule at all. */
export function planPaymentSchedule(input: PlanScheduleInput): SchedulePlan {
  const { currency } = input;
  if (currency !== "USD" && currency !== input.localCurrency) return refuse({ text: `Currency must be USD or ${input.localCurrency}.` });
  if (!input.hasReceivingSaleDate) return refuse({ key: "PAY_NO_SALE_DATE" });
  if (!input.startOfDay) return refuse({ key: "PAY_NO_SOD" });

  const candidates = input.candidateSales.filter((s) => input.batchNo === 0 || s.payBatchNo === input.batchNo);
  const batches = [...new Set(candidates.map((s) => s.payBatchNo))].sort((a, b) => a - b);
  const open: number[] = [];
  for (const no of batches) {
    const existing = input.existing.find((s) => s.payBatchNo === no && s.currency === currency && s.status !== "FAILED");
    if (existing) {
      if (input.batchNo !== 0) return refuse({ text: `A ${currency} payment schedule for pay batch ${no} already exists (${existing.ref}). Open it from Payments — duplicate schedules are not created.` });
      continue;
    }
    open.push(no);
  }
  if (open.length === 0) return refuse({ key: "PAY_NO_UNPAID" });

  const schedules: PlannedSchedule[] = [];
  const excludedAll: Array<{ growerNo: string; name: string; reason: string; payBatchNo: number }> = [];
  const cur = currency.toLowerCase();

  for (const batchNo of open) {
    const byGrower = new Map<string, PaymentSale[]>();
    for (const s of candidates.filter((x) => x.payBatchNo === batchNo)) byGrower.set(s.growerNo, [...(byGrower.get(s.growerNo) ?? []), s]);

    // A schedule whose lines all failed is not "live" (see above) and may be generated again — but its id and reference are unique, so
    // every further attempt gets its own suffix (PSCH-1001-USD, PSCH-1001-USD-R2, …) and its bank transaction ids differ too.
    const attempt = 1 + input.existing.filter((s) => s.payBatchNo === batchNo && s.currency === currency && s.status === "FAILED").length;
    const idTag = attempt === 1 ? "" : `-r${attempt}`;
    const refTag = attempt === 1 ? "" : `-R${attempt}`;
    const scheduleId = `psch-${batchNo}-${cur}${idTag}`;
    const lines: PlannedPaymentLine[] = [];
    const excluded: PlannedSchedule["excluded"] = [];
    let n = 0;
    for (const [growerNo, sales] of byGrower) {
      const name = input.growerNames.get(growerNo) ?? growerNo;
      const exclude = (reason: string) => {
        excluded.push({ growerNo, name, reason });
        excludedAll.push({ growerNo, name, reason, payBatchNo: batchNo });
      };
      const account = input.accounts.get(growerNo);
      if (!account) {
        exclude(`No ${currency} bank account on file`);
        continue;
      }
      const netUsdCents = sales.reduce((a, s) => a + s.netCents, 0);
      // UQ-04: USD schedule = USD net; local schedule = net converted at the Start-of-Day rate (decimal, half-up) — UNVERIFIED.
      const amountCents = currency === "USD" ? netUsdCents : new Decimal(netUsdCents).mul(input.startOfDay.exchangeRate).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
        exclude("Net payout is zero or negative");
        continue;
      }
      n += 1;
      lines.push({
        id: `pline-${batchNo}-${cur}${idTag}-${n}`,
        growerNo,
        beneficiary: account.accountName,
        currency,
        creditAccount: account.accountNo,
        amountCents,
        debitAccount: input.settings.debitAccount,
        companyName: input.settings.companyName,
        batchReference: String(batchNo),
        transactionId: `${batchNo}-${currency}${refTag}-${n}`,
        bankCode: account.bankCode,
        bank: account.bankName,
        branchCode: account.branchCode,
        transactionType: input.settings.transactionType,
        transactionDate: input.invoicesDate,
      });
    }
    if (lines.length === 0) {
      return refuse({ text: `No growers in pay batch ${batchNo} have a ${currency} bank account, so the schedule would only contain the header row (Manual 08 open item 2). Load grower banking details first.` });
    }
    schedules.push({ id: scheduleId, ref: `PSCH-${batchNo}-${currency}${refTag}`, payBatchNo: batchNo, currency, invoicesDate: input.invoicesDate, csvFilename: `payment_schedule_${batchNo}_${currency}${attempt === 1 ? "" : `_r${attempt}`}.csv`, lines, excluded });
  }
  return { ok: true, schedules, excluded: excludedAll };
}

// ── the bank file ───────────────────────────────────────────────
export interface CsvLine {
  transactionType: string;
  beneficiary: string;
  currency: string;
  creditAccount: string;
  transactionDate: string;
  amountCents: number;
  debitAccount: string;
  companyName: string;
  batchReference: string;
  transactionId: string;
  bankCode: string;
  bank: string;
  branchCode: string;
}

export const bankCsvRows = (lines: readonly CsvLine[]): string[][] =>
  lines.map((l) => [l.transactionType, l.beneficiary, l.currency, l.creditAccount, l.transactionDate, centsToDecimalString(l.amountCents), l.debitAccount, l.companyName, l.batchReference, l.transactionId, l.bankCode, l.bank, l.branchCode]);

/** RFC 4180: a cell with a comma, quote or line break is quoted, quotes doubled; rows end CRLF. */
export function toCsvText(headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// ── submitting, confirming, failing ─────────────────────────────
/** Lines a CloudPay submission would include. */
export const submittableLines = <T extends { status: PaymentLineStatus }>(lines: readonly T[]): T[] => lines.filter((l) => l.status === "PENDING" || l.status === "FAILED");

export type ConfirmationCheck = { ok: true; cents: number; reference: string } | { ok: false; message: string };

/** The ONLY way a line becomes PAID: reference + the exact scheduled amount, the reference never used before. */
export function checkConfirmation(line: { status: PaymentLineStatus; amountCents: number; currency: string }, referenceRaw: string, amountText: string, referenceUsedElsewhere: boolean): ConfirmationCheck {
  if (line.status === "PAID") return { ok: false, message: "This payment is already confirmed." };
  const reference = referenceRaw.trim();
  if (reference.length < 3) return { ok: false, message: "Bank/CloudPay confirmation reference is required (at least 3 characters)." };
  const amount = parseDecimal(amountText);
  if (!amount) return { ok: false, message: "Amount must be a decimal like 499.43." };
  const cents = amount.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  if (cents !== line.amountCents) {
    return { ok: false, message: `Confirmed amount ${amount.toFixed(2)} does not match the scheduled amount ${centsToDecimalString(line.amountCents)} ${line.currency}. Record a failure or check the bank confirmation.` };
  }
  if (referenceUsedElsewhere) return { ok: false, message: `Confirmation reference ${reference} has already been used for another payment.` };
  return { ok: true, cents, reference };
}

export function checkFailure(line: { status: PaymentLineStatus }, reasonRaw: string): { ok: true; reason: string } | { ok: false; message: string } {
  if (line.status === "PAID") return { ok: false, message: "A confirmed payment cannot be marked failed. Record a correction instead." };
  const reason = reasonRaw.trim();
  if (reason.length < 3) return { ok: false, message: "A failure reason is required (at least 3 characters)." };
  return { ok: true, reason };
}

// ── request schemas ─────────────────────────────────────────────
export const generateScheduleBodySchema = z.object({
  invoicesDate: erpIsoDateSchema,
  sellingPointId: z.string().trim().min(1).max(20),
  /** 0 = every unpaid processed sale on that date. */
  batchNo: z.number().int().min(0).max(1_000_000_000),
  currency: z.string().trim().min(1).max(10).transform((c) => c.toUpperCase()),
});
export type GenerateScheduleBody = z.infer<typeof generateScheduleBodySchema>;

export const confirmPaymentBodySchema = z.object({ reference: z.string().max(100), amount: z.string().max(30) });
export type ConfirmPaymentBody = z.infer<typeof confirmPaymentBodySchema>;

export const recordFailureBodySchema = z.object({ reason: z.string().max(500) });
export type RecordFailureBody = z.infer<typeof recordFailureBodySchema>;
