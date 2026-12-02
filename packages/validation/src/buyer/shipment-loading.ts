import { z } from "zod";
import { checkTicketBarcode, isDispatchedShipmentStatus } from "@tobacco/shared";
import { normaliseVehicleReg } from "../rules";
import { uuidSchema } from "./common";

/**
 * Buyer shipments created in the system — the PURE rules (no I/O). The dispatch clerk creates a shipment (driver + truck + capacity),
 * scans bales onto the truck until it is full, dispatches it, and loads the remaining bales of the purchase on another shipment.
 * The service loads the records, asks these functions, and applies the answer.
 */

// ── the create / edit form ──────────────────────────────────────
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));

export const createBuyerShipmentSchema = z.object({
  purchaseId: uuidSchema,
  destinationWarehouseId: uuidSchema,
  truckRegistration: z.string().trim().min(1, "Truck registration is required").max(40).transform(normaliseVehicleReg),
  trailerRegistration: z.string().trim().max(40).optional().transform((v) => (v ? normaliseVehicleReg(v) : undefined)),
  driverName: z.string().trim().min(1, "Driver name is required").max(160),
  driverNationalId: z.string().trim().min(1, "Driver national ID is required").max(40),
  driverPhone: optionalText(40),
  transporter: optionalText(160),
  dispatchLocation: optionalText(160),
  expectedArrivalAt: z.string().datetime().optional(),
  notes: optionalText(500),
  /** The truck's capacity in bales. Scanning stops when it is reached. */
  maxBales: z.number({ error: "Enter how many bales the truck carries" }).int("Truck capacity must be a whole number of bales").min(1, "Truck capacity must be at least 1 bale").max(100_000),
});
export type CreateBuyerShipmentInput = z.output<typeof createBuyerShipmentSchema>;
/** What the form holds before the schema cleans it (plates still have spaces, optional text may be empty). */
export type CreateBuyerShipmentFormInput = z.input<typeof createBuyerShipmentSchema>;

/** Editing a draft: any of the details except the purchase. */
export const updateBuyerShipmentSchema = createBuyerShipmentSchema.omit({ purchaseId: true }).partial();
export type UpdateBuyerShipmentInput = z.infer<typeof updateBuyerShipmentSchema>;

export const shipmentScanBodySchema = z.object({ barcode: z.string().min(1, "Scan or type a barcode").max(40) });
export type ShipmentScanBody = z.infer<typeof shipmentScanBodySchema>;

export const shipmentRemoveBaleSchema = z.object({ baleId: uuidSchema });
export const shipmentDispatchSchema = z.object({ dispatchDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format yyyy-mm-dd").optional() });
export const shipmentCancelSchema = z.object({ reason: z.string().trim().min(3, "A reason is required (at least 3 characters)").max(300) });
export const shipmentExportQuerySchema = z.object({ format: z.enum(["csv", "json"]).default("csv") });

// ── scanning a bale onto the truck ──────────────────────────────
export type LoadingRefusalCode = "SHIPMENT_NOT_DRAFT" | "INVALID_BARCODE" | "UNKNOWN_BALE" | "WRONG_PURCHASE" | "ALREADY_ON_THIS_SHIPMENT" | "ALREADY_ON_ANOTHER_SHIPMENT" | "BALE_NOT_AVAILABLE" | "TRUCK_FULL";

export interface LoadingRefusal {
  code: LoadingRefusalCode;
  message: string;
  /** 409 when the bale or truck is in the wrong state, 422 when the input itself is wrong. */
  httpStatus: 409 | 422;
}

/** The ticket barcode as the scanner sent it: valid when its check character passes (a blank check character is real — never trim it). */
export function parseLoadingBarcode(raw: string): { valid: true; barcode: string } | { valid: false } {
  const checked = checkTicketBarcode(raw);
  return checked.valid ? { valid: true, barcode: checked.barcode } : { valid: false };
}

export interface LoadingScanFacts {
  shipment: { status: string; purchaseId: string; maxBales: number | null; loaded: number };
  /** The canonical barcode when the scan passed the check character test; absent when it did not. */
  barcode?: string;
  /** The bale carrying that barcode in THIS company (looked up on the shipment's purchase first, then anywhere). */
  bale?: { barcode: string; purchaseId: string; status: string; onShipment?: { id: string; reference: string } | null };
  /** The id of the shipment being loaded (to tell "already on this truck" from "on another shipment"). */
  shipmentId: string;
}

const refusal = (code: LoadingRefusalCode, message: string, httpStatus: 409 | 422): LoadingRefusal => ({ code, message, httpStatus });

/**
 * Check order: the shipment is still being loaded → the barcode is valid → the bale exists → it is on this purchase → not already on this
 * truck → not on another shipment → still available → the truck has room. `null` = the bale may be loaded.
 */
export function checkLoadingScan(f: LoadingScanFacts): LoadingRefusal | null {
  if (f.shipment.status !== "DRAFT") return refusal("SHIPMENT_NOT_DRAFT", "Bales can only be scanned onto a shipment that is still being loaded.", 409);
  if (!f.barcode) return refusal("INVALID_BARCODE", "This barcode is not valid (its check character failed). Scan the bale's ticket again.", 422);
  if (!f.bale) return refusal("UNKNOWN_BALE", `Bale ${f.barcode} is not on any of your company's purchases.`, 422);
  if (f.bale.purchaseId !== f.shipment.purchaseId) return refusal("WRONG_PURCHASE", `Bale ${f.barcode} belongs to a different purchase. Load it on a shipment for that purchase.`, 422);
  if (f.bale.onShipment?.id === f.shipmentId) return refusal("ALREADY_ON_THIS_SHIPMENT", `Bale ${f.barcode} is already on this truck.`, 409);
  if (f.bale.onShipment) return refusal("ALREADY_ON_ANOTHER_SHIPMENT", `Bale ${f.barcode} is already on shipment ${f.bale.onShipment.reference}.`, 409);
  if (f.bale.status !== "EXPECTED") return refusal("BALE_NOT_AVAILABLE", `Bale ${f.barcode} is ${f.bale.status.toLowerCase().replaceAll("_", " ")} and cannot be loaded.`, 409);
  if (f.shipment.maxBales !== null && f.shipment.loaded >= f.shipment.maxBales) {
    return refusal("TRUCK_FULL", `The truck is full (${f.shipment.maxBales} bales). Dispatch it, then put the remaining bales on another shipment.`, 409);
  }
  return null;
}

/** Loaded bales after this scan, and whether it filled the truck. */
export const afterLoading = (loaded: number, maxBales: number | null) => ({ loaded: loaded + 1, full: maxBales !== null && loaded + 1 >= maxBales });

// ── state rules ─────────────────────────────────────────────────
export const checkCanEditShipment = (status: string): string | null => (status === "DRAFT" ? null : "Only a shipment that is still being loaded can be edited.");

/** The truck limit may not drop below what is already on it. */
export const checkEditCapacity = (newMax: number, loaded: number): string | null => (newMax < loaded ? `The truck limit cannot be below the ${loaded} bale${loaded === 1 ? "" : "s"} already loaded.` : null);

export function checkCanDispatchShipment(s: { status: string; loaded: number }): string | null {
  if (s.status !== "DRAFT") return "Only a shipment that is still being loaded can be dispatched.";
  if (s.loaded < 1) return "Load at least one bale before dispatching the truck.";
  return null;
}

export const checkCanCancelShipment = (status: string): string | null => (status === "DRAFT" ? null : "Only a shipment that is still being loaded can be cancelled. A dispatched shipment is kept.");

/** A shipment can be exported once it has been dispatched (the file is the dispatch record). */
export const checkCanExportShipment = (status: string): string | null => (isDispatchedShipmentStatus(status) ? null : "A shipment can be exported once it has been dispatched.");

// ── the purchase ────────────────────────────────────────────────
/** Bales of a purchase that are on no shipment. `assigned` counts bales on draft AND dispatched shipments. */
export const remainingOnPurchase = (totalBales: number, assigned: number): number => Math.max(0, totalBales - assigned);

/**
 * After a dispatch: while the purchase is still in its dispatch phase (nothing started, or partly dispatched) it is Partially dispatched
 * until every bale has gone on a dispatched shipment. Once receiving has begun (in progress, partly received, complete) a later truck
 * leaving must never move it backwards, so the status is left alone.
 */
export function purchaseStatusAfterDispatch(current: string, dispatchedBales: number, totalBales: number): string {
  if (current !== "NOT_STARTED" && current !== "PARTIALLY_DISPATCHED") return current;
  return dispatchedBales < totalBales ? "PARTIALLY_DISPATCHED" : "IN_PROGRESS";
}

/** The warehouse, location and transporter the next shipment of the same purchase starts with. The truck and driver are left blank: the next truck differs. */
export function nextShipmentDefaults(prev: { destinationWarehouseId: string; dispatchLocation?: string | null; transporter?: string | null; purchaseId: string }) {
  return { purchaseId: prev.purchaseId, destinationWarehouseId: prev.destinationWarehouseId, dispatchLocation: prev.dispatchLocation ?? "", transporter: prev.transporter ?? "" };
}
