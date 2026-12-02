import { z } from "zod";
import { deckSchema } from "./deck-arrange";
import { uuidSchema } from "./common";
export const warehouseSchema = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(120), kind: z.enum(["STANDARD", "PROCESSING"]).default("STANDARD"), address: z.string().trim().max(300).optional() });
export const warehouseUpdateSchema = warehouseSchema.partial().extend({ active: z.boolean().optional() });
export const baySchema = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().max(120).optional() });
export const rowSchema = deckSchema; // a row is a deck: code, capacity, the grade it is set aside for, the pallet label
export const warehouseInventoryQuerySchema = z.object({ status: z.string().optional(), bayId: uuidSchema.optional(), rowId: uuidSchema.optional(), search: z.string().trim().max(100).optional() });
