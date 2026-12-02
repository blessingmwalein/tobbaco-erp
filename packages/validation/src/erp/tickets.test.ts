import { describe, expect, it } from "vitest";
import { buildTicketBarcode, checkTicketBarcode } from "@tobacco/shared";
import {
  barcodeRun,
  checkScan,
  firstMissingBarcode,
  interruptedTicketBodySchema,
  nextBarcodeAfterConfirm,
  notWaitingForTickets,
  parseFloorRow,
  parseTicketBarcode,
  planInterrupted,
  planReverse,
  reversePrintingBodySchema,
  scanTicketBodySchema,
  summariseDelivery,
  ticketOrder,
  type ScanFacts,
} from "./tickets";

const bc = (n: number) => buildTicketBarcode(n);

describe("ticket order and barcode runs", () => {
  it("allocates in group order, then lot order (sub-lots after the whole lot), without mutating the input", () => {
    const bales = [
      { id: "a", group: 2, lot: "1" },
      { id: "b", group: 1, lot: "10" },
      { id: "c", group: 1, lot: "2/1" },
      { id: "d", group: 1, lot: "2" },
    ];
    expect(ticketOrder(bales).map((b) => b.id)).toEqual(["d", "c", "b", "a"]);
    expect(bales.map((b) => b.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("builds consecutive barcodes, each with its own check character, and the barcode that follows the run", () => {
    const { barcodes, next } = barcodeRun(bc(1000001), 3);
    expect(barcodes).toEqual([bc(1000001), bc(1000002), bc(1000003)]);
    expect(next).toBe(bc(1000004));
    for (const b of [...barcodes, next]) expect(checkTicketBarcode(b).valid).toBe(true);
    expect(barcodeRun(bc(5), 0)).toEqual({ barcodes: [], next: bc(5) });
  });

  it("accepts a typed barcode with surrounding spaces and refuses a wrong check character or length", () => {
    expect(parseTicketBarcode(`  ${bc(1000001)} `)).toEqual({ ok: true, barcode: bc(1000001) });
    const good = bc(1000001);
    const bad = good.slice(0, 9) + (good.endsWith("A") ? "B" : "A");
    expect(parseTicketBarcode(bad).ok).toBe(false);
    expect(parseTicketBarcode("123").ok).toBe(false);
    expect(parseTicketBarcode("").ok).toBe(false);
  });
});

describe("delivery state messages", () => {
  it("only a Tickets Printing delivery is waiting for tickets; the others say why not", () => {
    expect(notWaitingForTickets("TICKETS_PRINTING", "GDN1")).toBeNull();
    expect(notWaitingForTickets("OPEN", "GDN1")).toBe("Delivery GDN1 is still Open (complete the delivery at receiving first) — it is not waiting for tickets.");
    expect(notWaitingForTickets("CHECKED", "GDN1")).toContain("already Checked");
    expect(notWaitingForTickets("LAID", "GDN1")).toContain("is Laid —");
  });

  it("reports the first bale without a barcode by its 1-based line", () => {
    expect(firstMissingBarcode([{ ticketBarcode: "x" }, { ticketBarcode: null }, {}])).toBe(2);
    expect(firstMissingBarcode([{ ticketBarcode: "x" }])).toBeNull();
    expect(firstMissingBarcode([])).toBeNull();
  });
});

describe("the user's next barcode after a confirm", () => {
  it("saves the barcode after the run when nothing is saved, the saved one is invalid, or the run moved past it", () => {
    expect(nextBarcodeAfterConfirm(bc(10), undefined)).toBe(bc(11));
    expect(nextBarcodeAfterConfirm(bc(10), "garbage")).toBe(bc(11));
    expect(nextBarcodeAfterConfirm(bc(10), bc(5))).toBe(bc(11));
  });
  it("never winds a roll backwards: a saved barcode that is already ahead is kept", () => {
    expect(nextBarcodeAfterConfirm(bc(10), bc(500))).toBeUndefined();
    expect(nextBarcodeAfterConfirm(bc(10), bc(11))).toBeUndefined(); // equal is not ahead of itself, so it stays
  });
});

describe("reverse printing and interrupted tickets", () => {
  it("only a Checked delivery can be reversed; a Laid one is final (UQ-19)", () => {
    expect(planReverse("CHECKED", "GDN1")).toEqual({ ok: true });
    expect(planReverse("LAID", "GDN1")).toMatchObject({ ok: false, message: expect.stringContaining("already Laid") });
    expect(planReverse("TICKETS_PRINTING", "GDN1")).toEqual({ ok: false, message: "Only a Checked delivery can be reversed (GDN1 is not Checked)." });
    expect(planReverse("OPEN", "GDN1").ok).toBe(false);
  });

  it("re-allocates only the bales after the last printed barcode (UQ-11)", () => {
    const bales = [{ ticketBarcode: bc(1) }, { ticketBarcode: bc(2) }, { ticketBarcode: bc(3) }, { ticketBarcode: bc(4) }];
    expect(planInterrupted(bales, bc(2))).toEqual({ ok: true, reallocateFrom: 2, count: 2 });
    expect(planInterrupted(bales, bc(1))).toEqual({ ok: true, reallocateFrom: 1, count: 3 });
    expect(planInterrupted(bales, bc(99))).toEqual({ ok: false, message: `Barcode ${bc(99)} is not one of this delivery's allocated barcodes.` });
    expect(planInterrupted(bales, bc(4))).toMatchObject({ ok: false, message: expect.stringContaining("nothing to re-allocate") });
  });
});

describe("floor rows", () => {
  it("requires a whole number of 1 or more", () => {
    expect(parseFloorRow("12")).toEqual({ ok: true, row: 12 });
    expect(parseFloorRow(7)).toEqual({ ok: true, row: 7 });
    expect(parseFloorRow(" 3 ")).toEqual({ ok: true, row: 3 });
    for (const blank of ["", "  ", undefined]) expect(parseFloorRow(blank)).toEqual({ ok: false, failure: { key: "FLOOR_ROW_REQUIRED" } });
    for (const bad of ["0", "-1", "1.5", "x", "99999999999"]) expect(parseFloorRow(bad)).toEqual({ ok: false, failure: { key: "FLOOR_ROW_INTEGER" } });
  });
});

describe("checkScan — the order of the manual's checks", () => {
  const ok: ScanFacts = {
    today: "2026-09-17",
    barcode: bc(1),
    rawRow: "4",
    sellingPointId: "EL",
    active: { date: "2026-09-17", canScanFloorSummary: true },
    bale: { alreadyScanned: false },
    note: { state: "CHECKED", sellingPointId: "EL", sellingPointName: "Ethical Floor" },
  };
  const keyOf = (f: ScanFacts) => {
    const r = checkScan(f);
    return "key" in r ? r.key : "OK";
  };

  it("passes when everything is in order and returns the row", () => {
    expect(checkScan(ok)).toEqual({ row: 4 });
  });

  it("needs today's active sale date, then scanning switched on", () => {
    expect(keyOf({ ...ok, active: undefined })).toBe("FLOOR_ADD_SALE_DATE");
    expect(keyOf({ ...ok, active: { date: "2026-09-16", canScanFloorSummary: true } })).toBe("FLOOR_ADD_SALE_DATE");
    expect(keyOf({ ...ok, active: { date: "2026-09-17", canScanFloorSummary: false } })).toBe("FLOOR_SCANNING_OFF");
    // the sale date comes before everything else, even a missing row
    expect(keyOf({ ...ok, active: undefined, rawRow: "" })).toBe("FLOOR_ADD_SALE_DATE");
  });

  it("then the row, then a known ticket", () => {
    expect(keyOf({ ...ok, rawRow: "" })).toBe("FLOOR_ROW_REQUIRED");
    expect(keyOf({ ...ok, rawRow: "abc" })).toBe("FLOOR_ROW_INTEGER");
    expect(keyOf({ ...ok, rawRow: "", bale: undefined })).toBe("FLOOR_ROW_REQUIRED");
    expect(checkScan({ ...ok, bale: undefined, note: undefined })).toEqual({ key: "FLOOR_BALE_NOT_FOUND", params: { barcode: bc(1) } });
  });

  it("a re-scan says 'already scanned' even on a finished delivery (checked before the delivery state)", () => {
    const rescan = checkScan({ ...ok, bale: { alreadyScanned: true, floorRow: 9 }, note: { ...ok.note!, state: "LAID" } });
    expect(rescan).toEqual({ key: "FLOOR_DUPLICATE_SCAN", params: { barcode: bc(1), row: 9 } });
    expect(checkScan({ ...ok, bale: { alreadyScanned: true } })).toMatchObject({ params: { row: "?" } });
  });

  it("then the delivery must be Checked, then at this selling point", () => {
    for (const state of ["OPEN", "TICKETS_PRINTING", "LAID"] as const) expect(keyOf({ ...ok, note: { ...ok.note!, state } })).toBe("FLOOR_NOT_ON_FLOOR");
    expect(checkScan({ ...ok, note: { ...ok.note!, sellingPointId: "BL", sellingPointName: "Bulawayo Floor" } })).toEqual({ key: "FLOOR_OTHER_SELLING_POINT", params: { sellingPoint: "Bulawayo Floor" } });
  });
});

describe("summariseDelivery", () => {
  it("takes the lowest row, the group range and the unbooked bales (never below zero)", () => {
    const bales = [{ group: 2, floorRow: 5 }, { group: 1, floorRow: 3 }, { group: 4, floorRow: null }];
    expect(summariseDelivery(bales, 6, 1)).toEqual({ lowestRow: 3, groupFirst: 1, groupLast: 4, totalBales: 3, unbooked: 2 });
    expect(summariseDelivery(bales, 2, 10).unbooked).toBe(0); // the row just scanned stands in for a bale with none
    expect(summariseDelivery(bales, 2, 10).lowestRow).toBe(2);
  });
});

describe("request schemas", () => {
  it("scan accepts a numeric or text row (the row rule gives the message), and needs a barcode", () => {
    expect(scanTicketBodySchema.safeParse({ row: "4", barcode: bc(1) }).success).toBe(true);
    expect(scanTicketBodySchema.safeParse({ row: 4, barcode: bc(1), sellingPointId: "EL" }).success).toBe(true);
    expect(scanTicketBodySchema.safeParse({ row: 4, barcode: "" }).success).toBe(false);
  });
  it("reverse needs a reason of 3+ characters; interrupted needs both barcodes", () => {
    expect(reversePrintingBodySchema.safeParse({ gdnId: "gdn-1", reason: "no" }).success).toBe(false);
    expect(reversePrintingBodySchema.parse({ gdnId: "gdn-1", reason: "  Wrong roll  " }).reason).toBe("Wrong roll");
    expect(interruptedTicketBodySchema.safeParse({ gdnId: "gdn-1", lastPrintedBarcode: bc(1) }).success).toBe(false);
  });
});
