import type { ShipmentInTransitDto, ShipmentsInTransitDto } from "@tobacco/shared";
import { businessDayEnd, businessDaysBetween, businessDayStart, toIsoDay } from "../../common/date-range";

/** What the In Transit screen needs of one shipment row (a subset of what the database returns). */
export interface InTransitRow {
  id: string;
  reference: string;
  purchase: { id: string; reference: string };
  destinationWarehouse: { id: string; code: string; name: string };
  truckRegistration: string;
  driverName: string;
  driverPhone: string | null;
  transporter: string | null;
  dispatchLocation: string | null;
  expectedBales: number;
  expectedMassKg: { toString(): string };
  dispatchedAt: Date | null;
  dispatchDate: Date;
  expectedArrivalAt: Date | null;
}

/** Late = the day the truck was due has ended (Harare calendar) and it has not arrived. No arrival day given → never late. */
export function isInTransitOverdue(expectedArrivalAt: Date | null, now: Date): boolean {
  if (!expectedArrivalAt) return false;
  return now.getTime() >= businessDayEnd(toIsoDay(expectedArrivalAt)!).getTime();
}

/** Tenths of a kilogram as an integer, so the total never drifts (mass is held to one decimal place). */
const tenths = (mass: { toString(): string }) => Math.round(Number(mass.toString()) * 10);

/** The In Transit list and its summary tiles, longest on the road first. Pure: `now` is passed in. */
export function buildInTransit(rows: InTransitRow[], now: Date): ShipmentsInTransitDto {
  const items: ShipmentInTransitDto[] = rows.map((r) => {
    const left = r.dispatchedAt ?? businessDayStart(toIsoDay(r.dispatchDate)!);
    return {
      id: r.id,
      reference: r.reference,
      purchase: r.purchase,
      destinationWarehouse: r.destinationWarehouse,
      truckRegistration: r.truckRegistration,
      driverName: r.driverName,
      driverPhone: r.driverPhone,
      transporter: r.transporter,
      dispatchLocation: r.dispatchLocation,
      bales: r.expectedBales,
      massKg: r.expectedMassKg.toString(),
      dispatchedAt: left.toISOString(),
      expectedArrivalAt: r.expectedArrivalAt?.toISOString() ?? null,
      daysOnTheRoad: businessDaysBetween(left, now),
      overdue: isInTransitOverdue(r.expectedArrivalAt, now),
    };
  });
  items.sort((a, b) => b.daysOnTheRoad - a.daysOnTheRoad || a.dispatchedAt.localeCompare(b.dispatchedAt) || a.reference.localeCompare(b.reference));
  const totalTenths = rows.reduce((sum, r) => sum + tenths(r.expectedMassKg), 0);
  return {
    summary: {
      trucks: items.length,
      bales: items.reduce((sum, i) => sum + i.bales, 0),
      massKg: (totalTenths / 10).toFixed(1),
      overdue: items.filter((i) => i.overdue).length,
    },
    items,
  };
}
