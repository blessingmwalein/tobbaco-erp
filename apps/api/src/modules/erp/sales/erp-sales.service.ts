import { Inject, Injectable } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import type { Sale } from "@tobacco/shared";
import { analyseBalance, checkRelease, checkReversal, firstBalanceError, ticketOrder, type BalancePreview } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { assertSellingPoint } from "../common/selling-point";
import { toSale } from "../erp-dto";

/**
 * Sales and balancing (Manual 06, Step 5). The server is authoritative: `balance` re-runs the pure `analyseBalance`
 * (`@tobacco/validation`) INSIDE the transaction that balances, with the sale row locked, and refuses with the first failing check's
 * verbatim message. Nothing the browser says can make a sale balanced.
 * Server side of apps/web/src/mock/domain/sales.ts.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

type Db = Pick<PrismaClient, "sale" | "priceBatch" | "floorBale" | "floorBuyer" | "timbGrade" | "approval">;

@Injectable()
export class ErpSalesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Locks the sale, then reads it: what we see is what we change. */
  private async lockedSale(tx: Tx, actor: StaffPrincipal, id: string) {
    const found = await tx.sale.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw notFoundText("Sale not found");
    await tx.$queryRaw`SELECT id FROM sales WHERE id = ${id} FOR UPDATE`;
    const sale = await tx.sale.findUniqueOrThrow({ where: { id } });
    assertSellingPoint(actor, sale.sellingPointId);
    return sale;
  }

  /** Every check for every bale of one sale (reads only). */
  private async analyse(db: Db, sale: { id: string; refNo: number; status: Sale["status"]; priceBatchId: string | null }): Promise<BalancePreview> {
    const [batch, bales, buyers, grades, pending] = await Promise.all([
      db.priceBatch.findFirst({ where: { saleId: sale.id } }),
      db.floorBale.findMany({ where: { saleId: sale.id, ejected: false, ticketBarcode: { not: null } } }),
      db.floorBuyer.findMany({ select: { code: true, grades: true } }),
      db.timbGrade.findMany({ select: { code: true, isReason: true } }),
      db.approval.count({ where: { status: "PENDING", entityType: "Sale", entityId: sale.id } }),
    ]);
    return analyseBalance({
      sale,
      batch: batch ? { refNo: batch.refNo, status: batch.status } : null,
      bales: ticketOrder(bales).map((b) => ({ ticketBarcode: b.ticketBarcode!, mass: b.mass, timbGrade: b.timbGrade, buyerCode: b.buyerCode, buyerGrade: b.buyerGrade, priceCents: b.priceCents, saleCode: b.saleCode, batchPriceCents: b.batchPriceCents })),
      buyers: new Map(buyers.map((b) => [b.code, b.grades])),
      timbGrades: new Map(grades.map((g) => [g.code, { isReason: g.isReason }])),
      pendingApprovals: pending,
    });
  }

  /** Every check for every bale — the Balance screen's checklist. Writes nothing. */
  async preview(actor: StaffPrincipal, id: string): Promise<BalancePreview> {
    const sale = await this.prisma.sale.findUnique({ where: { id } });
    if (!sale) throw notFoundText("Sale not found");
    assertSellingPoint(actor, sale.sellingPointId);
    return this.analyse(this.prisma, sale);
  }

  /** Balance Sale: Draft → Balanced. Refuses with the first failing check's verbatim message. */
  async balance(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<Sale> {
    return this.prisma.$transaction(async (tx) => {
      const sale = await this.lockedSale(tx, actor, id);
      const preview = await this.analyse(tx, sale);
      const first = firstBalanceError(preview);
      if (first) throw first.key ? fail(first.key, first.params ?? {}) : failText(first.message);
      const balanced = await tx.sale.update({ where: { id }, data: { status: "BALANCED", balancedBy: actor.id, balancedAt: new Date() } });
      await this.audit.record(tx, actor, { action: "sales.balance", entityType: "Sale", entityId: id, entityRef: `Salesmaster ${sale.refNo}`, previous: { status: "DRAFT" }, next: { status: "BALANCED", grossValueCents: preview.grossValueCents, bales: preview.baleCount } }, meta);
      return toSale(balanced);
    }, TX_OPTIONS);
  }

  /** Release a sale for dispatch. Who releases a sale at Ethical, and where, is unknown (UQ-03): any sale that is no longer Draft, once. */
  async release(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<Sale> {
    return this.prisma.$transaction(async (tx) => {
      const sale = await this.lockedSale(tx, actor, id);
      const refusal = checkRelease(sale);
      if (refusal) throw failText(refusal);
      const released = await tx.sale.update({ where: { id }, data: { released: true, releasedBy: actor.id, releasedAt: new Date() } });
      await this.audit.record(tx, actor, { action: "sales.release", entityType: "Sale", entityId: id, entityRef: `Salesmaster ${sale.refNo}`, previous: { released: false }, next: { released: true } }, meta);
      return toSale(released);
    }, TX_OPTIONS);
  }

  /**
   * Reverse a BALANCED sale back to Draft — directly, or after an approved request. Never touches Processed sales. Runs in the CALLER's
   * transaction, so an approval and the reversal it authorises commit or roll back together.
   */
  async reverseBalanced(tx: Tx, actor: StaffPrincipal, id: string, reason: string, meta: RequestMeta): Promise<Sale> {
    const sale = await this.lockedSale(tx, actor, id);
    const refusal = checkReversal(sale.status);
    if (refusal) throw failText(refusal);
    const reversed = await tx.sale.update({ where: { id }, data: { status: "DRAFT", balancedAt: null, balancedBy: null, released: false } });
    await this.audit.record(tx, actor, { action: "sales.reverse", entityType: "Sale", entityId: id, entityRef: `Salesmaster ${sale.refNo}`, previous: { status: "BALANCED" }, next: { status: "DRAFT" }, reason }, meta);
    return toSale(reversed);
  }
}
