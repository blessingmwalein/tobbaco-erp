import { Inject, Injectable } from "@nestjs/common";
import { NO_COMPONENT, deckAccepts, type DeckInput, type DeckUpdateInput } from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { PrismaService } from "../../database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { DeckArranger } from "../ledger/deck-arranger.service";

@Injectable()
export class WarehousesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(AuditService) private readonly audit: AuditService, @Inject(DeckArranger) private readonly arranger: DeckArranger) {}

  list(p: BuyerPrincipal) {
    return this.prisma.forOrganisation(p.organisationId).warehouse.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { bays: true, bales: true } }, bays: { orderBy: { code: "asc" }, include: { _count: { select: { rows: true, bales: true } }, rows: { orderBy: { code: "asc" }, include: { _count: { select: { bales: true } } } } } } } });
  }
  async get(p: BuyerPrincipal, id: string) {
    const row = await this.prisma.forOrganisation(p.organisationId).warehouse.findUnique({ where: { id }, include: { bays: { include: { rows: true } } } });
    if (!row) throw AppError.notFound("Warehouse");
    return row;
  }
  async create(p: BuyerPrincipal, b: { code: string; name: string; kind?: "STANDARD" | "PROCESSING"; address?: string }, m: RequestMeta) {
    const row = await this.prisma.tenantTransaction(p.organisationId, async (tx) => {
      const created = await tx.warehouse.create({ data: { buyerOrganisationId: p.organisationId, code: b.code, name: b.name, kind: b.kind ?? "STANDARD", address: b.address ?? null } });
      await this.audit.record(tx, p, { action: "warehouse.created", entityType: "Warehouse", entityId: created.id, entityRef: created.code, next: b, organisationId: p.organisationId }, m);
      return created;
    });
    return row;
  }
  async update(p: BuyerPrincipal, id: string, b: { code?: string; name?: string; kind?: "STANDARD" | "PROCESSING"; address?: string; active?: boolean }, m: RequestMeta) {
    return this.prisma.tenantTransaction(p.organisationId, async (tx) => {
      const before = await tx.warehouse.findUnique({ where: { id } }); if (!before) throw AppError.notFound("Warehouse");
      const after = await tx.warehouse.update({ where: { id }, data: b });
      await this.audit.record(tx, p, { action: "warehouse.updated", entityType: "Warehouse", entityId: id, entityRef: before.code, previous: before, next: after, organisationId: p.organisationId }, m);
      return after;
    });
  }
  async createBay(p: BuyerPrincipal, warehouseId: string, b: { code: string; name?: string }, m: RequestMeta) {
    return this.prisma.tenantTransaction(p.organisationId, async (tx) => {
      const w = await tx.warehouse.findUnique({ where: { id: warehouseId } }); if (!w) throw AppError.notFound("Warehouse");
      const row = await tx.bay.create({ data: { buyerOrganisationId: p.organisationId, warehouseId, code: b.code, name: b.name ?? null } });
      await this.audit.record(tx, p, { action: "warehouse.bay.created", entityType: "Bay", entityId: row.id, entityRef: row.code, next: b, organisationId: p.organisationId }, m); return row;
    });
  }
  async createRow(p: BuyerPrincipal, bayId: string, b: DeckInput, m: RequestMeta) {
    return this.prisma.tenantTransaction(p.organisationId, async (tx) => {
      const bay = await tx.bay.findUnique({ where: { id: bayId } }); if (!bay) throw AppError.notFound("Bay");
      const row = await tx.warehouseRow.create({ data: { buyerOrganisationId: p.organisationId, bayId, code: b.code, capacityBales: b.capacityBales ?? null, grade: b.grade ?? null, palletLabel: b.palletLabel ?? null } });
      await this.audit.record(tx, p, { action: "warehouse.row.created", entityType: "WarehouseRow", entityId: row.id, entityRef: row.code, next: b, organisationId: p.organisationId }, m); return row;
    });
  }
  /**
   * Change a deck. A deck cannot be set aside for a grade other than what is on it, and a deck with bales on it cannot be switched off;
   * a capacity below what is already on the deck is allowed (nothing more can go on it, nothing is moved).
   */
  async updateRow(p: BuyerPrincipal, id: string, b: DeckUpdateInput, m: RequestMeta) {
    return this.prisma.tenantTransaction(p.organisationId, async (tx) => {
      const before = await tx.warehouseRow.findUnique({ where: { id }, include: { bay: { select: { code: true } } } });
      if (!before) throw AppError.notFound("Deck");
      const [balesHeld, cartonsHeld] = await Promise.all([
        tx.bale.groupBy({ by: ["buyerGrade"], where: { currentRowId: id }, _count: { _all: true } }),
        tx.carton.groupBy({ by: ["grade"], where: { currentRowId: id }, _count: { _all: true } }),
      ]);
      const held = [...balesHeld.map((g) => ({ buyerGrade: g.buyerGrade, _count: g._count })), ...cartonsHeld.map((g) => ({ buyerGrade: g.grade, _count: g._count }))]; // bales and cartons both fill a deck
      const count = held.reduce((n, g) => n + g._count._all, 0);
      if (b.active === false && count > 0) throw AppError.conflict("DECK_NOT_EMPTY", `Deck ${before.code} still holds ${count} item${count === 1 ? "" : "s"} (bales or cartons): move them first`);
      if (b.grade) {
        const verdict = deckAccepts({ id, code: before.code, bayCode: before.bay.code, palletLabel: before.palletLabel, grade: null, capacity: null, count: 0, contents: held.map((g) => g.buyerGrade) }, b.grade);
        if (!verdict.ok) throw AppError.conflict(verdict.code, `${verdict.message}: it cannot be set aside for ${b.grade}`);
      }
      const data = { ...(b.code !== undefined ? { code: b.code } : {}), ...(b.capacityBales !== undefined ? { capacityBales: b.capacityBales } : {}), ...(b.grade !== undefined ? { grade: b.grade } : {}), ...(b.palletLabel !== undefined ? { palletLabel: b.palletLabel } : {}), ...(b.active !== undefined ? { active: b.active } : {}) };
      const after = await tx.warehouseRow.update({ where: { id }, data });
      await this.audit.record(tx, p, { action: "warehouse.deck.updated", entityType: "WarehouseRow", entityId: id, entityRef: before.code, previous: { code: before.code, capacityBales: before.capacityBales, grade: before.grade, palletLabel: before.palletLabel, active: before.active }, next: data, organisationId: p.organisationId }, m);
      return after;
    });
  }

  /** The deck board: every deck of the warehouse (active or not) with what is on it, in fill order. */
  async decks(p: BuyerPrincipal, warehouseId: string) {
    return this.prisma.tenantTransaction(p.organisationId, async (tx) => {
      const { decks, warehouse } = await this.arranger.loadDecks(tx, { warehouseId }, { lock: false, includeInactive: true });
      const bays = await tx.bay.findMany({ where: { warehouseId }, select: { id: true, code: true, name: true, active: true }, orderBy: { code: "asc" } });
      return { warehouse, bays, decks: decks.map((d) => ({ ...d, free: d.capacity === null ? null : Math.max(0, d.capacity - d.count), full: d.capacity !== null && d.count >= d.capacity })) };
    });
  }

  async inventory(p: BuyerPrincipal, warehouseId: string, q: { status?: string; bayId?: string; rowId?: string; search?: string; from?: string; to?: string; component?: string }) {
    const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined;
    return this.prisma.forOrganisation(p.organisationId).bale.findMany({
      where: {
        currentWarehouseId: warehouseId,
        currentBayId: q.bayId,
        currentRowId: q.rowId,
        status: q.status as any,
        // a component code, or "NONE" for bales not classified yet
        ...(q.component ? { component: q.component === NO_COMPONENT ? null : q.component.toUpperCase() } : {}),
        receivedAt: q.from || q.to ? { gte: q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined, lte: to } : undefined,
        OR: q.search ? [{ barcode: { contains: q.search } }, { growerNo: { contains: q.search, mode: "insensitive" } }, { lotNo: { contains: q.search, mode: "insensitive" } }] : undefined,
      },
      orderBy: { barcode: "asc" },
      select: { id: true, barcode: true, season: true, buyerGrade: true, timbGrade: true, component: true, growerNo: true, lotNo: true, massKg: true, usdValue: true, receivedAt: true, status: true, currentBayId: true, currentRowId: true },
    });
  }
}
