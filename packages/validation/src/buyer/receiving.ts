import { z } from "zod";
import { decimalString, uuidSchema } from "./common";
export const receivingSessionSchema = z.object({ purchaseId: uuidSchema.optional(), shipmentId: uuidSchema.optional(), reference: z.string().trim().min(1).max(80), defaultWarehouseId: uuidSchema.optional(), defaultBayId: uuidSchema.optional(), defaultRowId: uuidSchema.optional(), notes: z.string().trim().max(500).optional() }).refine((value) => Boolean(value.shipmentId), { message: "A receiving session must belong to a shipment", path: ["shipmentId"] });
/** `component`: the tobacco component (its code) to record on the bale being received; left out, the bale keeps whatever it has. */
export const receivingScanSchema = z.object({ barcode: z.string().min(1).max(32), massKg: decimalString(1).optional(), warehouseId: uuidSchema.optional(), bayId: uuidSchema.optional(), rowId: uuidSchema.optional(), note: z.string().trim().max(500).optional(), component: z.string().trim().max(30).nullish().transform((v) => (v ? v.toUpperCase() : undefined)) });
/** Finalise: arrange what is left on decks by grade. Without a warehouse the shipment's destination is used; a bay or a starting deck narrows which decks may be used. */
export const receivingConfirmSchema = z.object({ warehouseId: uuidSchema.optional(), bayId: uuidSchema.optional(), startingRowId: uuidSchema.optional() });
export const receivingExceptionResolveSchema = z.object({ resolution: z.string().trim().min(1).max(500) });
