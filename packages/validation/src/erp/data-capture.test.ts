import { describe, expect, it } from "vitest";
import {
  allDetailsBodySchema,
  applyBuying,
  applyClassification,
  captureChanges,
  captureOutcome,
  countMissingBatchPrices,
  isPurchased,
  parseBatchPrice,
  priceCapturedBy,
  setBatchPriceBodySchema,
  type BuyingContext,
} from "./data-capture";

const grades = new Set(["11OF", "12OF"]);
const ctx: BuyingContext = { buyers: new Map([["JM", ["11OF", "12OF"]], ["AB", ["21XX"]]]), canCapturePrice: true };

describe("classification", () => {
  it("saves a known TIMB grade (upper-cased) and any hessian owner, field by field", () => {
    const r = applyClassification({}, { timbGrade: " 11of ", hessianOwner: " Grower " }, grades);
    expect(r.state).toMatchObject({ timbGrade: "11OF", hessianOwner: "Grower" });
    expect(r.fields).toEqual([{ field: "timbGrade", ok: true, value: "11OF" }, { field: "hessianOwner", ok: true, value: "Grower" }]);
  });
  it("rejects an unknown grade with the catalogue message but still saves the valid hessian owner", () => {
    const r = applyClassification({ timbGrade: "11OF" }, { timbGrade: "zz", hessianOwner: "Buyer" }, grades);
    expect(r.state).toMatchObject({ timbGrade: "11OF", hessianOwner: "Buyer" }); // the old grade stays
    expect(r.fields[0]).toMatchObject({ field: "timbGrade", ok: false, value: "ZZ", message: "Invalid TIMB Grade / Reason: ZZ" });
    expect(captureOutcome(r.fields)).toEqual({ savedAny: true, rejectedAny: true });
  });
  it("ignores blank inputs", () => {
    expect(applyClassification({}, { timbGrade: "  ", hessianOwner: "" }, grades).fields).toEqual([]);
  });
});

describe("buying", () => {
  it("saves buyer, grade, price and sale code, each on its own merits", () => {
    const r = applyBuying({}, { buyer: "jm", buyerGrade: "11of", price: "250", saleCode: "ab" }, ctx);
    expect(r.state).toMatchObject({ buyerCode: "JM", buyerGrade: "11OF", priceCents: 250, saleCode: "AB" });
    expect(r.fields.every((f) => f.ok)).toBe(true);
  });

  it("validates the grade against the buyer saved a moment ago on the same form", () => {
    expect(applyBuying({}, { buyer: "JM", buyerGrade: "11OF" }, ctx).state.buyerGrade).toBe("11OF");
    const wrong = applyBuying({}, { buyer: "AB", buyerGrade: "11OF" }, ctx);
    expect(wrong.fields[1]).toMatchObject({ field: "buyerGrade", ok: false, message: "Invalid Buyer Grade: 11OF" });
    expect(wrong.state.buyerGrade).toBeUndefined();
  });

  it("a grade with no buyer on the bale is refused", () => {
    expect(applyBuying({}, { buyerGrade: "11OF" }, ctx).fields[0]).toMatchObject({ ok: false, message: "Invalid Buyer Grade: 11OF" });
  });

  it("an invalid buyer is refused but a valid price on the same form is saved (the manual's rule)", () => {
    const r = applyBuying({}, { buyer: "nobody", price: 300 }, ctx);
    expect(r.fields).toEqual([{ field: "buyer", ok: false, value: "NOBODY", message: "Invalid Buyer: NOBODY" }, { field: "price", ok: true, value: 300 }]);
    expect(r.state).toMatchObject({ priceCents: 300 });
    expect(r.state.buyerCode).toBeUndefined();
  });

  it("changing the buyer drops a grade the new buyer does not have, and keeps one it does", () => {
    const keep = applyBuying({ buyerCode: "AB", buyerGrade: "11OF" }, { buyer: "JM" }, ctx);
    expect(keep.state).toMatchObject({ buyerCode: "JM", buyerGrade: "11OF" });
    const drop = applyBuying({ buyerCode: "JM", buyerGrade: "11OF" }, { buyer: "AB" }, ctx);
    expect(drop.state).toMatchObject({ buyerCode: "AB", buyerGrade: null });
  });

  it("price needs its own permission, and must be whole US cents above zero", () => {
    const denied = applyBuying({}, { price: 100 }, { ...ctx, canCapturePrice: false });
    expect(denied.fields[0]).toMatchObject({ field: "price", ok: false });
    expect(denied.fields[0]!.message).toContain("data-capture.capture-price");
    for (const bad of [0, -5, 1.5, "abc"]) expect(applyBuying({}, { price: bad }, ctx).fields[0]).toMatchObject({ field: "price", ok: false });
  });

  it("sale code is 1–3 letters (UQ-08) and can be cleared explicitly", () => {
    expect(applyBuying({}, { saleCode: "RO" }, ctx).state.saleCode).toBe("RO");
    expect(applyBuying({}, { saleCode: "ABCD" }, ctx).fields[0]).toMatchObject({ ok: false, message: "Invalid Sale Code: ABCD" });
    expect(applyBuying({}, { saleCode: "1" }, ctx).fields[0]).toMatchObject({ ok: false });
    const cleared = applyBuying({ saleCode: "RO" }, { clearSaleCode: true, saleCode: "XX" }, ctx);
    expect(cleared.state.saleCode).toBeNull();
    expect(cleared.fields).toEqual([{ field: "saleCode", ok: true, value: "" }]);
  });
});

describe("captureChanges", () => {
  it("lists only the columns that changed; null clears", () => {
    expect(captureChanges({ buyerCode: "AB", buyerGrade: "11OF" }, { buyerCode: "JM", buyerGrade: null, priceCents: 5 })).toEqual({ buyerCode: "JM", buyerGrade: null, priceCents: 5 });
    expect(captureChanges({ timbGrade: "11OF" }, { timbGrade: "11OF" })).toEqual({});
    expect(captureChanges({}, { saleCode: null })).toEqual({}); // nothing → nothing is not a change
  });
});

describe("batch pricing", () => {
  it("only bales without a sale code are purchased, and each needs a batch price before posting", () => {
    const bales = [{ saleCode: null, batchPriceCents: 100 }, { saleCode: null }, { saleCode: "RO" }, { batchPriceCents: null }];
    expect(bales.map(isPurchased)).toEqual([true, true, false, true]);
    expect(countMissingBatchPrices(bales)).toBe(2);
    expect(countMissingBatchPrices([])).toBe(0);
  });

  it("parses the second clerk's price: empty clears, otherwise whole cents above zero", () => {
    expect(parseBatchPrice(null)).toEqual({ ok: true, value: null });
    expect(parseBatchPrice("  ")).toEqual({ ok: true, value: null });
    expect(parseBatchPrice("250")).toEqual({ ok: true, value: 250 });
    expect(parseBatchPrice(0)).toMatchObject({ ok: false });
    expect(parseBatchPrice("1.5")).toMatchObject({ ok: false, message: expect.stringContaining("whole number") });
  });

  it("finds whether this clerk captured a price on the bale (UQ-21)", () => {
    const rows = [
      { action: "data-capture.buyer", principalId: "u1", next: { priceCents: 250 } },
      { action: "data-capture.classify", principalId: "u2", next: { timbGrade: "11OF" } },
      { action: "receiving.capture-bale", principalId: "u2", next: { priceCents: 1 } },
    ];
    expect(priceCapturedBy(rows, "u1")).toBe(true);
    expect(priceCapturedBy(rows, "u2")).toBe(false); // classified only; the other price row is not a data-capture action
    expect(priceCapturedBy(rows, "u3")).toBe(false);
    expect(priceCapturedBy([{ action: "data-capture.buyer", principalId: "u1", next: null }], "u1")).toBe(false);
  });
});

describe("request schemas", () => {
  it("accept a numeric or text price and need a barcode; batch price may be null to clear", () => {
    expect(allDetailsBodySchema.safeParse({ barcode: "1000001013", price: 250, buyer: "JM" }).success).toBe(true);
    expect(allDetailsBodySchema.safeParse({ barcode: "1000001013", price: "250" }).success).toBe(true);
    expect(allDetailsBodySchema.safeParse({ barcode: "" }).success).toBe(false);
    expect(setBatchPriceBodySchema.safeParse({ barcode: "1000001013", price: null }).success).toBe(true);
    expect(setBatchPriceBodySchema.safeParse({ barcode: "1000001013" }).success).toBe(false);
  });
});
