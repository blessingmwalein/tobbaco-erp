import { describe, expect, it } from "vitest";
import {
  MAX_DEBT_CENTS,
  buildChecklist,
  checkProcessingPreconditions,
  datesWithoutRate,
  latestDate,
  planSaleDeductions,
  runProcessingBodySchema,
  settleInvoice,
  settleLoan,
  usdTextToCents,
  type PlanInput,
  type PlanStopOrder,
} from "./deductions";

const so = (n: number, p: Partial<PlanStopOrder> = {}): PlanStopOrder => ({ id: `so${n}`, creditorCode: "ZB", stopOrderNo: n, priority: 1, amount1Cents: 1000, paidAmountCents: 0, fileDate: "2026-09-17", timbFile: "EL_stoporders_20260917.txt", ...p });
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  sale: { id: "sale-1", refNo: 1, growerNo: "V100060", saleDate: "2026-09-17" },
  grossCents: 100_000,
  charges: [],
  invoices: [],
  loans: [],
  stopOrders: [],
  creditorNames: new Map([["ZB", "ZimBank"], ["FC", "Floor Commission"]]),
  ...over,
});

describe("planSaleDeductions — the documented order", () => {
  it("deducts floor charges, then internal invoices, then merchant loans, then stop orders, and nets the rest", () => {
    const plan = planSaleDeductions(
      input({
        charges: [
          { code: "WA", name: "Weigh and Auction", creditorCode: "WA", currency: "USD", order: 2, active: true, amountCents: 1250 },
          { code: "FC", name: "Floor Commission", creditorCode: "FC", currency: "USD", order: 1, active: true, amountCents: 2100 },
        ],
        invoices: [{ id: "inv-1", creditorCode: "ZB", description: "Fertiliser", amountCents: 5000, currency: "USD", status: "OPEN" }],
        loans: [{ id: "loan-1", creditorCode: "ZB", balanceCents: 8000, currency: "USD", status: "OPEN" }],
        stopOrders: [so(2, { priority: 2 }), so(1, { priority: 1 })],
      }),
    );
    expect(plan.lines.map((l) => [l.sequence, l.description, l.amountCents])).toEqual([
      [1, "Floor Commission", 2100], // charges by their own order, not the order given
      [1, "Weigh and Auction", 1250],
      [2, "Fertiliser", 5000],
      [3, "Merchant loan loan-1", 8000],
      [5, "Stop order #1", 1000], // by priority
      [5, "Stop order #2", 1000],
    ]);
    expect(plan).toMatchObject({ totalCents: 18_350, netCents: 81_650, capped: false, warnings: [] });
    expect(plan.lines[0]).toMatchObject({ source: "GROWER_CHARGE", isDemoAmount: true });
    expect(plan.lines[2]).toMatchObject({ source: "INTERNAL_INVOICE", ref: { kind: "invoice", id: "inv-1" }, creditorName: "ZimBank" });
  });

  it("skips inactive charges, charges with no amount for this grower, settled debts and fully paid stop orders", () => {
    const plan = planSaleDeductions(
      input({
        charges: [
          { code: "FC", name: "FC", creditorCode: "FC", currency: "USD", order: 1, active: false, amountCents: 100 },
          { code: "WA", name: "WA", creditorCode: "WA", currency: "USD", order: 2, active: true, amountCents: null },
        ],
        invoices: [{ id: "i", creditorCode: "ZB", description: "x", amountCents: 5, currency: "USD", status: "SETTLED" }],
        loans: [{ id: "l", creditorCode: "ZB", balanceCents: 5, currency: "USD", status: "SETTLED" }],
        stopOrders: [so(1, { paidAmountCents: 1000 })],
      }),
    );
    expect(plan.lines).toEqual([]);
    expect(plan.netCents).toBe(100_000);
  });

  it("deducts only what is still owed on a part-paid stop order", () => {
    const plan = planSaleDeductions(input({ stopOrders: [so(1, { amount1Cents: 1000, paidAmountCents: 400 })] }));
    expect(plan.lines[0]!.amountCents).toBe(600);
  });

  it("does not deduct a stop order dated for another day, and says so", () => {
    const plan = planSaleDeductions(input({ stopOrders: [so(1, { fileDate: "2026-09-16", timbFile: "EL_stoporders_20260916.txt" })] }));
    expect(plan.lines).toEqual([]);
    expect(plan.warnings[0]).toContain("Stop order not deducted");
    expect(plan.warnings[0]).toContain("EL_stoporders_20260916.txt is dated 2026-09-16 but sale 1 is 2026-09-17");
  });

  it("only USD debts are posted; a debt in another currency is left with a warning", () => {
    const plan = planSaleDeductions(
      input({ invoices: [{ id: "inv-2", creditorCode: "ZB", description: "x", amountCents: 500, currency: "ZWL", status: "OPEN" }], loans: [{ id: "loan-2", creditorCode: "ZB", balanceCents: 500, currency: "ZWL", status: "OPEN" }] }),
    );
    expect(plan.lines).toEqual([]);
    expect(plan.warnings).toEqual(["Internal invoice inv-2 is in ZWL; only USD deductions are posted in Phase 1.", "Merchant loan loan-2 is in ZWL; only USD deductions are posted in Phase 1."]);
  });

  it("never deducts more than the sale is worth: later deductions are limited, and the cap is reported (UQ-22)", () => {
    const plan = planSaleDeductions(input({ grossCents: 1500, stopOrders: [so(1), so(2), so(3)] }));
    expect(plan.lines.map((l) => l.amountCents)).toEqual([1000, 500]); // the third has nothing left to take
    expect(plan).toMatchObject({ totalCents: 1500, netCents: 0, capped: true });
    expect(plan.warnings).toHaveLength(2);
    expect(plan.warnings[0]).toContain("limited to 5.00 of 10.00");
    expect(planSaleDeductions(input({ grossCents: 0, stopOrders: [so(1)] })).lines).toEqual([]);
  });

  it("names an unknown creditor 'Creditor CODE'", () => {
    const plan = planSaleDeductions(input({ invoices: [{ id: "i", creditorCode: "QQ", description: "x", amountCents: 5, currency: "USD", status: "OPEN" }] }));
    expect(plan.lines[0]!.creditorName).toBe("Creditor QQ");
  });
});

describe("settling", () => {
  it("an invoice or loan becomes Settled once nothing is left", () => {
    expect(settleInvoice(5000, 2000)).toEqual({ amountCents: 3000, status: "OPEN" });
    expect(settleInvoice(5000, 5000)).toEqual({ amountCents: 0, status: "SETTLED" });
    expect(settleLoan(8000, 3000)).toEqual({ balanceCents: 5000, status: "OPEN" });
    expect(settleLoan(8000, 8000)).toEqual({ balanceCents: 0, status: "SETTLED" });
  });
});

describe("processing preconditions — in the manual's order", () => {
  const rates = new Map([["2026-09-17", "26.6845"]]);
  it("pending approvals come first, then a missing exchange rate, then no balanced sale", () => {
    expect(checkProcessingPreconditions({ pendingApprovals: 2, balancedSaleDates: [], rateByDate: new Map() })).toEqual({ key: "PENDING_APPROVALS", params: { count: 2 } });
    expect(checkProcessingPreconditions({ pendingApprovals: 0, balancedSaleDates: ["2026-09-17", "2026-09-18"], rateByDate: rates })).toEqual({ key: "NO_EXCHANGE_RATE" });
    expect(checkProcessingPreconditions({ pendingApprovals: 0, balancedSaleDates: [], rateByDate: rates })).toEqual({ key: "NO_BALANCED_SALES" });
    expect(checkProcessingPreconditions({ pendingApprovals: 0, balancedSaleDates: ["2026-09-17", "2026-09-17"], rateByDate: rates })).toBeNull();
  });
  it("a rate of zero or text is as good as none", () => {
    expect(datesWithoutRate(["2026-09-17"], new Map([["2026-09-17", "0"]]))).toEqual(["2026-09-17"]);
    expect(datesWithoutRate(["2026-09-17"], new Map([["2026-09-17", "abc"]]))).toEqual(["2026-09-17"]);
    expect(datesWithoutRate(["2026-09-17", "2026-09-17", "2026-09-15"], new Map())).toEqual(["2026-09-15", "2026-09-17"]);
  });
  it("the pay batch is dated by the latest sale date", () => {
    expect(latestDate(["2026-09-16", "2026-09-18", "2026-09-17"])).toBe("2026-09-18");
  });
});

describe("buildChecklist", () => {
  it("totals the plans and lists every blocker with the catalogue wording", () => {
    const plans = [planSaleDeductions(input({ stopOrders: [so(1)] })), planSaleDeductions(input({ sale: { id: "sale-2", refNo: 2, growerNo: "V100061", saleDate: "2026-09-18" }, grossCents: 50_000 }))];
    const c = buildChecklist({ sellingPointId: "EL", plans, pendingApprovals: 1, rateByDate: new Map([["2026-09-17", "26"]]), stopOrdersForDates: 1 });
    expect(c.totals).toEqual({ grossCents: 150_000, deductionsCents: 1000, netCents: 149_000 });
    expect(c.saleDates).toEqual(["2026-09-17", "2026-09-18"]);
    expect(c.datesWithoutRate).toEqual(["2026-09-18"]);
    expect(c.stopOrderFileImported).toBe(true);
    expect(c.blockers).toHaveLength(2);
    expect(c.blockers[0]).toContain("1 :: Pending Approvals");
    expect(c.balancedSaleIds).toEqual(["sale-1", "sale-2"]);
    expect(buildChecklist({ sellingPointId: "EL", plans: [], pendingApprovals: 0, rateByDate: new Map(), stopOrdersForDates: 0 }).blockers).toEqual(["There are no Balanced sales to process for this selling point."]);
  });
});

describe("usdTextToCents", () => {
  it("turns a positive decimal into whole cents, rounding half-up", () => {
    expect(usdTextToCents("25.50")).toBe(2550);
    expect(usdTextToCents(" 120 ")).toBe(12_000);
    expect(usdTextToCents("0.005")).toBe(1);
    expect(usdTextToCents("0.004")).toBeNull(); // rounds to nothing
  });
  it("refuses zero, negatives, text and amounts too large for a column", () => {
    for (const bad of ["0", "-5", "abc", "", "1e3", "12,50"]) expect(usdTextToCents(bad)).toBeNull();
    expect(usdTextToCents("10000000.00")).toBe(MAX_DEBT_CENTS);
    expect(usdTextToCents("10000000.01")).toBeNull();
  });
});

describe("request schemas", () => {
  it("the run needs a selling point", () => {
    expect(runProcessingBodySchema.safeParse({ sellingPointId: "EL" }).success).toBe(true);
    expect(runProcessingBodySchema.safeParse({ sellingPointId: "" }).success).toBe(false);
  });
});
