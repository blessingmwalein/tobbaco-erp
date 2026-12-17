import { Inject, Injectable } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import { formatMessage, isValidGrowerNo, normaliseGrowerNo, type Deduction, type ErpDeductionsSnapshot, type GrowerCharge, type InternalInvoice, type MerchantLoan } from "@tobacco/shared";
import {
  buildChecklist,
  checkProcessingPreconditions,
  grossValueCents,
  latestDate,
  planSaleDeductions,
  settleInvoice,
  settleLoan,
  usdTextToCents,
  type AddInternalInvoiceBody,
  type AddMerchantLoanBody,
  type PlanInvoice,
  type PlanLoan,
  type PlanStopOrder,
  type ProcessingChecklist,
  type RunProcessingBody,
  type SaleStatus,
  type SalePlan,
  type SaveGrowerChargeBody,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { fail, failText } from "../common/erp-error";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { ErpSettingsService } from "../settings/erp-settings.service";
import { nextErpSequence } from "../common/erp-sequence";
import { assertSellingPoint } from "../common/selling-point";
import { toDeduction, toGrowerCharge, toInternalInvoice, toMerchantLoan, toPayBatch } from "../erp-dto";

/**
 * Stop orders & deductions (Manual 07). Server side of apps/web/src/mock/domain/stop-orders.ts; every rule is the pure
 * `planSaleDeductions` / `checkProcessingPreconditions` (`@tobacco/validation`, erp/deductions.ts).
 *
 * THIS MOVES MONEY, so: the run is one transaction (a failure anywhere leaves every sale Balanced and every debt untouched); only one
 * run happens at a time, and never while a TIMB file is being imported (the same advisory lock — an import replaces stop-order lines
 * the run would be deducting); the sales are locked and re-read as Balanced inside the transaction; one pay batch number per run.
 * What the manuals do not document is NOT invented (UQ-05, UQ-06, UQ-07, UQ-22 — see the pure module's header). Floor charges use the
 * illustrative per-grower amounts and every line they produce is flagged `isDemoAmount`.
 * Not ported: the mock's bell notification when a run completes (the server has no notification store yet).
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;
const SNAPSHOT_ROWS = 20_000;
const IN_CHUNK = 5_000;

type Db = Pick<PrismaClient, "floorBale" | "growerCharge" | "internalInvoice" | "merchantLoan" | "stopOrder" | "creditor" | "approval" | "startOfDay" | "sale">;
type SaleRow = { id: string; refNo: number; growerNo: string; saleDate: Date; sellingPointId: string; status: SaleStatus };

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};
const loadByKeys = async <T>(keys: string[], query: (chunk: string[]) => Promise<T[]>): Promise<T[]> => (await Promise.all(chunks(keys, IN_CHUNK).map(query))).flat();

/** Everything the planner needs for a set of sales, loaded once. Debts and stop orders are mutable so a run can settle them in order. */
interface Planning {
  gross: Map<string, number>;
  charges: Array<{ code: string; name: string; creditorCode: string; currency: string; order: number; active: boolean; amounts: Map<string, number> }>;
  invoices: Map<string, PlanInvoice[]>;
  loans: Map<string, PlanLoan[]>;
  stopOrders: Map<string, PlanStopOrder[]>;
  creditorNames: Map<string, string>;
}

export interface ProcessedSale {
  saleId: string;
  refNo: number;
  growerNo: string;
  grossCents: number;
  lines: Deduction[];
  totalCents: number;
  netCents: number;
  capped: boolean;
}

export interface StopOrderProcessingResult {
  payBatchNo: number;
  saleDate: string;
  sales: ProcessedSale[];
  warnings: string[];
  message: string;
}

const group = <T extends { growerNo: string }>(rows: T[]): Map<string, T[]> => {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(r.growerNo, [...(m.get(r.growerNo) ?? []), r]);
  return m;
};

@Injectable()
export class ErpDeductionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  // ── reads ─────────────────────────────────────────────────────────────
  async snapshot(actor: StaffPrincipal): Promise<ErpDeductionsSnapshot> {
    // Never refuses a signed-in user (the web waits for this before it opens); staff outside this step of the chain get nothing.
    if (!inSnapshotAudience(actor, "deductions")) return { deductions: [], payBatches: [], internalInvoices: [], merchantLoans: [], growerCharges: [] };
    const scope = actor.sellingPointIds.length > 0 ? { sellingPointId: { in: actor.sellingPointIds } } : {};
    // The working window (ERP_FLOOR_WINDOW_DAYS): recent days plus anything unfinished (an unprocessed sale, an open debt).
    const w = this.settings.workingWindow();
    const [deductions, batches, invoices, loans, charges] = await Promise.all([
      this.prisma.deduction.findMany({ where: { sale: scope, OR: [{ sellingDate: { gte: w.fromDate } }, { sale: { status: { not: "PROCESSED" } } }] }, orderBy: [{ createdAt: "desc" }, { sequence: "asc" }], take: SNAPSHOT_ROWS }),
      this.prisma.payBatch.findMany({ where: { ...scope, saleDate: { gte: w.fromDate } }, orderBy: { no: "desc" }, include: { sales: { select: { id: true } } } }),
      this.prisma.internalInvoice.findMany({ where: { OR: [{ status: "OPEN" }, { createdAt: { gte: w.fromInstant } }] }, orderBy: { createdAt: "desc" }, take: SNAPSHOT_ROWS }),
      this.prisma.merchantLoan.findMany({ where: { OR: [{ status: "OPEN" }, { createdAt: { gte: w.fromInstant } }] }, orderBy: { createdAt: "desc" }, take: SNAPSHOT_ROWS }),
      this.prisma.growerCharge.findMany({ orderBy: { order: "asc" }, include: { amounts: true } }),
    ]);
    return { deductions: deductions.map(toDeduction), payBatches: batches.map(toPayBatch), internalInvoices: invoices.map(toInternalInvoice), merchantLoans: loans.map(toMerchantLoan), growerCharges: charges.map(toGrowerCharge) };
  }

  /** The wizard's read-only checklist: what a run WOULD do for the selling point, and what blocks it. Writes nothing. */
  async checklist(actor: StaffPrincipal, sellingPointId: string): Promise<ProcessingChecklist> {
    assertSellingPoint(actor, sellingPointId);
    const sales = await this.prisma.sale.findMany({ where: { sellingPointId, status: "BALANCED" }, orderBy: { refNo: "asc" } });
    const planning = await this.load(this.prisma, sales);
    const plans = sales.map((s) => this.plan(planning, s));
    const dates = [...new Set(sales.map((s) => isoDay(s.saleDate)))];
    const [pending, rates, forDates] = await Promise.all([
      this.prisma.approval.count({ where: { status: "PENDING" } }),
      this.rates(this.prisma, sellingPointId, dates),
      this.prisma.stopOrder.count({ where: { fileDate: { in: dates.map((d) => new Date(`${d}T00:00:00.000Z`)) } } }),
    ]);
    return buildChecklist({ sellingPointId, plans, pendingApprovals: pending, rateByDate: rates, stopOrdersForDates: forDates });
  }

  // ── the run ───────────────────────────────────────────────────────────
  /**
   * "Stop Order Processing" wizard (Manual 07, Step 3). Checks, in order: pending approvals → Start of Day with an exchange rate for
   * every sale date → at least one Balanced sale. Then deducts in the documented order, sets each sale to Processed and assigns ONE new
   * pay batch number for the run.
   */
  async run(actor: StaffPrincipal, body: RunProcessingBody, meta: RequestMeta): Promise<StopOrderProcessingResult> {
    assertSellingPoint(actor, body.sellingPointId);
    return this.prisma.$transaction(async (tx) => {
      // One run at a time, and never alongside a TIMB import (which replaces the stop-order lines this run deducts).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('erp-stop-order-processing'))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('erp-timb-import'))`;

      const sp = await tx.sellingPoint.findUnique({ where: { id: body.sellingPointId } });
      if (!sp) throw failText("Selling point not found");

      const pending = await tx.approval.count({ where: { status: "PENDING" } });
      // Lock the Balanced sales, then read them: what we process is exactly what is Balanced now.
      await tx.$queryRaw`SELECT id FROM sales WHERE "sellingPointId" = ${sp.id} AND status = 'BALANCED' ORDER BY "refNo" FOR UPDATE`;
      const sales = await tx.sale.findMany({ where: { sellingPointId: sp.id, status: "BALANCED" }, orderBy: { refNo: "asc" } });
      const dates = sales.map((s) => isoDay(s.saleDate));
      const rates = await this.rates(tx, sp.id, dates);
      const refusal = checkProcessingPreconditions({ pendingApprovals: pending, balancedSaleDates: dates, rateByDate: rates });
      if (refusal) throw fail(refusal.key, refusal.params ?? {});

      const payBatchNo = await nextErpSequence(tx, "payBatch");
      const saleDate = latestDate(dates);
      await tx.payBatch.create({ data: { no: payBatchNo, sellingPointId: sp.id, saleDate: new Date(`${saleDate}T00:00:00.000Z`), createdBy: actor.id } });

      const planning = await this.load(tx, sales);
      const warnings: string[] = [];
      const processed: ProcessedSale[] = [];
      for (const sale of sales) {
        const plan = this.plan(planning, sale);
        warnings.push(...plan.warnings);
        const created = await this.post(tx, sale, plan, payBatchNo);
        this.settle(planning, sale.growerNo, plan);
        await this.writeSettlements(tx, plan);
        await tx.sale.update({ where: { id: sale.id }, data: { status: "PROCESSED", payBatchNo, processedBy: actor.id, processedAt: new Date() } });
        await this.audit.record(tx, actor, { action: "sales.process", entityType: "Sale", entityId: sale.id, entityRef: `Salesmaster ${sale.refNo}`, previous: { status: "BALANCED" }, next: { status: "PROCESSED", payBatchNo, grossCents: plan.grossCents, deductionsCents: plan.totalCents, netCents: plan.netCents } }, meta);
        processed.push({ saleId: sale.id, refNo: sale.refNo, growerNo: sale.growerNo, grossCents: plan.grossCents, lines: created, totalCents: plan.totalCents, netCents: plan.netCents, capped: plan.capped });
      }
      await this.audit.record(tx, actor, { action: "deductions.process", entityType: "PayBatch", entityId: String(payBatchNo), entityRef: String(payBatchNo), reason: `${processed.length} sale(s) processed` }, meta);
      const message = formatMessage("STOP_PROCESSING_COMPLETE", { sales: processed.length, batch: payBatchNo });
      await this.notifications.emit(tx, actor, { level: "success", title: "Stop order processing complete", body: message, href: `/finance/payments/${payBatchNo}`, audience: "payments.view", sellingPointId: sp.id });
      return { payBatchNo, saleDate, sales: processed, warnings, message };
    }, TX_OPTIONS);
  }

  // ── planning helpers ──────────────────────────────────────────────────
  private async rates(db: Pick<PrismaClient, "startOfDay">, sellingPointId: string, dates: string[]): Promise<Map<string, string>> {
    if (dates.length === 0) return new Map();
    const rows = await db.startOfDay.findMany({ where: { sellingPointId, status: "POSTED", sellingDate: { in: [...new Set(dates)].map((d) => new Date(`${d}T00:00:00.000Z`)) } } });
    return new Map(rows.map((r) => [isoDay(r.sellingDate), r.exchangeRate.toString()]));
  }

  private async load(db: Db, sales: SaleRow[]): Promise<Planning> {
    const growers = [...new Set(sales.map((s) => s.growerNo))];
    const saleIds = sales.map((s) => s.id);
    const [bales, charges, invoices, loans, stopOrders] = await Promise.all([
      loadByKeys(saleIds, (c) => db.floorBale.findMany({ where: { saleId: { in: c }, ejected: false, ticketBarcode: { not: null } }, select: { saleId: true, ticketBarcode: true, mass: true, priceCents: true, saleCode: true } })),
      db.growerCharge.findMany({ include: { amounts: true } }),
      loadByKeys(growers, (c) => db.internalInvoice.findMany({ where: { growerNo: { in: c }, status: "OPEN" }, orderBy: { createdAt: "asc" } })),
      loadByKeys(growers, (c) => db.merchantLoan.findMany({ where: { growerNo: { in: c }, status: "OPEN" }, orderBy: { createdAt: "asc" } })),
      loadByKeys(growers, (c) => db.stopOrder.findMany({ where: { growerNo: { in: c } } })),
    ]);
    const codes = [...new Set([...charges.map((c) => c.creditorCode), ...invoices.map((i) => i.creditorCode), ...loans.map((l) => l.creditorCode), ...stopOrders.map((s) => s.creditorCode)])];
    const creditors = await loadByKeys(codes, (c) => db.creditor.findMany({ where: { code: { in: c } }, select: { code: true, name: true } }));

    const gross = new Map<string, number>();
    for (const id of saleIds) gross.set(id, grossValueCents(bales.filter((b) => b.saleId === id).map((b) => ({ ticketBarcode: b.ticketBarcode!, mass: b.mass, priceCents: b.priceCents, saleCode: b.saleCode }))));
    return {
      gross,
      charges: charges.map((c) => ({ code: c.code, name: c.name, creditorCode: c.creditorCode, currency: c.currency, order: c.order, active: c.active, amounts: new Map(c.amounts.map((a) => [a.growerNo, a.amountCents])) })),
      invoices: group(invoices.map((i): PlanInvoice & { growerNo: string } => ({ id: i.id, growerNo: i.growerNo, creditorCode: i.creditorCode, description: i.description, amountCents: i.amountCents, currency: i.currency, status: i.status }))),
      loans: group(loans.map((l): PlanLoan & { growerNo: string } => ({ id: l.id, growerNo: l.growerNo, creditorCode: l.creditorCode, balanceCents: l.balanceCents, currency: l.currency, status: l.status }))),
      stopOrders: group(stopOrders.map((s): PlanStopOrder & { growerNo: string } => ({ id: s.id, growerNo: s.growerNo, creditorCode: s.creditorCode, stopOrderNo: s.stopOrderNo, priority: s.priority, amount1Cents: s.amount1Cents, paidAmountCents: s.paidAmountCents, fileDate: isoDay(s.fileDate), timbFile: s.timbFile }))),
      creditorNames: new Map(creditors.map((c) => [c.code, c.name])),
    };
  }

  private plan(p: Planning, sale: SaleRow): SalePlan {
    return planSaleDeductions({
      sale: { id: sale.id, refNo: sale.refNo, growerNo: sale.growerNo, saleDate: isoDay(sale.saleDate) },
      grossCents: p.gross.get(sale.id) ?? 0,
      charges: p.charges.map((c) => ({ code: c.code, name: c.name, creditorCode: c.creditorCode, currency: c.currency, order: c.order, active: c.active, amountCents: c.amounts.get(sale.growerNo) })),
      invoices: p.invoices.get(sale.growerNo) ?? [],
      loans: p.loans.get(sale.growerNo) ?? [],
      stopOrders: p.stopOrders.get(sale.growerNo) ?? [],
      creditorNames: p.creditorNames,
    });
  }

  /** Posts the sale's deduction lines, one by one, so they come back in the order the plan listed them (a sale has a handful). */
  private async post(tx: Tx, sale: SaleRow, plan: SalePlan, payBatchNo: number): Promise<Deduction[]> {
    const sellingDate = new Date(`${plan.saleDate}T00:00:00.000Z`);
    const rows: Deduction[] = [];
    for (const l of plan.lines) {
      const row = await tx.deduction.create({
        data: { saleId: sale.id, growerNo: sale.growerNo, source: l.source, sequence: l.sequence, creditorCode: l.creditorCode, creditorName: l.creditorName, description: l.description, currency: l.currency, amountCents: l.amountCents, paidCents: l.amountCents, payBatchNo, sellingDate, isDemoAmount: l.isDemoAmount ?? false },
      });
      rows.push(toDeduction(row));
    }
    return rows;
  }

  /** Mirrors the settlement in memory, so a grower's NEXT sale in the same run sees what this one already took (as in the mock). */
  private settle(p: Planning, growerNo: string, plan: SalePlan): void {
    for (const l of plan.lines) {
      if (!l.ref) continue;
      if (l.ref.kind === "stopOrder") {
        const so = p.stopOrders.get(growerNo)?.find((s) => s.id === l.ref!.id);
        if (so) so.paidAmountCents += l.amountCents;
      } else if (l.ref.kind === "invoice") {
        const inv = p.invoices.get(growerNo)?.find((i) => i.id === l.ref!.id);
        if (inv) Object.assign(inv, settleInvoice(inv.amountCents, l.amountCents));
      } else {
        const loan = p.loans.get(growerNo)?.find((m) => m.id === l.ref!.id);
        if (loan) Object.assign(loan, settleLoan(loan.balanceCents, l.amountCents));
      }
    }
  }

  /** Writes what this sale's lines settled (relative updates, so they stand on what the database holds). */
  private async writeSettlements(tx: Tx, plan: SalePlan): Promise<void> {
    for (const l of plan.lines) {
      if (!l.ref) continue;
      if (l.ref.kind === "stopOrder") {
        await tx.stopOrder.update({ where: { id: l.ref.id }, data: { paidAmountCents: { increment: l.amountCents } } });
      } else if (l.ref.kind === "invoice") {
        const cur = await tx.internalInvoice.findUniqueOrThrow({ where: { id: l.ref.id } });
        await tx.internalInvoice.update({ where: { id: l.ref.id }, data: settleInvoice(cur.amountCents, l.amountCents) });
      } else {
        const cur = await tx.merchantLoan.findUniqueOrThrow({ where: { id: l.ref.id } });
        await tx.merchantLoan.update({ where: { id: l.ref.id }, data: settleLoan(cur.balanceCents, l.amountCents) });
      }
    }
  }

  // ── supporting records: internal invoices, merchant loans, charges ────
  private async debtParties(tx: Tx, growerRaw: string, creditorCode: string): Promise<string> {
    const growerNo = normaliseGrowerNo(growerRaw);
    if (!isValidGrowerNo(growerNo) || !(await tx.grower.findUnique({ where: { growerNo }, select: { growerNo: true } }))) throw fail("GROWER_INVALID", {}, "growerNo");
    if (!(await tx.creditor.findUnique({ where: { code: creditorCode }, select: { code: true } }))) throw failText(`Creditor ${creditorCode} not found`, "creditorCode");
    return growerNo;
  }

  async addInternalInvoice(actor: StaffPrincipal, body: AddInternalInvoiceBody, meta: RequestMeta): Promise<InternalInvoice> {
    return this.prisma.$transaction(async (tx) => {
      const growerNo = await this.debtParties(tx, body.growerNo, body.creditorCode);
      const cents = usdTextToCents(body.amount);
      if (cents === null) throw failText("Amount must be a positive decimal like 25.50", "amount");
      const row = await tx.internalInvoice.create({ data: { id: `inv-${await nextErpSequence(tx, "invoice")}`, growerNo, creditorCode: body.creditorCode, description: body.description.trim() || "Internal invoice", amountCents: cents, currency: "USD" } });
      await this.audit.record(tx, actor, { action: "internal-invoice.create", entityType: "InternalInvoice", entityId: row.id, entityRef: growerNo, next: toInternalInvoice(row) }, meta);
      return toInternalInvoice(row);
    }, TX_OPTIONS);
  }

  async addMerchantLoan(actor: StaffPrincipal, body: AddMerchantLoanBody, meta: RequestMeta): Promise<MerchantLoan> {
    return this.prisma.$transaction(async (tx) => {
      const growerNo = await this.debtParties(tx, body.growerNo, body.creditorCode);
      const cents = usdTextToCents(body.balance);
      if (cents === null) throw failText("Balance must be a positive decimal like 120.00", "balance");
      const row = await tx.merchantLoan.create({ data: { id: `loan-${await nextErpSequence(tx, "loan")}`, growerNo, creditorCode: body.creditorCode, balanceCents: cents, currency: "USD" } });
      await this.audit.record(tx, actor, { action: "merchant-loan.create", entityType: "MerchantLoan", entityId: row.id, entityRef: growerNo, next: toMerchantLoan(row) }, meta);
      return toMerchantLoan(row);
    }, TX_OPTIONS);
  }

  /** Edit a floor charge's name, order and active flag. The charge FORMULA is not configurable yet (UQ-05). */
  async saveGrowerCharge(actor: StaffPrincipal, code: string, body: SaveGrowerChargeBody, meta: RequestMeta): Promise<GrowerCharge> {
    const name = body.name.trim();
    if (!name) throw failText("Charge name is required", "name");
    return this.prisma.$transaction(async (tx) => {
      const charge = await tx.growerCharge.findUnique({ where: { code } });
      if (!charge) throw failText("Grower charge not found");
      const updated = await tx.growerCharge.update({ where: { code }, data: { name, order: body.order, active: body.active }, include: { amounts: true } });
      // The charge and its creditor share a name (as in the mock).
      await tx.creditor.updateMany({ where: { code: charge.creditorCode }, data: { name } });
      await this.audit.record(tx, actor, { action: "grower-charge.update", entityType: "GrowerCharge", entityId: code, entityRef: name, previous: { name: charge.name, order: charge.order, active: charge.active }, next: { name, order: body.order, active: body.active } }, meta);
      return toGrowerCharge(updated);
    }, TX_OPTIONS);
  }
}
