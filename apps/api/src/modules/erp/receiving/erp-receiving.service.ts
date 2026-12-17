import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type PrismaClient } from "@prisma/client";
import { formatMessage, isValidGrowerNo, isValidScaleBarcode, normaliseGrowerNo, type DeliveryNote, type ErpReceivingSnapshot, type ScaleReading, type TransporterNote } from "@tobacco/shared";
import {
  checkBookings,
  checkDeliveryComplete,
  gdnCreationOrder,
  isRealIsoDate,
  lotRange,
  planEject,
  scaleBarcodeFor,
  sellDateFor,
  simulatedMass,
  validateGroup,
  validateLot,
  type AddGrowerBody,
  type CaptureBaleBody,
  type CompleteDeliveryBody,
  type EjectBaleBody,
  type TransporterNoteBody,
  type WeighBody,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { deliveryNoteOpenOrRecent } from "../common/working-window";
import { ENV, type Env } from "../../../config/env";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { nextErpSequence } from "../common/erp-sequence";
import { requireActiveSaleDate } from "../common/sale-date";
import { assertSellingPoint } from "../common/selling-point";
import { dateColumn, toDeliveryNote, toFloorBale, toScaleReading, toTransporterNote } from "../erp-dto";
import { ErpSettingsService, type ErpContext } from "../settings/erp-settings.service";

/**
 * Receiving (Manual 03): transporter delivery note → growers → completing the note creates a grower delivery note (GDN) per grower →
 * bale capture → completing each grower's delivery (Open → Tickets Printing). Server side of apps/web/src/mock/domain/receiving.ts:
 * same rules, same order of checks, same messages — the pure parts live in `@tobacco/validation` (erp/receiving.ts).
 *
 * What the mock could not do: every state change runs in one transaction with the document's row locked (two clerks cannot capture
 * into, complete or eject from the same delivery at once), a bale's scale barcode is held unique by the database, and selling-point
 * scope is enforced on every document.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const SNAPSHOT_NOTES = 5_000;
const SNAPSHOT_DELIVERIES = 20_000;
const SNAPSHOT_BALES = 100_000;
const SNAPSHOT_READINGS = 500;

const pad = (n: number, width = 7) => String(n).padStart(width, "0");
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

type Db = Pick<PrismaClient, "transporterNote" | "transporterNoteLine" | "deliveryNote" | "floorBale" | "scaleReading" | "growerBooking" | "grower" | "baleLocation" | "receivingSaleDate">;

@Injectable()
export class ErpReceivingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ── helpers ───────────────────────────────────────────────────────────
  /** A user restricted to some selling points sees and works only on their documents. */
  private scope(p: StaffPrincipal): { sellingPointId?: { in: string[] } } {
    return p.sellingPointIds.length > 0 ? { sellingPointId: { in: p.sellingPointIds } } : {};
  }

  private async contextWithSellingPoint(actor: StaffPrincipal): Promise<ErpContext> {
    const ctx = await this.settings.context(actor);
    if (!ctx.sellingPointId) throw failText("No selling point is set up. Add one under Administration → Reference data.");
    return ctx;
  }

  private async loadNote(db: Db, actor: StaffPrincipal, id: string) {
    const note = await db.transporterNote.findUnique({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });
    if (!note) throw notFoundText("Transporter delivery note not found");
    assertSellingPoint(actor, note.sellingPointId);
    return note;
  }

  /** The grower's pending (Open) delivery note; prefers one that still needs bales. */
  private async pendingDelivery(db: Db, actor: StaffPrincipal, growerNo: string) {
    const open = await db.deliveryNote.findMany({
      where: { growerNo, state: "OPEN", ...this.scope(actor) },
      orderBy: [{ createdAt: "asc" }, { docNo: "asc" }],
      include: { _count: { select: { bales: { where: { ejected: false } } } } },
    });
    return open.find((d) => d._count.bales < d.balesDeclared) ?? open[0];
  }

  private async validGrower(db: Db, raw: string): Promise<string> {
    const growerNo = normaliseGrowerNo(raw);
    if (!isValidGrowerNo(growerNo) || !(await db.grower.findUnique({ where: { growerNo }, select: { growerNo: true } }))) throw fail("GROWER_INVALID", {}, "growerNo");
    return growerNo;
  }

  private lockTransporterNote = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM transporter_notes WHERE id = ${id} FOR UPDATE`;
  private lockDelivery = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM delivery_notes WHERE id = ${id} FOR UPDATE`;

  // ── reads ─────────────────────────────────────────────────────────────
  async snapshot(actor: StaffPrincipal): Promise<ErpReceivingSnapshot> {
    // Never refuses a signed-in user (the web waits for this before it opens); staff outside the floor chain simply get nothing.
    if (!inSnapshotAudience(actor, "receiving")) return { transporterNotes: [], deliveryNotes: [], bales: [], scaleReadings: [] };
    const ctx = await this.settings.context(actor);
    const scope = this.scope(actor);
    // The working window (ERP_FLOOR_WINDOW_DAYS): recent days plus anything unfinished, however old.
    const w = this.settings.workingWindow();
    const notesWhere = { ...scope, OR: [{ createdAt: { gte: w.fromInstant } }, { state: "OPEN" as const }] };
    const deliveryWhere = { season: ctx.seasonYear, ...scope, ...deliveryNoteOpenOrRecent(w) };
    const [notes, deliveries, bales, readings] = await Promise.all([
      this.prisma.transporterNote.findMany({ where: notesWhere, orderBy: { createdAt: "desc" }, take: SNAPSHOT_NOTES, include: { lines: true } }),
      this.prisma.deliveryNote.findMany({ where: deliveryWhere, orderBy: { createdAt: "desc" }, take: SNAPSHOT_DELIVERIES }),
      // Newest first so that a cap, if it ever bites, drops the oldest bales (never the ones being worked on); put back in capture order below.
      this.prisma.floorBale.findMany({ where: { deliveryNote: deliveryWhere }, orderBy: { capturedAt: "desc" }, take: SNAPSHOT_BALES }),
      this.prisma.scaleReading.findMany({ orderBy: { weighedAt: "desc" }, take: SNAPSHOT_READINGS }),
    ]);
    return { transporterNotes: notes.map(toTransporterNote), deliveryNotes: deliveries.map(toDeliveryNote), bales: bales.reverse().map(toFloorBale), scaleReadings: readings.map(toScaleReading) };
  }

  // ── transporter delivery note ─────────────────────────────────────────
  async createNote(actor: StaffPrincipal, body: TransporterNoteBody, meta: RequestMeta): Promise<TransporterNote> {
    const ctx = await this.contextWithSellingPoint(actor);
    return this.prisma.$transaction(async (tx) => {
      const n = await nextErpSequence(tx, "tdn");
      const note = await tx.transporterNote.create({
        data: { id: `tdn-${pad(n)}`, docNo: `TDN${pad(n)}`, sellingPointId: ctx.sellingPointId, transporterName: body.transporterName, idNumber: body.idNumber, vehicleReg: body.vehicleReg, phone: body.phone, permitNo: body.permitNo || null, createdBy: actor.id },
        include: { lines: true },
      });
      await this.audit.record(tx, actor, { action: "receiving.create-transporter-note", entityType: "TransporterNote", entityId: note.id, entityRef: note.docNo, next: { transporterName: note.transporterName, vehicleReg: note.vehicleReg } }, meta);
      return toTransporterNote(note);
    }, TX_OPTIONS);
  }

  /** Edit Transporter Details. Whether a COMPLETED note may be edited is not documented (UQ-18) → refused. */
  async updateNote(actor: StaffPrincipal, id: string, body: TransporterNoteBody, meta: RequestMeta): Promise<TransporterNote> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTransporterNote(tx, id);
      const note = await this.loadNote(tx, actor, id);
      if (note.state !== "OPEN") throw failText("Only an Open transporter delivery note can be edited (editing a completed note is not documented — UQ-18).");
      const view = (v: { transporterName: string; idNumber: string; vehicleReg: string; phone: string; permitNo?: string | null }) => ({ transporterName: v.transporterName, idNumber: v.idNumber, vehicleReg: v.vehicleReg, phone: v.phone, permitNo: v.permitNo || undefined });
      const updated = await tx.transporterNote.update({
        where: { id },
        data: { transporterName: body.transporterName, idNumber: body.idNumber, vehicleReg: body.vehicleReg, phone: body.phone, permitNo: body.permitNo || null },
        include: { lines: true },
      });
      await this.audit.record(tx, actor, { action: "receiving.update-transporter-note", entityType: "TransporterNote", entityId: id, entityRef: note.docNo, previous: view(note), next: view(updated) }, meta);
      return toTransporterNote(updated);
    }, TX_OPTIONS);
  }

  async addGrower(actor: StaffPrincipal, id: string, body: AddGrowerBody, meta: RequestMeta): Promise<{ note: TransporterNote; line: { growerNo: string; location: string; bales: number; saleDay: number; saleMonth: number }; warning?: string }> {
    const ctx = await this.contextWithSellingPoint(actor);
    const policy = (await this.settings.values()).unbookedPolicy;
    return this.prisma.$transaction(async (tx) => {
      await this.lockTransporterNote(tx, id);
      const note = await this.loadNote(tx, actor, id);
      if (note.state !== "OPEN") throw failText("Growers can only be added to an Open transporter delivery note.");
      const saleDate = await requireActiveSaleDate(tx, ctx);
      const growerNo = await this.validGrower(tx, body.growerNo);

      const location = body.location.trim().toUpperCase();
      if (!(await tx.baleLocation.findUnique({ where: { code: location }, select: { code: true } }))) throw failText(`Unknown receiving location “${location}”.`);

      const { saleDay, saleMonth, sellDate } = sellDateFor(saleDate, body.saleDay, body.saleMonth);
      if (!isRealIsoDate(sellDate)) throw failText(`The sale day and month (${saleDay}/${saleMonth}) are not a real date.`);

      // Booking check: "receiving and balancing check the bales delivered against these bookings" (Manual 02).
      const [booked, already] = await Promise.all([
        tx.growerBooking.aggregate({ where: { growerNo, sellDate: dateColumn(sellDate) }, _sum: { balesBooked: true } }),
        tx.transporterNoteLine.aggregate({ where: { growerNo, saleDay, saleMonth }, _sum: { bales: true } }),
      ]);
      const check = checkBookings({ growerNo, booked: booked._sum.balesBooked ?? 0, alreadyDeclared: already._sum.bales ?? 0, bales: body.bales, policy });
      if (check.blocked) throw fail("BOOKING_MISMATCH", check.params, "bales");
      const warning = check.short ? formatMessage("BOOKING_MISMATCH", check.params) : undefined;

      const line = { growerNo, location, bales: body.bales, saleDay, saleMonth };
      await tx.transporterNoteLine.create({ data: { noteId: id, position: note.lines.length, ...line } });
      await this.audit.record(tx, actor, { action: "receiving.add-grower", entityType: "TransporterNote", entityId: id, entityRef: note.docNo, next: line, reason: warning }, meta);
      return { note: toTransporterNote(await this.loadNote(tx, actor, id)), line, ...(warning ? { warning } : {}) };
    }, TX_OPTIONS);
  }

  async removeGrower(actor: StaffPrincipal, id: string, index: number, meta: RequestMeta): Promise<TransporterNote> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTransporterNote(tx, id);
      const note = await this.loadNote(tx, actor, id);
      if (note.state !== "OPEN") throw failText("Growers can only be removed from an Open transporter delivery note.");
      const line = note.lines[index];
      if (!line) throw failText("That grower line no longer exists.");
      await tx.transporterNoteLine.delete({ where: { id: line.id } });
      await tx.$executeRaw`UPDATE transporter_note_lines SET position = position - 1 WHERE "noteId" = ${id} AND position > ${line.position}`;
      await this.audit.record(tx, actor, { action: "receiving.remove-grower", entityType: "TransporterNote", entityId: id, entityRef: note.docNo, previous: { growerNo: line.growerNo, location: line.location, bales: line.bales, saleDay: line.saleDay, saleMonth: line.saleMonth } }, meta);
      return toTransporterNote(await this.loadNote(tx, actor, id));
    }, TX_OPTIONS);
  }

  /** Complete Delivery → Confirm Delivery Complete: closes the transporter note and creates one grower delivery note per grower. */
  async completeNote(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<{ note: TransporterNote; gdns: DeliveryNote[] }> {
    const ctx = await this.contextWithSellingPoint(actor);
    return this.prisma.$transaction(async (tx) => {
      await this.lockTransporterNote(tx, id);
      const note = await this.loadNote(tx, actor, id);
      if (note.state !== "OPEN") throw failText("This transporter delivery note is already completed.");
      if (note.lines.length === 0) throw failText("Add at least one grower before completing the delivery.");
      const saleDate = await requireActiveSaleDate(tx, ctx);
      const saleYear = Number(saleDate.slice(0, 4));

      const gdns: DeliveryNote[] = [];
      for (const line of gdnCreationOrder(note.lines)) {
        const sellingDate = `${saleYear}-${pad(line.saleMonth, 2)}-${pad(line.saleDay, 2)}`;
        if (!isRealIsoDate(sellingDate)) throw failText(`Grower ${line.growerNo}: ${line.saleDay}/${line.saleMonth} is not a real date in ${saleYear}.`);
        const n = await nextErpSequence(tx, "gdn");
        const gdn = await tx.deliveryNote.create({
          data: { id: `gdn-${pad(n)}`, docNo: `GDN${pad(n)}`, transporterNoteId: id, growerNo: line.growerNo, location: line.location, balesDeclared: line.bales, sellingPointId: note.sellingPointId, sellingDate: dateColumn(sellingDate), season: ctx.seasonYear },
        });
        await tx.transporterNoteLine.update({ where: { id: line.id }, data: { gdnId: gdn.id } });
        gdns.push(toDeliveryNote(gdn));
      }
      await tx.transporterNote.update({ where: { id }, data: { state: "COMPLETED", completedAt: new Date() } });
      const done = await this.loadNote(tx, actor, id);
      const totalBales = done.lines.reduce((a, l) => a + l.bales, 0);
      await this.audit.record(
        tx,
        actor,
        { action: "receiving.complete-transporter-note", entityType: "TransporterNote", entityId: id, entityRef: note.docNo, previous: { state: "OPEN" }, next: { state: "COMPLETED", gdns: done.lines.map((l) => ({ growerNo: l.growerNo, gdnId: l.gdnId })) }, reason: `${done.lines.length} growers, ${totalBales} bales` },
        meta,
      );
      return { note: toTransporterNote(done), gdns };
    }, TX_OPTIONS);
  }

  // ── bale capture ──────────────────────────────────────────────────────
  /** Validation order follows Manual 03's message list. */
  async captureBale(actor: StaffPrincipal, body: CaptureBaleBody, meta: RequestMeta) {
    const scaleBarcode = body.scaleBarcode.trim();
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (!isValidScaleBarcode(scaleBarcode)) throw fail("BARCODE_CHECK", {}, "scaleBarcode");
        const growerNo = await this.validGrower(tx, body.growerNo);
        const pending = await this.pendingDelivery(tx, actor, growerNo);
        if (!pending) throw fail("NO_PENDING_DELIVERY", {}, "growerNo");

        // Serialise everything that changes this delivery, then look again: it may have been completed while we waited.
        await this.lockDelivery(tx, pending.id);
        const note = await tx.deliveryNote.findUniqueOrThrow({ where: { id: pending.id } });
        if (note.state !== "OPEN") throw fail("NO_PENDING_DELIVERY", {}, "growerNo");

        const existing = await tx.floorBale.findFirst({ where: { scaleBarcode, ejected: false }, include: { deliveryNote: { select: { state: true } } } });
        if (existing) {
          if (existing.deliveryNote.state !== "OPEN") throw fail("BALE_IN_CLOSED_DOCUMENT", {}, "scaleBarcode");
          throw fail("BALE_ALREADY_CAPTURED", { barcode: scaleBarcode }, "scaleBarcode");
        }
        const reading = await tx.scaleReading.findUnique({ where: { scaleBarcode } });
        if (!reading) throw fail("SCALE_READING_MISSING", { barcode: scaleBarcode }, "scaleBarcode");

        const g = validateGroup(body.group);
        if (!g.ok && g.key) throw fail(g.key, {}, "group");
        const l = validateLot(body.lot);
        if (!l.ok && l.key) throw fail(l.key, {}, "lot");

        const bale = await tx.floorBale.create({
          data: { id: `bale-${await nextErpSequence(tx, "bale")}`, scaleBarcode, growerNo, deliveryNoteId: note.id, group: Number(body.group), lot: body.lot.trim(), mass: reading.mass, capturedBy: actor.id, isDemo: reading.isDemo },
        });
        const captured = await tx.floorBale.count({ where: { deliveryNoteId: note.id, ejected: false } });
        await this.audit.record(tx, actor, { action: "receiving.capture-bale", entityType: "Bale", entityId: bale.id, entityRef: scaleBarcode, next: { gdn: note.docNo, group: bale.group, lot: bale.lot, mass: bale.mass }, reason: `${captured} of ${note.balesDeclared}` }, meta);
        return { bale: toFloorBale(bale), gdnId: note.id, gdnDocNo: note.docNo, captured, declared: note.balesDeclared, balanced: captured === note.balesDeclared, message: formatMessage("BALE_ADDED") };
      }, TX_OPTIONS);
    } catch (e) {
      // Two clerks capturing the same scale barcode at the same instant: the unique index is the backstop.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw fail("BALE_ALREADY_CAPTURED", { barcode: scaleBarcode }, "scaleBarcode");
      throw e;
    }
  }

  /** Complete Delivery (Manual 03 Step 5): tally, groups, lots, repeated group+lot → Open → Tickets Printing. */
  async completeDelivery(actor: StaffPrincipal, body: CompleteDeliveryBody, meta: RequestMeta): Promise<{ note: DeliveryNote; message: string }> {
    return this.prisma.$transaction(async (tx) => {
      const growerNo = await this.validGrower(tx, body.growerNo);
      const found = body.gdnId
        ? await tx.deliveryNote.findFirst({ where: { id: body.gdnId, growerNo, state: "OPEN", ...this.scope(actor) } })
        : await this.pendingDelivery(tx, actor, growerNo);
      if (!found) throw fail("NO_PENDING_DELIVERY", {}, "growerNo");

      await this.lockDelivery(tx, found.id);
      const note = await tx.deliveryNote.findUniqueOrThrow({ where: { id: found.id } });
      if (note.state !== "OPEN") throw fail("NO_PENDING_DELIVERY", {}, "growerNo");

      const bales = await tx.floorBale.findMany({ where: { deliveryNoteId: note.id, ejected: false }, orderBy: [{ capturedAt: "asc" }, { id: "asc" }] });
      const failure = checkDeliveryComplete(bales, note.balesDeclared);
      if (failure) throw fail(failure.key, failure.params ?? {});

      const { highest, lowest } = lotRange(bales);
      const closed = await tx.deliveryNote.update({ where: { id: note.id }, data: { lotHighest: highest, lotLowest: lowest, state: "TICKETS_PRINTING", deliveryClosedAt: new Date() } });
      await this.audit.record(tx, actor, { action: "receiving.complete-delivery", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, previous: { state: "OPEN" }, next: { state: "TICKETS_PRINTING" }, reason: `${bales.length} of ${note.balesDeclared} bales` }, meta);
      return { note: toDeliveryNote(closed), message: formatMessage("DELIVERY_CLOSED", { gdn: note.docNo, grower: growerNo }) };
    }, TX_OPTIONS);
  }

  /** Eject Bale using Scale Barcode (supervisor): removes a bale captured by mistake so it can be captured again. */
  async ejectBale(actor: StaffPrincipal, body: EjectBaleBody, meta: RequestMeta) {
    const scaleBarcode = body.scaleBarcode.trim();
    return this.prisma.$transaction(async (tx) => {
      const bale = await tx.floorBale.findFirst({ where: { scaleBarcode, ejected: false } });
      if (!bale) throw fail("BARCODE_CHECK", {}, "scaleBarcode");
      await this.lockDelivery(tx, bale.deliveryNoteId);
      const note = await tx.deliveryNote.findUnique({ where: { id: bale.deliveryNoteId } });
      if (!note) throw failText("The bale's delivery note was not found.");
      assertSellingPoint(actor, note.sellingPointId);
      // the bale may have been ejected by someone else while we waited for the lock
      const current = await tx.floorBale.findUnique({ where: { id: bale.id } });
      if (!current || current.ejected) throw fail("BARCODE_CHECK", {}, "scaleBarcode");

      const decision = planEject({ state: note.state, docNo: note.docNo, hasTicketBarcodes: (await tx.floorBale.count({ where: { deliveryNoteId: note.id, ejected: false, ticketBarcode: { not: null } } })) > 0 });
      if (!decision.ok) throw failText(decision.message);

      const reopened = decision.reopen;
      const updatedNote = reopened ? await tx.deliveryNote.update({ where: { id: note.id }, data: { state: "OPEN", deliveryClosedAt: null } }) : note;
      const ejected = await tx.floorBale.update({ where: { id: bale.id }, data: { ejected: true } });
      await this.audit.record(
        tx,
        actor,
        { action: "receiving.eject-bale", entityType: "Bale", entityId: bale.id, entityRef: scaleBarcode, previous: { id: bale.id, gdn: note.docNo, growerNo: bale.growerNo, group: bale.group, lot: bale.lot, mass: bale.mass }, next: { ejected: true, deliveryReopened: reopened }, reason: body.reason },
        meta,
      );
      return { bale: toFloorBale(ejected), note: toDeliveryNote(updatedNote), reopened, message: formatMessage("BALE_EJECTED") };
    }, TX_OPTIONS);
  }

  /** Simulated scale: creates the next weigh event so the demo can capture more bales. No scale is connected — never in production. */
  async weigh(actor: StaffPrincipal, body: WeighBody): Promise<ScaleReading> {
    if (this.env.NODE_ENV === "production") throw failText("The scale simulator is for development only. In production, bale weights must come from the scale.", undefined, 403);
    const ctx = await this.settings.context(actor);
    return this.prisma.$transaction(async (tx) => {
      const n = await nextErpSequence(tx, "scaleBarcode");
      const reading = await tx.scaleReading.create({ data: { scaleBarcode: scaleBarcodeFor(ctx.businessDate, n), mass: body.mass ?? simulatedMass(n), scaleId: "SCALE-1", isDemo: true } });
      return toScaleReading(reading);
    }, TX_OPTIONS);
  }
}

