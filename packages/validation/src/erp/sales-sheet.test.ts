import { describe, expect, it } from "vitest";
import type { Bale, Deduction, Sale } from "@tobacco/shared";
import { buildSalesSheet, paymentStatusText, salesSheetsQuerySchema, ticketValue } from "./sales-sheet";

const sale = { id: "sale-4", refNo: 4, growerNo: "V100060", sellingPointId: "EL", saleDate: "2026-09-17", status: "PROCESSED", payBatchNo: 1001 } as unknown as Sale;
const bale = (o: Partial<Bale> & { lot: string; mass: number; priceCents?: number }): Bale =>
  ({ id: `b-${o.lot}`, saleId: "sale-4", group: 1, ejected: false, ticketBarcode: `T${o.lot}`, scaleBarcode: `S${o.lot}`, buyerCode: "JM", buyerGrade: "11OF", timbGrade: "A10", ...o }) as Bale;
const bales = [bale({ lot: "3", mass: 105, priceCents: 185 }), bale({ lot: "1", mass: 112, priceCents: 212 }), bale({ lot: "2", mass: 98, priceCents: 198 })];
const ded = (sequence: number, amountCents: number): Deduction => ({ id: `d${sequence}`, saleId: "sale-4", sequence, amountCents, source: "STOP_ORDER", creditorName: "Creditor", description: "x", currency: "USD" }) as unknown as Deduction;

describe("buildSalesSheet", () => {
  it("lays out the documented sale: tickets in lot order, gross $625.73, deductions in sequence, net", () => {
    const sheet = buildSalesSheet({ sale, grower: { firstName: "Tendai", surname: "Moyo", district: 4 }, delivery: "GDN0001", bales, deductions: [ded(2, 630), ded(1, 12000)], paymentLines: [] });
    expect(sheet.tickets.map((t) => t.lot)).toEqual(["1", "2", "3"]);
    expect(sheet.tickets.map((t) => t.valueCents)).toEqual([23744, 19404, 19425]);
    expect(sheet.gross).toBe(62573);
    expect(sheet.deductions.map((d) => d.sequence)).toEqual([1, 2]);
    expect(sheet.deductionsCents).toBe(12630);
    expect(sheet.netCents).toBe(49943);
    expect(sheet).toMatchObject({ growerName: "Tendai Moyo", district: 4, delivery: "GDN0001", paymentStatus: "No payment schedule yet", paymentRefs: [] });
  });

  it("a bale with a sale code or no price is worth nothing, and an ejected bale is not on the sheet", () => {
    const extra = [bale({ lot: "4", mass: 90, priceCents: 200, saleCode: "RO" }), bale({ lot: "5", mass: 90 }), bale({ lot: "6", mass: 90, priceCents: 200, ejected: true })];
    const sheet = buildSalesSheet({ sale, bales: [...bales, ...extra], deductions: [], paymentLines: [] });
    expect(sheet.tickets).toHaveLength(5);
    expect(sheet.tickets.find((t) => t.lot === "4")).toMatchObject({ valueCents: 0, saleCode: "RO" });
    expect(sheet.tickets.find((t) => t.lot === "5")?.valueCents).toBe(0);
    expect(sheet.gross).toBe(62573);
    expect(ticketValue({ saleCode: undefined, priceCents: 0, mass: 5 })).toBe(0);
  });

  it("ignores another sale's deductions and names an unknown grower by number", () => {
    const other = { ...ded(1, 999), saleId: "sale-9" } as Deduction;
    const sheet = buildSalesSheet({ sale, bales, deductions: [other], paymentLines: [] });
    expect(sheet.deductionsCents).toBe(0);
    expect(sheet.growerName).toBe("V100060");
    expect(sheet.district).toBeUndefined();
  });

  it("a historical sale keeps its stored value", () => {
    const h = { ...sale, historical: { usdValueCents: 100000, baleCount: 10, massKg: 900 } } as Sale;
    expect(buildSalesSheet({ sale: h, bales: [], deductions: [ded(1, 2500)], paymentLines: [] })).toMatchObject({ gross: 100000, netCents: 97500 });
  });

  it("says where the money stands from the grower's payment lines", () => {
    expect(paymentStatusText([])).toBe("No payment schedule yet");
    expect(paymentStatusText([{ status: "PENDING" }, { status: "SUBMITTED" }])).toBe("Unpaid");
    expect(paymentStatusText([{ status: "PAID" }, { status: "FAILED" }])).toBe("Partly paid");
    expect(paymentStatusText([{ status: "PAID" }])).toBe("Paid");
    const sheet = buildSalesSheet({ sale, bales, deductions: [], paymentLines: [{ status: "PAID", confirmationRef: "REF-1" }, { status: "PAID", confirmationRef: null }] });
    expect(sheet.paymentRefs).toEqual(["REF-1"]);
  });
});

describe("salesSheetsQuerySchema", () => {
  it("defaults the sale and batch filters to 'all' and reads query-string numbers", () => {
    expect(salesSheetsQuerySchema.parse({ saleDate: "2026-09-17", sellingPointId: "EL" })).toEqual({ saleDate: "2026-09-17", sellingPointId: "EL", refNo: 0, batchNo: 0 });
    expect(salesSheetsQuerySchema.parse({ saleDate: "2026-09-17", sellingPointId: "EL", refNo: "4", batchNo: "1001" })).toMatchObject({ refNo: 4, batchNo: 1001 });
    expect(salesSheetsQuerySchema.safeParse({ saleDate: "17/09/2026", sellingPointId: "EL" }).success).toBe(false);
  });
});
