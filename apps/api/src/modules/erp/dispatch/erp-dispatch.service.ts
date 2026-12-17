import { Inject, Injectable } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import type { DispatchNote, ErpDispatchSnapshot, ShipmentExport } from "@tobacco/shared";
import {
  checkBaleForDispatch,
  checkCanCancel,
  checkCanFinishLoading,
  checkCanPost,
  checkCanRemove,
  checkCanReset,
  checkCanScan,
  dispatchId,
  dispatchRef,
  dispatchScope,
  refusalText,
  shipmentCsv,
  shipmentFilename,
  shipmentRows,
  type DispatchBaleFacts,
  type DispatchInitiateForm,
  type DispatchReasonBody,
  type PostDispatchBody,
  type RemoveDispatchBaleBody,
  type ScanDispatchBody,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { nextErpSequence } from "../common/erp-sequence";
import { assertSellingPoint } from "../common/selling-point";
import { toDispatchNote, toShipmentExport } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/**
 * Floor Dispatch (Manual 09). Server side of apps/web/src/mock/domain/dispatch.ts; every rule is pure (`@tobacco/validation`,
 * erp/dispatch.ts). A bale leaves the floor here, so:
 *  - the dispatch note row is locked while it changes, and a bale is claimed with a CONDITIONAL update (only if it is on no note), so two
 *    clerks scanning the same bale onto two notes can never both succeed;
 *  - posting re-checks every bale at that moment, with the bales' sales locked, so a sale reversed a second ago blocks the post;
 *  - a bale of a selling point the clerk may not work at is refused; a draft is cancelled (never deleted) and keeps its record of bales;
 *  - shipment files are history (database trigger): a later file is a new row.
 * Not ported: the mock's bell notification when a note is posted; its read-only warehouse/candidate selectors (reporting, Phase 11).
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 } as const;
const SNAPSHOT_ROWS = 5_000;

type Db = Pick<PrismaClient, "floorBale" | "floorBuyer" | "floorDispatchNote">;

@Injectable()
export class ErpDispatchService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  // ── helpers ───────────────────────────────────────────────────────────
  /** Locks the note, then reads it. */
  private async lockedNote(tx: Tx, id: string) {
    const found = await tx.floorDispatchNote.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw notFoundText("Dispatch note not found");
    await tx.$queryRaw`SELECT id FROM floor_dispatch_notes WHERE id = ${id} FOR UPDATE`;
    return tx.floorDispatchNote.findUniqueOrThrow({ where: { id } });
  }

  /** Totals always follow the bales actually on the note. */
  private async refreshTotals(tx: Tx, id: string) {
    const agg = await tx.floorBale.aggregate({ where: { dispatchNoteId: id }, _count: { _all: true }, _sum: { mass: true } });
    return tx.floorDispatchNote.update({ where: { id }, data: { totalBales: agg._count._all, totalMass: agg._sum.mass ?? 0 } });
  }

  private async dto(db: Db, note: Parameters<typeof toDispatchNote>[0]): Promise<DispatchNote> {
    const bales = await db.floorBale.findMany({ where: { dispatchNoteId: note.id }, select: { id: true }, orderBy: { id: "asc" } });
    return toDispatchNote(note, bales.map((b) => b.id));
  }

  /** The refusal facts for one bale on one note (reads only). */
  private async facts(db: Db, note: { id: string; warehouseCode: string }, rejectedSaleCodes: readonly string[], barcode: string, bale: null | { ticketBarcode: string | null; scaleBarcode: string; saleCode: string | null; buyerCode: string | null; dispatchNoteId: string | null; sale: { released: boolean } | null }, allowOnThisNote = false): Promise<DispatchBaleFacts> {
    if (!bale) return { barcode, note, rejectedSaleCodes, allowOnThisNote };
    const [onNote, buyer] = await Promise.all([
      bale.dispatchNoteId ? db.floorDispatchNote.findUnique({ where: { id: bale.dispatchNoteId }, select: { id: true, ref: true } }) : null,
      bale.buyerCode ? db.floorBuyer.findUnique({ where: { code: bale.buyerCode }, select: { packingWarehouseCode: true } }) : null,
    ]);
    return {
      barcode,
      note,
      rejectedSaleCodes,
      allowOnThisNote,
      bale: { ticketBarcode: bale.ticketBarcode, scaleBarcode: bale.scaleBarcode, saleCode: bale.saleCode, onNote: onNote ?? (bale.dispatchNoteId ? { id: bale.dispatchNoteId, ref: "" } : null), saleReleased: bale.sale?.released ?? false, buyerPackingWarehouse: buyer?.packingWarehouseCode ?? null },
    };
  }

  // ── reads ─────────────────────────────────────────────────────────────
  async snapshot(actor: StaffPrincipal): Promise<ErpDispatchSnapshot> {
    // Never refuses a signed-in user (the web waits for this before it opens); staff outside this step of the chain get nothing.
    if (!inSnapshotAudience(actor, "dispatch")) return { dispatchNotes: [], shipmentExports: [] };
    // The working window (ERP_FLOOR_WINDOW_DAYS): recent days plus every draft, however old; the shipment files of those notes.
    const w = this.settings.workingWindow();
    const notes = await this.prisma.floorDispatchNote.findMany({ where: { OR: [{ createdAt: { gte: w.fromInstant } }, { state: "DRAFT" }] }, orderBy: { createdAt: "desc" }, take: SNAPSHOT_ROWS, include: { bales: { select: { id: true } } } });
    const exports = await this.prisma.shipmentExport.findMany({ where: { dispatchNoteId: { in: notes.map((n) => n.id) } }, orderBy: { generatedAt: "desc" } });
    return { dispatchNotes: notes.map((n) => toDispatchNote(n, n.bales.map((b) => b.id))), shipmentExports: exports.map(toShipmentExport) };
  }

  // ── operations ────────────────────────────────────────────────────────
  async initiate(actor: StaffPrincipal, body: DispatchInitiateForm, meta: RequestMeta): Promise<DispatchNote> {
    const ctx = await this.settings.context(actor);
    return this.prisma.$transaction(async (tx) => {
      const warehouse = await tx.floorWarehouse.findFirst({ where: { code: body.warehouseCode, active: true } });
      if (!warehouse) throw failText("Destination warehouse not found or inactive. Destination warehouses are set up in Floor Dispatch → Configurations.", "warehouseCode");
      const n = await nextErpSequence(tx, "dispatch", dispatchScope(ctx.businessDate));
      const transport = !body.noTransportDetails;
      const note = await tx.floorDispatchNote.create({
        data: {
          id: dispatchId(ctx.businessDate, n),
          ref: dispatchRef(ctx.businessDate, n),
          warehouseCode: warehouse.code,
          product: body.product,
          noTransportDetails: body.noTransportDetails,
          transportName: transport ? body.transportName?.trim() || null : null,
          truckReg: transport ? body.truckReg?.trim() || null : null,
          driver: transport ? body.driver?.trim() || null : null,
          driverNationalId: body.driverNationalId?.trim() || null,
          driverCell: body.driverCell?.trim() || null,
          createdBy: actor.id,
        },
      });
      await this.audit.record(tx, actor, { action: "dispatch.create", entityType: "DispatchNote", entityId: note.id, entityRef: note.ref, next: { state: note.state, warehouse: note.warehouseCode } }, meta);
      return toDispatchNote(note, []);
    }, TX_OPTIONS);
  }

  async scan(actor: StaffPrincipal, id: string, body: ScanDispatchBody, meta: RequestMeta) {
    const rejected = (await this.settings.values()).rejectedSaleCodes;
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      const stateRefusal = checkCanScan(note.state);
      if (stateRefusal) throw failText(stateRefusal);

      const code = body.barcode.trim();
      const bale = await tx.floorBale.findFirst({ where: { ticketBarcode: code, ejected: false }, include: { sale: true } });
      if (bale?.sale) assertSellingPoint(actor, bale.sale.sellingPointId);
      const refusal = checkBaleForDispatch(await this.facts(tx, note, rejected, code, bale));
      if (refusal) throw fail(refusal.key, refusal.params ?? {});

      // Claim the bale only if it is still on no note: the database settles a race between two clerks.
      const claimed = await tx.floorBale.updateMany({ where: { id: bale!.id, dispatchNoteId: null, ejected: false }, data: { dispatchNoteId: note.id } });
      if (claimed.count === 0) {
        const now = await tx.floorBale.findUnique({ where: { id: bale!.id }, select: { dispatchNoteId: true } });
        const other = now?.dispatchNoteId ? await tx.floorDispatchNote.findUnique({ where: { id: now.dispatchNoteId }, select: { ref: true } }) : null;
        throw fail("DISPATCH_ALREADY_ON_NOTE", { barcode: code, ref: other?.ref ?? "another dispatch note" });
      }
      await tx.floorDispatchNote.update({ where: { id }, data: { loadingDoneAt: null } }); // the load changed — "Done" must be confirmed again
      const updated = await this.refreshTotals(tx, id);
      await this.audit.record(tx, actor, { action: "dispatch.scan", entityType: "DispatchNote", entityId: id, entityRef: note.ref, next: { barcode: bale!.ticketBarcode, mass: bale!.mass } }, meta);
      return { note: await this.dto(tx, updated), baleId: bale!.id, totalBales: updated.totalBales, totalMass: updated.totalMass };
    }, TX_OPTIONS);
  }

  async removeBale(actor: StaffPrincipal, id: string, body: RemoveDispatchBaleBody, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      const refusal = checkCanRemove(note.state);
      if (refusal) throw fail(refusal.key, refusal.params ?? {});
      const bale = await tx.floorBale.findFirst({ where: { id: body.baleId, dispatchNoteId: id } });
      if (!bale) throw failText("That bale is not on this dispatch note.");
      await tx.floorBale.update({ where: { id: bale.id }, data: { dispatchNoteId: null } });
      await tx.floorDispatchNote.update({ where: { id }, data: { loadingDoneAt: null } });
      const updated = await this.refreshTotals(tx, id);
      await this.audit.record(tx, actor, { action: "dispatch.remove-bale", entityType: "DispatchNote", entityId: id, entityRef: note.ref, previous: { barcode: bale.ticketBarcode }, next: { totalBales: updated.totalBales } }, meta);
      return { note: await this.dto(tx, updated), totalBales: updated.totalBales, totalMass: updated.totalMass };
    }, TX_OPTIONS);
  }

  /** "Done" — the truck is loaded. The note stays Draft until it is posted. */
  async finishLoading(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<DispatchNote> {
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      const refusal = checkCanFinishLoading({ state: note.state, baleCount: note.totalBales });
      if (refusal) throw failText(refusal);
      const done = await tx.floorDispatchNote.update({ where: { id }, data: { loadingDoneAt: new Date() } });
      await this.audit.record(tx, actor, { action: "dispatch.loading-done", entityType: "DispatchNote", entityId: id, entityRef: note.ref, next: { totalBales: note.totalBales, totalMass: note.totalMass } }, meta);
      return this.dto(tx, done);
    }, TX_OPTIONS);
  }

  async post(actor: StaffPrincipal, id: string, body: PostDispatchBody, meta: RequestMeta): Promise<DispatchNote> {
    const ctx = await this.settings.context(actor);
    const rejected = (await this.settings.values()).rejectedSaleCodes;
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      const bales = await tx.floorBale.findMany({ where: { dispatchNoteId: id }, include: { sale: true }, orderBy: { id: "asc" } });
      // Every bale must still pass the rules AT THIS MOMENT: lock their sales so a reversal cannot slip in between the check and the post.
      const saleIds = [...new Set(bales.map((b) => b.saleId).filter((x): x is string => x !== null))];
      if (saleIds.length > 0) await tx.$queryRaw`SELECT id FROM sales WHERE id = ANY(${saleIds}::text[]) FOR UPDATE`;
      const fresh = await tx.floorBale.findMany({ where: { dispatchNoteId: id }, include: { sale: true }, orderBy: { id: "asc" } });

      const problems: string[] = [];
      for (const b of fresh) {
        const refusal = checkBaleForDispatch(await this.facts(tx, note, rejected, b.ticketBarcode ?? b.scaleBarcode, b, true));
        if (refusal) problems.push(refusalText(refusal));
      }
      const refusal = checkCanPost({ state: note.state, baleCount: fresh.length, loadingDone: note.loadingDoneAt !== null, confirmWithoutDone: body.confirmWithoutDone, problems });
      if (refusal) throw failText(refusal);

      const posted = await tx.floorDispatchNote.update({ where: { id }, data: { state: "POSTED", dispatchDate: new Date(`${ctx.businessDate}T00:00:00.000Z`), postedBy: actor.id, postedAt: new Date() } });
      await this.audit.record(tx, actor, { action: "dispatch.post", entityType: "DispatchNote", entityId: id, entityRef: note.ref, previous: { state: "DRAFT" }, next: { state: "POSTED", totalBales: note.totalBales, totalMass: note.totalMass } }, meta);
      await this.notifications.emit(tx, actor, { level: "success", title: `Dispatch note ${note.ref} posted`, body: `${note.totalBales} bales · ${note.totalMass} kg to ${note.warehouseCode}`, href: `/dispatch/${note.id}`, audience: "dispatch.view" });
      return this.dto(tx, posted);
    }, TX_OPTIONS);
  }

  /** Draft notes can be cancelled with a reason; the note is kept (never deleted) with its record of bales, and the bales are released. */
  async cancel(actor: StaffPrincipal, id: string, body: DispatchReasonBody, meta: RequestMeta): Promise<DispatchNote> {
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      const refusal = checkCanCancel(note.state);
      if (refusal) throw failText(refusal);
      const held = await tx.floorBale.findMany({ where: { dispatchNoteId: id }, select: { id: true }, orderBy: { id: "asc" } });
      await tx.floorBale.updateMany({ where: { dispatchNoteId: id }, data: { dispatchNoteId: null } });
      const cancelled = await tx.floorDispatchNote.update({ where: { id }, data: { state: "CANCELLED", cancelReason: body.reason, cancelledBy: actor.id, cancelledAt: new Date(), loadingDoneAt: null, cancelledBaleIds: held.map((b) => b.id) } });
      await this.audit.record(tx, actor, { action: "dispatch.cancel", entityType: "DispatchNote", entityId: id, entityRef: note.ref, previous: { state: "DRAFT" }, next: { state: "CANCELLED" }, reason: body.reason }, meta);
      return toDispatchNote(cancelled, []);
    }, TX_OPTIONS);
  }

  /** Documented message: "You cannot delete dispatch notes. Please cancel them instead." Always refuses. */
  delete(): never {
    throw fail("DISPATCH_CANNOT_DELETE");
  }

  /** "Reset the note to draft (supervisor)" — the documented way to remove bales from a posted note. */
  async reset(actor: StaffPrincipal, id: string, body: DispatchReasonBody, meta: RequestMeta): Promise<DispatchNote> {
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      const hasFile = (await tx.shipmentExport.count({ where: { dispatchNoteId: id } })) > 0;
      const refusal = checkCanReset(note.state, hasFile);
      if (refusal) throw failText(refusal);
      const draft = await tx.floorDispatchNote.update({ where: { id }, data: { state: "DRAFT", dispatchDate: null, postedBy: null, postedAt: null, loadingDoneAt: null } });
      await this.audit.record(tx, actor, { action: "dispatch.reset", entityType: "DispatchNote", entityId: id, entityRef: note.ref, previous: { state: "POSTED" }, next: { state: "DRAFT" }, reason: body.reason }, meta);
      return this.dto(tx, draft);
    }, TX_OPTIONS);
  }

  async generateShipmentFile(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<ShipmentExport> {
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, id);
      if (note.state !== "POSTED") throw fail("DISPATCH_POST_FIRST");
      const bales = await tx.floorBale.findMany({ where: { dispatchNoteId: id }, orderBy: { id: "asc" } });
      const rows = shipmentRows({ ref: note.ref, dispatchDate: note.dispatchDate ? note.dispatchDate.toISOString().slice(0, 10) : null, warehouseCode: note.warehouseCode }, bales);
      const previous = await tx.shipmentExport.count({ where: { dispatchNoteId: id } });
      const file = await tx.shipmentExport.create({ data: { dispatchNoteId: id, filename: shipmentFilename(note.ref, previous), generatedBy: actor.id, rowCount: rows.length, csv: shipmentCsv(rows) } });
      await this.audit.record(tx, actor, { action: "dispatch.generate-shipment-file", entityType: "DispatchNote", entityId: id, entityRef: note.ref, next: { filename: file.filename, rows: file.rowCount } }, meta);
      return toShipmentExport(file);
    }, TX_OPTIONS);
  }
}
