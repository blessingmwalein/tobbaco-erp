import { Inject, Injectable } from "@nestjs/common";
import type { BaleLocation, Buyer, Season, SellingPoint, TimbGrade, Warehouse } from "@tobacco/shared";
import type {
  SaveBaleLocationInput,
  SaveSeasonInput,
  SaveSellingPointInput,
  SaveTimbGradeInput,
  SaveWarehouseInput,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { toBaleLocation, toSeason, toSellingPoint, toTimbGrade, toWarehouse } from "../erp-dto";
import { failText, notFoundText } from "../common/erp-error";

/**
 * Reference data: seasons, selling points, bale locations, TIMB grades, floor warehouses (and the buyers they serve).
 * Port of the "Reference data" operations in apps/web/src/mock/domain/admin.ts — same rules, same messages, every change audited.
 *
 * NOTE (usage checks): the mock refuses to delete a bale location / TIMB grade that delivery notes or captured bales use. Those tables
 * do not exist in the API yet (Phases 5–7); when they do they reference these tables with ON DELETE RESTRICT, so the database itself
 * will refuse — until then a delete cannot orphan anything the API owns.
 */
@Injectable()
export class ErpReferenceService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // ── Seasons ───────────────────────────────────────────────────────────
  async seasons(): Promise<Season[]> {
    return (await this.prisma.season.findMany({ orderBy: { year: "desc" } })).map(toSeason);
  }

  async saveSeason(actor: StaffPrincipal, input: SaveSeasonInput, meta: RequestMeta): Promise<Season> {
    return this.prisma.$transaction(async (tx) => {
      if (await tx.season.findUnique({ where: { year: input.year }, select: { id: true } })) throw failText(`Season ${input.year} already exists`, "year");
      const s = await tx.season.create({ data: { id: `season-${input.year}`, year: input.year, active: false } });
      await this.audit.record(tx, actor, { action: "season.create", entityType: "Season", entityId: s.id, entityRef: String(s.year), next: toSeason(s) }, meta);
      return toSeason(s);
    });
  }

  /** Exactly one season is active; activating one deactivates the rest (the partial unique index is the backstop). */
  async activateSeason(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<Season> {
    return this.prisma.$transaction(async (tx) => {
      const season = await tx.season.findUnique({ where: { id } });
      if (!season) throw notFoundText("Season not found");
      const before = (await tx.season.findMany({ where: { active: true } })).map((s) => s.year);
      await tx.season.updateMany({ where: { active: true }, data: { active: false } });
      const s = await tx.season.update({ where: { id }, data: { active: true } });
      await this.audit.record(tx, actor, { action: "season.activate", entityType: "Season", entityId: s.id, entityRef: String(s.year), previous: { active: before }, next: { active: [s.year] } }, meta);
      return toSeason(s);
    });
  }

  // ── Selling points ────────────────────────────────────────────────────
  async sellingPoints(): Promise<SellingPoint[]> {
    return (await this.prisma.sellingPoint.findMany({ orderBy: { code: "asc" } })).map(toSellingPoint);
  }

  async saveSellingPoint(actor: StaffPrincipal, input: SaveSellingPointInput, meta: RequestMeta): Promise<SellingPoint> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sellingPoint.findUnique({ where: { id: input.code } });
      if (existing) {
        if (!input.active && existing.active && (await tx.sellingPoint.count({ where: { active: true, id: { not: existing.id } } })) === 0) {
          throw failText("The current selling point cannot be deactivated");
        }
        const previous = { name: existing.name, saleRooms: existing.saleRooms, floorRows: existing.floorRows, active: existing.active };
        const sp = await tx.sellingPoint.update({ where: { id: existing.id }, data: { name: input.name, saleRooms: input.saleRooms, floorRows: input.floorRows, active: input.active } });
        await this.audit.record(tx, actor, { action: "selling-point.update", entityType: "SellingPoint", entityId: sp.id, entityRef: sp.code, previous, next: { name: sp.name, saleRooms: sp.saleRooms, floorRows: sp.floorRows, active: sp.active } }, meta);
        return toSellingPoint(sp);
      }
      const sp = await tx.sellingPoint.create({ data: { id: input.code, code: input.code, name: input.name, saleRooms: input.saleRooms, floorRows: input.floorRows, active: input.active } });
      await this.audit.record(tx, actor, { action: "selling-point.create", entityType: "SellingPoint", entityId: sp.id, entityRef: sp.code, next: toSellingPoint(sp) }, meta);
      return toSellingPoint(sp);
    });
  }

  // ── Bale locations ────────────────────────────────────────────────────
  async baleLocations(): Promise<BaleLocation[]> {
    return (await this.prisma.baleLocation.findMany({ orderBy: { code: "asc" } })).map(toBaleLocation);
  }

  async saveBaleLocation(actor: StaffPrincipal, input: SaveBaleLocationInput, meta: RequestMeta): Promise<BaleLocation> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.baleLocation.findUnique({ where: { code: input.code } });
      if (existing) {
        const loc = await tx.baleLocation.update({ where: { code: input.code }, data: { description: input.description } });
        await this.audit.record(tx, actor, { action: "bale-location.update", entityType: "BaleLocation", entityId: loc.code, entityRef: loc.code, previous: { description: existing.description }, next: { description: loc.description } }, meta);
        return toBaleLocation(loc);
      }
      const loc = await tx.baleLocation.create({ data: { code: input.code, description: input.description } });
      await this.audit.record(tx, actor, { action: "bale-location.create", entityType: "BaleLocation", entityId: loc.code, entityRef: loc.code, next: toBaleLocation(loc) }, meta);
      return toBaleLocation(loc);
    });
  }

  async deleteBaleLocation(actor: StaffPrincipal, code: string, meta: RequestMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const loc = await tx.baleLocation.findUnique({ where: { code } });
      if (!loc) throw notFoundText("Bale location not found");
      await tx.baleLocation.delete({ where: { code } });
      await this.audit.record(tx, actor, { action: "bale-location.delete", entityType: "BaleLocation", entityId: loc.code, entityRef: loc.code, previous: toBaleLocation(loc) }, meta);
    });
  }

  // ── TIMB grades ───────────────────────────────────────────────────────
  async timbGrades(): Promise<TimbGrade[]> {
    return (await this.prisma.timbGrade.findMany({ orderBy: { code: "asc" } })).map(toTimbGrade);
  }

  async saveTimbGrade(actor: StaffPrincipal, input: SaveTimbGradeInput, meta: RequestMeta): Promise<TimbGrade> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.timbGrade.findUnique({ where: { code: input.code } });
      if (existing) {
        const g = await tx.timbGrade.update({ where: { code: input.code }, data: { description: input.description ?? null, isReason: input.isReason } });
        await this.audit.record(tx, actor, { action: "timb-grade.update", entityType: "TimbGrade", entityId: g.code, entityRef: g.code, previous: { description: existing.description ?? undefined, isReason: existing.isReason }, next: { description: g.description ?? undefined, isReason: g.isReason } }, meta);
        return toTimbGrade(g);
      }
      const g = await tx.timbGrade.create({ data: { code: input.code, description: input.description ?? null, isReason: input.isReason } });
      await this.audit.record(tx, actor, { action: "timb-grade.create", entityType: "TimbGrade", entityId: g.code, entityRef: g.code, next: toTimbGrade(g) }, meta);
      return toTimbGrade(g);
    });
  }

  async deleteTimbGrade(actor: StaffPrincipal, code: string, meta: RequestMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const g = await tx.timbGrade.findUnique({ where: { code } });
      if (!g) throw notFoundText("Grade not found");
      await tx.timbGrade.delete({ where: { code } });
      await this.audit.record(tx, actor, { action: "timb-grade.delete", entityType: "TimbGrade", entityId: g.code, entityRef: g.code, previous: toTimbGrade(g) }, meta);
    });
  }

  // ── Floor warehouses (and the buyers they serve) ──────────────────────
  async buyers(): Promise<Buyer[]> {
    const rows = await this.prisma.floorBuyer.findMany({ orderBy: { code: "asc" } });
    return rows.map((b) => ({ code: b.code, name: b.name, packingWarehouseCode: b.packingWarehouseCode ?? undefined, grades: b.grades, ...(b.isDemo ? { isDemo: true } : {}) }));
  }

  async warehouses(): Promise<Warehouse[]> {
    const rows = await this.prisma.floorWarehouse.findMany({ orderBy: { code: "asc" }, include: { buyers: { select: { code: true } } } });
    return rows.map(toWarehouse);
  }

  async saveWarehouse(actor: StaffPrincipal, input: SaveWarehouseInput, meta: RequestMeta): Promise<Warehouse> {
    return this.prisma.$transaction(async (tx) => {
      if (input.buyerCodes.length > 0) {
        const known = await tx.floorBuyer.findMany({ where: { code: { in: input.buyerCodes } }, select: { code: true } });
        for (const b of input.buyerCodes) if (!known.some((x) => x.code === b)) throw failText(`Unknown buyer: ${b}`, "buyerCodes");
      }
      const existing = await tx.floorWarehouse.findUnique({ where: { code: input.code }, include: { buyers: { select: { code: true } } } });
      const wh = existing
        ? await tx.floorWarehouse.update({ where: { code: input.code }, data: { name: input.name, active: input.active }, include: { buyers: { select: { code: true } } } })
        : await tx.floorWarehouse.create({ data: { code: input.code, name: input.name, active: input.active }, include: { buyers: { select: { code: true } } } });
      // Keep each buyer's packing warehouse in step (dispatch checks the bale's buyer against the destination).
      await tx.floorBuyer.updateMany({ where: { packingWarehouseCode: input.code, code: { notIn: input.buyerCodes } }, data: { packingWarehouseCode: null } });
      if (input.buyerCodes.length > 0) await tx.floorBuyer.updateMany({ where: { code: { in: input.buyerCodes } }, data: { packingWarehouseCode: input.code } });
      const buyerCodes = [...input.buyerCodes].sort();
      const after = { name: wh.name, buyerCodes, active: wh.active };
      await this.audit.record(
        tx,
        actor,
        existing
          ? { action: "warehouse.update", entityType: "Warehouse", entityId: wh.code, entityRef: wh.code, previous: { name: existing.name, buyerCodes: existing.buyers.map((b) => b.code).sort(), active: existing.active }, next: after }
          : { action: "warehouse.create", entityType: "Warehouse", entityId: wh.code, entityRef: wh.code, next: after },
        meta,
      );
      return { code: wh.code, name: wh.name, buyerCodes, active: wh.active };
    });
  }

  async setWarehouseActive(actor: StaffPrincipal, code: string, active: boolean, meta: RequestMeta): Promise<Warehouse> {
    return this.prisma.$transaction(async (tx) => {
      const wh = await tx.floorWarehouse.findUnique({ where: { code } });
      if (!wh) throw notFoundText("Warehouse not found");
      const updated = await tx.floorWarehouse.update({ where: { code }, data: { active }, include: { buyers: { select: { code: true } } } });
      await this.audit.record(tx, actor, { action: active ? "warehouse.activate" : "warehouse.deactivate", entityType: "Warehouse", entityId: code, entityRef: code, previous: { active: wh.active }, next: { active: updated.active } }, meta);
      return toWarehouse(updated);
    });
  }
}
