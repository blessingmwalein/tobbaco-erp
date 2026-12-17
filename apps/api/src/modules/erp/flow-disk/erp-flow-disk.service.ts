import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { buildFlowDisk, selectFlowDiskBales, type ErpFlowDiskGenerated, type ErpFlowDiskList, type FlowDiskBuyerRow, type FlowDiskCandidate, type FlowDiskQuery, type GenerateFlowDiskBody } from "@tobacco/validation";
import { ticketValueCents } from "@tobacco/shared";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { failText, notFoundText } from "../common/erp-error";
import { assertSellingPoint } from "../common/selling-point";
import { ErpSettingsService } from "../settings/erp-settings.service";

const dayStart = (d: string): Date => new Date(`${d}T00:00:00.000Z`);
const FLOW_DISK_ENTITY = "FlowDisk";
export const FLOW_DISK_ACTION = "flow-disk.generate";
const entityId = (sellingPointId: string, saleDate: string, buyerCode: string): string => `${sellingPointId}:${saleDate}:${buyerCode}`;

/**
 * The Flow Disk the ERP hands a buyer after the sale (the file the Buyer Portal imports). The server reads the day's bales, applies the
 * pure selection rules in @tobacco/validation, builds the file with the same builder the tests read back through the Buyer Portal's
 * importer, and audits who generated which file (with its checksum) — nothing is stored, so regenerating after a correction simply
 * produces a new file and a new audit row. Nothing here sends the file anywhere.
 */
@Injectable()
export class ErpFlowDiskService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Every buyer's bales on the day, one row per bale (only what the file needs). */
  private async candidates(sellingPointId: string, saleDate: string, buyerCode?: string): Promise<Array<FlowDiskCandidate & { buyerCode: string }>> {
    const rows = await this.prisma.floorBale.findMany({
      where: { ejected: false, buyerCode: buyerCode ?? { not: null }, sale: { sellingPointId, saleDate: dayStart(saleDate) } },
      select: { buyerCode: true, ticketBarcode: true, growerNo: true, group: true, lot: true, mass: true, priceCents: true, buyerGrade: true, timbGrade: true, saleCode: true, sale: { select: { refNo: true, status: true } } },
      orderBy: { id: "asc" },
    });
    return rows.flatMap((r) =>
      r.buyerCode && r.sale
        ? [{ buyerCode: r.buyerCode, barcode: r.ticketBarcode, growerNo: r.growerNo, group: r.group, lot: r.lot, massKg: r.mass, priceCents: r.priceCents, buyerGrade: r.buyerGrade, timbGrade: r.timbGrade, saleCode: r.saleCode, saleRef: r.sale.refNo, saleStatus: r.sale.status }]
        : [],
    );
  }

  /** The Flow Disk screen: one line per buyer who bought that day. */
  async list(actor: StaffPrincipal, q: FlowDiskQuery): Promise<ErpFlowDiskList> {
    assertSellingPoint(actor, q.sellingPointId);
    const [rows, buyers, rejectedCodes, generated] = await Promise.all([
      this.candidates(q.sellingPointId, q.saleDate),
      this.prisma.floorBuyer.findMany({ select: { code: true, name: true } }),
      this.settings.values().then((v) => v.rejectedSaleCodes),
      this.prisma.auditLog.groupBy({ by: ["entityId"], where: { action: FLOW_DISK_ACTION, entityType: FLOW_DISK_ENTITY, entityId: { startsWith: `${q.sellingPointId}:${q.saleDate}:` } }, _max: { occurredAt: true } }),
    ]);
    const names = new Map(buyers.map((b) => [b.code, b.name]));
    const last = new Map(generated.map((g) => [g.entityId, g._max.occurredAt]));
    const byBuyer = new Map<string, FlowDiskCandidate[]>();
    for (const r of rows) byBuyer.set(r.buyerCode, [...(byBuyer.get(r.buyerCode) ?? []), r]);
    const out: FlowDiskBuyerRow[] = [...byBuyer.entries()]
      .map(([code, list]) => {
        const sel = selectFlowDiskBales(list, rejectedCodes);
        const valueCents = sel.bales.reduce((sum, b) => sum + ticketValueCents(b.priceCents, b.massKg), 0);
        const massKg = sel.bales.reduce((sum, b) => sum + b.massKg, 0);
        const when = last.get(entityId(q.sellingPointId, q.saleDate, code));
        return { buyerCode: code, buyerName: names.get(code) ?? code, bales: sel.bales.length, massKg: massKg.toFixed(1), usdValue: (valueCents / 100).toFixed(2), rejected: sel.rejected, incomplete: sel.incomplete, unbalancedSaleRefs: sel.unbalancedSaleRefs, ...(when ? { lastGeneratedAt: when.toISOString() } : {}) };
      })
      .sort((a, b) => a.buyerCode.localeCompare(b.buyerCode));
    return { saleDate: q.saleDate, sellingPointId: q.sellingPointId, buyers: out };
  }

  /** Builds one buyer's file. Refuses an incomplete day rather than hand a buyer a file that will have to be replaced. */
  async generate(actor: StaffPrincipal, body: GenerateFlowDiskBody, meta: RequestMeta): Promise<ErpFlowDiskGenerated> {
    assertSellingPoint(actor, body.sellingPointId);
    const buyerCode = body.buyerCode.trim().toUpperCase();
    const [buyer, point, start, rejectedCodes] = await Promise.all([
      this.prisma.floorBuyer.findUnique({ where: { code: buyerCode }, select: { code: true, name: true } }),
      this.prisma.sellingPoint.findUnique({ where: { id: body.sellingPointId }, select: { name: true } }),
      this.prisma.startOfDay.findUnique({ where: { sellingPointId_sellingDate: { sellingPointId: body.sellingPointId, sellingDate: dayStart(body.saleDate) } }, select: { exchangeRate: true } }),
      this.settings.values().then((v) => v.rejectedSaleCodes),
    ]);
    if (!buyer) throw notFoundText("Buyer not found");
    if (!point) throw notFoundText("Selling point not found");
    const sel = selectFlowDiskBales(await this.candidates(body.sellingPointId, body.saleDate, buyer.code), rejectedCodes);
    if (sel.unbalancedSaleRefs.length > 0) {
      throw failText(`${buyer.code} still has sales that are not balanced (Salesmaster ${sel.unbalancedSaleRefs.join(", ")}). Balance them first, so the file is complete.`);
    }
    if (sel.incomplete > 0) {
      throw failText(`${sel.incomplete} bale${sel.incomplete === 1 ? "" : "s"} bought by ${buyer.code} have no price, grade or ticket barcode. Correct the capture before generating the file.`);
    }
    if (sel.bales.length === 0) {
      throw failText(`${buyer.code} has no bales to put in a Flow Disk for ${body.saleDate}.`);
    }
    const file = buildFlowDisk({ floorName: point.name, buyerCode: buyer.code, buyerName: buyer.name, saleDate: body.saleDate, exchangeRate: start?.exchangeRate.toString() ?? null, bales: sel.bales });
    const sha256 = createHash("sha256").update(file.content).digest("hex");
    const generatedAt = new Date();
    await this.audit.record(
      this.prisma,
      actor,
      { action: FLOW_DISK_ACTION, entityType: FLOW_DISK_ENTITY, entityId: entityId(body.sellingPointId, body.saleDate, buyer.code), entityRef: file.filename, next: { sha256, bales: file.baleCount, totalMassKg: file.totalMassKg, totalUsdValue: file.totalUsdValue, rejectedLeftOut: sel.rejected } },
      meta,
    );
    return { ...file, sha256, generatedAt: generatedAt.toISOString() };
  }
}
