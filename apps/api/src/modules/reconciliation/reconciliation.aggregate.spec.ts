import { buildBales, computeSummary, currentShortfalls } from "./reconciliation.aggregate";

const mass = (n: number) => ({ toString: () => n.toFixed(1) });
const bale = (id: string, barcode: string) => ({ id, barcode, buyerGrade: "L3OK", timbGrade: null, growerNo: "V100008", lotNo: "4", massKg: mass(122), uscPerKg: { toString: () => "300" }, usdValue: { toString: () => "366.00" }, receivedAt: null });

describe("reconciliation aggregation", () => {
  it("separates undispatched bales from dispatched-not-received (brief §6)", () => {
    // 500 purchased; 300 dispatched & received; 200 not yet dispatched.
    const purchase = {
      totalBales: 500, totalMassKg: mass(61000),
      bales: Array.from({ length: 500 }, (_, i) => bale(`b${i}`, `B${String(i).padStart(3, "0")}`)),
      shipments: [
        { id: "s1", reference: "SHIPMENT-1", status: "CONFIRMED", bales: Array.from({ length: 300 }, (_, i) => ({ baleId: `b${i}`, status: "RECEIVED", receivedAt: new Date("2026-10-01"), allocatedAt: null, bale: {} })) },
      ],
    };
    const { bales } = buildBales(purchase);
    const summary = computeSummary({ totalBales: 500, totalMassKg: mass(61000) }, bales, [], []);
    expect(summary.totalPurchasedBales).toBe(500);
    expect(summary.totalDispatchedBales).toBe(300);
    expect(summary.totalReceivedBales).toBe(300);
    // Outstanding = dispatched but not received (0 here); not-yet-dispatched = 200 — never mixed up.
    expect(summary.outstandingBales).toBe(0);
    expect(summary.notYetDispatchedBales).toBe(200);
    expect(summary.missingBales).toBe(0);
  });

  it("counts outstanding = dispatched but not received, not undispatched", () => {
    // 500 purchased; 500 dispatched; 495 received; 5 still in transit (dispatched, not received).
    const purchase = {
      totalBales: 500, totalMassKg: mass(61000),
      bales: Array.from({ length: 500 }, (_, i) => bale(`b${i}`, `B${String(i).padStart(3, "0")}`)),
      shipments: [
        { id: "s1", reference: "SHIPMENT-1", status: "CONFIRMED", bales: Array.from({ length: 200 }, (_, i) => ({ baleId: `b${i}`, status: "RECEIVED", receivedAt: new Date("2026-10-01"), allocatedAt: null, bale: {} })) },
        { id: "s2", reference: "SHIPMENT-2", status: "CONFIRMED", bales: Array.from({ length: 150 }, (_, i) => ({ baleId: `b${200 + i}`, status: "RECEIVED", receivedAt: new Date("2026-10-02"), allocatedAt: null, bale: {} })) },
        { id: "s3", reference: "SHIPMENT-3", status: "IN_TRANSIT", bales: Array.from({ length: 150 }, (_, i) => ({ baleId: `b${350 + i}`, status: "EXPECTED", receivedAt: null, allocatedAt: null, bale: {} })) },
      ],
    };
    const { bales } = buildBales(purchase);
    const summary = computeSummary(purchase, bales, [], []);
    expect(summary.totalDispatchedBales).toBe(500);
    expect(summary.totalReceivedBales).toBe(350);
    expect(summary.outstandingBales).toBe(150); // the 150 in-transit (dispatched, not received)
    expect(summary.notYetDispatchedBales).toBe(0);
    expect(summary.missingBales).toBe(0);
  });

  it("flags missing bales distinctly from outstanding", () => {
    const purchase = {
      totalBales: 10, totalMassKg: mass(1220),
      bales: Array.from({ length: 10 }, (_, i) => bale(`b${i}`, `B${i}`)),
      shipments: [{ id: "s1", reference: "S1", status: "RECONCILIATION_REQUIRED", bales: Array.from({ length: 10 }, (_, i) => ({ baleId: `b${i}`, status: i < 8 ? "RECEIVED" : "MISSING", receivedAt: i < 8 ? new Date("2026-10-01") : null, allocatedAt: null, bale: {} })) }],
    };
    const { bales } = buildBales(purchase);
    const summary = computeSummary(purchase, bales, [], []);
    expect(summary.totalReceivedBales).toBe(8);
    expect(summary.outstandingBales).toBe(2); // dispatched but not received (the 2 missing)
    expect(summary.missingBales).toBe(2); // and they are explicitly flagged missing
    expect(summary.notYetDispatchedBales).toBe(0);
  });

  describe("missing-bale records (shortfalls)", () => {
    const sf = (id: string, baleId: string, status: string, outcome: string | null, reason = "NOT_RECEIVED", raisedAt = new Date("2026-10-05")) => ({ id, baleId, status, outcome, reason, raisedAt });
    /** 10 bought; 8 received; b8 on the truck but not received; b9 never dispatched. */
    const purchase = (shortfalls: ReturnType<typeof sf>[]) => ({
      totalBales: 10, totalMassKg: mass(1220),
      bales: Array.from({ length: 10 }, (_, i) => bale(`b${i}`, `B${i}`)),
      shipments: [{ id: "s1", reference: "S1", status: "RECONCILIATION_REQUIRED", bales: Array.from({ length: 9 }, (_, i) => ({ baleId: `b${i}`, status: i < 8 ? "RECEIVED" : "EXPECTED", receivedAt: i < 8 ? new Date("2026-10-01") : null, allocatedAt: null, bale: {} })) }],
      shortfalls,
    });
    const run = (shortfalls: ReturnType<typeof sf>[]) => {
      const p = purchase(shortfalls);
      const { bales } = buildBales(p);
      return { bales, summary: computeSummary(p, bales, [], []) };
    };

    it("a reported bale is missing and pending, and still counted as outstanding", () => {
      const { bales, summary } = run([sf("f1", "b8", "INVESTIGATING", null)]);
      expect(bales.find((b) => b.barcode === "B8")!.discrepancy).toBe("Missing: under investigation");
      expect(summary).toMatchObject({ missingBales: 1, missingPendingBales: 1, missingApprovedBales: 0, outstandingBales: 1, notYetDispatchedBales: 1 });
    });

    it("a resolved but not yet approved bale is still pending", () => {
      const { summary } = run([sf("f1", "b8", "RESOLVED", "LOST")]);
      expect(summary).toMatchObject({ missingPendingBales: 1, missingApprovedBales: 0, outstandingBales: 1 });
    });

    it("an approved loss is written off: no longer outstanding, and the missing count says it was approved", () => {
      const { bales, summary } = run([sf("f1", "b8", "APPROVED", "LOST", "LOST_IN_TRANSIT")]);
      const lost = bales.find((b) => b.barcode === "B8")!;
      expect(lost.lifecycle).toBe("WRITTEN_OFF");
      expect(lost.discrepancy).toBe("Missing: approved as lost");
      expect(lost.shortfall).toMatchObject({ status: "APPROVED", outcome: "LOST", reason: "LOST_IN_TRANSIT" });
      expect(summary).toMatchObject({ missingBales: 1, missingPendingBales: 0, missingApprovedBales: 1, outstandingBales: 0, totalDispatchedBales: 9, totalReceivedBales: 8 });
    });

    it("an approved loss of a bale that was never dispatched is no longer 'not yet dispatched'", () => {
      const { summary } = run([sf("f2", "b9", "APPROVED", "LOST", "NOT_DISPATCHED")]);
      expect(summary).toMatchObject({ notYetDispatchedBales: 0, missingApprovedBales: 1, totalDispatchedBales: 9 });
    });

    it("an approved FOUND record is history: the bale is handled like any other", () => {
      const { bales, summary } = run([sf("f1", "b8", "APPROVED", "FOUND")]);
      const found = bales.find((b) => b.barcode === "B8")!;
      expect(found.shortfall).toBeNull();
      expect(found.lifecycle).toBe("ARRIVED_NOT_RECEIVED");
      expect(summary).toMatchObject({ missingBales: 0, outstandingBales: 1 });
    });

    it("bales never dispatched are not 'missing' without a record (brief §6)", () => {
      expect(run([]).summary).toMatchObject({ missingBales: 0, notYetDispatchedBales: 1 });
    });

    it("the record in progress wins over an older approved one, and the newest approved wins among approved", () => {
      const rows = [sf("old", "b8", "APPROVED", "FOUND", "OTHER", new Date("2026-09-01")), sf("new", "b8", "OPEN", null)];
      expect(currentShortfalls(rows).get("b8")!.id).toBe("new");
      expect(currentShortfalls([...rows].reverse()).get("b8")!.id).toBe("new");
      const approved = [sf("a1", "b8", "APPROVED", "FOUND", "OTHER", new Date("2026-09-01")), sf("a2", "b8", "APPROVED", "LOST", "OTHER", new Date("2026-10-01"))];
      expect(currentShortfalls(approved).get("b8")!.id).toBe("a2");
      expect(currentShortfalls([...approved].reverse()).get("b8")!.id).toBe("a2");
    });
  });

  it("classifies lifecycle buckets correctly", () => {
    const purchase = {
      totalBales: 4, totalMassKg: mass(488),
      bales: [bale("b0", "A"), bale("b1", "B"), bale("b2", "C"), bale("b3", "D")],
      shipments: [{ id: "s1", reference: "S1", status: "IN_TRANSIT", bales: [{ baleId: "b1", status: "EXPECTED", receivedAt: null, allocatedAt: null, bale: {} }] },
        { id: "s2", reference: "S2", status: "ARRIVED", bales: [{ baleId: "b2", status: "EXPECTED", receivedAt: null, allocatedAt: null, bale: {} }] },
        { id: "s3", reference: "S3", status: "CONFIRMED", bales: [{ baleId: "b3", status: "ALLOCATED", receivedAt: new Date("2026-10-01"), allocatedAt: new Date("2026-10-02"), bale: {} }] }],
    };
    const { bales } = buildBales(purchase);
    expect(bales.find((b) => b.barcode === "A")!.lifecycle).toBe("NOT_DISPATCHED");
    expect(bales.find((b) => b.barcode === "B")!.lifecycle).toBe("IN_TRANSIT");
    expect(bales.find((b) => b.barcode === "C")!.lifecycle).toBe("ARRIVED_NOT_RECEIVED");
    expect(bales.find((b) => b.barcode === "D")!.lifecycle).toBe("ALLOCATED");
    expect(bales.find((b) => b.barcode === "D")!.received).toBe(true);
    expect(bales.find((b) => b.barcode === "D")!.allocated).toBe(true);
  });
});
