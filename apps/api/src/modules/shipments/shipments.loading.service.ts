import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { ShipmentDispatchResultDto, ShipmentLoadedBaleDto, ShipmentLoadingDto, ShipmentScanResultDto, ShipmentStatus } from "@tobacco/shared";
import {
  afterLoading,
  checkCanCancelShipment,
  checkCanDispatchShipment,
  checkCanEditShipment,
  checkCanExportShipment,
  checkEditCapacity,
  checkLoadingScan,
  parseLoadingBarcode,
  purchaseStatusAfterDispatch,
  remainingOnPurchase,
  type CreateBuyerShipmentInput,
  type ShipmentScanBody,
  type UpdateBuyerShipmentInput,
} from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import { toIsoDay } from "../../common/date-range";
import type { RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { formatReference, nextSequence } from "../../common/reference";
import { PrismaService, type TenantTx } from "../../database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { LedgerService, makeLedgerCtx } from "../ledger/ledger.service";
import { shipmentCsv, shipmentFilename, shipmentJson, type ShipmentExportData } from "./shipments.export";

/**
 * Shipments created IN THE SYSTEM by the dispatch clerk: create (driver, truck, capacity) → scan bales onto the truck → dispatch →
 * export, with the remaining bales of the purchase loaded on another shipment. The pure rules are in `@tobacco/validation`
 * (buyer/shipment-loading.ts); the receiving pipeline that follows (arrive, receive, reconcile) is unchanged.
 *
 * While a shipment is DRAFT its bales are RESERVED (a `BuyerShipmentBale` row exists — a bale can be on one shipment only) but keep
 * status EXPECTED; only dispatch flips them to DISPATCHED, through the ledger. Concurrency, with no explicit lock needed:
 *  - a scan claims a seat with ONE conditional update (`status = DRAFT AND expectedBales < maxBales`), so two clerks cannot overfill a
 *    truck, and the unique `baleId` refuses a bale loaded twice; either failure rolls the whole scan back;
 *  - dispatch and cancel first flip the status with a conditional update, which takes the row lock — a scan racing them waits, then
 *    finds the shipment no longer DRAFT.
 * A database CHECK (`expectedBales <= maxBales`) backs the capacity rule up.
 */
const TX_OPTIONS = { timeoutMs: 60_000 } as const;
const DISPATCHED_EXCLUDED = ["DRAFT", "CANCELLED"] as const;

const conflict = (code: string, message: string) => AppError.conflict(code, message);

const baleDto = (b: { id: string; barcode: string; growerNo: string | null; lotNo: string | null; buyerGrade: string | null; massKg: { toString(): string } }): ShipmentLoadedBaleDto => ({
  id: b.id,
  barcode: b.barcode,
  growerNo: b.growerNo,
  lotNo: b.lotNo,
  buyerGrade: b.buyerGrade,
  massKg: b.massKg.toString(),
});

@Injectable()
export class ShipmentLoadingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  // ── reads ─────────────────────────────────────────────────────────────
  /** Bales of the purchase that sit on a shipment (draft or dispatched). Cancelled shipments hold none: cancelling deletes the rows. */
  private assignedOnPurchase(tx: TenantTx, purchaseId: string) {
    return tx.buyerShipmentBale.count({ where: { shipment: { purchaseId } } });
  }

  private async view(tx: TenantTx, id: string): Promise<ShipmentLoadingDto> {
    const s = await tx.buyerShipment.findUnique({
      where: { id },
      include: {
        purchase: { select: { id: true, reference: true, totalBales: true } },
        destinationWarehouse: { select: { id: true, code: true, name: true } },
        bales: { include: { bale: { select: { id: true, barcode: true, growerNo: true, lotNo: true, buyerGrade: true, massKg: true } } }, orderBy: { bale: { barcode: "asc" } } },
      },
    });
    if (!s) throw AppError.notFound("Shipment");
    const assigned = await this.assignedOnPurchase(tx, s.purchaseId);
    return {
      id: s.id,
      reference: s.reference,
      status: s.status as ShipmentStatus,
      purchase: s.purchase,
      destinationWarehouse: s.destinationWarehouse,
      truckRegistration: s.truckRegistration,
      trailerRegistration: s.trailerRegistration,
      driverName: s.driverName,
      driverNationalId: s.driverNationalId,
      driverPhone: s.driverPhone,
      transporter: s.transporter,
      dispatchLocation: s.dispatchLocation,
      dispatchDate: s.dispatchDate.toISOString().slice(0, 10),
      expectedArrivalAt: s.expectedArrivalAt?.toISOString() ?? null,
      notes: s.notes,
      maxBales: s.maxBales,
      loadedBales: s.expectedBales,
      loadedMassKg: s.expectedMassKg.toString(),
      remainingOnPurchase: remainingOnPurchase(s.purchase.totalBales, assigned),
      dispatchedAt: s.dispatchedAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
      arrivedAt: s.arrivedAt?.toISOString() ?? null,
      bales: s.bales.map((l) => baleDto(l.bale)),
    };
  }

  /** The loading workspace / shipment detail. */
  get(actor: BuyerPrincipal, id: string): Promise<ShipmentLoadingDto> {
    return this.prisma.tenantTransaction(actor.organisationId, (tx) => this.view(tx, id));
  }

  // ── create and edit a draft ───────────────────────────────────────────
  private async requireStandardWarehouse(tx: TenantTx, id: string) {
    const warehouse = await tx.warehouse.findUnique({ where: { id } });
    if (!warehouse || warehouse.kind !== "STANDARD" || !warehouse.active) throw AppError.unprocessable("INVALID_LOCATION", "The destination warehouse is not active");
    return warehouse;
  }

  async create(actor: BuyerPrincipal, input: CreateBuyerShipmentInput, meta: RequestMeta): Promise<ShipmentLoadingDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const purchase = await tx.purchase.findUnique({ where: { id: input.purchaseId } });
      if (!purchase) throw AppError.notFound("Purchase");
      await this.requireStandardWarehouse(tx, input.destinationWarehouseId);
      if (remainingOnPurchase(purchase.totalBales, await this.assignedOnPurchase(tx, purchase.id)) < 1) {
        throw conflict("PURCHASE_FULLY_ASSIGNED", "Every bale of this purchase is already on a shipment");
      }
      const today = toIsoDay(new Date())!;
      const year = Number(today.slice(0, 4));
      const reference = formatReference("SHP", actor.organisationCode, year, await nextSequence(tx, actor.organisationId, `SHP-${year}`));
      const shipment = await tx.buyerShipment.create({
        data: {
          buyerOrganisationId: actor.organisationId,
          purchaseId: purchase.id,
          reference,
          status: "DRAFT",
          dispatchDate: new Date(`${today}T00:00:00Z`),
          dispatchLocation: input.dispatchLocation ?? null,
          destinationWarehouseId: input.destinationWarehouseId,
          expectedArrivalAt: input.expectedArrivalAt ? new Date(input.expectedArrivalAt) : null,
          truckRegistration: input.truckRegistration,
          trailerRegistration: input.trailerRegistration ?? null,
          driverName: input.driverName,
          driverNationalId: input.driverNationalId,
          driverPhone: input.driverPhone ?? null,
          transporter: input.transporter ?? null,
          notes: input.notes ?? null,
          maxBales: input.maxBales,
          expectedBales: 0,
          expectedMassKg: 0,
          createdById: actor.id,
        },
      });
      await this.audit.record(tx, actor, { action: "buyer.shipment.draft-created", entityType: "BuyerShipment", entityId: shipment.id, entityRef: reference, next: { purchaseId: purchase.id, truckRegistration: shipment.truckRegistration, driverName: shipment.driverName, maxBales: shipment.maxBales }, organisationId: actor.organisationId }, meta);
      return this.view(tx, shipment.id);
    }, TX_OPTIONS);
  }

  async update(actor: BuyerPrincipal, id: string, input: UpdateBuyerShipmentInput, meta: RequestMeta): Promise<ShipmentLoadingDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const s = await tx.buyerShipment.findUnique({ where: { id } });
      if (!s) throw AppError.notFound("Shipment");
      const notDraft = checkCanEditShipment(s.status);
      if (notDraft) throw conflict("SHIPMENT_NOT_DRAFT", notDraft);
      if (input.maxBales !== undefined) {
        const tooLow = checkEditCapacity(input.maxBales, s.expectedBales);
        if (tooLow) throw AppError.unprocessable("CAPACITY_BELOW_LOADED", tooLow);
      }
      if (input.destinationWarehouseId !== undefined) await this.requireStandardWarehouse(tx, input.destinationWarehouseId);

      const data: Prisma.BuyerShipmentUncheckedUpdateManyInput = {};
      for (const key of ["destinationWarehouseId", "dispatchLocation", "truckRegistration", "trailerRegistration", "driverName", "driverNationalId", "driverPhone", "transporter", "notes", "maxBales"] as const) {
        if (input[key] !== undefined) (data as Record<string, unknown>)[key] = input[key];
      }
      if (input.expectedArrivalAt !== undefined) data.expectedArrivalAt = new Date(input.expectedArrivalAt);
      if (Object.keys(data).length === 0) return this.view(tx, id);

      // Still a draft, and (when lowering the limit) still not holding more than the new limit — decided by the row itself.
      const updated = await tx.buyerShipment.updateMany({ where: { id, status: "DRAFT", ...(input.maxBales !== undefined ? { expectedBales: { lte: input.maxBales } } : {}) }, data });
      if (updated.count !== 1) throw conflict("SHIPMENT_CHANGED", "The shipment changed while you were editing it — reload and try again");
      const previous = Object.fromEntries(Object.keys(data).map((k) => [k, (s as Record<string, unknown>)[k] ?? null]));
      await this.audit.record(tx, actor, { action: "buyer.shipment.updated", entityType: "BuyerShipment", entityId: id, entityRef: s.reference, previous, next: data, organisationId: actor.organisationId }, meta);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }

  // ── scanning bales on and off the truck ───────────────────────────────
  async scan(actor: BuyerPrincipal, id: string, body: ShipmentScanBody, meta: RequestMeta): Promise<ShipmentScanResultDto> {
    try {
      return await this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
        const s = await tx.buyerShipment.findUnique({ where: { id }, select: { id: true, reference: true, status: true, purchaseId: true, maxBales: true, expectedBales: true } });
        if (!s) throw AppError.notFound("Shipment");

        const parsed = parseLoadingBarcode(body.barcode);
        let bale: Awaited<ReturnType<typeof tx.bale.findFirst>> = null;
        let onShipment: { id: string; reference: string } | null = null;
        if (parsed.valid) {
          // On this shipment's purchase first; failing that anywhere in the company, so the clerk is told it belongs to another purchase.
          bale = (await tx.bale.findFirst({ where: { barcode: parsed.barcode, purchaseId: s.purchaseId } })) ?? (await tx.bale.findFirst({ where: { barcode: parsed.barcode } }));
          if (bale) {
            const link = await tx.buyerShipmentBale.findUnique({ where: { baleId: bale.id }, include: { shipment: { select: { id: true, reference: true } } } });
            onShipment = link ? link.shipment : null;
          }
        }
        const refusal = checkLoadingScan({
          shipmentId: s.id,
          shipment: { status: s.status, purchaseId: s.purchaseId, maxBales: s.maxBales, loaded: s.expectedBales },
          barcode: parsed.valid ? parsed.barcode : undefined,
          bale: bale ? { barcode: bale.barcode, purchaseId: bale.purchaseId, status: bale.status, onShipment } : undefined,
        });
        if (refusal) throw refusal.httpStatus === 409 ? conflict(refusal.code, refusal.message) : AppError.unprocessable(refusal.code, refusal.message);
        const loadable = bale!;

        // Claim a seat: still a draft, and still room — decided by the row itself, so two clerks cannot overfill the truck.
        const claim = await tx.buyerShipment.updateMany({
          where: { id, status: "DRAFT", ...(s.maxBales !== null ? { expectedBales: { lt: s.maxBales } } : {}) },
          data: { expectedBales: { increment: 1 }, expectedMassKg: { increment: loadable.massKg } },
        });
        if (claim.count !== 1) {
          const now = await tx.buyerShipment.findUnique({ where: { id }, select: { status: true, maxBales: true } });
          if (now?.status !== "DRAFT") throw conflict("SHIPMENT_NOT_DRAFT", "Bales can only be scanned onto a shipment that is still being loaded.");
          throw conflict("TRUCK_FULL", `The truck is full (${now.maxBales} bales). Dispatch it, then put the remaining bales on another shipment.`);
        }
        await tx.buyerShipmentBale.create({ data: { buyerOrganisationId: actor.organisationId, shipmentId: id, baleId: loadable.id, massKgAtDispatch: loadable.massKg } });
        await this.audit.record(tx, actor, { action: "buyer.shipment.bale-loaded", entityType: "BuyerShipment", entityId: id, entityRef: s.reference, next: { barcode: loadable.barcode, massKg: loadable.massKg.toString() }, organisationId: actor.organisationId }, meta);

        const purchase = await tx.purchase.findUniqueOrThrow({ where: { id: s.purchaseId }, select: { totalBales: true } });
        const { loaded, full } = afterLoading(s.expectedBales, s.maxBales);
        return { bale: baleDto(loadable), loadedBales: loaded, maxBales: s.maxBales, remainingOnPurchase: remainingOnPurchase(purchase.totalBales, await this.assignedOnPurchase(tx, s.purchaseId)), full };
      }, TX_OPTIONS);
    } catch (e) {
      // The same bale loaded on two shipments at the same instant: the unique `baleId` lets one through.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw conflict("ALREADY_ON_ANOTHER_SHIPMENT", "That bale was just loaded on another shipment.");
      throw e;
    }
  }

  async removeBale(actor: BuyerPrincipal, id: string, baleId: string, meta: RequestMeta): Promise<ShipmentLoadingDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const s = await tx.buyerShipment.findUnique({ where: { id }, select: { id: true, reference: true, status: true } });
      if (!s) throw AppError.notFound("Shipment");
      if (s.status !== "DRAFT") throw conflict("SHIPMENT_NOT_DRAFT", "Bales can only be removed from a shipment that is still being loaded.");
      const link = await tx.buyerShipmentBale.findFirst({ where: { shipmentId: id, baleId }, include: { bale: { select: { barcode: true } } } });
      if (!link) throw AppError.notFound("Bale on this shipment");
      // Still a draft: decided by the row, which also keeps the loaded count equal to the bales on the truck.
      const updated = await tx.buyerShipment.updateMany({ where: { id, status: "DRAFT", expectedBales: { gte: 1 } }, data: { expectedBales: { decrement: 1 }, expectedMassKg: { decrement: link.massKgAtDispatch } } });
      if (updated.count !== 1) throw conflict("SHIPMENT_CHANGED", "The shipment changed — reload and try again");
      await tx.buyerShipmentBale.delete({ where: { id: link.id } });
      await this.audit.record(tx, actor, { action: "buyer.shipment.bale-removed", entityType: "BuyerShipment", entityId: id, entityRef: s.reference, previous: { barcode: link.bale.barcode }, organisationId: actor.organisationId }, meta);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }

  // ── dispatch and cancel ───────────────────────────────────────────────
  /** DRAFT → IN_TRANSIT: the truck leaves. The bales become DISPATCHED through the ledger, and the purchase and its reconciliation move on. */
  async dispatch(actor: BuyerPrincipal, id: string, input: { dispatchDate?: string }, meta: RequestMeta): Promise<ShipmentDispatchResultDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const s = await tx.buyerShipment.findUnique({ where: { id }, include: { purchase: true, destinationWarehouse: { select: { name: true } } } });
      if (!s) throw AppError.notFound("Shipment");
      const refusal = checkCanDispatchShipment({ status: s.status, loaded: s.expectedBales });
      if (refusal) throw conflict("CANNOT_DISPATCH", refusal);

      // Flip the status FIRST: it takes the row lock, so a scan racing this dispatch waits and then finds the shipment no longer DRAFT.
      const dispatchDate = new Date(`${input.dispatchDate ?? toIsoDay(new Date())!}T00:00:00Z`);
      const flipped = await tx.buyerShipment.updateMany({ where: { id, status: "DRAFT" }, data: { status: "IN_TRANSIT", dispatchedAt: new Date(), dispatchedById: actor.id, dispatchDate } });
      if (flipped.count !== 1) throw conflict("SHIPMENT_CHANGED", "The shipment changed — reload and try again");

      const links = await tx.buyerShipmentBale.findMany({ where: { shipmentId: id }, include: { bale: true } });
      if (links.length === 0) throw conflict("CANNOT_DISPATCH", "Load at least one bale before dispatching the truck.");
      if (links.some((l) => l.bale.purchaseId !== s.purchaseId)) throw conflict("BALE_NOT_ON_PURCHASE", "One or more loaded bales are not on this shipment's purchase");

      const ctx = makeLedgerCtx(tx, actor);
      for (const l of links) await this.ledger.markInTransit(ctx, l.bale, { shipment: { type: "SHIPMENT", id, label: s.reference }, truckRegistration: s.truckRegistration, destinationLabel: s.destinationWarehouse.name });

      // The loaded count is rewritten from the bales actually on the truck.
      const massKg = links.reduce((sum, l) => sum.plus(l.massKgAtDispatch), new Prisma.Decimal(0));
      await tx.buyerShipment.update({ where: { id }, data: { expectedBales: links.length, expectedMassKg: massKg } });

      const dispatchedBales = await tx.buyerShipmentBale.count({ where: { shipment: { purchaseId: s.purchaseId, status: { notIn: [...DISPATCHED_EXCLUDED] } } } });
      const nextStatus = purchaseStatusAfterDispatch(s.purchase.receivingStatus, dispatchedBales, s.purchase.totalBales);
      if (nextStatus !== s.purchase.receivingStatus) await tx.purchase.update({ where: { id: s.purchaseId }, data: { receivingStatus: nextStatus as typeof s.purchase.receivingStatus } });
      await tx.purchaseReconciliation.updateMany({ where: { purchaseId: s.purchaseId, status: "AWAITING_SHIPMENTS" }, data: { status: "IN_PROGRESS" } });
      await this.audit.record(tx, actor, { action: "buyer.shipment.dispatched", entityType: "BuyerShipment", entityId: id, entityRef: s.reference, previous: { status: "DRAFT" }, next: { status: "IN_TRANSIT", baleCount: links.length, massKg: massKg.toString(), truckRegistration: s.truckRegistration }, organisationId: actor.organisationId }, meta);

      const shipment = await this.view(tx, id);
      return { shipment, remainingOnPurchase: shipment.remainingOnPurchase };
    }, TX_OPTIONS);
  }

  /** Cancels a shipment that is still being loaded. Its bale rows are deleted, so the bales are free for another shipment. */
  async cancel(actor: BuyerPrincipal, id: string, reason: string, meta: RequestMeta): Promise<ShipmentLoadingDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const s = await tx.buyerShipment.findUnique({ where: { id }, select: { id: true, reference: true, status: true } });
      if (!s) throw AppError.notFound("Shipment");
      const refusal = checkCanCancelShipment(s.status);
      if (refusal) throw conflict("CANNOT_CANCEL", refusal);
      const flipped = await tx.buyerShipment.updateMany({ where: { id, status: "DRAFT" }, data: { status: "CANCELLED", expectedBales: 0, expectedMassKg: 0 } });
      if (flipped.count !== 1) throw conflict("SHIPMENT_CHANGED", "The shipment changed — reload and try again");
      const links = await tx.buyerShipmentBale.findMany({ where: { shipmentId: id }, include: { bale: { select: { barcode: true } } } });
      await tx.buyerShipmentBale.deleteMany({ where: { shipmentId: id } });
      await this.audit.record(tx, actor, { action: "buyer.shipment.cancelled", entityType: "BuyerShipment", entityId: id, entityRef: s.reference, previous: { status: "DRAFT", barcodes: links.map((l) => l.bale.barcode) }, next: { status: "CANCELLED" }, reason, organisationId: actor.organisationId }, meta);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }

  // ── export ────────────────────────────────────────────────────────────
  /** The shipment file, once dispatched. Each export is audited. */
  async export(actor: BuyerPrincipal, id: string, format: "csv" | "json", meta: RequestMeta): Promise<{ filename: string; mimeType: string; data: Buffer }> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const s = await tx.buyerShipment.findUnique({
        where: { id },
        include: { purchase: { select: { reference: true } }, destinationWarehouse: { select: { code: true, name: true } }, bales: { include: { bale: { select: { barcode: true, growerNo: true, lotNo: true, buyerGrade: true } } }, orderBy: { bale: { barcode: "asc" } } } },
      });
      if (!s) throw AppError.notFound("Shipment");
      const refusal = checkCanExportShipment(s.status);
      if (refusal) throw conflict("SHIPMENT_NOT_DISPATCHED", refusal);
      const data: ShipmentExportData = {
        reference: s.reference,
        dispatchDate: s.dispatchDate.toISOString().slice(0, 10),
        purchaseReference: s.purchase.reference,
        destination: s.destinationWarehouse,
        dispatchLocation: s.dispatchLocation,
        truckRegistration: s.truckRegistration,
        trailerRegistration: s.trailerRegistration,
        driverName: s.driverName,
        driverNationalId: s.driverNationalId,
        driverPhone: s.driverPhone,
        transporter: s.transporter,
        bales: s.bales.map((l) => ({ barcode: l.bale.barcode, growerNo: l.bale.growerNo, lotNo: l.bale.lotNo, buyerGrade: l.bale.buyerGrade, massKg: l.massKgAtDispatch.toString() })),
      };
      await this.audit.record(tx, actor, { action: "buyer.shipment.exported", entityType: "BuyerShipment", entityId: id, entityRef: s.reference, next: { format, bales: data.bales.length }, organisationId: actor.organisationId }, meta);
      return format === "json"
        ? { filename: shipmentFilename(s.reference, "json"), mimeType: "application/json; charset=utf-8", data: Buffer.from(shipmentJson(data), "utf8") }
        : { filename: shipmentFilename(s.reference, "csv"), mimeType: "text/csv; charset=utf-8", data: shipmentCsv(data, actor.name, actor.organisationName) };
    }, TX_OPTIONS);
  }
}
