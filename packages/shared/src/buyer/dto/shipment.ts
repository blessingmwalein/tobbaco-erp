/**
 * Buyer shipments created in the system (dispatch clerk): wire shapes shared by the API and the buyer web app.
 * A shipment is first DRAFT (being loaded: its bales are reserved, not yet dispatched), then IN_TRANSIT once the clerk dispatches the
 * truck, then follows the receiving pipeline. A DRAFT can be CANCELLED, which frees its bales.
 */
export const SHIPMENT_STATUSES = ["DRAFT", "IN_TRANSIT", "ARRIVED", "RECEIVING", "RECONCILIATION_REQUIRED", "CONFIRMED", "STORAGE_IN_PROGRESS", "ALLOCATED", "CANCELLED"] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

/** A DRAFT only RESERVES bales and a CANCELLED shipment holds none: neither counts as dispatched. */
export const isDispatchedShipmentStatus = (status: string): boolean => status !== "DRAFT" && status !== "CANCELLED";

export interface ShipmentLoadedBaleDto {
  id: string;
  barcode: string;
  growerNo: string | null;
  lotNo: string | null;
  buyerGrade: string | null;
  massKg: string;
}

/** The loading workspace and the shipment detail: everything about one shipment, its loaded bales and what is left on the purchase. */
export interface ShipmentLoadingDto {
  id: string;
  reference: string;
  status: ShipmentStatus;
  purchase: { id: string; reference: string; totalBales: number };
  destinationWarehouse: { id: string; code: string; name: string };
  truckRegistration: string;
  trailerRegistration: string | null;
  driverName: string;
  driverNationalId: string | null;
  driverPhone: string | null;
  transporter: string | null;
  dispatchLocation: string | null;
  dispatchDate: string;
  expectedArrivalAt: string | null;
  notes: string | null;
  /** Truck capacity in bales; null for a shipment that arrived by file import. */
  maxBales: number | null;
  loadedBales: number;
  loadedMassKg: string;
  /** Bales of the purchase that are on no shipment (draft or dispatched). */
  remainingOnPurchase: number;
  dispatchedAt: string | null;
  /** When the shipment record was started and (once marked arrived) when the truck arrived — the timeline on the detail view. */
  createdAt: string;
  arrivedAt: string | null;
  bales: ShipmentLoadedBaleDto[];
}

/** One truck on the road: the In Transit list row. */
export interface ShipmentInTransitDto {
  id: string;
  reference: string;
  purchase: { id: string; reference: string };
  destinationWarehouse: { id: string; code: string; name: string };
  truckRegistration: string;
  driverName: string;
  driverPhone: string | null;
  transporter: string | null;
  dispatchLocation: string | null;
  bales: number;
  massKg: string;
  /** When the truck left (the dispatch moment; for an imported shipment, the start of the dispatch date). */
  dispatchedAt: string;
  expectedArrivalAt: string | null;
  /** Whole Harare calendar days since it left. */
  daysOnTheRoad: number;
  /** The day it was due has ended and it has not arrived. Never true when no arrival day was given. */
  overdue: boolean;
}

export interface ShipmentsInTransitDto {
  summary: { trucks: number; bales: number; massKg: string; overdue: number };
  /** Longest on the road first. */
  items: ShipmentInTransitDto[];
}

export interface ShipmentScanResultDto {
  bale: ShipmentLoadedBaleDto;
  loadedBales: number;
  maxBales: number | null;
  remainingOnPurchase: number;
  /** True when this scan filled the truck. */
  full: boolean;
}

export interface ShipmentDispatchResultDto {
  shipment: ShipmentLoadingDto;
  /** Bales of the purchase still to be put on another shipment. */
  remainingOnPurchase: number;
}
