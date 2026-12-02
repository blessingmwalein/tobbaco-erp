import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type Bale, type BaleEventType, type BaleStatus, type MovementRefType, type MovementType, type WarehouseKind } from "@prisma/client";
import { AppError } from "../../common/app-error";
import type { BuyerPrincipal } from "../../common/principal";
import { deckAccepts } from "@tobacco/validation";
import { PrismaService, type TenantTx } from "../../database/prisma.service";

/**
 * THE inventory ledger. Every stock change in the Buyer Portal goes through here so that, in ONE transaction:
 *   1. the bale's projection (status + the single current location) changes — via a CONDITIONAL update, so a concurrent
 *      second caller sees count 0 and fails instead of double-receiving / double-dispatching;
 *   2. an immutable BaleMovement row is appended (where stock moved); and
 *   3. an immutable BaleEvent row is appended (the traceability timeline).
 * Inventory balances are therefore derivable from events/movements; `reconcileProjection` proves it.
 */
export interface LedgerCtx {
  tx: TenantTx;
  principal: BuyerPrincipal;
  /** Monotonic clock: every call is ≥1 ms later than the previous, so events in one transaction keep their order. */
  now: () => Date;
}

export function makeLedgerCtx(tx: TenantTx, principal: BuyerPrincipal): LedgerCtx {
  let last = Date.now() - 1;
  return {
    tx,
    principal,
    now: () => {
      last = Math.max(last + 1, Date.now());
      return new Date(last);
    },
  };
}

export interface LocationInput {
  warehouseId: string;
  bayId?: string | null;
  rowId?: string | null;
}

export interface ResolvedLocation {
  warehouseId: string;
  bayId: string | null;
  rowId: string | null;
  kind: WarehouseKind;
  label: string;
}

export interface RefInput {
  type: MovementRefType;
  id: string;
  label: string;
}

const STOCK_KIND: Partial<Record<BaleStatus, WarehouseKind>> = { IN_STOCK: "STANDARD", RETURNED: "PROCESSING" };

@Injectable()
export class LedgerService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // ── locations ──────────────────────────────────────────────────────────────
  /** Validates warehouse → bay → row belong together, belong to the organisation (tenant client) and are active. */
  async resolveLocation(tx: TenantTx, input: LocationInput, opts: { kind?: WarehouseKind } = {}): Promise<ResolvedLocation> {
    const warehouse = await tx.warehouse.findUnique({ where: { id: input.warehouseId } });
    if (!warehouse) throw AppError.unprocessable("INVALID_LOCATION", "That warehouse does not exist");
    if (!warehouse.active) throw AppError.unprocessable("LOCATION_INACTIVE", `Warehouse ${warehouse.name} is inactive`);
    if (opts.kind && warehouse.kind !== opts.kind) {
      throw AppError.unprocessable(
        "WRONG_WAREHOUSE_KIND",
        opts.kind === "PROCESSING" ? "Processed tobacco must be stored in a processing warehouse" : "This stock must be stored in a standard buyer warehouse",
      );
    }
    let label = warehouse.name;
    let bayId: string | null = null;
    let rowId: string | null = null;
    if (input.bayId) {
      const bay = await tx.bay.findUnique({ where: { id: input.bayId } });
      if (!bay || bay.warehouseId !== warehouse.id) throw AppError.unprocessable("INVALID_LOCATION", "That bay is not in the chosen warehouse");
      if (!bay.active) throw AppError.unprocessable("LOCATION_INACTIVE", `Bay ${bay.code} is inactive`);
      bayId = bay.id;
      label += ` › ${bay.code}`;
      if (input.rowId) {
        const row = await tx.warehouseRow.findUnique({ where: { id: input.rowId } });
        if (!row || row.bayId !== bay.id) throw AppError.unprocessable("INVALID_LOCATION", "That row is not in the chosen bay");
        if (!row.active) throw AppError.unprocessable("LOCATION_INACTIVE", `Row ${row.code} is inactive`);
        rowId = row.id;
        label += ` › ${row.code}`;
      }
    } else if (input.rowId) {
      throw AppError.unprocessable("INVALID_LOCATION", "A row needs its bay");
    }
    return { warehouseId: warehouse.id, bayId, rowId, kind: warehouse.kind, label };
  }

  /** Human label for a stored location ("Buyer Main Warehouse › BAY-01 › ROW-A"). */
  async labelFor(tx: TenantTx, loc: { warehouseId?: string | null; bayId?: string | null; rowId?: string | null }): Promise<string | null> {
    if (!loc.warehouseId) return null;
    const [w, b, r] = await Promise.all([
      tx.warehouse.findUnique({ where: { id: loc.warehouseId } }),
      loc.bayId ? tx.bay.findUnique({ where: { id: loc.bayId } }) : null,
      loc.rowId ? tx.warehouseRow.findUnique({ where: { id: loc.rowId } }) : null,
    ]);
    return [w?.name, b?.code, r?.code].filter(Boolean).join(" › ") || null;
  }

  /** The blend holding this bale (an active reservation), if any. A reserved bale stays where it is until its blend is sent or cancelled. */
  async reservationOf(tx: TenantTx, baleId: string): Promise<{ blendId: string; reference: string } | null> {
    const held = await tx.blendReservation.findFirst({ where: { baleId, releasedAt: null }, include: { blend: { select: { id: true, reference: true } } } });
    return held ? { blendId: held.blendId, reference: held.blend.reference } : null;
  }

  /**
   * The deck rules at the moment a bale is put on a row: the deck's capacity and the grade it is set aside for. The row is locked
   * (`FOR UPDATE`) first, so two people filling the last place of a deck cannot both succeed. `checkContents` adds the rule that a deck
   * holds one grade at a time; the arranger turns it on, a manager's manual move does not (older stock may be mixed).
   */
  async assertDeckAccepts(tx: TenantTx, rowId: string, bale: Pick<Bale, "id" | "barcode" | "buyerGrade">, opts: { checkContents?: boolean } = {}): Promise<void> {
    await tx.$queryRaw`SELECT id FROM warehouse_rows WHERE id = ${rowId}::uuid FOR UPDATE`;
    const row = await tx.warehouseRow.findUnique({ where: { id: rowId }, include: { bay: { select: { code: true } } } });
    if (!row) return;
    const [balesHere, cartonsHere] = await Promise.all([
      tx.bale.groupBy({ by: ["buyerGrade"], where: { currentRowId: rowId, NOT: { id: bale.id } }, _count: { _all: true } }),
      tx.carton.groupBy({ by: ["grade"], where: { currentRowId: rowId }, _count: { _all: true } }),
    ]);
    const grouped = [...balesHere.map((g) => ({ buyerGrade: g.buyerGrade, _count: g._count })), ...cartonsHere.map((g) => ({ buyerGrade: g.grade, _count: g._count }))];
    const verdict = deckAccepts(
      {
        id: row.id,
        code: row.code,
        bayCode: row.bay.code,
        palletLabel: row.palletLabel,
        grade: row.grade,
        capacity: row.capacityBales,
        count: grouped.reduce((n, g) => n + g._count._all, 0),
        contents: opts.checkContents ? grouped.map((g) => g.buyerGrade) : [],
      },
      bale.buyerGrade ?? "",
    );
    if (!verdict.ok) throw AppError.conflict(verdict.code, `${verdict.message} (bale ${bale.barcode})`);
  }

  // ── timeline & ledger primitives ───────────────────────────────────────────
  appendEvent(
    ctx: LedgerCtx,
    baleId: string,
    e: { type: BaleEventType; fromLabel?: string | null; toLabel?: string | null; ref?: RefInput | null; refType?: string; refId?: string; refLabel?: string; notes?: string | null; payload?: Prisma.InputJsonValue },
  ) {
    return ctx.tx.baleEvent.create({
      data: {
        buyerOrganisationId: ctx.principal.organisationId,
        baleId,
        type: e.type,
        occurredAt: ctx.now(),
        performedById: ctx.principal.id,
        performedByName: ctx.principal.name,
        fromLabel: e.fromLabel ?? null,
        toLabel: e.toLabel ?? null,
        refType: e.ref?.type ?? e.refType ?? null,
        refId: e.ref?.id ?? e.refId ?? null,
        refLabel: e.ref?.label ?? e.refLabel ?? null,
        notes: e.notes ?? null,
        payload: e.payload,
      },
    });
  }

  private appendMovement(
    ctx: LedgerCtx,
    baleId: string,
    m: { type: MovementType; from?: Pick<Bale, "currentWarehouseId" | "currentBayId" | "currentRowId">; to?: ResolvedLocation | null; reason: string; ref?: RefInput | null; note?: string | null },
  ) {
    return ctx.tx.baleMovement.create({
      data: {
        buyerOrganisationId: ctx.principal.organisationId,
        baleId,
        type: m.type,
        fromWarehouseId: m.from?.currentWarehouseId ?? null,
        fromBayId: m.from?.currentBayId ?? null,
        fromRowId: m.from?.currentRowId ?? null,
        toWarehouseId: m.to?.warehouseId ?? null,
        toBayId: m.to?.bayId ?? null,
        toRowId: m.to?.rowId ?? null,
        reason: m.reason,
        performedById: ctx.principal.id,
        performedAt: ctx.now(),
        refType: m.ref?.type ?? "MANUAL",
        refId: m.ref?.id ?? null,
        note: m.note ?? null,
      },
    });
  }

  // ── state changes ──────────────────────────────────────────────────────────
  /**
   * EXPECTED | DISPATCHED → IN_STOCK (physically received). Optionally stores the bale in a location in the same step.
   * Accepts DISPATCHED because confirming a shipment import flips bales from EXPECTED → DISPATCHED before they arrive.
   * Conditional update: a bale that is already IN_STOCK (or any other terminal status) cannot be received twice.
   */
  async receive(ctx: LedgerCtx, bale: Pick<Bale, "id" | "barcode">, input: { session: RefInput; location?: ResolvedLocation | null; massKg?: Prisma.Decimal | string | null }): Promise<void> {
    if (input.location && input.location.kind !== "STANDARD") throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", "Purchased bales are received into a standard buyer warehouse");
    if (input.location?.rowId) {
      const target = await ctx.tx.bale.findUnique({ where: { id: bale.id }, select: { id: true, barcode: true, buyerGrade: true } });
      if (target) await this.assertDeckAccepts(ctx.tx, input.location.rowId, target);
    }
    const updated = await ctx.tx.bale.updateMany({
      where: { id: bale.id, status: { in: ["EXPECTED", "DISPATCHED"] } },
      data: {
        status: "IN_STOCK",
        receivedAt: ctx.now(),
        currentWarehouseId: input.location?.warehouseId ?? null,
        currentBayId: input.location?.bayId ?? null,
        currentRowId: input.location?.rowId ?? null,
      },
    });
    if (updated.count !== 1) throw AppError.conflict("BALE_ALREADY_RECEIVED", `Bale ${bale.barcode} has already been received`);
    await this.appendEvent(ctx, bale.id, { type: "RECEIVED", ref: input.session, notes: input.massKg != null ? `Received mass ${String(input.massKg)} kg` : null });
    if (input.location) {
      await this.appendMovement(ctx, bale.id, { type: "STORE", to: input.location, reason: "Stored on receiving", ref: input.session });
      await this.appendEvent(ctx, bale.id, { type: "STORED", toLabel: input.location.label, ref: input.session });
    }
  }

  /**
   * EXPECTED → DISPATCHED: the bale has left the floor on a shipment's truck, bound for a buyer warehouse. Appends a `DISPATCHED`
   * event (no movement: it never had a location) so the stored status equals the one derived from the events — shipments used to flip
   * the status with no event, which `reconcileProjection` reported as a mismatch.
   * Conditional update: a bale that is no longer EXPECTED (already dispatched, received, ...) cannot be dispatched again.
   */
  async markInTransit(ctx: LedgerCtx, bale: Pick<Bale, "id" | "barcode">, input: { shipment: RefInput; truckRegistration: string; destinationLabel: string }): Promise<void> {
    const updated = await ctx.tx.bale.updateMany({ where: { id: bale.id, status: "EXPECTED" }, data: { status: "DISPATCHED" } });
    if (updated.count !== 1) throw AppError.conflict("BALE_ALREADY_DISPATCHED", `Bale ${bale.barcode} has already been dispatched, received or stored`);
    await this.appendEvent(ctx, bale.id, { type: "DISPATCHED", toLabel: input.destinationLabel, ref: input.shipment, notes: `Dispatched on truck ${input.truckRegistration}` });
  }

  /**
   * EXPECTED | DISPATCHED → EXCEPTION: a supervisor approved the bale as LOST (never dispatched, lost on the road, or never received).
   * It is no longer expected anywhere and is never counted as stock. Recorded as a `CORRECTION` event carrying `toStatus`, which is what
   * `deriveStatus` reads, so the stored status equals the one derived from the events. A bale that is in stock cannot be written off.
   */
  async writeOff(ctx: LedgerCtx, bale: Pick<Bale, "id" | "barcode">, input: { shortfallId: string; reference: string; reason: string }): Promise<void> {
    const updated = await ctx.tx.bale.updateMany({ where: { id: bale.id, status: { in: ["EXPECTED", "DISPATCHED"] } }, data: { status: "EXCEPTION" } });
    if (updated.count !== 1) throw AppError.conflict("BALE_NOT_WRITABLE_OFF", `Bale ${bale.barcode} was received or changed meanwhile, so it cannot be written off as missing`);
    await this.appendEvent(ctx, bale.id, {
      type: "CORRECTION",
      refType: "SHORTFALL",
      refId: input.shortfallId,
      refLabel: input.reference,
      notes: input.reason,
      payload: { toStatus: "EXCEPTION", kind: "WRITTEN_OFF_MISSING", shortfallId: input.shortfallId },
    });
  }

  /**
   * EXPECTED → IN_STOCK: a carton of processed tobacco is scanned onto a deck in a processed warehouse. Conditional update, so a carton
   * cannot be stored twice; a movement row records where it went (the carton ledger is append-only, like the bale ledger). `massKg` records
   * the weight found when it was scanned. The deck arranger has already locked and checked the deck.
   */
  async storeCarton(ctx: LedgerCtx, carton: { id: string; barcode: string }, to: ResolvedLocation, input: { reason: string; ref?: RefInput | null; massKg?: string | null }): Promise<void> {
    if (to.kind !== "PROCESSING") throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", "Processed tobacco is stored in a processed warehouse");
    const at = ctx.now();
    const updated = await ctx.tx.carton.updateMany({
      where: { id: carton.id, status: "EXPECTED" },
      data: { status: "IN_STOCK", currentWarehouseId: to.warehouseId, currentBayId: to.bayId, currentRowId: to.rowId, storedAt: at, storedById: ctx.principal.id, ...(input.massKg ? { massKg: input.massKg } : {}) },
    });
    if (updated.count !== 1) throw AppError.conflict("CARTON_NOT_EXPECTED", `Carton ${carton.barcode} is no longer waiting to be stored`);
    await ctx.tx.cartonMovement.create({
      data: { buyerOrganisationId: ctx.principal.organisationId, cartonId: carton.id, type: "STORE", toWarehouseId: to.warehouseId, toBayId: to.bayId, toRowId: to.rowId, reason: input.reason, performedById: ctx.principal.id, performedAt: at, refType: input.ref?.type ?? "MANUAL", refId: input.ref?.id ?? null },
    });
  }

  /**
   * Place or move a bale that is in stock. STORE (no location yet), MOVE (same warehouse), TRANSFER (other warehouse).
   * IN_STOCK bales stay in standard warehouses; RETURNED (processed) bales stay in processing warehouses.
   * Conditional on the bale still being where we read it — concurrent moves cannot overwrite each other.
   */
  async place(ctx: LedgerCtx, baleId: string, to: ResolvedLocation, input: { reason: string; ref?: RefInput | null; note?: string | null; /** The deck arranger already checked and locked the deck. */ deckVerified?: boolean }): Promise<{ type: MovementType; from: string | null; to: string }> {
    const bale = await ctx.tx.bale.findUnique({ where: { id: baleId } });
    if (!bale) throw AppError.notFound("Bale");
    const requiredKind = STOCK_KIND[bale.status];
    if (!requiredKind) {
      throw AppError.conflict("BALE_NOT_IN_STOCK", `Bale ${bale.barcode} is ${bale.status.toLowerCase().replace("_", " ")} and cannot be moved`);
    }
    if (to.kind !== requiredKind) {
      throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", requiredKind === "PROCESSING" ? "Processed bales stay in processing warehouses" : "Purchased stock stays in standard buyer warehouses");
    }
    const held = await this.reservationOf(ctx.tx, bale.id);
    if (held) throw AppError.conflict("BALE_RESERVED", `Bale ${bale.barcode} is reserved for blend ${held.reference} and cannot be moved until that blend is sent or cancelled`);
    const hadLocation = Boolean(bale.currentWarehouseId);
    if (hadLocation && bale.currentWarehouseId === to.warehouseId && bale.currentBayId === to.bayId && bale.currentRowId === to.rowId) {
      throw AppError.unprocessable("SAME_LOCATION", "The bale is already in that location");
    }
    if (to.rowId && !input.deckVerified) await this.assertDeckAccepts(ctx.tx, to.rowId, bale);
    const type: MovementType = !hadLocation ? "STORE" : bale.currentWarehouseId === to.warehouseId ? "MOVE" : "TRANSFER";
    const fromLabel = await this.labelFor(ctx.tx, { warehouseId: bale.currentWarehouseId, bayId: bale.currentBayId, rowId: bale.currentRowId });
    const updated = await ctx.tx.bale.updateMany({
      where: { id: bale.id, status: bale.status, currentWarehouseId: bale.currentWarehouseId, currentBayId: bale.currentBayId, currentRowId: bale.currentRowId },
      data: { currentWarehouseId: to.warehouseId, currentBayId: to.bayId, currentRowId: to.rowId },
    });
    if (updated.count !== 1) throw AppError.conflict("BALE_CHANGED", `Bale ${bale.barcode} was changed by someone else — reload and retry`);
    await this.appendMovement(ctx, bale.id, { type, from: bale, to, reason: input.reason, ref: input.ref, note: input.note });
    await this.appendEvent(ctx, bale.id, { type: type === "STORE" ? "STORED" : "MOVED", fromLabel, toLabel: to.label, ref: input.ref, notes: input.reason });
    return { type, from: fromLabel, to: to.label };
  }

  /**
   * IN_STOCK (standard warehouse) → DISPATCHED. Returns the exact source location (recorded on the dispatch line).
   * Conditional update: two concurrent dispatches of one bale → exactly one succeeds.
   */
  async dispatchOut(ctx: LedgerCtx, bale: Pick<Bale, "id" | "barcode">, input: { dispatch: RefInput; companyName: string; /** The blend sending the bale: the only one allowed to dispatch a bale it holds. */ blendId?: string }) {
    const held = await this.reservationOf(ctx.tx, bale.id);
    if (held && held.blendId !== input.blendId) throw AppError.conflict("BALE_RESERVED", `Bale ${bale.barcode} is reserved for blend ${held.reference}: send it with that blend`);
    const current = await ctx.tx.bale.findUnique({ where: { id: bale.id } });
    if (!current || current.status !== "IN_STOCK" || !current.currentWarehouseId) {
      throw AppError.conflict("BALE_NOT_AVAILABLE", `Bale ${bale.barcode} is not available stock in a buyer warehouse`);
    }
    const sourceLabel = await this.labelFor(ctx.tx, { warehouseId: current.currentWarehouseId, bayId: current.currentBayId, rowId: current.currentRowId });
    const updated = await ctx.tx.bale.updateMany({
      where: { id: bale.id, status: "IN_STOCK", currentWarehouseId: current.currentWarehouseId, currentBayId: current.currentBayId, currentRowId: current.currentRowId },
      data: { status: "DISPATCHED", currentWarehouseId: null, currentBayId: null, currentRowId: null },
    });
    if (updated.count !== 1) throw AppError.conflict("BALE_NOT_AVAILABLE", `Bale ${bale.barcode} is no longer available`);
    await this.appendMovement(ctx, bale.id, { type: "DISPATCH_OUT", from: current, to: null, reason: `Dispatched to ${input.companyName}`, ref: input.dispatch });
    await this.appendEvent(ctx, bale.id, { type: "DISPATCHED", fromLabel: sourceLabel, toLabel: input.companyName, ref: input.dispatch });
    return { warehouseId: current.currentWarehouseId, bayId: current.currentBayId, rowId: current.currentRowId, label: sourceLabel, massKg: current.massKg };
  }

  /** DISPATCHED → RETURNED into a processing-warehouse location (same barcode). */
  async returnIn(ctx: LedgerCtx, bale: Pick<Bale, "id" | "barcode">, input: { ret: RefInput; location: ResolvedLocation; notes?: string | null; massKg?: Prisma.Decimal | string | null }): Promise<void> {
    if (input.location.kind !== "PROCESSING") throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", "Processed tobacco must be stored in a processing warehouse");
    const data: Prisma.BaleUncheckedUpdateManyInput = {
      status: "RETURNED",
      currentWarehouseId: input.location.warehouseId,
      currentBayId: input.location.bayId,
      currentRowId: input.location.rowId,
    };
    if (input.massKg != null) data.massKg = input.massKg;
    const updated = await ctx.tx.bale.updateMany({ where: { id: bale.id, status: "DISPATCHED" }, data });
    if (updated.count !== 1) throw AppError.conflict("BALE_NOT_DISPATCHED", `Bale ${bale.barcode} is not out at a processor`);
    await this.appendMovement(ctx, bale.id, { type: "RETURN_IN", to: input.location, reason: "Returned from processing", ref: input.ret });
    await this.appendEvent(ctx, bale.id, { type: "RETURNED", toLabel: input.location.label, ref: input.ret, notes: input.notes });
    await this.appendEvent(ctx, bale.id, { type: "STORED", toLabel: input.location.label, ref: input.ret });
  }

  /**
   * Processing changed the bale's identity: the ORIGINAL record becomes SUPERSEDED, a NEW bale record (new barcode,
   * possibly new grade/mass) is created in the processing warehouse, and a BaleLineage row links the two. Both keep
   * their full history. Returns the new bale.
   */
  async reidentify(
    ctx: LedgerCtx,
    original: Bale,
    input: { newBarcode: string; newMassKg: Prisma.Decimal | string; newBuyerGrade?: string | null; newTimbGrade?: string | null; ret: RefInput; reason: string; location: ResolvedLocation },
  ): Promise<Bale> {
    if (input.location.kind !== "PROCESSING") throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", "Processed tobacco must be stored in a processing warehouse");
    const superseded = await ctx.tx.bale.updateMany({ where: { id: original.id, status: "DISPATCHED" }, data: { status: "SUPERSEDED", currentWarehouseId: null, currentBayId: null, currentRowId: null } });
    if (superseded.count !== 1) throw AppError.conflict("BALE_NOT_DISPATCHED", `Bale ${original.barcode} is not out at a processor`);
    const created = await ctx.tx.bale.create({
      data: {
        buyerOrganisationId: ctx.principal.organisationId,
        purchaseId: original.purchaseId,
        barcode: input.newBarcode,
        season: original.season,
        buyerGrade: input.newBuyerGrade ?? original.buyerGrade,
        timbGrade: input.newTimbGrade ?? original.timbGrade,
        growerNo: original.growerNo,
        lotNo: original.lotNo,
        massKg: input.newMassKg,
        uscPerKg: original.uscPerKg,
        usdValue: original.usdValue,
        status: "RETURNED",
        isProcessed: true,
        receivedAt: ctx.now(),
        currentWarehouseId: input.location.warehouseId,
        currentBayId: input.location.bayId,
        currentRowId: input.location.rowId,
      },
    });
    await ctx.tx.baleLineage.create({
      data: { buyerOrganisationId: ctx.principal.organisationId, originalBaleId: original.id, newBaleId: created.id, originalBarcode: original.barcode, newBarcode: created.barcode, reason: input.reason, returnId: input.ret.id, createdById: ctx.principal.id },
    });
    await this.appendEvent(ctx, original.id, { type: "RE_IDENTIFIED", toLabel: created.barcode, ref: input.ret, notes: input.reason, payload: { role: "ORIGINAL", newBarcode: created.barcode } });
    await this.appendEvent(ctx, created.id, { type: "RE_IDENTIFIED", fromLabel: original.barcode, ref: input.ret, notes: input.reason, payload: { role: "NEW", originalBarcode: original.barcode } });
    await this.appendMovement(ctx, created.id, { type: "RETURN_IN", to: input.location, reason: "Returned from processing under a new barcode", ref: input.ret });
    await this.appendEvent(ctx, created.id, { type: "RETURNED", toLabel: input.location.label, ref: input.ret });
    await this.appendEvent(ctx, created.id, { type: "STORED", toLabel: input.location.label, ref: input.ret });
    return created;
  }

  // ── consistency proof ──────────────────────────────────────────────────────
  /**
   * Recompute every bale's status and current location from its immutable events and movements and compare with the
   * stored projection. An empty result proves "inventory balances = events". Used by tests and the admin health check.
   */
  async reconcileProjection(organisationId?: string): Promise<Array<{ baleId: string; barcode: string; field: "status" | "location"; projection: string | null; derived: string | null }>> {
    const bales = await this.prisma.bale.findMany({ where: organisationId ? { buyerOrganisationId: organisationId } : undefined, select: { id: true, barcode: true, status: true, currentWarehouseId: true, currentBayId: true, currentRowId: true } });
    const out: Array<{ baleId: string; barcode: string; field: "status" | "location"; projection: string | null; derived: string | null }> = [];
    for (const b of bales) {
      const [events, movements] = await Promise.all([
        this.prisma.baleEvent.findMany({ where: { baleId: b.id }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }] }),
        this.prisma.baleMovement.findMany({ where: { baleId: b.id }, orderBy: [{ performedAt: "asc" }, { id: "asc" }] }),
      ]);
      const derivedStatus = deriveStatus(events);
      const last = movements[movements.length - 1];
      const derivedLoc = last ? [last.toWarehouseId, last.toBayId, last.toRowId].join("/") : [null, null, null].join("/");
      const projLoc = [b.currentWarehouseId, b.currentBayId, b.currentRowId].join("/");
      if (derivedStatus !== b.status) out.push({ baleId: b.id, barcode: b.barcode, field: "status", projection: b.status, derived: derivedStatus });
      if (derivedLoc !== projLoc) out.push({ baleId: b.id, barcode: b.barcode, field: "location", projection: projLoc, derived: derivedLoc });
    }
    return out;
  }
}

/** Status implied by a bale's event history. */
export function deriveStatus(events: Array<{ type: BaleEventType; payload: Prisma.JsonValue | null }>): BaleStatus | null {
  let status: BaleStatus | null = null;
  for (const e of events) {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    switch (e.type) {
      case "PURCHASED":
      case "IMPORTED":
        status = "EXPECTED";
        break;
      case "RECEIVED":
        status = "IN_STOCK";
        break;
      case "DISPATCHED":
        status = "DISPATCHED";
        break;
      case "RETURNED":
        status = "RETURNED";
        break;
      case "RE_IDENTIFIED":
        if (p.role === "ORIGINAL") status = "SUPERSEDED";
        break;
      case "CORRECTION":
        if (typeof p.toStatus === "string") status = p.toStatus as BaleStatus;
        break;
      default:
        break;
    }
  }
  return status;
}
