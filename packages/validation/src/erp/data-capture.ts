import { z } from "zod";
import { formatMessage } from "@tobacco/shared";
import { upperCode, validatePriceCents } from "../rules";

/**
 * Data capture (Manual 06) and batch pricing — the PURE rules. Port of apps/web/src/mock/domain/{data-capture,batches}.ts.
 *
 * Each field is validated SEPARATELY and saved or rejected on its own — "an invalid buyer grade isn't saved, but a valid price on the
 * same form is" — so the appliers return per-field results instead of failing as a whole. They take the bale's current values and
 * return the new values; the service writes them.
 */

/** Hessian owner options are NOT documented (UQ-08) — demo values. */
export const HESSIAN_OWNERS = ["Grower", "Buyer", "Floor"] as const;

export type CaptureField = "timbGrade" | "hessianOwner" | "buyer" | "buyerGrade" | "price" | "saleCode";

export interface CaptureFieldResult {
  field: CaptureField;
  ok: boolean;
  value?: string | number;
  message?: string;
}

/** What a bale carries after capture. `null`/absent = nothing captured. */
export interface CaptureState {
  timbGrade?: string | null;
  hessianOwner?: string | null;
  buyerCode?: string | null;
  buyerGrade?: string | null;
  priceCents?: number | null;
  saleCode?: string | null;
}

export interface ClassificationInput {
  timbGrade?: string;
  hessianOwner?: string;
}

export interface BuyingInput {
  buyer?: string;
  buyerGrade?: string;
  /** US cents per kg, whole number. */
  price?: string | number;
  saleCode?: string;
  /** Explicitly remove an existing sale code (the bale was bought after all). */
  clearSaleCode?: boolean;
}

export interface Applied {
  state: CaptureState;
  fields: CaptureFieldResult[];
}

const blank = (v: unknown) => v === undefined || v === null || String(v).trim() === "";

export function applyClassification(state: CaptureState, input: ClassificationInput, timbGradeCodes: ReadonlySet<string>): Applied {
  const next: CaptureState = { ...state };
  const fields: CaptureFieldResult[] = [];
  if (!blank(input.timbGrade)) {
    const code = upperCode(input.timbGrade);
    if (timbGradeCodes.has(code)) {
      next.timbGrade = code;
      fields.push({ field: "timbGrade", ok: true, value: code });
    } else {
      fields.push({ field: "timbGrade", ok: false, value: code, message: formatMessage("INVALID_TIMB_GRADE", { value: code }) });
    }
  }
  if (!blank(input.hessianOwner)) {
    next.hessianOwner = String(input.hessianOwner).trim();
    fields.push({ field: "hessianOwner", ok: true, value: next.hessianOwner });
  }
  return { state: next, fields };
}

export interface BuyingContext {
  /** Buyer code → the grades that buyer may use. */
  buyers: ReadonlyMap<string, readonly string[]>;
  canCapturePrice: boolean;
}

export function applyBuying(state: CaptureState, input: BuyingInput, ctx: BuyingContext): Applied {
  const next: CaptureState = { ...state };
  const fields: CaptureFieldResult[] = [];

  if (!blank(input.buyer)) {
    const code = upperCode(input.buyer);
    const grades = ctx.buyers.get(code);
    if (grades) {
      // Changing the buyer invalidates a grade that belonged to the previous buyer.
      if (next.buyerCode && next.buyerCode !== code && next.buyerGrade && !grades.includes(next.buyerGrade)) next.buyerGrade = null;
      next.buyerCode = code;
      fields.push({ field: "buyer", ok: true, value: code });
    } else {
      fields.push({ field: "buyer", ok: false, value: code, message: formatMessage("INVALID_BUYER", { value: code }) });
    }
  }

  if (!blank(input.buyerGrade)) {
    const grade = upperCode(input.buyerGrade);
    // Validated against the buyer saved on the bale (which includes a buyer saved a moment ago on this same form).
    const grades = next.buyerCode ? ctx.buyers.get(next.buyerCode) : undefined;
    if (grades?.includes(grade)) {
      next.buyerGrade = grade;
      fields.push({ field: "buyerGrade", ok: true, value: grade });
    } else {
      fields.push({ field: "buyerGrade", ok: false, value: grade, message: formatMessage("INVALID_BUYER_GRADE", { value: grade }) });
    }
  }

  if (!blank(input.price)) {
    if (!ctx.canCapturePrice) {
      fields.push({ field: "price", ok: false, message: formatMessage("PERMISSION_DENIED", { permission: "data-capture.capture-price" }) });
    } else {
      const p = validatePriceCents(input.price as string | number);
      if (p.ok && p.value !== undefined) {
        next.priceCents = p.value;
        fields.push({ field: "price", ok: true, value: p.value });
      } else {
        fields.push({ field: "price", ok: false, value: String(input.price), message: p.message });
      }
    }
  }

  if (input.clearSaleCode) {
    next.saleCode = null;
    fields.push({ field: "saleCode", ok: true, value: "" });
  } else if (!blank(input.saleCode)) {
    const code = upperCode(input.saleCode);
    // The full list of valid sale codes is not documented (UQ-08); only RO, RH and CO are known (rejected). Accept 1–3 letters.
    if (/^[A-Z]{1,3}$/.test(code)) {
      next.saleCode = code;
      fields.push({ field: "saleCode", ok: true, value: code });
    } else {
      fields.push({ field: "saleCode", ok: false, value: code, message: `Invalid Sale Code: ${code}` });
    }
  }
  return { state: next, fields };
}

export const captureOutcome = (fields: readonly CaptureFieldResult[]) => ({ savedAny: fields.some((f) => f.ok), rejectedAny: fields.some((f) => !f.ok) });

/** The columns whose value changed (`undefined` = leave alone, `null` = clear): what the service writes. */
export function captureChanges(before: CaptureState, after: CaptureState): CaptureState {
  const out: CaptureState = {};
  for (const k of ["timbGrade", "hessianOwner", "buyerCode", "buyerGrade", "priceCents", "saleCode"] as const) {
    if ((before[k] ?? null) !== (after[k] ?? null)) (out as Record<string, unknown>)[k] = after[k] ?? null;
  }
  return out;
}

// ── batch pricing ───────────────────────────────────────────────
/** A bale with a sale code (e.g. rejected) was not bought and needs no batch price. */
export const isPurchased = (b: { saleCode?: string | null }): boolean => !b.saleCode;

export function countMissingBatchPrices(bales: ReadonlyArray<{ saleCode?: string | null; batchPriceCents?: number | null }>): number {
  return bales.filter((b) => isPurchased(b) && (b.batchPriceCents === undefined || b.batchPriceCents === null)).length;
}

/** The batch price typed by the second clerk: empty clears it; otherwise whole US cents per kg. */
export function parseBatchPrice(price: string | number | null): { ok: true; value: number | null } | { ok: false; message: string } {
  if (price === null || String(price).trim() === "") return { ok: true, value: null };
  const p = validatePriceCents(price);
  if (!p.ok || p.value === undefined) return { ok: false, message: p.message ?? "Invalid price" };
  return { ok: true, value: p.value };
}

/**
 * Optional setting `requireDifferentBatchUser` (unverified — UQ-21): the clerk who captured a bale's price may not enter its batch
 * price. True when `userId` has an audit row that captured a price on this bale.
 */
export function priceCapturedBy(rows: ReadonlyArray<{ action: string; principalId: string | null; next: unknown }>, userId: string): boolean {
  return rows.some((a) => a.action.startsWith("data-capture.") && a.principalId === userId && (a.next as { priceCents?: number | null } | null | undefined)?.priceCents != null);
}

// ── request schemas ─────────────────────────────────────────────
const barcode = z.string().trim().min(1, "Enter a barcode").max(20);
const optionalText = z.string().max(60).optional();
const price = z.union([z.number(), z.string().max(20)]).optional();

export const lookupBaleBodySchema = z.object({ barcode });
export type LookupBaleBody = z.infer<typeof lookupBaleBodySchema>;

export const classificationBodySchema = z.object({ barcode, timbGrade: optionalText, hessianOwner: optionalText });
export type ClassificationBody = z.infer<typeof classificationBodySchema>;

export const buyingBodySchema = z.object({ barcode, buyer: optionalText, buyerGrade: optionalText, price, saleCode: optionalText, clearSaleCode: z.boolean().optional() });
export type BuyingBody = z.infer<typeof buyingBodySchema>;

export const allDetailsBodySchema = classificationBodySchema.extend(buyingBodySchema.shape);
export type AllDetailsBody = z.infer<typeof allDetailsBodySchema>;

export const setBatchPriceBodySchema = z.object({ barcode, price: z.union([z.number(), z.string().max(20), z.null()]) });
export type SetBatchPriceBody = z.infer<typeof setBatchPriceBodySchema>;
