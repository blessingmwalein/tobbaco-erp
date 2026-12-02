import { Inject, Injectable } from "@nestjs/common";
import type { PriceBatch } from "@tobacco/shared";
import { countMissingBatchPrices, parseBatchPrice, priceCapturedBy, type SetBatchPriceBody } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { assertSellingPoint } from "../common/selling-point";
import { toPriceBatch } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/**
 * Batch processing (Manual 06, Step 4): each grower's sale has a price batch. A second clerk re-enters every price from the buyer's
 * batch sheet WITHOUT looking at the captured prices (blind), then posts the batch; at balancing the captured price must equal the batch
 * price. Server side of apps/web/src/mock/domain/batches.ts; the pure parts are in `@tobacco/validation` (erp/data-capture.ts).
 * The batch row is locked while a price is entered or the batch is posted, so a price can never change under a posting.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

@Injectable()
export class ErpBatchesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  private async lockedBatch(tx: Tx, actor: StaffPrincipal, id: string) {
    const found = await tx.priceBatch.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw notFoundText("Price batch not found");
    await tx.$queryRaw`SELECT id FROM price_batches WHERE id = ${id} FOR UPDATE`;
    const batch = await tx.priceBatch.findUniqueOrThrow({ where: { id } });
    assertSellingPoint(actor, batch.sellingPointId);
    return batch;
  }

  /**
   * Enter (or clear, with null/"") the batch price for one ticket. Prices are US cents per kg, whole numbers.
   * Optional setting `requireDifferentBatchUser` (unverified — UQ-21): the clerk who captured the price may not enter the batch price.
   */
  async setPrice(actor: StaffPrincipal, batchId: string, body: SetBatchPriceBody, meta: RequestMeta): Promise<{ barcode: string; batchPriceCents?: number }> {
    const requireDifferentUser = (await this.settings.values()).requireDifferentBatchUser;
    const barcode = body.barcode.trim();
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockedBatch(tx, actor, batchId);
      if (batch.status !== "DRAFT") throw failText("This batch has already been posted. Prices can no longer be changed.");
      const bale = await tx.floorBale.findFirst({ where: { saleId: batch.saleId, ejected: false, ticketBarcode: barcode } });
      if (!bale) throw failText(`Ticket ${body.barcode} is not part of batch ${batch.refNo}`);
      if (bale.saleCode) throw failText(`Ticket ${bale.ticketBarcode} was not bought (sale code ${bale.saleCode}) — it needs no batch price.`);

      if (requireDifferentUser) {
        const rows = await tx.auditLog.findMany({ where: { entityType: "Bale", entityId: bale.id, principalId: actor.id, action: { startsWith: "data-capture." } }, select: { action: true, principalId: true, next: true } });
        if (priceCapturedBy(rows, actor.id)) throw failText("The batch price must be entered by a different clerk than the one who captured the price (setting; unverified — UQ-21).");
      }

      const parsed = parseBatchPrice(body.price);
      if (!parsed.ok) throw failText(parsed.message);
      await tx.floorBale.update({ where: { id: bale.id }, data: { batchPriceCents: parsed.value } });
      await tx.priceBatch.update({ where: { id: batch.id }, data: { lastUpdatedBy: actor.id } });
      await this.audit.record(tx, actor, { action: "batch.set-price", entityType: "PriceBatch", entityId: batch.id, entityRef: `Batch ${batch.refNo}`, previous: { batchPriceCents: bale.batchPriceCents ?? 0 }, next: { batchPriceCents: parsed.value ?? 0, barcode: bale.ticketBarcode } }, meta);
      return { barcode: bale.ticketBarcode!, ...(parsed.value !== null ? { batchPriceCents: parsed.value } : {}) };
    }, TX_OPTIONS);
  }

  /** Post Batch: Draft → Posted. Every purchased ticket needs a batch price (our assumption — the manual is silent). */
  async post(actor: StaffPrincipal, batchId: string, meta: RequestMeta): Promise<PriceBatch> {
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockedBatch(tx, actor, batchId);
      if (batch.status !== "DRAFT") throw failText("This batch is already posted.");
      const bales = await tx.floorBale.findMany({ where: { saleId: batch.saleId, ejected: false, ticketBarcode: { not: null } }, select: { saleCode: true, batchPriceCents: true } });
      const missing = countMissingBatchPrices(bales);
      if (missing > 0) throw fail("BATCH_PRICES_INCOMPLETE", { missing });
      const posted = await tx.priceBatch.update({ where: { id: batch.id }, data: { status: "POSTED", postedBy: actor.id, postedAt: new Date(), lastUpdatedBy: actor.id } });
      await this.audit.record(tx, actor, { action: "batch.post", entityType: "PriceBatch", entityId: batch.id, entityRef: `Batch ${batch.refNo}`, previous: { status: "DRAFT" }, next: { status: "POSTED" } }, meta);
      return toPriceBatch(posted);
    }, TX_OPTIONS);
  }
}
