import { Prisma, type BuyerShipmentStatus } from "@prisma/client";
import type { ReportRow } from "@tobacco/shared";
import { businessDayStart, businessDaysBetween, dateColumnRange } from "../../../common/date-range";
import { isInTransitOverdue } from "../../shipments/shipments.in-transit";
import { contains, dayOf, dbOrder, inChunks, instant, limits, mass, tInt, tMass, ZERO } from "../reports.helpers";
import type { ReportRunner } from "../reports.types";

const RECEIVED_LINE = ["RECEIVED", "ALLOCATED"] as const;

/** Timing text for one dispatched shipment: late, due, or nothing to say. */
export function shipmentTiming(f: { status: string; expectedArrivalAt: Date | null; arrivedAt: Date | null }, now: Date): string {
  if (f.arrivedAt) return "Arrived";
  if (f.status === "IN_TRANSIT") return f.expectedArrivalAt ? (isInTransitOverdue(f.expectedArrivalAt, now) ? "Overdue" : "On schedule") : "On the road";
  return "";
}

// ── Dispatched Shipments ─────────────────────────────────────────────────────
export const dispatchedShipments: ReportRunner = async ({ db, filters: f, paging, sort, now }) => {
  const dispatchDate = dateColumnRange(f.from, f.to);
  const where: Prisma.BuyerShipmentWhereInput = {
    ...(dispatchDate ? { dispatchDate } : {}),
    // a dispatch is a truck that has left: never one still being loaded, never a cancelled one
    status: f.status && f.status !== "DRAFT" && f.status !== "CANCELLED" ? (f.status as BuyerShipmentStatus) : { notIn: ["DRAFT", "CANCELLED"] },
    ...(f.warehouseId ? { destinationWarehouseId: f.warehouseId } : {}),
    ...(f.purchaseId ? { purchaseId: f.purchaseId } : {}),
    ...(f.search ? { OR: [{ reference: contains(f.search) }, { truckRegistration: contains(f.search) }, { driverName: contains(f.search) }, { transporter: contains(f.search) }, { purchase: { is: { reference: contains(f.search) } } }] } : {}),
  };
  const [total, agg, inTransit] = await Promise.all([
    db.buyerShipment.count({ where }),
    db.buyerShipment.aggregate({ where, _sum: { expectedBales: true, expectedMassKg: true } }),
    db.buyerShipment.findMany({ where: { ...where, status: "IN_TRANSIT" }, select: { expectedArrivalAt: true } }),
  ]);
  const shipments = await db.buyerShipment.findMany({
    where,
    orderBy: dbOrder<Prisma.BuyerShipmentOrderByWithRelationInput>(
      sort,
      {
        reference: (d) => ({ reference: d }),
        dispatchedAt: (d) => ({ dispatchDate: d }),
        bales: (d) => ({ expectedBales: d }),
        outstanding: (d) => ({ expectedBales: d }),
        daysOnTheRoad: (d) => ({ dispatchDate: d === "asc" ? "desc" : "asc" }), // the earlier the dispatch, the longer on the road
        status: (d) => ({ status: d }),
      },
      { key: "dispatchedAt", dir: "desc" },
    ),
    ...limits(paging, total),
    include: { purchase: { select: { reference: true } }, destinationWarehouse: { select: { name: true } } },
  });
  const ids = shipments.map((s) => s.id);
  const received = new Map<string, number>();
  for (const g of await inChunks(ids, 2000, (chunk) => db.buyerShipmentBale.groupBy({ by: ["shipmentId"], where: { shipmentId: { in: chunk }, status: { in: [...RECEIVED_LINE] } }, _count: { _all: true } }))) received.set(g.shipmentId, g._count._all);
  const writtenOff = new Map<string, number>();
  for (const g of await inChunks(ids, 2000, (chunk) => db.baleShortfall.groupBy({ by: ["shipmentId"], where: { shipmentId: { in: chunk }, status: "APPROVED", outcome: "LOST" }, _count: { _all: true } }))) if (g.shipmentId) writtenOff.set(g.shipmentId, g._count._all);

  const rows: ReportRow[] = shipments.map((s) => {
    const left = s.dispatchedAt ?? businessDayStart(dayOf(s.dispatchDate));
    const days = s.arrivedAt ? businessDaysBetween(left, s.arrivedAt) : s.status === "IN_TRANSIT" ? businessDaysBetween(left, now) : null;
    const got = received.get(s.id) ?? 0;
    const lost = writtenOff.get(s.id) ?? 0;
    return {
      reference: s.reference,
      dispatchedAt: instant(left),
      purchase: s.purchase.reference,
      truck: [s.truckRegistration, s.trailerRegistration].filter(Boolean).join(" / "),
      driver: [s.driverName, s.driverNationalId ? `ID ${s.driverNationalId}` : null, s.driverPhone].filter(Boolean).join(" · "),
      transporter: s.transporter,
      destination: s.destinationWarehouse.name,
      bales: s.expectedBales,
      massKg: mass(s.expectedMassKg),
      receivedBales: got,
      writtenOff: lost,
      outstanding: Math.max(0, s.expectedBales - got - lost),
      expectedArrivalAt: s.expectedArrivalAt ? dayOf(s.expectedArrivalAt) : null,
      daysOnTheRoad: days,
      timing: shipmentTiming(s, now),
      status: s.status,
    };
  });

  const overdue = inTransit.filter((s) => isInTransitOverdue(s.expectedArrivalAt, now)).length;
  return {
    rows,
    total,
    totals: { bales: agg._sum.expectedBales ?? 0, massKg: mass(agg._sum.expectedMassKg ?? ZERO) },
    tiles: [
      { label: "Shipments dispatched", value: tInt(total), detail: `${tInt(agg._sum.expectedBales ?? 0)} bales · ${tMass(agg._sum.expectedMassKg)}` },
      { label: "On the road now", value: tInt(inTransit.length), tone: inTransit.length ? "warn" : "neutral" },
      { label: "Overdue", value: tInt(overdue), detail: "past the expected arrival day", tone: overdue ? "bad" : "good" },
    ],
    notes: [],
  };
};
