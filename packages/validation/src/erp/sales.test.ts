import { describe, expect, it } from "vitest";
import {
  analyseBalance,
  checkApprovalRequest,
  checkCancel,
  checkDecision,
  checkRelease,
  checkReversal,
  firstBalanceError,
  grossValueCents,
  requestApprovalBodySchema,
  type BalanceBale,
  type BalanceInput,
} from "./sales";

const bale = (n: number, p: Partial<BalanceBale> = {}): BalanceBale => ({ ticketBarcode: `T${n}`, mass: 100, timbGrade: "11OF", buyerCode: "JM", buyerGrade: "11OF", priceCents: 250, batchPriceCents: 250, ...p });
const base = (over: Partial<BalanceInput> = {}): BalanceInput => ({
  sale: { id: "sale-1", refNo: 1, status: "DRAFT" },
  batch: { refNo: 1, status: "POSTED" },
  bales: [bale(1), bale(2)],
  buyers: new Map([["JM", ["11OF", "12OF"]]]),
  timbGrades: new Map([["11OF", { isReason: false }], ["RJ", { isReason: true }]]),
  pendingApprovals: 0,
  ...over,
});
const issuesOf = (over: Partial<BalanceInput>) => analyseBalance(base(over)).issues.map((i) => `${i.check}:${i.barcode ?? "-"}`);

describe("analyseBalance", () => {
  it("passes a complete, posted, matching sale and values it as Σ price × mass", () => {
    const p = analyseBalance(base());
    expect(p.canBalance).toBe(true);
    expect(p.issues).toEqual([]);
    expect(p).toMatchObject({ baleCount: 2, purchasedCount: 2, unsoldCount: 0, totalMassKg: 200, grossValueCents: 50_000, blockedReason: undefined });
    expect(p.checks.every((c) => c.passed)).toBe(true);
    expect(p.checks).toHaveLength(9);
  });

  it("lists every missing field of every bale, not just the first (it never silently ignores a bale)", () => {
    const p = analyseBalance(base({ bales: [bale(1, { timbGrade: null, buyerCode: null, buyerGrade: null, priceCents: null }), bale(2, { priceCents: null })] }));
    expect(p.issues.map((i) => `${i.check}:${i.barcode}`)).toEqual(["classification:T1", "buyer:T1", "buyer-grade:T1", "price:T1", "price:T2"]);
    expect(p.issues[0]).toMatchObject({ key: "SALE_MISSING_FIELD", params: { barcode: "T1", field: "TIMB grade" } });
    expect(p.canBalance).toBe(false);
    expect(p.blockedReason).toBe("5 check(s) failed — fix them before balancing.");
  });

  it("checks the buyer exists and the grade belongs to that buyer", () => {
    expect(issuesOf({ bales: [bale(1, { buyerCode: "ZZ" })] })).toEqual(["buyer:T1"]);
    const wrong = analyseBalance(base({ bales: [bale(1, { buyerGrade: "99XX" })] }));
    expect(wrong.issues).toHaveLength(1);
    expect(wrong.issues[0]).toMatchObject({ check: "buyer-grade", key: "INVALID_BUYER_GRADE" });
    expect(wrong.issues[0]!.message).toContain("not a grade of buyer JM");
  });

  it("stops on a price mismatch with the captured and batch prices", () => {
    const p = analyseBalance(base({ bales: [bale(1, { batchPriceCents: 240 })] }));
    expect(p.issues[0]).toMatchObject({ check: "price-match", key: "BALANCE_PRICE_MISMATCH", params: { barcode: "T1", captured: 250, batch: 240 } });
  });

  it("needs the batch posted (an assumption), and a batch price on every purchased bale once it is", () => {
    const draft = analyseBalance(base({ batch: { refNo: 7, status: "DRAFT" } }));
    expect(draft.issues.map((i) => i.check)).toEqual(["batch-posted"]);
    expect(draft.issues[0]!.assumption).toBe(true);
    expect(draft.issues[0]!.message).toContain("Price batch 7 has not been posted");
    expect(issuesOf({ bales: [bale(1, { batchPriceCents: null })] })).toEqual(["price-match:T1"]);
    // before the batch is posted a missing batch price is not yet a price-match problem
    expect(analyseBalance(base({ batch: { refNo: 7, status: "DRAFT" }, bales: [bale(1, { batchPriceCents: null })] })).issues.map((i) => i.check)).toEqual(["batch-posted"]);
  });

  it("an unsold bale needs a sale code AND a TIMB grade that is a reason; it is excluded from value and the other checks", () => {
    const ok = analyseBalance(base({ bales: [bale(1), bale(2, { saleCode: "RO", timbGrade: "RJ", buyerCode: null, priceCents: null })] }));
    expect(ok.issues).toEqual([]);
    expect(ok).toMatchObject({ baleCount: 2, purchasedCount: 1, unsoldCount: 1, grossValueCents: 25_000 });
    const bad = analyseBalance(base({ bales: [bale(2, { saleCode: "RO", timbGrade: "11OF" })] }));
    expect(bad.issues[0]).toMatchObject({ check: "unsold-reason", key: "INVALID_REASON_REJECTED" });
    expect(bad.issues[0]!.message).toContain("ticket T2, sale code RO");
    expect(issuesOf({ bales: [bale(2, { saleCode: "RO", timbGrade: null })] })).toEqual(["unsold-reason:T2"]);
  });

  it("refuses an already balanced or processed sale, pending approvals, and an empty sale", () => {
    const bal = analyseBalance(base({ sale: { id: "s", refNo: 4, status: "BALANCED" } }));
    expect(bal.issues[0]).toMatchObject({ check: "sale-state", key: "BARCODE_ALREADY_PROCESSED", params: { sale: "#4" } });
    expect(bal.blockedReason).toBe("Sale is already balanced.");
    expect(bal.canBalance).toBe(false);
    expect(analyseBalance(base({ pendingApprovals: 2 })).issues[0]).toMatchObject({ check: "approvals", assumption: true, message: "2 approval(s) for this sale are still pending." });
    expect(issuesOf({ bales: [] })).toEqual(["classification:-"]);
  });

  it("the first error is what Balance Sale refuses with", () => {
    const p = analyseBalance(base({ bales: [bale(1, { buyerCode: null })] }));
    expect(firstBalanceError(p)).toMatchObject({ check: "buyer", key: "SALE_MISSING_FIELD" });
    expect(firstBalanceError(analyseBalance(base()))).toBeUndefined();
  });

  it("rounds each ticket's value half-up before summing (UQ-05)", () => {
    expect(grossValueCents([{ ticketBarcode: "a", mass: 100.5, priceCents: 3 }, { ticketBarcode: "b", mass: 10, priceCents: 5, saleCode: "RO" }])).toBe(302); // 301.5 → 302; the unsold bale is left out
    expect(grossValueCents([])).toBe(0);
  });
});

describe("release and reversal", () => {
  it("a Draft sale cannot be released, nor one that already is", () => {
    expect(checkRelease({ status: "DRAFT", released: false })).toBe("A Draft sale cannot be released. Balance it first.");
    expect(checkRelease({ status: "BALANCED", released: true })).toBe("This sale is already released.");
    expect(checkRelease({ status: "BALANCED", released: false })).toBeNull();
    expect(checkRelease({ status: "PROCESSED", released: false })).toBeNull();
  });
  it("only a Balanced sale can be reversed; a Processed one needs a financial reversal (UQ-06)", () => {
    expect(checkReversal("BALANCED")).toBeNull();
    expect(checkReversal("PROCESSED")).toContain("financial reversal");
    expect(checkReversal("DRAFT")).toBe("Only a Balanced sale can be reversed.");
  });
});

describe("approvals", () => {
  it("a request needs a reason of 3+ characters and may not duplicate a pending one", () => {
    expect(checkApprovalRequest("  ab ", false)).toBe("A reason is required (at least 3 characters).");
    expect(checkApprovalRequest("Wrong price", true)).toBe("There is already a pending approval for this action.");
    expect(checkApprovalRequest("Wrong price", false)).toBeNull();
  });

  it("nobody decides their own request; a rejection needs a reason; a decided request is final", () => {
    const pending = { status: "PENDING" as const, requestedBy: "u1" };
    expect(checkDecision(pending, "u1", "APPROVED", "")).toBe("You cannot approve your own request. Another approver must decide it.");
    expect(checkDecision(pending, "u2", "REJECTED", " x")).toBe("A reason is required to reject a request.");
    expect(checkDecision(pending, "u2", "REJECTED", "Not justified")).toBeNull();
    expect(checkDecision(pending, "u2", "APPROVED", "")).toBeNull();
    expect(checkDecision({ ...pending, status: "APPROVED" }, "u2", "APPROVED", "")).toBe("This request was already approved.");
  });

  it("the requester or an approver may cancel a pending request, nobody else", () => {
    const pending = { status: "PENDING" as const, requestedBy: "u1" };
    expect(checkCancel(pending, "u1", false)).toBeNull();
    expect(checkCancel(pending, "u2", true)).toBeNull();
    expect(checkCancel(pending, "u2", false)).toBe("Only the requester or an approver can cancel this request.");
    expect(checkCancel({ ...pending, status: "REJECTED" }, "u1", true)).toBe("This request was already rejected.");
  });

  it("only known actions can be requested", () => {
    const ok = { entityType: "Sale", entityId: "sale-1", entityRef: "Salesmaster 1", reason: "Wrong price" };
    expect(requestApprovalBodySchema.safeParse({ ...ok, action: "sale.reverse" }).success).toBe(true);
    expect(requestApprovalBodySchema.safeParse({ ...ok, action: "anything.else" }).success).toBe(false);
  });
});
