import { Inject, Injectable } from "@nestjs/common";
import { formatMessage, type ErpFloorSummarySnapshot } from "@tobacco/shared";
import { checkScan, summariseDelivery, type CheckFloorSummaryQuery, type ScanTicketBody } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { fail, failText } from "../common/erp-error";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { nextErpSequence } from "../common/erp-sequence";
import { assertSellingPoint } from "../common/selling-point";
import { dateColumn, toFloorScan, toFloorSummary, toPriceBatch, toSale } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/**
 * Floor summary (Manual 05): scan every ticket with the row it lies in. When the last bale of a delivery is scanned the delivery
 * becomes Laid and the grower's floor summary, draft sale and price batch are created — all in the same transaction as that scan.
 * Server side of apps/web/src/mock/domain/floor-summary.ts; the order of checks is the pure `checkScan` (`@tobacco/validation`).
 *
 * What the mock could not do: the delivery row is locked while a ticket is scanned, so two scanners can neither record the same
 * ticket twice nor both believe they scanned the last bale (a unique sale per delivery is the backstop).
 * Not ported: the mock's bell notification when a summary completes — the server has no notification store yet.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const SNAPSHOT_ROWS = 20_000;
const SNAPSHOT_SCANS = 500;

const pad = (n: number, width: number) => String(n).padStart(width, "0");

export interface ScanTicketResult {
  outcome: "SCANNED" | "COMPLETE";
  message: string;
  barcode: string;
  growerNo: string;
  growerName: string;
  gdnId: string;
  gdnDocNo: string;
  row: number;
  lot: string;
  group: number;
  scanned: number;
  total: number;
  saleId?: string;
  saleRefNo?: number;
  batchRefNo?: number;
}

export interface CheckFloorSummaryResult {
  growerNo: string;
  growerName?: string;
  date: string;
  found: boolean;
  summaries: Array<{ rows: number[]; groups: string; totalBales: number; sellingTime?: string; gdnDocNo: string }>;
}

@Injectable()
export class ErpFloorSummaryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  private scope = (p: StaffPrincipal) => (p.sellingPointIds.length > 0 ? { sellingPointId: { in: p.sellingPointIds } } : {});
  private lockDelivery = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM delivery_notes WHERE id = ${id} FOR UPDATE`;

  // ── reads ─────────────────────────────────────────────────────────────
  async snapshot(actor: StaffPrincipal): Promise<ErpFloorSummarySnapshot> {
    // Never refuses a signed-in user (the web waits for this before it opens); staff outside this step of the chain get nothing.
    if (!inSnapshotAudience(actor, "floorSummary")) return { floorSummaries: [], floorScans: [], sales: [], priceBatches: [] };
    const scope = this.scope(actor);
    // The working window (ERP_FLOOR_WINDOW_DAYS): recent days plus anything unfinished, however old.
    const w = this.settings.workingWindow();
    const [summaries, scans, sales, batches] = await Promise.all([
      this.prisma.floorSummary.findMany({ where: { ...scope, sellingDate: { gte: w.fromDate } }, orderBy: [{ sellingDate: "desc" }, { id: "desc" }], take: SNAPSHOT_ROWS }),
      this.prisma.floorScan.findMany({ orderBy: { at: "desc" }, take: SNAPSHOT_SCANS }),
      this.prisma.sale.findMany({ where: { ...scope, OR: [{ saleDate: { gte: w.fromDate } }, { status: { not: "PROCESSED" } }, { released: false }] }, orderBy: [{ saleDate: "desc" }, { refNo: "desc" }], take: SNAPSHOT_ROWS }),
      this.prisma.priceBatch.findMany({ where: { ...scope, OR: [{ sellingDate: { gte: w.fromDate } }, { status: "DRAFT" }] }, orderBy: [{ sellingDate: "desc" }, { refNo: "desc" }], take: SNAPSHOT_ROWS }),
    ]);
    return { floorSummaries: summaries.map(toFloorSummary), floorScans: scans.map(toFloorScan), sales: sales.map(toSale), priceBatches: batches.map(toPriceBatch) };
  }

  /** "Check Floor Summary" (Manual 05, Step 3): selling date + grower number → rows, groups, total bales. */
  async check(actor: StaffPrincipal, q: CheckFloorSummaryQuery): Promise<CheckFloorSummaryResult> {
    const growerNo = q.growerNo.trim().toUpperCase();
    const [grower, summaries] = await Promise.all([
      this.prisma.grower.findUnique({ where: { growerNo }, select: { firstName: true, surname: true } }),
      this.prisma.floorSummary.findMany({ where: { growerNo, sellingDate: dateColumn(q.date), ...this.scope(actor) }, orderBy: { id: "asc" } }),
    ]);
    const notes = await this.prisma.deliveryNote.findMany({ where: { id: { in: summaries.map((s) => s.gdnId) } }, select: { id: true, docNo: true } });
    const bales = await this.prisma.floorBale.findMany({ where: { deliveryNoteId: { in: summaries.map((s) => s.gdnId) }, ejected: false, floorRow: { not: null } }, select: { deliveryNoteId: true, floorRow: true } });
    return {
      growerNo,
      ...(grower ? { growerName: `${grower.surname} ${grower.firstName}` } : {}),
      date: q.date,
      found: summaries.length > 0,
      summaries: summaries.map((f) => {
        const own = bales.filter((b) => b.deliveryNoteId === f.gdnId).map((b) => b.floorRow!);
        return {
          rows: own.length > 0 ? [...new Set(own)].sort((a, b) => a - b) : [f.row],
          groups: f.groupFirst === f.groupLast ? String(f.groupFirst) : `${f.groupFirst}-${f.groupLast}`,
          totalBales: f.totalBales,
          ...(f.sellingTime ? { sellingTime: f.sellingTime } : {}),
          gdnDocNo: notes.find((n) => n.id === f.gdnId)?.docNo ?? f.gdnId,
        };
      }),
    };
  }

  // ── scanning ──────────────────────────────────────────────────────────
  /** Scan one ticket barcode (NOT the scale barcode) into a row. */
  async scan(actor: StaffPrincipal, body: ScanTicketBody, meta: RequestMeta): Promise<ScanTicketResult> {
    const ctx = await this.settings.context(actor);
    const spId = body.sellingPointId ?? ctx.sellingPointId;
    if (!spId) throw failText("No selling point is set up. Add one under Administration → Reference data.");
    assertSellingPoint(actor, spId);
    const barcode = body.barcode.trim();

    return this.prisma.$transaction(async (tx) => {
      const sellingPoint = await tx.sellingPoint.findUnique({ where: { id: spId } });
      if (!sellingPoint) throw failText(`Unknown selling point: ${spId}`, "sellingPointId");
      const active = await tx.receivingSaleDate.findFirst({ where: { sellingPointId: spId, isActive: true } });

      // Find the ticket, then lock its delivery and look again: another scanner may have got there first.
      const found = await tx.floorBale.findFirst({ where: { ticketBarcode: barcode, ejected: false }, select: { id: true, deliveryNoteId: true } });
      if (found) await this.lockDelivery(tx, found.deliveryNoteId);
      const bale = found ? await tx.floorBale.findFirst({ where: { id: found.id, ejected: false }, include: { deliveryNote: true } }) : null;
      const noteSp = bale ? await tx.sellingPoint.findUnique({ where: { id: bale.deliveryNote.sellingPointId }, select: { name: true } }) : null;

      const verdict = checkScan({
        today: ctx.businessDate,
        barcode,
        rawRow: body.row,
        sellingPointId: spId,
        ...(active ? { active: { date: active.date.toISOString().slice(0, 10), canScanFloorSummary: active.canScanFloorSummary } } : {}),
        ...(bale ? { bale: { alreadyScanned: bale.scannedAt !== null, floorRow: bale.floorRow }, note: { state: bale.deliveryNote.state, sellingPointId: bale.deliveryNote.sellingPointId, sellingPointName: noteSp?.name ?? bale.deliveryNote.sellingPointId } } : {}),
      });
      if ("key" in verdict) throw fail(verdict.key, verdict.params ?? {});
      const row = verdict.row;
      const note = bale!.deliveryNote;
      assertSellingPoint(actor, note.sellingPointId);

      await tx.floorBale.update({ where: { id: bale!.id }, data: { floorRow: row, scannedAt: new Date() } });
      const grower = await tx.grower.findUnique({ where: { growerNo: note.growerNo } });
      const growerName = grower ? `${grower.firstName} ${grower.surname}` : note.growerNo;
      const deliveryBales = await tx.floorBale.findMany({ where: { deliveryNoteId: note.id, ejected: false } });
      const total = deliveryBales.length;
      const scanned = deliveryBales.filter((b) => b.scannedAt !== null).length;
      const progress = formatMessage("FLOOR_SCANNED_PROGRESS", { scanned, total });
      await tx.floorScan.create({ data: { barcode, row, saleRoom: body.saleRoom ?? sellingPoint.saleRooms[0] ?? "A", userId: actor.id, result: "OK", message: progress } });

      const base = { barcode, growerNo: note.growerNo, growerName, gdnId: note.id, gdnDocNo: note.docNo, row, lot: bale!.lot, group: bale!.group, scanned, total };
      if (scanned < total) return { outcome: "SCANNED" as const, message: progress, ...base };

      // ── Last bale scanned: the grower's floor summary is complete ────
      const booked = await tx.growerBooking.aggregate({ where: { growerNo: note.growerNo, sellDate: note.sellingDate }, _sum: { balesBooked: true } });
      const sum = summariseDelivery(deliveryBales, row, booked._sum.balesBooked ?? 0);
      await tx.deliveryNote.update({ where: { id: note.id }, data: { state: "LAID", row: sum.lowestRow } });

      const refNo = await nextErpSequence(tx, "sale");
      const batchRef = await nextErpSequence(tx, "batch");
      const saleId = `sale-${refNo}`;
      const batchId = `batch-${batchRef}`;
      await tx.sale.create({
        data: { id: saleId, refNo, saleNo: note.floorSale, growerNo: note.growerNo, sellingPointId: note.sellingPointId, floorCode: sellingPoint.code, saleDate: note.sellingDate, gdnId: note.id, priceBatchId: batchId, status: "DRAFT", isDemo: note.isDemo },
      });
      await tx.priceBatch.create({
        data: { id: batchId, refNo: batchRef, saleId, growerNo: note.growerNo, saleNo: note.floorSale, sellingDate: note.sellingDate, sellingPointId: note.sellingPointId, status: "DRAFT", lastUpdatedBy: actor.id, isDemo: note.isDemo },
      });
      await tx.floorBale.updateMany({ where: { deliveryNoteId: note.id, ejected: false }, data: { saleId } });
      const summary = await tx.floorSummary.create({
        data: { id: `fs-${pad(refNo, 4)}`, gdnId: note.id, growerNo: note.growerNo, sellingPointId: note.sellingPointId, sellingDate: note.sellingDate, season: note.season, district: grower?.district ?? 0, row: sum.lowestRow, groupFirst: sum.groupFirst, groupLast: sum.groupLast, totalBales: sum.totalBales, unbooked: sum.unbooked, isDemo: note.isDemo },
      });
      await this.audit.record(tx, actor, { action: "floor-summary.complete", entityType: "FloorSummary", entityId: summary.id, entityRef: note.docNo, next: { saleId, batchId, row: sum.lowestRow, totalBales: total }, reason: `Scanned ${scanned} of ${total}` }, meta);
      await this.notifications.emit(tx, actor, { level: "success", title: `Floor summary complete — ${note.growerNo}`, body: `${note.docNo} is Laid. Draft sale #${refNo} and price batch ${batchRef} created.`, href: `/sales/${saleId}`, audience: "sales.view", sellingPointId: note.sellingPointId });
      return {
        outcome: "COMPLETE" as const,
        message: `${progress} — floor summary complete for ${note.growerNo}: ${note.docNo} is Laid, draft sale #${refNo} created`,
        ...base,
        saleId,
        saleRefNo: refNo,
        batchRefNo: batchRef,
      };
    }, TX_OPTIONS);
  }
}
