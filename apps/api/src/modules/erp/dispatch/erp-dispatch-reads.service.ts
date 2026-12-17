import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AuditEntry } from "@tobacco/shared";
import { MAX_DETAIL_BALES, type DispatchBaleRow, type DispatchHubFacts, type DispatchWarehouseOverview, type ErpDispatchDetail } from "@tobacco/validation";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { notFoundText } from "../common/erp-error";
import { toDispatchNote, toFloorBale, toShipmentExport, toWarehouse } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/**
 * Floor dispatch read models (see `dispatch-reads.ts` in @tobacco/validation). Read-only; they query exactly what they show, so a
 * busy season's snapshot cap cannot hide a note's bales or understate how many are ready for a warehouse.
 */
@Injectable()
export class ErpDispatchReadsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  /** A bale that `checkBaleForDispatch` would let onto a note, before the warehouse is considered. */
  private readyWhere(actor: StaffPrincipal, rejectedSaleCodes: readonly string[]): Prisma.FloorBaleWhereInput {
    return {
      ejected: false,
      ticketBarcode: { not: null },
      dispatchNoteId: null,
      buyerCode: { not: null },
      sale: { released: true, ...(actor.sellingPointIds.length > 0 ? { sellingPointId: { in: actor.sellingPointIds } } : {}) },
      OR: [{ saleCode: null }, { saleCode: { notIn: [...rejectedSaleCodes] } }],
    };
  }

  async hub(actor: StaffPrincipal): Promise<DispatchHubFacts> {
    const rejected = (await this.settings.values()).rejectedSaleCodes;
    const [warehouses, buyers, ready, posted, unreleased] = await Promise.all([
      this.prisma.floorWarehouse.findMany({ orderBy: { code: "asc" }, include: { buyers: { select: { code: true } } } }),
      this.prisma.floorBuyer.findMany({ select: { code: true, packingWarehouseCode: true } }),
      this.prisma.floorBale.groupBy({ by: ["buyerCode"], where: this.readyWhere(actor, rejected), _count: { _all: true }, _sum: { mass: true } }),
      this.prisma.floorDispatchNote.groupBy({ by: ["warehouseCode"], where: { state: "POSTED" }, _sum: { totalBales: true } }),
      this.prisma.floorBale.count({
        where: { ejected: false, dispatchNoteId: null, saleId: { not: null }, sale: { released: false, ...(actor.sellingPointIds.length > 0 ? { sellingPointId: { in: actor.sellingPointIds } } : {}) } },
      }),
    ]);
    const warehouseOf = new Map(buyers.map((b) => [b.code, b.packingWarehouseCode]));
    const readyBy = new Map<string, { bales: number; mass: number }>();
    for (const g of ready) {
      const wh = g.buyerCode ? warehouseOf.get(g.buyerCode) : undefined;
      if (!wh) continue; // a buyer with no packing warehouse is refused at the scan ("no warehouse set"), so it is not ready for any
      const cur = readyBy.get(wh) ?? { bales: 0, mass: 0 };
      readyBy.set(wh, { bales: cur.bales + g._count._all, mass: cur.mass + (g._sum.mass ?? 0) });
    }
    const postedBy = new Map(posted.map((p) => [p.warehouseCode, p._sum.totalBales ?? 0]));
    const overview: DispatchWarehouseOverview[] = warehouses.map((w) => ({
      warehouse: toWarehouse(w),
      buyerCodes: buyers.filter((b) => b.packingWarehouseCode === w.code).map((b) => b.code).sort(),
      readyBales: readyBy.get(w.code)?.bales ?? 0,
      readyMassKg: readyBy.get(w.code)?.mass ?? 0,
      dispatchedBales: postedBy.get(w.code) ?? 0,
    }));
    return { overview, unreleasedBales: unreleased };
  }

  async detail(actor: StaffPrincipal, id: string): Promise<ErpDispatchDetail> {
    const note = await this.prisma.floorDispatchNote.findUnique({ where: { id } });
    if (!note) throw notFoundText("Dispatch note not found");
    const rejected = (await this.settings.values()).rejectedSaleCodes;
    const baleIds = note.state === "CANCELLED" ? note.cancelledBaleIds : undefined;
    const buyersHere = await this.prisma.floorBuyer.findMany({ where: { packingWarehouseCode: note.warehouseCode }, select: { code: true } });
    const [bales, warehouse, exports, auditRows, ready] = await Promise.all([
      this.prisma.floorBale.findMany({ where: baleIds ? { id: { in: baleIds.slice(0, MAX_DETAIL_BALES) } } : { dispatchNoteId: id }, orderBy: [{ growerNo: "asc" }, { group: "asc" }, { id: "asc" }], take: MAX_DETAIL_BALES }),
      this.prisma.floorWarehouse.findUnique({ where: { code: note.warehouseCode }, include: { buyers: { select: { code: true } } } }),
      this.prisma.shipmentExport.findMany({ where: { dispatchNoteId: id }, orderBy: { generatedAt: "desc" } }),
      this.prisma.auditLog.findMany({ where: { entityType: "DispatchNote", entityId: id, buyerOrganisationId: null }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 200 }),
      this.prisma.floorBale.count({ where: { ...this.readyWhere(actor, rejected), buyerCode: { in: buyersHere.map((b) => b.code) } } }),
    ]);
    const growers = await this.prisma.grower.findMany({ where: { growerNo: { in: [...new Set(bales.map((b) => b.growerNo))] } }, select: { growerNo: true, firstName: true, surname: true } });
    const sales = await this.prisma.sale.findMany({ where: { id: { in: [...new Set(bales.map((b) => b.saleId).filter((x): x is string => !!x))] } }, select: { id: true, refNo: true } });
    const buyerNames = await this.prisma.floorBuyer.findMany({ where: { code: { in: [...new Set(bales.map((b) => b.buyerCode).filter((x): x is string => !!x))] } }, select: { code: true, name: true } });
    const people = await this.prisma.staffUser.findMany({ where: { id: { in: [note.createdBy, note.postedBy, note.cancelledBy].filter((x): x is string => !!x) } }, select: { id: true, name: true } });

    const nameOfGrower = new Map(growers.map((g) => [g.growerNo, `${g.firstName} ${g.surname}`]));
    const refOfSale = new Map(sales.map((s) => [s.id, s.refNo]));
    const nameOfBuyer = new Map(buyerNames.map((b) => [b.code, b.name]));
    const person = (uid: string | null) => (uid ? (people.find((p) => p.id === uid)?.name ?? uid) : undefined);

    const rows: DispatchBaleRow[] = bales.map((b) => ({
      bale: toFloorBale(b),
      growerName: nameOfGrower.get(b.growerNo) ?? b.growerNo,
      ...(b.saleId ? { saleId: b.saleId } : {}),
      ...(b.saleId && refOfSale.has(b.saleId) ? { saleRef: refOfSale.get(b.saleId)! } : {}),
      ...(b.buyerCode && nameOfBuyer.has(b.buyerCode) ? { buyerName: nameOfBuyer.get(b.buyerCode)! } : {}),
    }));
    const audit: AuditEntry[] = auditRows.map((r) => ({
      id: r.id,
      at: r.occurredAt.toISOString(),
      userId: r.principalId ?? "",
      userName: r.principalName ?? "System",
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId ?? "",
      ...(r.entityRef ? { entityRef: r.entityRef } : {}),
      ...(r.reason ? { reason: r.reason } : {}),
    })) as AuditEntry[];
    return {
      note: toDispatchNote(note, bales.map((b) => b.id)),
      ...(warehouse ? { warehouse: toWarehouse(warehouse) } : {}),
      buyerCodes: buyersHere.map((b) => b.code).sort(),
      bales: rows,
      audit,
      exports: exports.map(toShipmentExport),
      createdByName: person(note.createdBy) ?? "—",
      ...(note.postedBy ? { postedByName: person(note.postedBy)! } : {}),
      ...(note.cancelledBy ? { cancelledByName: person(note.cancelledBy)! } : {}),
      readyForDestination: ready,
    };
  }
}
