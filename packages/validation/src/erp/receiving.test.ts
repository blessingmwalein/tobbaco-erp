import { describe, expect, it } from "vitest";
import {
  addGrowerBodySchema,
  captureBaleBodySchema,
  checkBookings,
  checkDeliveryComplete,
  compareGroupLot,
  ejectBaleBodySchema,
  gdnCreationOrder,
  lotKey,
  lotRange,
  planEject,
  scaleBarcodeFor,
  sellDateFor,
  simulatedMass,
  transporterNoteBodySchema,
} from "./receiving";

describe("lot ordering", () => {
  it("reads lots as numbers, with sub-lots after the whole lot", () => {
    expect(lotKey("12/3")).toEqual([12, 3]);
    const sorted = [
      { group: 2, lot: "1" },
      { group: 1, lot: "10" },
      { group: 1, lot: "9/2" },
      { group: 1, lot: "9" },
      { group: 1, lot: "9/10" },
    ].sort(compareGroupLot);
    expect(sorted.map((x) => `${x.group}:${x.lot}`)).toEqual(["1:9", "1:9/2", "1:9/10", "1:10", "2:1"]);
  });
});

describe("sellDateFor", () => {
  it("defaults to the sale date and lets the day and month be changed", () => {
    expect(sellDateFor("2026-09-17")).toEqual({ saleDay: 17, saleMonth: 9, sellDate: "2026-09-17" });
    expect(sellDateFor("2026-09-17", 3, 10)).toEqual({ saleDay: 3, saleMonth: 10, sellDate: "2026-10-03" });
  });
});

describe("checkBookings", () => {
  const base = { growerNo: "V100060", alreadyDeclared: 30, bales: 10 };
  it("is quiet when the declared bales are within the bookings", () => {
    expect(checkBookings({ ...base, booked: 40, policy: "BLOCK" })).toMatchObject({ declared: 40, short: false, blocked: false });
  });
  it("warns when more are declared than booked, and blocks only under the BLOCK policy", () => {
    const warn = checkBookings({ ...base, booked: 35, policy: "WARN" });
    expect(warn).toMatchObject({ short: true, blocked: false, params: { grower: "V100060", declared: 40, booked: 35, unbooked: 5 } });
    expect(checkBookings({ ...base, booked: 35, policy: "BLOCK" }).blocked).toBe(true);
    expect(checkBookings({ ...base, booked: 0, policy: "WARN" }).params.unbooked).toBe(40);
  });
});

describe("gdnCreationOrder", () => {
  it("creates delivery notes in reverse of the order the growers were added (UQ-26)", () => {
    const lines = ["V100060", "V100061"];
    expect(gdnCreationOrder(lines)).toEqual(["V100061", "V100060"]);
    expect(lines).toEqual(["V100060", "V100061"]); // the note's own order is untouched
  });
});

describe("checkDeliveryComplete", () => {
  const bale = (group: number, lot: string) => ({ group, lot });
  it("passes a balanced delivery with valid, distinct group + lot pairs", () => {
    expect(checkDeliveryComplete([bale(1, "1"), bale(1, "2"), bale(2, "1")], 3)).toBeNull();
  });
  it("checks in the manual's order: tally first, then groups, then lots, then repeats", () => {
    expect(checkDeliveryComplete([bale(1, "1")], 2)).toEqual({ key: "TALLY_LESS" });
    expect(checkDeliveryComplete([bale(1, "1"), bale(1, "2")], 1)).toEqual({ key: "TALLY_GREATER" });
    // a bad group and a bad lot together: the group is reported first
    expect(checkDeliveryComplete([bale(0, "x"), bale(1, "2")], 2)?.key).toBe("GROUP_INVALID");
    expect(checkDeliveryComplete([bale(1, "x"), bale(1, "2")], 2)?.key).toBe("LOT_INVALID");
    expect(checkDeliveryComplete([bale(1, "3"), bale(1, "3")], 2)).toEqual({ key: "GROUP_LOT_REPEATED", params: { line: 2 } });
  });
  it("an empty delivery of zero declared bales is balanced", () => {
    expect(checkDeliveryComplete([], 0)).toBeNull();
  });
});

describe("lotRange", () => {
  it("uses the first lot number of each bale", () => {
    expect(lotRange([{ lot: "3" }, { lot: "12/3" }, { lot: "7" }])).toEqual({ highest: 12, lowest: 3 });
  });
});

describe("planEject", () => {
  it("allows ejecting on an Open delivery without reopening it", () => {
    expect(planEject({ state: "OPEN", docNo: "GDN0000005", hasTicketBarcodes: false })).toEqual({ ok: true, reopen: false });
  });
  it("on a Tickets Printing delivery: reopens it, but only while no ticket barcodes are allocated (UQ-17)", () => {
    expect(planEject({ state: "TICKETS_PRINTING", docNo: "GDN0000005", hasTicketBarcodes: false })).toEqual({ ok: true, reopen: true });
    const refused = planEject({ state: "TICKETS_PRINTING", docNo: "GDN0000005", hasTicketBarcodes: true });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.message).toContain("Ticket barcodes are already allocated");
  });
  it("refuses once the tickets are confirmed, naming the state", () => {
    expect(planEject({ state: "CHECKED", docNo: "GDN0000005", hasTicketBarcodes: true })).toEqual({ ok: false, message: "Delivery GDN0000005 is Checked; its tickets are confirmed. Reverse printing status first (UQ-17)." });
    const laid = planEject({ state: "LAID", docNo: "GDN0000006", hasTicketBarcodes: true });
    expect(!laid.ok && laid.message).toContain("is Laid;");
  });
});

describe("simulated scale", () => {
  it("builds yymmdd + a 4-digit running number, and a deterministic plausible mass", () => {
    expect(scaleBarcodeFor("2026-09-17", 1)).toBe("2609170001");
    expect(scaleBarcodeFor("2026-09-17", 12345)).toBe("26091712345");
    for (let n = 1; n < 200; n++) expect(simulatedMass(n)).toBeGreaterThanOrEqual(80), expect(simulatedMass(n)).toBeLessThan(130);
    expect(simulatedMass(7)).toBe(simulatedMass(7));
  });
});

describe("request schemas", () => {
  it("transporter details are trimmed, the vehicle registration loses its spaces, and the phone must look like a phone number", () => {
    const ok = transporterNoteBodySchema.parse({ transporterName: " Tendai ", idNumber: "63-123456 A 12", vehicleReg: "ABC 1234", phone: "+263 77 123 4567" });
    expect(ok).toMatchObject({ transporterName: "Tendai", vehicleReg: "ABC1234" });
    expect(transporterNoteBodySchema.safeParse({ transporterName: "T", idNumber: "1", vehicleReg: "A", phone: "abc" }).success).toBe(false);
  });

  it("add grower: bales must be a whole number of 1 or more, with the mock's message", () => {
    for (const bales of [0, -1, 1.5]) {
      const r = addGrowerBodySchema.safeParse({ growerNo: "V100060", location: "A", bales });
      expect(r.success).toBe(false);
      expect(!r.success && r.error.issues[0]!.message).toBe("Number of bales must be a whole number of 1 or more.");
    }
    expect(addGrowerBodySchema.safeParse({ growerNo: "V100060", location: "A", bales: 5, saleDay: 32 }).success).toBe(false);
    expect(addGrowerBodySchema.safeParse({ growerNo: "V100060", location: "A", bales: 5, saleDay: 3, saleMonth: 10 }).success).toBe(true);
  });

  it("capture bale accepts a numeric or text group (the rule gives the message) and refuses missing fields", () => {
    expect(captureBaleBodySchema.safeParse({ scaleBarcode: "2609170001", growerNo: "V100060", group: "2", lot: "3" }).success).toBe(true);
    expect(captureBaleBodySchema.safeParse({ scaleBarcode: "2609170001", growerNo: "V100060", group: 2, lot: "" }).success).toBe(true); // an empty lot is the LOT rule's job
    expect(captureBaleBodySchema.safeParse({ scaleBarcode: "", growerNo: "V100060", group: 2, lot: "3" }).success).toBe(false);
  });

  it("eject needs a reason of 3+ characters", () => {
    expect(ejectBaleBodySchema.safeParse({ scaleBarcode: "2609170001", reason: "ab" }).success).toBe(false);
    expect(ejectBaleBodySchema.parse({ scaleBarcode: "2609170001", reason: "  Wrong grower  " }).reason).toBe("Wrong grower");
  });
});
