import { shipmentTiming } from "./dispatched";
import { missingNotes, salesResult } from "./sales-reconciliation";

describe("salesResult", () => {
  const base = { bought: 10, dispatched: 10, received: 10, writtenOff: 0, awaitingApproval: 0 };

  it("is balanced when everything bought was received", () => {
    expect(salesResult(base)).toBe("Balanced");
  });

  it("is complete with a documented shortfall when received plus written off equals bought", () => {
    expect(salesResult({ ...base, received: 8, writtenOff: 2 })).toBe("Complete with a shortfall of 2 bales (approved)");
    expect(salesResult({ ...base, received: 9, writtenOff: 1 })).toBe("Complete with a shortfall of 1 bale (approved)");
  });

  it("says awaiting approval first, however the numbers look", () => {
    expect(salesResult({ ...base, received: 9, awaitingApproval: 1 })).toBe("Awaiting approval: 1 missing bale");
    expect(salesResult({ ...base, received: 7, writtenOff: 1, awaitingApproval: 2 })).toBe("Awaiting approval: 2 missing bales");
  });

  it("is not yet dispatched when nothing has left, and in progress otherwise", () => {
    expect(salesResult({ bought: 10, dispatched: 0, received: 0, writtenOff: 0, awaitingApproval: 0 })).toBe("Not yet dispatched");
    expect(salesResult({ bought: 10, dispatched: 6, received: 3, writtenOff: 0, awaitingApproval: 0 })).toBe("In progress");
  });
});

describe("missingNotes", () => {
  it("is empty when nobody wrote a note", () => {
    expect(missingNotes([])).toBeNull();
    expect(missingNotes([{ barcode: "A", note: null }, { barcode: "B", note: "   " }])).toBeNull();
  });

  it("lists barcode and note, skipping bales without a note, and collapses whitespace", () => {
    expect(missingNotes([{ barcode: "A", note: null }, { barcode: "B", note: " fell off\nat the  gate " }])).toBe("B: fell off at the gate");
  });

  it("shows three and counts the rest", () => {
    const items = ["A", "B", "C", "D", "E"].map((barcode) => ({ barcode, note: `note ${barcode}` }));
    expect(missingNotes(items)).toBe("A: note A · B: note B · C: note C (+2 more)");
  });
});

describe("shipmentTiming", () => {
  const now = new Date("2026-11-20T08:00:00Z");

  it("arrived trucks say so", () => {
    expect(shipmentTiming({ status: "ARRIVED", expectedArrivalAt: null, arrivedAt: new Date("2026-11-18T08:00:00Z") }, now)).toBe("Arrived");
  });

  it("a truck on the road is overdue once its expected day has ended, on schedule before", () => {
    expect(shipmentTiming({ status: "IN_TRANSIT", expectedArrivalAt: new Date("2026-11-19T12:00:00Z"), arrivedAt: null }, now)).toBe("Overdue");
    expect(shipmentTiming({ status: "IN_TRANSIT", expectedArrivalAt: new Date("2026-11-20T12:00:00Z"), arrivedAt: null }, now)).toBe("On schedule");
  });

  it("a truck with no expected day is just on the road", () => {
    expect(shipmentTiming({ status: "IN_TRANSIT", expectedArrivalAt: null, arrivedAt: null }, now)).toBe("On the road");
  });

  it("says nothing for other states", () => {
    expect(shipmentTiming({ status: "CONFIRMED", expectedArrivalAt: null, arrivedAt: null }, now)).toBe("");
  });
});
