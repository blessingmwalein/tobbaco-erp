import { Inject, Injectable } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import { formatMessage, type DeliveryNote, type ErpTicketsSnapshot } from "@tobacco/shared";
import {
  barcodeRun,
  firstMissingBarcode,
  nextBarcodeAfterConfirm,
  notWaitingForTickets,
  parseTicketBarcode,
  planInterrupted,
  planReverse,
  ticketOrder,
  type GdnBody,
  type InterruptedTicketBody,
  type PrintTicketsBody,
  type ReversePrintingBody,
  type SetStartBarcodeBody,
  type SplitSaleNoteBody,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { deliveryNoteOpenOrRecent } from "../common/working-window";
import { requireActiveSaleDate } from "../common/sale-date";
import { assertSellingPoint } from "../common/selling-point";
import { toDeliveryNote, toTicketEvent } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/**
 * Ticket printing (Manual 04): start barcode → allocate barcodes (group, then lot order) → print → confirm. Confirming locks the
 * barcodes for the season. Start barcodes belong to each user. No printer is connected: "print" records an audited event only.
 * Server side of apps/web/src/mock/domain/tickets.ts — same rules, order of checks and messages; the pure parts are in
 * `@tobacco/validation` (erp/tickets.ts).
 *
 * What the mock could not do: barcode allocation is serialised floor-wide (an advisory lock) so two deliveries can never be given the
 * same barcodes, every change runs in one transaction with the delivery row locked, and the selling-point scope is enforced.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const SNAPSHOT_EVENTS = 5_000;
const UPDATE_CHUNK = 50;

type Db = Pick<PrismaClient, "deliveryNote" | "floorBale" | "ticketEvent" | "userNextBarcode">;
type EventKind = "ALLOCATE" | "PRINT" | "REPRINT" | "CONFIRM" | "REVERSE" | "INTERRUPT";

const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

@Injectable()
export class ErpTicketsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  // ── helpers ───────────────────────────────────────────────────────────
  private lockAllocation = (tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('erp-ticket-allocation'))`;
  private lockDelivery = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM delivery_notes WHERE id = ${id} FOR UPDATE`;

  /** Locks the delivery, then reads it: what we see is what we will change. */
  private async lockedNote(tx: Tx, actor: StaffPrincipal, gdnId: string) {
    const found = await tx.deliveryNote.findUnique({ where: { id: gdnId }, select: { id: true } });
    if (!found) throw notFoundText("Delivery note not found");
    await this.lockDelivery(tx, gdnId);
    const note = await tx.deliveryNote.findUniqueOrThrow({ where: { id: gdnId } });
    assertSellingPoint(actor, note.sellingPointId);
    return note;
  }

  private requirePrinting(note: { state: DeliveryNote["state"]; docNo: string }): void {
    const why = notWaitingForTickets(note.state, note.docNo);
    if (why) throw failText(why);
  }

  private async barcodedBales(db: Db, deliveryNoteId: string) {
    return ticketOrder(await db.floorBale.findMany({ where: { deliveryNoteId, ejected: false } }));
  }

  private pushEvent = (db: Db, gdnId: string, kind: EventKind, detail: string, userId: string) => db.ticketEvent.create({ data: { gdnId, kind, userId, detail } });

  private barcodeOrFail(raw: string, field: string): string {
    const parsed = parseTicketBarcode(raw);
    if (!parsed.ok) throw fail("BARCODE_INVALID_TICKET", {}, field);
    return parsed.barcode;
  }

  /**
   * Gives `bales` (in ticket order) consecutive barcodes from `start`. Refuses if any is already used by another delivery of the same
   * season, or by a bale of this delivery that keeps its barcode (`retained`). Caller holds the allocation lock.
   */
  private async allocateRun(tx: Tx, note: { id: string; season: number }, bales: Array<{ id: string }>, start: string, retained: readonly string[] = []) {
    const { barcodes, next } = barcodeRun(start, bales.length);
    const clash = await tx.floorBale.findFirst({ where: { ticketBarcode: { in: barcodes }, ejected: false, deliveryNoteId: { not: note.id }, deliveryNote: { season: note.season } }, select: { id: true } });
    if (clash || barcodes.some((b) => retained.includes(b))) throw fail("BARCODES_ALREADY_USED");
    // Clear first: a new run may overlap this delivery's previous one.
    await tx.floorBale.updateMany({ where: { id: { in: bales.map((b) => b.id) } }, data: { ticketBarcode: null } });
    for (const c of chunks(bales.map((b, i) => ({ id: b.id, barcode: barcodes[i]! })), UPDATE_CHUNK)) {
      await Promise.all(c.map((x) => tx.floorBale.update({ where: { id: x.id }, data: { ticketBarcode: x.barcode } })));
    }
    return { first: barcodes[0]!, last: barcodes[barcodes.length - 1]!, next, count: barcodes.length };
  }

  private allocationResult = (first: string, last: string, count: number) => ({ first, last, count, message: formatMessage("TICKETS_ALLOCATED", { count, first, last }) });

  // ── reads ─────────────────────────────────────────────────────────────
  async snapshot(actor: StaffPrincipal): Promise<ErpTicketsSnapshot> {
    const scope = actor.sellingPointIds.length > 0 ? { sellingPointId: { in: actor.sellingPointIds } } : {};
    // The roll position is the caller's own, so it is always returned; the shared event log only to the floor chain.
    const seesEvents = inSnapshotAudience(actor, "tickets");
    const w = this.settings.workingWindow(); // recent days plus unfinished deliveries (ERP_FLOOR_WINDOW_DAYS)
    const [events, next] = await Promise.all([
      seesEvents ? this.prisma.ticketEvent.findMany({ where: { deliveryNote: { ...scope, ...deliveryNoteOpenOrRecent(w) } }, orderBy: { at: "desc" }, take: SNAPSHOT_EVENTS }) : [],
      this.prisma.userNextBarcode.findUnique({ where: { userId: actor.id } }),
    ]);
    return { ticketEvents: events.map(toTicketEvent), nextBarcode: next?.barcode ?? null };
  }

  // ── Set Starting Barcode ──────────────────────────────────────────────
  /** The full 10-character barcode on the first ticket of the roll (9 digits + check character). */
  async setStartBarcode(actor: StaffPrincipal, body: SetStartBarcodeBody, meta: RequestMeta) {
    const ctx = await this.settings.context(actor);
    return this.prisma.$transaction(async (tx) => {
      await this.lockAllocation(tx);
      const note = await this.lockedNote(tx, actor, body.gdnId);
      this.requirePrinting(note);
      await requireActiveSaleDate(tx, ctx);
      const start = this.barcodeOrFail(body.startBarcode, "startBarcode");
      const bales = await this.barcodedBales(tx, note.id);
      if (bales.length === 0) throw failText("This delivery has no bales to allocate barcodes to.");
      const run = await this.allocateRun(tx, note, bales, start);
      await tx.deliveryNote.update({ where: { id: note.id }, data: { startBarcode: start } });
      await tx.userNextBarcode.upsert({ where: { userId: actor.id }, create: { userId: actor.id, barcode: run.next }, update: { barcode: run.next } });
      await this.pushEvent(tx, note.id, "ALLOCATE", `Start barcode ${start}: allocated ${run.count} barcodes (${run.first} – ${run.last})`, actor.id);
      await this.audit.record(tx, actor, { action: "tickets.set-start-barcode", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, next: { startBarcode: start, first: run.first, last: run.last, count: run.count } }, meta);
      return this.allocationResult(run.first, run.last, run.count);
    }, TX_OPTIONS);
  }

  /** "Use Next Barcode": allocate from the current user's roll. */
  async useNextBarcode(actor: StaffPrincipal, body: GdnBody, meta: RequestMeta) {
    const ctx = await this.settings.context(actor);
    return this.prisma.$transaction(async (tx) => {
      await this.lockAllocation(tx);
      const note = await this.lockedNote(tx, actor, body.gdnId);
      this.requirePrinting(note);
      await requireActiveSaleDate(tx, ctx);
      const saved = await tx.userNextBarcode.findUnique({ where: { userId: actor.id } });
      const cursor = saved && parseTicketBarcode(saved.barcode).ok ? saved.barcode : undefined;
      if (!cursor) throw fail("NO_PREVIOUS_BARCODE");
      const bales = await this.barcodedBales(tx, note.id);
      if (bales.length === 0) throw failText("This delivery has no bales to allocate barcodes to.");
      if (bales.some((b) => b.ticketBarcode)) throw failText("Barcodes are already allocated for this delivery. Use Set Starting Barcode to allocate again.");
      const run = await this.allocateRun(tx, note, bales, cursor);
      await tx.deliveryNote.update({ where: { id: note.id }, data: { startBarcode: cursor } });
      await tx.userNextBarcode.update({ where: { userId: actor.id }, data: { barcode: run.next } });
      await this.pushEvent(tx, note.id, "ALLOCATE", `Next barcode: allocated ${run.count} barcodes (${run.first} – ${run.last})`, actor.id);
      await this.audit.record(tx, actor, { action: "tickets.use-next-barcode", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, next: { first: run.first, last: run.last, count: run.count } }, meta);
      return this.allocationResult(run.first, run.last, run.count);
    }, TX_OPTIONS);
  }

  // ── Print / Confirm / Reverse ─────────────────────────────────────────
  /** Print Bale Tickets. No printer is connected — this records the print event. After confirmation a reason is required (reprint). */
  async printTickets(actor: StaffPrincipal, body: PrintTicketsBody, meta: RequestMeta) {
    const ctx = await this.settings.context(actor);
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, actor, body.gdnId);
      if (note.state === "OPEN") throw failText("Complete the delivery at receiving before printing tickets.");
      await requireActiveSaleDate(tx, ctx);
      const bales = await this.barcodedBales(tx, note.id);
      const missing = firstMissingBarcode(bales);
      if (missing !== null) throw fail("BALE_NO_BARCODE", { line: missing });
      const reprint = note.state !== "TICKETS_PRINTING";
      const reason = body.reason?.trim();
      if (reprint && (!reason || reason.length < 3)) throw failText("A reason is required to reprint tickets that were already confirmed.");
      await this.pushEvent(tx, note.id, reprint ? "REPRINT" : "PRINT", reprint ? `Reprinted ${bales.length} tickets — ${reason}` : `Printed ${bales.length} bale tickets`, actor.id);
      await this.audit.record(tx, actor, { action: reprint ? "tickets.reprint" : "tickets.print", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, reason: reason || null, next: { count: bales.length } }, meta);
      return { count: bales.length, reprint };
    }, TX_OPTIONS);
  }

  /** Confirm Ticket Printing: bales marked printed, delivery → Checked, next barcode saved, barcodes locked for the season. */
  async confirm(actor: StaffPrincipal, body: GdnBody, meta: RequestMeta): Promise<{ note: DeliveryNote; message: string }> {
    const ctx = await this.settings.context(actor);
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, actor, body.gdnId);
      this.requirePrinting(note);
      await requireActiveSaleDate(tx, ctx);
      const bales = await this.barcodedBales(tx, note.id);
      if (bales.length === 0) throw failText("This delivery has no bales to confirm.");
      const missing = firstMissingBarcode(bales);
      if (missing !== null) throw fail("BALE_NO_BARCODE", { line: missing });

      await tx.floorBale.updateMany({ where: { deliveryNoteId: note.id, ejected: false }, data: { printed: true, ticketDate: new Date(`${ctx.businessDate}T00:00:00.000Z`) } });
      const checked = await tx.deliveryNote.update({ where: { id: note.id }, data: { state: "CHECKED", ticketsConfirmedAt: new Date() } });
      // "After you confirm a delivery, your next barcode is saved automatically."
      const last = bales[bales.length - 1]!.ticketBarcode!;
      const saved = await tx.userNextBarcode.findUnique({ where: { userId: actor.id } });
      const next = nextBarcodeAfterConfirm(last, saved?.barcode);
      if (next) await tx.userNextBarcode.upsert({ where: { userId: actor.id }, create: { userId: actor.id, barcode: next }, update: { barcode: next } });
      await this.pushEvent(tx, note.id, "CONFIRM", "Ticket printing confirmed — barcodes locked for the season", actor.id);
      await this.audit.record(tx, actor, { action: "tickets.confirm", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, previous: { state: "TICKETS_PRINTING" }, next: { state: "CHECKED", first: bales[0]!.ticketBarcode, last } }, meta);
      return { note: toDeliveryNote(checked), message: formatMessage("TICKETS_CONFIRMED", { gdn: note.docNo }) };
    }, TX_OPTIONS);
  }

  /** Reverse Printing Status (supervisor only): Checked → Tickets Printing. Barcodes stay allocated; tickets are marked unprinted (UQ-19). */
  async reverse(actor: StaffPrincipal, body: ReversePrintingBody, meta: RequestMeta): Promise<{ note: DeliveryNote; message: string }> {
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, actor, body.gdnId);
      const decision = planReverse(note.state, note.docNo);
      if (!decision.ok) throw failText(decision.message);
      await tx.floorBale.updateMany({ where: { deliveryNoteId: note.id, ejected: false }, data: { printed: false, ticketDate: null } });
      const reopened = await tx.deliveryNote.update({ where: { id: note.id }, data: { state: "TICKETS_PRINTING", ticketsConfirmedAt: null } });
      await this.pushEvent(tx, note.id, "REVERSE", `Printing status reversed — ${body.reason}`, actor.id);
      await this.audit.record(tx, actor, { action: "tickets.reverse-printing", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, previous: { state: "CHECKED" }, next: { state: "TICKETS_PRINTING" }, reason: body.reason }, meta);
      return { note: toDeliveryNote(reopened), message: formatMessage("PRINTING_REVERSED", { gdn: note.docNo }) };
    }, TX_OPTIONS);
  }

  // ── Interrupted ticket / split sale ───────────────────────────────────
  /** The printer jammed or stock ran out part-way: bales after the last printed barcode are re-allocated from the new start barcode (UQ-11). */
  async interrupted(actor: StaffPrincipal, body: InterruptedTicketBody, meta: RequestMeta) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAllocation(tx);
      const note = await this.lockedNote(tx, actor, body.gdnId);
      this.requirePrinting(note);
      const last = this.barcodeOrFail(body.lastPrintedBarcode, "lastPrintedBarcode");
      const start = this.barcodeOrFail(body.newStartBarcode, "newStartBarcode");
      const bales = await this.barcodedBales(tx, note.id);
      const plan = planInterrupted(bales, last);
      if (!plan.ok) throw failText(plan.message);
      const remaining = bales.slice(plan.reallocateFrom);
      const retained = bales.slice(0, plan.reallocateFrom).flatMap((b) => (b.ticketBarcode ? [b.ticketBarcode] : []));
      const run = await this.allocateRun(tx, note, remaining, start, retained);
      await tx.userNextBarcode.upsert({ where: { userId: actor.id }, create: { userId: actor.id, barcode: run.next }, update: { barcode: run.next } });
      await this.pushEvent(tx, note.id, "INTERRUPT", `Interrupted after ${last}; ${remaining.length} tickets re-allocated from ${start} (${run.first} – ${run.last})`, actor.id);
      await this.audit.record(tx, actor, { action: "tickets.interrupted", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, next: { lastPrinted: last, newStart: start, reallocated: remaining.length } }, meta);
      return { ...this.allocationResult(run.first, run.last, run.count), lastPrinted: last };
    }, TX_OPTIONS);
  }

  /** Split this Sale: the manual lists the button but not what it does (UQ-11). Simulated: records an audited note only. */
  async splitSaleNote(actor: StaffPrincipal, body: SplitSaleNoteBody, meta: RequestMeta) {
    const text = body.note.trim();
    if (text.length < 3) throw failText("Describe how the bales are split (at least 3 characters).");
    return this.prisma.$transaction(async (tx) => {
      const note = await this.lockedNote(tx, actor, body.gdnId);
      await this.pushEvent(tx, note.id, "ALLOCATE", `Split-sale note (simulated, no effect): ${text}`, actor.id);
      await this.audit.record(tx, actor, { action: "tickets.split-sale-note", entityType: "DeliveryNote", entityId: note.id, entityRef: note.docNo, reason: text, next: { simulated: true } }, meta);
      return { recorded: true };
    }, TX_OPTIONS);
  }
}
