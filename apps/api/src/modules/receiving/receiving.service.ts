import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { checkTicketBarcode, type ShortfallOutcome, type ShortfallStatus } from "@tobacco/shared";
import { checkCanConfirmReceiving, checkComponentChoice, componentKey } from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { PrismaService } from "../../database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { loadComponents } from "../components/components.service";
import { DeckArranger, type Placement } from "../ledger/deck-arranger.service";
import { LedgerService, makeLedgerCtx } from "../ledger/ledger.service";
import { currentShortfalls } from "../reconciliation/reconciliation.aggregate";

@Injectable()
export class ReceivingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DeckArranger) private readonly arranger: DeckArranger,
  ) {}

  async list(principal: BuyerPrincipal, query: { status?: string; purchaseId?: string }) {
    const db = this.prisma.forOrganisation(principal.organisationId);
    return db.receivingSession.findMany({
      where: { status: query.status as any, purchaseId: query.purchaseId, },
      orderBy: { startedAt: "desc" },
      include: { shipment: { select: { id: true, reference: true, status: true, expectedBales: true, expectedMassKg: true, purchase: { select: { id: true, reference: true } }, destinationWarehouse: { select: { code: true, name: true } } } }, purchase: { select: { id: true, reference: true, totalBales: true, totalMassKg: true, receivingStatus: true } }, _count: { select: { scans: true, exceptions: true } } },
    });
  }

  async get(principal: BuyerPrincipal, id: string) {
    const db = this.prisma.forOrganisation(principal.organisationId);
    const session = await db.receivingSession.findUnique({
      where: { id },
      include: {
        scans: {
          orderBy: { scannedAt: "asc" },
          include: { bale: { select: { id: true, barcode: true, buyerGrade: true, timbGrade: true, growerNo: true, lotNo: true, massKg: true, uscPerKg: true, usdValue: true, status: true, currentWarehouseId: true, currentBayId: true, currentRowId: true } } },
        },
        exceptions: { orderBy: { raisedAt: "desc" } },
        shipment: {
          include: {
            bales: {
              include: { bale: { select: { id: true, barcode: true, buyerGrade: true, timbGrade: true, growerNo: true, lotNo: true, massKg: true, uscPerKg: true, usdValue: true, status: true, currentWarehouseId: true, currentBayId: true, currentRowId: true } } },
              orderBy: { id: "asc" },
            },
            destinationWarehouse: { select: { id: true, code: true, name: true } },
          },
        },
        purchase: {
          select: {
            id: true,
            reference: true,
            totalBales: true,
            totalMassKg: true,
            receivingStatus: true,
            bales: {
              orderBy: { barcode: "asc" },
              select: { id: true, barcode: true, buyerGrade: true, timbGrade: true, growerNo: true, lotNo: true, massKg: true, uscPerKg: true, usdValue: true, status: true, currentWarehouseId: true, currentBayId: true, currentRowId: true },
            },
          },
        },
      },
    });
    if (!session) throw AppError.notFound("Receiving session");
    return session;
  }

  async start(principal: BuyerPrincipal, input: { shipmentId: string; purchaseId?: string; reference: string; defaultWarehouseId?: string; defaultBayId?: string; defaultRowId?: string; notes?: string }, meta: RequestMeta) {
    const created = await this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const shipment = await tx.buyerShipment.findUnique({ where: { id: input.shipmentId } });
      if (!shipment) throw AppError.notFound("Shipment");
      if (shipment.status !== "ARRIVED" && shipment.status !== "RECEIVING") throw AppError.conflict("SHIPMENT_NOT_ARRIVED", "The shipment must be marked as arrived before receiving can start");
      const purchase = await tx.purchase.findUnique({ where: { id: shipment.purchaseId } });
      if (!purchase) throw AppError.notFound("Purchase");
      const openSession = await tx.receivingSession.findFirst({ where: { shipmentId: shipment.id, status: "OPEN" }, select: { reference: true } });
      if (openSession) throw AppError.conflict("PURCHASE_SESSION_OPEN", `Purchase already has an open receiving session (${openSession.reference})`);
      const session = await tx.receivingSession.create({ data: { buyerOrganisationId: principal.organisationId, purchaseId: purchase.id, shipmentId: shipment.id, reference: input.reference, startedById: principal.id, defaultWarehouseId: input.defaultWarehouseId ?? null, defaultBayId: input.defaultBayId ?? null, defaultRowId: input.defaultRowId ?? null, notes: input.notes ?? null } });
      await tx.buyerShipment.update({ where: { id: shipment.id }, data: { status: "RECEIVING" } });
      await tx.purchase.update({ where: { id: purchase.id }, data: { receivingStatus: "IN_PROGRESS" } });
      await this.audit.record(tx, principal, { action: "receiving.session.created", entityType: "ReceivingSession", entityId: session.id, entityRef: session.reference, next: input, organisationId: principal.organisationId }, meta);
      return session;
    });
    return created;
  }

  async scan(principal: BuyerPrincipal, sessionId: string, input: { barcode: string; massKg?: string; warehouseId?: string; bayId?: string; rowId?: string; note?: string; component?: string }, meta: RequestMeta) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      // the tobacco component to record on the bale (Lamina, Fines, ...): it must be one the company has and has switched on
      if (input.component) {
        const choice = checkComponentChoice(input.component, await loadComponents(tx, principal.organisationId));
        if (!choice.ok) throw AppError.unprocessable(choice.code, choice.message);
      }
      const session = await tx.receivingSession.findUnique({ where: { id: sessionId }, include: { shipment: { include: { bales: { include: { bale: true } } } } } });
      if (!session) throw AppError.notFound("Receiving session");
      if (session.status !== "OPEN") throw AppError.conflict("SESSION_CLOSED", "This receiving session is no longer open");
      if (!session.shipment) throw AppError.conflict("SHIPMENT_REQUIRED", "This receiving session is not linked to a shipment");
      const raw = input.barcode;
      const checked = checkTicketBarcode(raw);
      let result: any = checked.valid ? "UNEXPECTED" : "INVALID_BARCODE";
      let bale: any = null;
      if (checked.valid) {
        bale = await tx.bale.findFirst({ where: { barcode: checked.barcode } }).catch(() => null);
        if (!bale) result = "UNEXPECTED";
        else if (bale.buyerOrganisationId !== principal.organisationId) result = "WRONG_BUYER";
        else if (bale.purchaseId !== session.purchaseId) result = "WRONG_PURCHASE";
        else if (!session.shipment.bales.some((line) => line.baleId === bale.id)) result = "UNEXPECTED";
        else if (bale.status === "EXCEPTION") result = "EXCEPTION";
        else if (bale.status !== "DISPATCHED" && bale.status !== "EXPECTED") result = "DUPLICATE_SCAN";
        else result = "RECEIVED";
      }
      if (result === "DUPLICATE_SCAN") throw AppError.conflict("DUPLICATE_SCAN", "Bale already scanned");
      if (result === "RECEIVED") {
        await this.ledger.receive(makeLedgerCtx(tx, principal), bale, { session: { type: "RECEIVING_SESSION", id: session.id, label: session.reference }, location: null, massKg: input.massKg });
        if (input.component && componentKey(bale.component) !== componentKey(input.component)) {
          await tx.bale.update({ where: { id: bale.id }, data: { component: input.component } });
          await this.audit.record(tx, principal, { action: "bale.component.changed", entityType: "Bale", entityId: bale.id, entityRef: bale.barcode, previous: { component: bale.component ?? null }, next: { component: input.component }, reason: `Set while receiving ${session.reference}`, organisationId: principal.organisationId }, meta);
          bale.component = input.component;
        }
      }
      const scan = await tx.receivingScan.create({ data: { sessionId: session.id, buyerOrganisationId: principal.organisationId, barcode: raw, result, baleId: bale?.id ?? null, massKg: input.massKg ?? null, warehouseId: null, bayId: null, rowId: null, scannedById: principal.id, note: input.note ?? null } });
      if (result === "RECEIVED" && bale) await tx.buyerShipmentBale.update({ where: { shipmentId_baleId: { shipmentId: session.shipment.id, baleId: bale.id } }, data: { status: "RECEIVED", receivedAt: new Date() } });
      if (result !== "RECEIVED") await tx.receivingException.create({ data: { buyerOrganisationId: principal.organisationId, sessionId: session.id, scanId: scan.id, baleId: bale?.id ?? null, barcode: raw, kind: result, explanation: input.note ?? (result === "EXCEPTION" ? "This bale was approved as lost (missing). A supervisor must reopen its missing-bale record before it can be received." : `Scan rejected: ${result}`), raisedById: principal.id } });
      await this.audit.record(tx, principal, { action: `receiving.scan.${String(result).toLowerCase()}`, entityType: "ReceivingScan", entityId: scan.id, entityRef: raw, next: { result, baleId: bale?.id ?? null }, organisationId: principal.organisationId }, meta);
      return { scan, bale, location: null };
    });
  }

  async confirm(principal: BuyerPrincipal, sessionId: string, meta: RequestMeta) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const session = await tx.receivingSession.findUnique({ where: { id: sessionId }, include: { shipment: { include: { bales: { include: { bale: true } } } }, purchase: { include: { bales: { orderBy: { barcode: "asc" } } } }, scans: { where: { result: "RECEIVED", voidedAt: null }, include: { bale: true }, orderBy: { scannedAt: "asc" } }, exceptions: { where: { status: "OPEN" } } } });
      if (!session) throw AppError.notFound("Receiving session");
      if (session.status !== "OPEN") throw AppError.conflict("SESSION_CLOSED", "This receiving session is no longer open");
      if (!session.shipment) throw AppError.conflict("SHIPMENT_REQUIRED", "This receiving session is not linked to a shipment");
      const receivedBales = session.scans.map((scan) => scan.bale).filter((bale): bale is NonNullable<typeof bale> => Boolean(bale));
      const expectedBarcodes = new Set(session.shipment.bales.map((line) => line.bale.barcode));
      const receivedBarcodes = new Set(receivedBales.map((bale) => bale.barcode));
      const unreceived = session.shipment.bales.filter((line) => !receivedBarcodes.has(line.bale.barcode));
      const records = unreceived.length ? await tx.baleShortfall.findMany({ where: { baleId: { in: unreceived.map((l) => l.baleId) } }, select: { baleId: true, status: true, outcome: true, raisedAt: true }, orderBy: { raisedAt: "desc" } }) : [];
      const recordByBale = currentShortfalls(records.map((r) => ({ id: r.baleId, baleId: r.baleId, status: r.status, outcome: r.outcome, reason: "OTHER", raisedAt: r.raisedAt })));
      const verdict = checkCanConfirmReceiving({
        unreceived: unreceived.map((l) => { const r = recordByBale.get(l.baleId); return { barcode: l.bale.barcode, shortfall: r ? { status: r.status as ShortfallStatus, outcome: r.outcome as ShortfallOutcome | null } : null }; }),
        openExceptions: session.exceptions.length,
      });
      if (!verdict.ok) {
        await tx.buyerShipment.update({ where: { id: session.shipment.id }, data: { status: "RECONCILIATION_REQUIRED" } });
        throw AppError.conflict(verdict.code, verdict.message);
      }
      const writtenOff = unreceived.length;
      if (receivedBales.some((bale) => !expectedBarcodes.has(bale.barcode))) {
        throw AppError.conflict("RECONCILIATION_MISMATCH", "One or more received bales are not on the purchase manifest");
      }
      const received = receivedBales.length;
      const scans = await tx.receivingScan.count({ where: { sessionId } });
      const reconciliation = { expectedBales: session.shipment.expectedBales, receivedBales: received, scanned: scans, missingBales: writtenOff, confirmedAt: new Date().toISOString(), shipmentId: session.shipment.id };
      const updated = await tx.receivingSession.update({ where: { id: sessionId }, data: { status: "CONFIRMED", confirmedById: principal.id, confirmedAt: new Date(), reconciliation: reconciliation as Prisma.InputJsonValue } });
      await tx.buyerShipment.update({ where: { id: session.shipment.id }, data: { status: "CONFIRMED", confirmedAt: new Date() } });
      await tx.purchase.update({ where: { id: session.purchase.id }, data: { receivingStatus: "PARTIALLY_RECEIVED" } });
      await this.audit.record(tx, principal, { action: "receiving.session.confirmed", entityType: "ReceivingSession", entityId: sessionId, entityRef: session.reference, next: reconciliation, organisationId: principal.organisationId }, meta);
      return updated;
    });
  }

  // ── Stock Management: arrange the received bales on decks by grade ───────────
  /** What the arrange screen needs: how many received bales are on a deck, which are not (by grade), and where the truck is being received. */
  async arrangement(principal: BuyerPrincipal, sessionId: string) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const session = await tx.receivingSession.findUnique({ where: { id: sessionId }, include: { shipment: { select: { destinationWarehouseId: true, destinationWarehouse: { select: { id: true, code: true, name: true } } } } } });
      if (!session) throw AppError.notFound("Receiving session");
      const received = await tx.receivingScan.findMany({ where: { sessionId, result: "RECEIVED", voidedAt: null, baleId: { not: null } }, select: { bale: { select: { id: true, barcode: true, buyerGrade: true, status: true, currentRowId: true } } } });
      const bales = received.map((r) => r.bale).filter((b): b is NonNullable<typeof b> => Boolean(b));
      const waiting = new Map<string, number>();
      for (const b of bales.filter((x) => x.status === "IN_STOCK" && !x.currentRowId)) waiting.set(b.buyerGrade, (waiting.get(b.buyerGrade) ?? 0) + 1);
      return {
        sessionStatus: session.status,
        warehouse: session.shipment?.destinationWarehouse ?? null,
        receivedBales: bales.length,
        onDecks: bales.filter((b) => b.currentRowId).length,
        waiting: [...waiting.entries()].map(([grade, count]) => ({ grade, count })).sort((x, y) => x.grade.localeCompare(y.grade)),
      };
    });
  }

  /** Once a confirmed session has every received bale on a deck it is complete: the shipment lines and the shipment are allocated too. */
  private async completeAllocation(tx: Parameters<Parameters<PrismaService["tenantTransaction"]>[1]>[0], principal: BuyerPrincipal, session: { id: string; reference: string; shipmentId: string; purchaseId: string; totalBales: number; reconciliation: unknown }, extra: Record<string, unknown>, meta: RequestMeta) {
    const reconciliation = { ...(session.reconciliation as Record<string, unknown> | null), ...extra, allocatedAt: new Date().toISOString() };
    const updated = await tx.receivingSession.update({ where: { id: session.id }, data: { status: "ALLOCATED", reconciliation: reconciliation as Prisma.InputJsonValue } });
    await tx.buyerShipmentBale.updateMany({ where: { shipmentId: session.shipmentId, status: { not: "MISSING" } }, data: { status: "ALLOCATED", allocatedAt: new Date() } });
    await tx.buyerShipment.update({ where: { id: session.shipmentId }, data: { status: "ALLOCATED", allocatedAt: new Date() } });
    const [allocated, writtenOffTotal] = await Promise.all([
      tx.buyerShipmentBale.count({ where: { shipment: { purchaseId: session.purchaseId }, status: "ALLOCATED" } }),
      tx.baleShortfall.count({ where: { purchaseId: session.purchaseId, status: "APPROVED", outcome: "LOST" } }),
    ]);
    await tx.purchase.update({ where: { id: session.purchaseId }, data: { receivingStatus: allocated + writtenOffTotal === session.totalBales ? "COMPLETE" : "PARTIALLY_RECEIVED" } });
    await this.audit.record(tx, principal, { action: "receiving.session.allocated", entityType: "ReceivingSession", entityId: session.id, entityRef: session.reference, next: reconciliation, organisationId: principal.organisationId }, meta);
    return updated;
  }

  /** The session a bale may be arranged for: open or confirmed, with a shipment; and the received bales that still have no deck. */
  private async arrangeable(tx: Parameters<Parameters<PrismaService["tenantTransaction"]>[1]>[0], sessionId: string) {
    const session = await tx.receivingSession.findUnique({
      where: { id: sessionId },
      include: { shipment: { select: { id: true, destinationWarehouseId: true } }, purchase: { select: { id: true, totalBales: true } } },
    });
    if (!session) throw AppError.notFound("Receiving session");
    if (session.status !== "OPEN" && session.status !== "CONFIRMED") throw AppError.conflict("SESSION_NOT_ARRANGEABLE", "Bales can only be arranged on decks while the receiving session is open or confirmed");
    if (!session.shipment) throw AppError.conflict("SHIPMENT_REQUIRED", "This receiving session is not linked to a shipment");
    return { session, shipment: session.shipment, purchase: session.purchase };
  }

  /**
   * Scan ONE received bale to put it on its deck: the one that already holds its grade and has room, else the next empty deck. The
   * worker may name another deck (`rowId`) when they put it elsewhere. The last bale of a confirmed session completes the allocation.
   */
  async arrangeScan(principal: BuyerPrincipal, sessionId: string, input: { barcode: string; rowId?: string }, meta: RequestMeta) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const { session, shipment, purchase } = await this.arrangeable(tx, sessionId);
      const checked = checkTicketBarcode(input.barcode);
      if (!checked.valid) throw AppError.unprocessable("INVALID_BARCODE", "That barcode's check character is wrong: scan it again");
      const bale = await tx.bale.findFirst({ where: { barcode: checked.barcode } });
      const scanned = bale ? await tx.receivingScan.findFirst({ where: { sessionId, baleId: bale.id, result: "RECEIVED", voidedAt: null }, select: { id: true } }) : null;
      if (!bale || !scanned) throw AppError.conflict("BALE_NOT_RECEIVED", "This bale was not received in this session: scan it into the session first");
      if (bale.status !== "IN_STOCK") throw AppError.conflict("BALE_NOT_IN_STOCK", `This bale is ${bale.status.toLowerCase().replace("_", " ")} and cannot be arranged`);
      if (bale.currentRowId) throw AppError.conflict("ALREADY_ON_DECK", `This bale is already on ${(await this.ledger.labelFor(tx, { warehouseId: bale.currentWarehouseId, bayId: bale.currentBayId, rowId: bale.currentRowId })) ?? "a deck"}`);
      const ctx = makeLedgerCtx(tx, principal);
      const ref = { type: "RECEIVING_SESSION" as const, id: session.id, label: session.reference };
      const scope = { warehouseId: shipment.destinationWarehouseId, ref, reason: "Arranged on a deck by grade" };
      const placement: Placement = input.rowId ? await this.arranger.arrangeOnto(ctx, bale, input.rowId, scope) : (await this.arranger.arrange(ctx, [bale], scope))[0]!;
      await this.audit.record(tx, principal, { action: "receiving.bale.arranged", entityType: "Bale", entityId: bale.id, entityRef: bale.barcode, next: { deck: placement.deck.code, bay: placement.deck.bayCode, grade: placement.grade, overflow: placement.overflow, chosen: Boolean(input.rowId) }, organisationId: principal.organisationId }, meta);

      // the last bale of a confirmed session completes the allocation
      const waiting = await tx.receivingScan.count({ where: { sessionId, result: "RECEIVED", voidedAt: null, bale: { is: { currentRowId: null, status: "IN_STOCK" } } } });
      const complete = session.status === "CONFIRMED" && waiting === 0;
      if (complete) await this.completeAllocation(tx, principal, { id: session.id, reference: session.reference, shipmentId: shipment.id, purchaseId: purchase.id, totalBales: purchase.totalBales, reconciliation: session.reconciliation }, { warehouseId: shipment.destinationWarehouseId }, meta);
      return { placement, waiting, complete };
    }, { timeoutMs: 60_000 });
  }

  /**
   * Arrange EVERY received bale that has no deck yet, by grade (a grade fills one deck, then the next). All or nothing: when a grade has no
   * deck left the answer says which and how many, and nothing is placed. A confirmed session is then complete. `bayId` and
   * `startingRowId` (the older "start from this row") narrow which decks may be used.
   */
  async arrangeAll(principal: BuyerPrincipal, sessionId: string, input: { warehouseId?: string; bayId?: string; startingRowId?: string }, meta: RequestMeta, opts: { requireConfirmed?: boolean } = {}) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const { session, shipment, purchase } = await this.arrangeable(tx, sessionId);
      if (opts.requireConfirmed && session.status !== "CONFIRMED") throw AppError.conflict("SESSION_NOT_CONFIRMED", "Confirm the reconciliation before finalising warehouse allocation");
      if (opts.requireConfirmed) {
        const full = await tx.buyerShipment.findUnique({ where: { id: shipment.id }, select: { status: true } });
        if (full?.status !== "CONFIRMED") throw AppError.conflict("SHIPMENT_NOT_CONFIRMED", "The shipment must be confirmed before warehouse allocation");
      }
      const warehouseId = input.warehouseId ?? shipment.destinationWarehouseId;
      const received = await tx.receivingScan.findMany({ where: { sessionId, result: "RECEIVED", voidedAt: null, baleId: { not: null } }, select: { bale: { select: { id: true, barcode: true, buyerGrade: true, status: true, currentRowId: true } } } });
      const unplaced = received.map((r) => r.bale).filter((b): b is NonNullable<typeof b> => Boolean(b) && b!.status === "IN_STOCK" && !b!.currentRowId);
      const ref = { type: "RECEIVING_SESSION" as const, id: session.id, label: session.reference };
      const placements = await this.arranger.arrange(makeLedgerCtx(tx, principal), unplaced, { warehouseId, bayId: input.bayId, startingRowId: input.startingRowId, ref, reason: "Arranged on decks by grade" });
      const decksUsed = [...new Set(placements.map((p) => `${p.deck.bayCode}/${p.deck.code}`))];
      await this.audit.record(tx, principal, { action: "receiving.session.arranged", entityType: "ReceivingSession", entityId: session.id, entityRef: session.reference, next: { arranged: placements.length, decks: decksUsed.slice(0, 50), warehouseId }, organisationId: principal.organisationId }, meta);
      const complete = session.status === "CONFIRMED";
      const updated = complete ? await this.completeAllocation(tx, principal, { id: session.id, reference: session.reference, shipmentId: shipment.id, purchaseId: purchase.id, totalBales: purchase.totalBales, reconciliation: session.reconciliation }, { warehouseId, bayId: input.bayId ?? null, startingRowId: input.startingRowId ?? null }, meta) : session;
      return { ...updated, arrangedBales: placements.length, decksUsed, complete };
    }, { timeoutMs: 120_000 });
  }

  /** The older "finalise": arrange what is left by grade and complete the confirmed session. */
  finalise(principal: BuyerPrincipal, sessionId: string, input: { warehouseId?: string; bayId?: string; startingRowId?: string }, meta: RequestMeta) {
    return this.arrangeAll(principal, sessionId, input, meta, { requireConfirmed: true });
  }

  /** A session's exceptions (wrong, unexpected or rejected scans), newest first. The open ones must be closed before the session can be confirmed. */
  async exceptions(principal: BuyerPrincipal, sessionId: string) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const session = await tx.receivingSession.findUnique({ where: { id: sessionId }, select: { id: true } });
      if (!session) throw AppError.notFound("Receiving session");
      return tx.receivingException.findMany({
        where: { sessionId },
        orderBy: { raisedAt: "desc" },
        select: { id: true, barcode: true, kind: true, explanation: true, status: true, raisedAt: true, resolvedAt: true, resolution: true },
      });
    });
  }

  /**
   * Close EVERY open exception of a session with one written reason, so a session with a few mistaken scans (the right bales were scanned
   * afterwards) can be confirmed. Each closure is audited like a single one: who closed it, when, and why.
   */
  async resolveAllExceptions(principal: BuyerPrincipal, sessionId: string, resolution: string, meta: RequestMeta) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const session = await tx.receivingSession.findUnique({ where: { id: sessionId }, select: { id: true, reference: true } });
      if (!session) throw AppError.notFound("Receiving session");
      const open = await tx.receivingException.findMany({ where: { sessionId, status: "OPEN" } });
      if (!open.length) return { resolved: 0 };
      const claimed = await tx.receivingException.updateMany({ where: { id: { in: open.map((e) => e.id) }, sessionId, status: "OPEN" }, data: { status: "RESOLVED", resolvedById: principal.id, resolvedAt: new Date(), resolution } });
      for (const e of open) await this.audit.record(tx, principal, { action: "receiving.exception.resolved", entityType: "ReceivingException", entityId: e.id, entityRef: e.barcode, previous: e, next: { status: "RESOLVED", resolution, closedWith: open.length > 1 ? `${open.length} exceptions of ${session.reference}` : session.reference }, reason: resolution, organisationId: principal.organisationId }, meta);
      return { resolved: claimed.count };
    });
  }

  async resolveException(principal: BuyerPrincipal, sessionId: string, exceptionId: string, resolution: string, meta: RequestMeta) {
    return this.prisma.tenantTransaction(principal.organisationId, async (tx) => {
      const exception = await tx.receivingException.findFirst({ where: { id: exceptionId, sessionId, status: "OPEN" } });
      if (!exception) throw AppError.notFound("Receiving exception");
      const updated = await tx.receivingException.update({ where: { id: exception.id }, data: { status: "RESOLVED", resolvedById: principal.id, resolvedAt: new Date(), resolution } });
      await this.audit.record(tx, principal, { action: "receiving.exception.resolved", entityType: "ReceivingException", entityId: exception.id, entityRef: exception.barcode, previous: exception, next: updated, organisationId: principal.organisationId }, meta);
      return updated;
    });
  }
}
