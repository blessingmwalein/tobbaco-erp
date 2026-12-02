import { describe, expect, it } from "vitest";
import {
  approveShortfallSchema,
  checkCanClosePurchase,
  checkCanConfirmReceiving,
  checkRaiseShortfall,
  checkShortfallApproval,
  checkShortfallTransition,
  defaultShortfallReason,
  investigateShortfallSchema,
  raiseShortfallSchema,
  resolveShortfallSchema,
  shortfallPosition,
  writesOffBale,
  type CloseFacts,
  type RaiseFacts,
} from "./shortfall";

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

describe("request bodies", () => {
  it("raising needs a purchase; shipment, bales, reason and note are optional and blank notes are dropped", () => {
    expect(raiseShortfallSchema.safeParse({ purchaseId: id }).success).toBe(true);
    expect(raiseShortfallSchema.safeParse({ purchaseId: id, shipmentId: other, reason: "LOST_IN_TRANSIT", note: "  " }).data?.note).toBeUndefined();
    expect(raiseShortfallSchema.safeParse({ purchaseId: "nope" }).success).toBe(false);
    expect(raiseShortfallSchema.safeParse({ purchaseId: id, reason: "STOLEN" }).success).toBe(false);
    expect(raiseShortfallSchema.safeParse({ purchaseId: id, baleIds: [] }).success).toBe(false);
  });

  it("investigating needs a reason and a real note; resolving needs an outcome and a real note", () => {
    expect(investigateShortfallSchema.safeParse({ reason: "LOST_IN_TRANSIT", note: "Fell off at the weighbridge" }).success).toBe(true);
    expect(investigateShortfallSchema.safeParse({ reason: "LOST_IN_TRANSIT", note: "ok" }).success).toBe(false);
    expect(investigateShortfallSchema.safeParse({ reason: "LOST_IN_TRANSIT" }).success).toBe(false);
    expect(resolveShortfallSchema.safeParse({ outcome: "FOUND", resolutionNote: "Found at the loading bay" }).success).toBe(true);
    expect(resolveShortfallSchema.safeParse({ outcome: "MAYBE", resolutionNote: "Found at the loading bay" }).success).toBe(false);
    expect(resolveShortfallSchema.safeParse({ outcome: "LOST", resolutionNote: "   " }).success).toBe(false);
  });

  it("an approval note is optional", () => {
    expect(approveShortfallSchema.safeParse({}).success).toBe(true);
    expect(approveShortfallSchema.safeParse({ approvalNote: "" }).data?.approvalNote).toBeUndefined();
  });
});

describe("defaultShortfallReason", () => {
  it("on a shipment it was not received; with none it was not dispatched", () => {
    expect(defaultShortfallReason(true)).toBe("NOT_RECEIVED");
    expect(defaultShortfallReason(false)).toBe("NOT_DISPATCHED");
  });
});

describe("checkRaiseShortfall", () => {
  const base: RaiseFacts = { baleStatus: "DISPATCHED", line: { shipmentStatus: "RECEIVING", lineStatus: "EXPECTED" }, hasShortfallInProgress: false, purchaseFullyDispatched: true };
  const code = (over: Partial<RaiseFacts>) => {
    const v = checkRaiseShortfall({ ...base, ...over });
    return v.ok ? "ok" : v.code;
  };

  it("accepts a dispatched bale that was not scanned in on a truck that has arrived", () => {
    for (const s of ["ARRIVED", "RECEIVING", "RECONCILIATION_REQUIRED", "CONFIRMED"]) expect(code({ line: { shipmentStatus: s, lineStatus: "EXPECTED" } }), s).toBe("ok");
  });

  it("refuses a bale that is already reported, received, or written off", () => {
    expect(code({ hasShortfallInProgress: true })).toBe("SHORTFALL_ALREADY_REPORTED");
    expect(code({ baleStatus: "IN_STOCK" })).toBe("BALE_ALREADY_RECEIVED");
    expect(code({ line: { shipmentStatus: "RECEIVING", lineStatus: "RECEIVED" } })).toBe("BALE_ALREADY_RECEIVED");
    expect(code({ line: { shipmentStatus: "ALLOCATED", lineStatus: "ALLOCATED" } })).toBe("BALE_ALREADY_RECEIVED");
    expect(code({ line: { shipmentStatus: "CONFIRMED", lineStatus: "MISSING" } })).toBe("SHORTFALL_ALREADY_APPROVED");
  });

  it("nothing is missing while the truck is still loading or on the road", () => {
    expect(code({ line: { shipmentStatus: "DRAFT", lineStatus: "EXPECTED" } })).toBe("SHIPMENT_STILL_LOADING");
    expect(code({ line: { shipmentStatus: "IN_TRANSIT", lineStatus: "EXPECTED" } })).toBe("TRUCK_NOT_ARRIVED");
  });

  it("a bale never put on a shipment is missing only once the rest of the purchase has been dispatched", () => {
    const none = { line: null, baleStatus: "EXPECTED" };
    expect(code({ ...none, purchaseFullyDispatched: true })).toBe("ok");
    expect(code({ ...none, purchaseFullyDispatched: false })).toBe("STILL_DISPATCHING");
    expect(code({ line: null, baleStatus: "EXCEPTION", purchaseFullyDispatched: true })).toBe("BALE_NOT_MISSING");
  });
});

describe("checkShortfallTransition", () => {
  const allowed = (a: Parameters<typeof checkShortfallTransition>[0], s: Parameters<typeof checkShortfallTransition>[1]) => checkShortfallTransition(a, s).ok;

  it("follows reported → investigating → resolved → approved", () => {
    expect(allowed("investigate", "OPEN")).toBe(true);
    expect(allowed("investigate", "INVESTIGATING")).toBe(true);
    expect(allowed("resolve", "INVESTIGATING")).toBe(true);
    expect(allowed("approve", "RESOLVED")).toBe(true);
    expect(allowed("reopen", "RESOLVED")).toBe(true);
  });

  it("cannot skip a step", () => {
    expect(allowed("resolve", "OPEN")).toBe(false);
    expect(allowed("approve", "INVESTIGATING")).toBe(false);
    expect(allowed("approve", "OPEN")).toBe(false);
    expect(allowed("reopen", "INVESTIGATING")).toBe(false);
    expect(allowed("investigate", "RESOLVED")).toBe(false);
  });

  it("approved is final", () => {
    for (const a of ["investigate", "resolve", "approve", "reopen"] as const) {
      const v = checkShortfallTransition(a, "APPROVED");
      expect(v.ok).toBe(false);
      expect(!v.ok && v.code).toBe("SHORTFALL_APPROVED");
    }
  });
});

describe("checkShortfallApproval", () => {
  it("someone else's resolution can be approved", () => {
    expect(checkShortfallApproval({ approverId: id, resolvedById: other, eligibleApproverIds: [id, other] })).toEqual({ ok: true, selfApproved: false });
  });

  it("you cannot approve your own resolution when another approver exists", () => {
    const v = checkShortfallApproval({ approverId: id, resolvedById: id, eligibleApproverIds: [id, other] });
    expect(v.ok).toBe(false);
    expect(!v.ok && v.code).toBe("SELF_APPROVAL_NOT_ALLOWED");
  });

  it("the only possible approver may approve their own work, recorded as self-approved", () => {
    expect(checkShortfallApproval({ approverId: id, resolvedById: id, eligibleApproverIds: [id] })).toEqual({ ok: true, selfApproved: true });
    expect(checkShortfallApproval({ approverId: id, resolvedById: id, eligibleApproverIds: [] })).toEqual({ ok: true, selfApproved: true });
  });

  it("an approval with nobody recorded as resolver is not a self-approval", () => {
    expect(checkShortfallApproval({ approverId: id, resolvedById: null, eligibleApproverIds: [id, other] })).toEqual({ ok: true, selfApproved: false });
  });
});

describe("writesOffBale", () => {
  it("only a LOST outcome writes the bale off", () => {
    expect(writesOffBale("LOST")).toBe(true);
    expect(writesOffBale("FOUND")).toBe(false);
  });
});

describe("shortfallPosition", () => {
  it("counts the unapproved as pending, and the approved-lost as written off", () => {
    expect(
      shortfallPosition([
        { status: "OPEN", outcome: null, shipmentId: "s1" },
        { status: "INVESTIGATING", outcome: null, shipmentId: null },
        { status: "RESOLVED", outcome: "LOST", shipmentId: "s1" },
        { status: "APPROVED", outcome: "LOST", shipmentId: "s1" },
        { status: "APPROVED", outcome: "LOST", shipmentId: null },
        { status: "APPROVED", outcome: "FOUND", shipmentId: "s1" },
      ]),
    ).toEqual({ pending: 3, lost: 2, lostNotDispatched: 1 });
  });

  it("is all zero with no shortfalls", () => {
    expect(shortfallPosition([])).toEqual({ pending: 0, lost: 0, lostNotDispatched: 0 });
  });
});

describe("checkCanClosePurchase", () => {
  const none = { pending: 0, lost: 0, lostNotDispatched: 0 };
  const good: CloseFacts = { reconciliationStatus: "IN_PROGRESS", shipmentStatuses: ["CONFIRMED", "ALLOCATED"], totalBales: 10, dispatchedBales: 10, receivedBales: 10, openExceptions: 0, shortfalls: none };
  const code = (over: Partial<CloseFacts>) => {
    const v = checkCanClosePurchase({ ...good, ...over });
    return v.ok ? "ok" : v.code;
  };

  it("closes when everything was dispatched and received", () => {
    expect(code({})).toBe("ok");
  });

  it("keeps the existing refusals in the existing order", () => {
    expect(code({ reconciliationStatus: "CLOSED" })).toBe("RECONCILIATION_CLOSED");
    expect(code({ reconciliationStatus: "AWAITING_SHIPMENTS" })).toBe("AWAITING_SHIPMENTS");
    expect(code({ shipmentStatuses: ["CONFIRMED", "DRAFT"] })).toBe("SHIPMENT_STILL_LOADING");
    expect(code({ shipmentStatuses: ["CONFIRMED", "IN_TRANSIT"] })).toBe("SHIPMENTS_UNRESOLVED");
    expect(code({ dispatchedBales: 8 })).toBe("PURCHASE_NOT_FULLY_DISPATCHED");
    expect(code({ receivedBales: 9 })).toBe("PURCHASE_NOT_FULLY_RECEIVED");
    expect(code({ openExceptions: 1 })).toBe("EXCEPTIONS_UNRESOLVED");
  });

  it("a cancelled shipment does not hold the purchase open", () => {
    expect(code({ shipmentStatuses: ["CONFIRMED", "CANCELLED"] })).toBe("ok");
  });

  it("a missing bale still under investigation blocks, naming the reason", () => {
    const v = checkCanClosePurchase({ ...good, receivedBales: 9, shortfalls: { pending: 1, lost: 0, lostNotDispatched: 0 } });
    expect(!v.ok && v.code).toBe("SHORTFALLS_UNAPPROVED");
    expect(!v.ok && v.message).toContain("1 missing bale(s)");
  });

  it("an approved loss on a shipment counts as accounted for", () => {
    expect(code({ receivedBales: 8, shortfalls: { pending: 0, lost: 2, lostNotDispatched: 0 } })).toBe("ok");
    expect(code({ receivedBales: 7, shortfalls: { pending: 0, lost: 2, lostNotDispatched: 0 } })).toBe("PURCHASE_NOT_FULLY_RECEIVED");
  });

  it("an approved loss of bales never dispatched counts as dispatched and as received", () => {
    expect(code({ dispatchedBales: 8, receivedBales: 8, shortfalls: { pending: 0, lost: 2, lostNotDispatched: 2 } })).toBe("ok");
    // the same loss without the not-dispatched flag would still leave the dispatch count short
    expect(code({ dispatchedBales: 8, receivedBales: 8, shortfalls: { pending: 0, lost: 2, lostNotDispatched: 0 } })).toBe("PURCHASE_NOT_FULLY_DISPATCHED");
  });

  it("a loss on a shipment is never counted twice (it is already in the dispatched total)", () => {
    expect(code({ dispatchedBales: 9, receivedBales: 9, shortfalls: { pending: 0, lost: 1, lostNotDispatched: 0 } })).toBe("PURCHASE_NOT_FULLY_DISPATCHED");
  });
});

describe("checkCanConfirmReceiving", () => {
  it("confirms when every dispatched bale was received", () => {
    expect(checkCanConfirmReceiving({ unreceived: [], openExceptions: 0 }).ok).toBe(true);
  });

  it("an unscanned bale blocks, and the message says to receive it or report it missing", () => {
    const v = checkCanConfirmReceiving({ unreceived: [{ barcode: "A", shortfall: null }], openExceptions: 0 });
    expect(!v.ok && v.code).toBe("RECONCILIATION_UNRESOLVED");
    expect(!v.ok && v.message).toContain("1 not received and not reported");
  });

  it("a reported-but-unapproved bale blocks, and the message says it awaits approval", () => {
    const v = checkCanConfirmReceiving({ unreceived: [{ barcode: "A", shortfall: { status: "RESOLVED", outcome: "LOST" } }, { barcode: "B", shortfall: { status: "INVESTIGATING", outcome: null } }], openExceptions: 0 });
    expect(!v.ok && v.message).toContain("2 reported missing and waiting for a supervisor");
  });

  it("an approved LOST bale no longer blocks", () => {
    expect(checkCanConfirmReceiving({ unreceived: [{ barcode: "A", shortfall: { status: "APPROVED", outcome: "LOST" } }], openExceptions: 0 }).ok).toBe(true);
  });

  it("an approved FOUND bale that has still not been scanned in does block", () => {
    expect(checkCanConfirmReceiving({ unreceived: [{ barcode: "A", shortfall: { status: "APPROVED", outcome: "FOUND" } }], openExceptions: 0 }).ok).toBe(false);
  });

  it("open receiving exceptions still block", () => {
    expect(checkCanConfirmReceiving({ unreceived: [], openExceptions: 2 }).ok).toBe(false);
  });
});
