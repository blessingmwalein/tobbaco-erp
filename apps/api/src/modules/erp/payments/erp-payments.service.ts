import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@prisma/client";
import { formatMessage, type ErpPaymentsSnapshot, type PaymentSchedule, type PaymentScheduleLine } from "@tobacco/shared";
import {
  BANK_CSV_COLUMNS,
  bankCsvRows,
  checkConfirmation,
  checkFailure,
  deriveScheduleStatus,
  grossValueCents,
  planPaymentSchedule,
  saleNetCents,
  submittableLines,
  toCsvText,
  type ConfirmPaymentBody,
  type GenerateScheduleBody,
  type PaymentSale,
  type RecordFailureBody,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { ENV, type Env } from "../../../config/env";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { assertSellingPoint } from "../common/selling-point";
import { dateColumn, lineSequence, toPaymentLine, toPaymentSchedule, toPaymentTransaction } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/**
 * Grower payment (Manual 08). Server side of apps/web/src/mock/domain/payments.ts; every rule is pure (`@tobacco/validation`,
 * erp/payments.ts). THIS PREPARES PAYMENTS TO REAL PEOPLE, so:
 *  - downloading the bank CSV never marks anyone paid; a line becomes PAID only through `confirm` (reference + the exact scheduled
 *    amount; a reference proves ONE payment — a unique index refuses a second use);
 *  - every operation on a schedule runs in one transaction with the schedule row locked, so two people can never confirm, fail or submit
 *    lines of the same schedule at once, and a status always follows its lines;
 *  - one live schedule per pay batch + currency, held by a unique index as well as a check;
 *  - payment history is append-only (database trigger); schedules are never deleted;
 *  - bank account numbers are shown in full only to staff who handle payments, and never written to the audit trail;
 *  - CloudPay is NOT integrated: the mock "submission" is refused in production, because a "Submitted" status where nothing was sent
 *    would mislead. Nothing here ever sends a payment instruction to a bank.
 * Not ported: the mock's bell notification when a payment fails.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;
const SNAPSHOT_SCHEDULES = 2_000;
const SNAPSHOT_TRANSACTIONS = 20_000;
const IN_CHUNK = 5_000;

/** Who may see full bank account numbers (payment data). */
const BANK_VIEWERS = ["growers.edit-bank", "payments.generate-schedule", "payments.export", "payments.confirm-payment"] as const;
const mayViewBank = (p: StaffPrincipal) => BANK_VIEWERS.some((k) => p.permissions.has(k));

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};
const loadByKeys = async <T>(keys: string[], query: (chunk: string[]) => Promise<T[]>): Promise<T[]> => (await Promise.all(chunks(keys, IN_CHUNK).map(query))).flat();
const duplicateMessage = (currency: string) => `A ${currency} payment schedule for this pay batch already exists. Open it from Payments — duplicate schedules are not created.`;

type TxKind = "SCHEDULE_GENERATED" | "CSV_DOWNLOADED" | "CLOUDPAY_SUBMITTED_MOCK" | "CONFIRMED" | "FAILED" | "RECONCILED_NOTE";

@Injectable()
export class ErpPaymentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private recordTx = (db: Pick<PrismaClient, "paymentTransaction">, actor: StaffPrincipal, tx: { scheduleId: string; lineId?: string; kind: TxKind; reference?: string; amountCents?: number; note: string }) =>
    db.paymentTransaction.create({ data: { scheduleId: tx.scheduleId, lineId: tx.lineId ?? null, kind: tx.kind, userId: actor.id, reference: tx.reference ?? null, amountCents: tx.amountCents === undefined ? null : BigInt(tx.amountCents), note: tx.note } });

  /** Locks the schedule row (every change to a schedule or its lines goes through this), then reads it with its lines in order. */
  private async lockedSchedule(tx: Tx, actor: StaffPrincipal, id: string) {
    const found = await tx.paymentSchedule.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw notFoundText("Payment schedule not found");
    await tx.$queryRaw`SELECT id FROM payment_schedules WHERE id = ${id} FOR UPDATE`;
    const schedule = await tx.paymentSchedule.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    assertSellingPoint(actor, schedule.sellingPointId);
    return { ...schedule, lines: [...schedule.lines].sort((a, b) => lineSequence(a.id) - lineSequence(b.id)) };
  }

  /** Locks the schedule that owns a line, then reads the line. */
  private async lockedLine(tx: Tx, actor: StaffPrincipal, lineId: string) {
    const found = await tx.paymentScheduleLine.findUnique({ where: { id: lineId }, select: { scheduleId: true } });
    if (!found) throw notFoundText("Payment line not found");
    const schedule = await this.lockedSchedule(tx, actor, found.scheduleId);
    const line = schedule.lines.find((l) => l.id === lineId);
    if (!line) throw notFoundText("Payment line not found");
    return { schedule, line };
  }

  /** A schedule's status always follows its lines. */
  private async recompute(tx: Tx, scheduleId: string): Promise<void> {
    const lines = await tx.paymentScheduleLine.findMany({ where: { scheduleId }, select: { status: true } });
    await tx.paymentSchedule.update({ where: { id: scheduleId }, data: { status: deriveScheduleStatus(lines.map((l) => l.status)) } });
  }

  // ── reads ─────────────────────────────────────────────────────────────
  async snapshot(actor: StaffPrincipal): Promise<ErpPaymentsSnapshot> {
    // Never refuses a signed-in user (the web waits for this before it opens); staff outside this step of the chain get nothing.
    if (!inSnapshotAudience(actor, "payments")) return { schedules: [], lines: [], transactions: [] };
    const scope = actor.sellingPointIds.length > 0 ? { sellingPointId: { in: actor.sellingPointIds } } : {};
    const w = this.settings.workingWindow(); // recent days plus every schedule not fully paid (ERP_FLOOR_WINDOW_DAYS)
    const schedules = await this.prisma.paymentSchedule.findMany({ where: { ...scope, OR: [{ invoicesDate: { gte: w.fromDate } }, { status: { not: "PAID" } }] }, orderBy: [{ payBatchNo: "desc" }, { currency: "asc" }], take: SNAPSHOT_SCHEDULES });
    const ids = schedules.map((s) => s.id);
    const [lines, transactions] = await Promise.all([
      loadByKeys(ids, (c) => this.prisma.paymentScheduleLine.findMany({ where: { scheduleId: { in: c } } })),
      loadByKeys(ids, (c) => this.prisma.paymentTransaction.findMany({ where: { scheduleId: { in: c } }, orderBy: { at: "desc" }, take: SNAPSHOT_TRANSACTIONS })),
    ]);
    const maskAccount = !mayViewBank(actor);
    return {
      schedules: schedules.map(toPaymentSchedule),
      lines: lines.sort((a, b) => a.scheduleId.localeCompare(b.scheduleId) || lineSequence(a.id) - lineSequence(b.id)).map((l) => toPaymentLine(l, { maskAccount })),
      transactions: transactions.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, SNAPSHOT_TRANSACTIONS).map(toPaymentTransaction),
    };
  }

  // ── generate ──────────────────────────────────────────────────────────
  async generate(actor: StaffPrincipal, body: GenerateScheduleBody, meta: RequestMeta): Promise<{ schedules: PaymentSchedule[]; excluded: Array<{ growerNo: string; name: string; reason: string; payBatchNo: number }> }> {
    assertSellingPoint(actor, body.sellingPointId);
    const settings = await this.settings.values();
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('erp-payment-schedule'))`;
        const date = dateColumn(body.invoicesDate);
        const [saleDate, sod, sales] = await Promise.all([
          tx.receivingSaleDate.findFirst({ where: { sellingPointId: body.sellingPointId, date }, select: { id: true } }),
          tx.startOfDay.findFirst({ where: { sellingPointId: body.sellingPointId, sellingDate: date, status: "POSTED" } }),
          tx.sale.findMany({ where: { sellingPointId: body.sellingPointId, saleDate: date, status: "PROCESSED", payBatchNo: { not: null } } }),
        ]);

        // Net per sale = gross value − every deduction posted against it.
        const saleIds = sales.map((s) => s.id);
        const [bales, deductions] = await Promise.all([
          loadByKeys(saleIds, (c) => tx.floorBale.findMany({ where: { saleId: { in: c }, ejected: false, ticketBarcode: { not: null } }, select: { saleId: true, ticketBarcode: true, mass: true, priceCents: true, saleCode: true } })),
          loadByKeys(saleIds, (c) => tx.deduction.findMany({ where: { saleId: { in: c } }, select: { saleId: true, amountCents: true } })),
        ]);
        const candidateSales: PaymentSale[] = sales.map((s) => ({
          id: s.id,
          growerNo: s.growerNo,
          payBatchNo: s.payBatchNo!,
          netCents: saleNetCents(
            grossValueCents(bales.filter((b) => b.saleId === s.id).map((b) => ({ ticketBarcode: b.ticketBarcode!, mass: b.mass, priceCents: b.priceCents, saleCode: b.saleCode }))),
            deductions.filter((d) => d.saleId === s.id).map((d) => d.amountCents),
          ),
        }));

        const growers = [...new Set(sales.map((s) => s.growerNo))];
        const batchNos = [...new Set(sales.map((s) => s.payBatchNo!))];
        const [existing, accounts, names] = await Promise.all([
          tx.paymentSchedule.findMany({ where: { payBatchNo: { in: batchNos }, currency: body.currency }, select: { payBatchNo: true, currency: true, status: true, ref: true } }),
          loadByKeys(growers, (c) => tx.growerBankAccount.findMany({ where: { growerNo: { in: c }, currency: body.currency } })),
          loadByKeys(growers, (c) => tx.grower.findMany({ where: { growerNo: { in: c } }, select: { growerNo: true, firstName: true, surname: true } })),
        ]);

        const plan = planPaymentSchedule({
          invoicesDate: body.invoicesDate,
          batchNo: body.batchNo,
          currency: body.currency,
          localCurrency: settings.localCurrencyCode,
          hasReceivingSaleDate: saleDate !== null,
          startOfDay: sod ? { exchangeRate: sod.exchangeRate.toString() } : null,
          candidateSales,
          existing: existing,
          accounts: new Map(accounts.map((a) => [a.growerNo, { accountName: a.accountName, accountNo: a.accountNo, bankCode: a.bankCode, bankName: a.bankName, branchCode: a.branchCode }])),
          growerNames: new Map(names.map((g) => [g.growerNo, `${g.firstName} ${g.surname}`])),
          settings: { debitAccount: settings.debitAccount, companyName: settings.companyName, transactionType: settings.bankCsvTransactionType },
        });
        if (!plan.ok) throw "key" in plan.refusal ? fail(plan.refusal.key, plan.refusal.params ?? {}) : failText(plan.refusal.text);

        const created: PaymentSchedule[] = [];
        for (const sch of plan.schedules) {
          const row = await tx.paymentSchedule.create({
            data: { id: sch.id, ref: sch.ref, payBatchNo: sch.payBatchNo, currency: sch.currency, invoicesDate: date, sellingPointId: body.sellingPointId, status: "GENERATED", generatedBy: actor.id, excluded: sch.excluded as unknown as Prisma.InputJsonValue, csvFilename: sch.csvFilename },
          });
          await tx.paymentScheduleLine.createMany({
            data: sch.lines.map((l) => ({ id: l.id, scheduleId: sch.id, growerNo: l.growerNo, beneficiary: l.beneficiary, currency: l.currency, creditAccount: l.creditAccount, amountCents: BigInt(l.amountCents), debitAccount: l.debitAccount, companyName: l.companyName, batchReference: l.batchReference, transactionId: l.transactionId, bankCode: l.bankCode, bank: l.bank, branchCode: l.branchCode, transactionType: l.transactionType, transactionDate: date })),
          });
          await this.recordTx(tx, actor, { scheduleId: sch.id, kind: "SCHEDULE_GENERATED", note: `Schedule generated: ${sch.lines.length} payment line(s), ${sch.excluded.length} grower(s) left out` });
          await this.audit.record(tx, actor, { action: "payments.generate-schedule", entityType: "PaymentSchedule", entityId: sch.id, entityRef: sch.ref, next: { lines: sch.lines.length, excluded: sch.excluded.length, totalCents: sch.lines.reduce((a, l) => a + l.amountCents, 0) } }, meta);
          created.push(toPaymentSchedule(row));
        }
        return { schedules: created, excluded: plan.excluded };
      }, TX_OPTIONS);
    } catch (e) {
      // Two accountants generating the same schedule at once: the unique index lets one through.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(duplicateMessage(body.currency));
      throw e;
    }
  }

  // ── the bank file ─────────────────────────────────────────────────────
  /** Records that the bank CSV was downloaded and returns it. Deliberately does NOT change any payment status (Manual 08). */
  async downloadCsv(actor: StaffPrincipal, scheduleId: string, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const schedule = await this.lockedSchedule(tx, actor, scheduleId);
      const downloads = schedule.csvDownloads + 1;
      await tx.paymentSchedule.update({ where: { id: scheduleId }, data: { csvDownloads: downloads } });
      await this.recordTx(tx, actor, { scheduleId, kind: "CSV_DOWNLOADED", note: `Bank CSV ${schedule.csvFilename} downloaded. Growers are NOT marked paid.` });
      await this.audit.record(tx, actor, { action: "payments.export", entityType: "PaymentSchedule", entityId: scheduleId, entityRef: schedule.ref, next: { downloads, lines: schedule.lines.length } }, meta);
      const rows = bankCsvRows(schedule.lines.map((l) => ({ ...l, amountCents: Number(l.amountCents), transactionDate: isoDay(l.transactionDate) })));
      return { filename: schedule.csvFilename, headers: [...BANK_CSV_COLUMNS], rows, csv: toCsvText(BANK_CSV_COLUMNS, rows), message: formatMessage("PAY_CSV_NOT_PAID") };
    }, TX_OPTIONS);
  }

  /**
   * MOCK of the CloudPay submission. Nothing is sent anywhere, so it is refused in production (a "Submitted" status where nothing was
   * sent would mislead). In development the lines move to SUBMITTED (never PAID) and become PAID only through a recorded confirmation.
   */
  async submitMock(actor: StaffPrincipal, scheduleId: string, meta: RequestMeta): Promise<{ submitted: number; message: string }> {
    if (this.env.NODE_ENV === "production") throw failText("CloudPay is not connected, so payments cannot be submitted from here. Download the bank CSV and record the bank's confirmation for each payment.", undefined, 403);
    return this.prisma.$transaction(async (tx) => {
      const schedule = await this.lockedSchedule(tx, actor, scheduleId);
      const lines = submittableLines(schedule.lines);
      if (lines.length === 0) throw failText("There are no unpaid lines on this schedule to submit.");
      await tx.paymentScheduleLine.updateMany({ where: { id: { in: lines.map((l) => l.id) } }, data: { status: "SUBMITTED", failureReason: null } });
      for (const l of lines) await this.recordTx(tx, actor, { scheduleId, lineId: l.id, kind: "CLOUDPAY_SUBMITTED_MOCK", amountCents: Number(l.amountCents), note: "MOCK — no payment instruction was sent to CloudPay or any bank. Awaiting a recorded confirmation." });
      await this.recompute(tx, scheduleId);
      await this.audit.record(tx, actor, { action: "payments.cloudpay-mock", entityType: "PaymentSchedule", entityId: scheduleId, entityRef: schedule.ref, next: { lines: lines.length, mock: true } }, meta);
      return { submitted: lines.length, message: formatMessage("PAY_CLOUDPAY_MOCK") };
    }, TX_OPTIONS);
  }

  // ── confirming and failing ────────────────────────────────────────────
  /** The ONLY way a line becomes PAID: an explicit, audited, verified confirmation. */
  async confirm(actor: StaffPrincipal, lineId: string, body: ConfirmPaymentBody, meta: RequestMeta): Promise<PaymentScheduleLine> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const { schedule, line } = await this.lockedLine(tx, actor, lineId);
        const reference = body.reference.trim();
        const used = reference.length >= 3 && (await tx.paymentScheduleLine.count({ where: { confirmationRef: reference, id: { not: lineId } } })) > 0;
        const check = checkConfirmation({ status: line.status, amountCents: Number(line.amountCents), currency: line.currency }, body.reference, body.amount, used);
        if (!check.ok) throw failText(check.message);

        const paid = await tx.paymentScheduleLine.update({ where: { id: lineId }, data: { status: "PAID", confirmationRef: check.reference, confirmedAt: new Date(), confirmedBy: actor.id, failureReason: null } });
        // Link the payment reference to the grower's sales in that pay batch (Salesmaster USD / local payment refs).
        await tx.sale.updateMany({ where: { payBatchNo: schedule.payBatchNo, growerNo: line.growerNo }, data: line.currency === "USD" ? { usdPaymentRef: check.reference } : { zwgPaymentRef: check.reference } });
        await this.recordTx(tx, actor, { scheduleId: schedule.id, lineId, kind: "CONFIRMED", reference: check.reference, amountCents: check.cents, note: "Bank confirmation recorded" });
        await this.recompute(tx, schedule.id);
        await this.audit.record(tx, actor, { action: "payments.confirm-payment", entityType: "PaymentScheduleLine", entityId: lineId, entityRef: `${line.growerNo} · ${line.transactionId}`, previous: { status: line.status }, next: { status: "PAID", reference: check.reference, amountCents: check.cents } }, meta);
        return toPaymentLine(paid);
      }, TX_OPTIONS);
    } catch (e) {
      // The same reference used on two lines at the same instant: the unique index lets one through.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(`Confirmation reference ${body.reference.trim()} has already been used for another payment.`);
      throw e;
    }
  }

  async recordFailure(actor: StaffPrincipal, lineId: string, body: RecordFailureBody, meta: RequestMeta): Promise<PaymentScheduleLine> {
    return this.prisma.$transaction(async (tx) => {
      const { schedule, line } = await this.lockedLine(tx, actor, lineId);
      const check = checkFailure(line, body.reason);
      if (!check.ok) throw failText(check.message);
      const failed = await tx.paymentScheduleLine.update({ where: { id: lineId }, data: { status: "FAILED", failureReason: check.reason } });
      await this.recordTx(tx, actor, { scheduleId: schedule.id, lineId, kind: "FAILED", amountCents: Number(line.amountCents), note: check.reason });
      await this.recompute(tx, schedule.id);
      await this.audit.record(tx, actor, { action: "payments.record-failure", entityType: "PaymentScheduleLine", entityId: lineId, entityRef: `${line.growerNo} · ${line.transactionId}`, previous: { status: line.status }, next: { status: "FAILED" }, reason: check.reason }, meta);
      await this.notifications.emit(tx, actor, { level: "warning", title: "Payment failed", body: `${line.growerNo}: ${check.reason}`, href: `/finance/payments/${schedule.payBatchNo}`, audience: "payments.view", sellingPointId: schedule.sellingPointId });
      return toPaymentLine(failed);
    }, TX_OPTIONS);
  }
}
