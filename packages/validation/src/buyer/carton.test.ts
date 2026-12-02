import { describe, expect, it } from "vitest";
import { buildTicketBarcode } from "@tobacco/shared";
import {
  arrangeCartonsSchema,
  buildCartonBarcode,
  cancelReceiptSchema,
  checkCanCloseDispatch,
  checkCartonBarcode,
  checkCartonScan,
  closeDispatchSchema,
  createReceiptSchema,
  distributeMass,
  groupByGrade,
  reconcileMass,
  receiptProgress,
  scanCartonSchema,
  sumKg,
  type CartonScanFacts,
} from "./carton";

const id = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

describe("the carton barcode", () => {
  it("is C, 8 digits and a Code 39 check character: 10 characters", () => {
    const b = buildCartonBarcode(1);
    expect(b).toHaveLength(10);
    expect(b.startsWith("C00000001")).toBe(true);
    expect(buildCartonBarcode(12345678).startsWith("C12345678")).toBe(true);
  });

  it("every barcode it builds checks out, and the serial comes back", () => {
    for (const serial of [1, 2, 9, 10, 99, 1000, 54321, 99_999_999]) {
      const built = buildCartonBarcode(serial);
      expect(checkCartonBarcode(built)).toEqual({ valid: true, barcode: built, serial });
    }
  });

  it("different serials give different barcodes", () => {
    const set = new Set(Array.from({ length: 500 }, (_, i) => buildCartonBarcode(i + 1)));
    expect(set.size).toBe(500);
  });

  it("refuses a serial it cannot encode", () => {
    for (const bad of [0, -1, 1.5, 100_000_000, Number.NaN]) expect(() => buildCartonBarcode(bad)).toThrow(RangeError);
  });

  it("refuses a wrong check character, a bale ticket and the wrong length", () => {
    const b = buildCartonBarcode(77);
    const wrong = b.slice(0, 9) + (b.endsWith("A") ? "B" : "A");
    expect(checkCartonBarcode(wrong)).toEqual({ valid: false, reason: "CHECK_CHARACTER" });
    expect(checkCartonBarcode(buildTicketBarcode(100000101))).toEqual({ valid: false, reason: "NOT_A_CARTON" });
    expect(checkCartonBarcode("C0000")).toEqual({ valid: false, reason: "LENGTH" });
    expect(checkCartonBarcode("")).toEqual({ valid: false, reason: "LENGTH" });
    expect(checkCartonBarcode("X00000001" + b.at(-1))).toEqual({ valid: false, reason: "NOT_A_CARTON" });
  });

  it("never trims: a check character that is a space is kept, and a 9-character code whose check is a space is accepted", () => {
    const spaced = Array.from({ length: 2000 }, (_, i) => buildCartonBarcode(i + 1)).find((b) => b.endsWith(" "));
    expect(spaced).toBeDefined();
    expect(checkCartonBarcode(spaced!)).toMatchObject({ valid: true, barcode: spaced });
    expect(checkCartonBarcode(spaced!.slice(0, 9))).toMatchObject({ valid: true, barcode: spaced });
    expect(checkCartonBarcode(`${buildCartonBarcode(5)}\r\n`).valid).toBe(true); // only line endings are removed
  });
});

describe("distributeMass", () => {
  it("shares the total so the parts add up exactly", () => {
    expect(distributeMass("100.0", 3)).toEqual(["33.4", "33.3", "33.3"]);
    expect(sumKg(distributeMass("100.0", 3))).toBe("100.0");
    expect(distributeMass("90.0", 3)).toEqual(["30.0", "30.0", "30.0"]);
    expect(distributeMass("45.5", 1)).toEqual(["45.5"]);
  });

  it("always adds up, whatever the numbers", () => {
    for (const [total, n] of [["1234.5", 7], ["0.7", 7], ["99999.9", 333], ["10", 4]] as const) expect(sumKg(distributeMass(total, n))).toBe(Number(total).toFixed(1));
  });

  it("refuses no cartons", () => {
    expect(() => distributeMass("10.0", 0)).toThrow(RangeError);
  });
});

describe("reconcileMass", () => {
  it("is the loss in kg and as a percentage of what was sent, with the yield", () => {
    expect(reconcileMass({ sentKg: "1000.0", returnedKg: "930.0" })).toEqual({ lossKg: "70.0", lossPct: "7.0", yieldPct: "93.0" });
    expect(reconcileMass({ sentKg: "1000.0", returnedKg: "1000.0" })).toEqual({ lossKg: "0.0", lossPct: "0.0", yieldPct: "100.0" });
  });

  it("a negative loss means more came back than was sent", () => {
    expect(reconcileMass({ sentKg: "100.0", returnedKg: "102.5" })).toEqual({ lossKg: "-2.5", lossPct: "-2.5", yieldPct: "102.5" });
  });

  it("nothing sent has no percentages; nothing returned is a total loss", () => {
    expect(reconcileMass({ sentKg: "0.0", returnedKg: "0.0" })).toEqual({ lossKg: "0.0", lossPct: null, yieldPct: null });
    expect(reconcileMass({ sentKg: "250.0", returnedKg: "0.0" })).toEqual({ lossKg: "250.0", lossPct: "100.0", yieldPct: "0.0" });
  });

  it("sums without drift", () => {
    expect(sumKg(Array(10).fill("0.1"))).toBe("1.0");
    expect(reconcileMass({ sentKg: sumKg(Array(10).fill("0.1")), returnedKg: "0.4" }).lossKg).toBe("0.6");
  });
});

describe("the receipt body", () => {
  const ok = { dispatchId: id, warehouseId: other, lines: [{ grade: "PL1", cartons: 40, massKg: "1000.0" }] };

  it("needs a dispatch, a processed warehouse and at least one grade with cartons and kg", () => {
    expect(createReceiptSchema.safeParse(ok).success).toBe(true);
    expect(createReceiptSchema.safeParse({ ...ok, dispatchId: "nope" }).success).toBe(false);
    expect(createReceiptSchema.safeParse({ ...ok, lines: [] }).success).toBe(false);
    expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "", cartons: 1, massKg: "10.0" }] }).success).toBe(false);
    expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 0, massKg: "10.0" }] }).success).toBe(false);
    expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 1.5, massKg: "10.0" }] }).success).toBe(false);
  });

  it("the mass is a positive amount with at most one decimal", () => {
    for (const bad of ["0", "0.0", "-5", "abc", "10.55", "", "1e3"]) expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 1, massKg: bad }] }).success, bad).toBe(false);
    for (const good of ["0.1", "10", "10.5", "99999999.9"]) expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 1, massKg: good }] }).success, good).toBe(true);
  });

  it("a grade appears once whatever its case, a carton weighs at least 0.1 kg, and a receipt is capped", () => {
    expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 1, massKg: "5.0" }, { grade: " pl1 ", cartons: 1, massKg: "5.0" }] }).success).toBe(false);
    expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 100, massKg: "5.0" }] }).success).toBe(false); // 0.05 kg each
    expect(createReceiptSchema.safeParse({ ...ok, lines: [{ grade: "PL1", cartons: 5000, massKg: "5000.0" }, { grade: "PL2", cartons: 1, massKg: "5.0" }] }).success).toBe(false);
  });

  it("the other bodies need what they say", () => {
    expect(scanCartonSchema.parse({ barcode: "C000000010 " }).barcode).toBe("C000000010 "); // never trimmed
    expect(scanCartonSchema.safeParse({ barcode: "" }).success).toBe(false);
    expect(scanCartonSchema.safeParse({ barcode: "C1", massKg: "0" }).success).toBe(false);
    expect(scanCartonSchema.safeParse({ barcode: "C1", massKg: "24.5", rowId: id }).success).toBe(true);
    expect(arrangeCartonsSchema.safeParse({}).success).toBe(true);
    expect(closeDispatchSchema.safeParse({ explanation: "ok" }).success).toBe(false);
    expect(closeDispatchSchema.safeParse({ explanation: "Normal processing loss" }).success).toBe(true);
    expect(cancelReceiptSchema.safeParse({ reason: "" }).success).toBe(false);
  });
});

describe("checkCartonScan", () => {
  const base: CartonScanFacts = { receiptOpen: true, barcodeValid: true, known: true, belongsHere: true, otherReceipt: null, cartonStatus: "EXPECTED" };
  const code = (over: Partial<CartonScanFacts>) => {
    const v = checkCartonScan({ ...base, ...over });
    return v.ok ? "ok" : v.code;
  };

  it("accepts an expected carton of this receipt", () => {
    expect(code({})).toBe("ok");
  });

  it("refuses in the documented order", () => {
    expect(code({ receiptOpen: false, barcodeValid: false })).toBe("RECEIPT_CLOSED");
    expect(code({ barcodeValid: false, known: false })).toBe("INVALID_BARCODE");
    expect(code({ known: false, belongsHere: false })).toBe("UNKNOWN_CARTON");
    expect(code({ belongsHere: false, otherReceipt: "RET-MZ-2026-0002" })).toBe("WRONG_RECEIPT");
    expect(code({ cartonStatus: "IN_STOCK" })).toBe("ALREADY_STORED");
    expect(code({ cartonStatus: "DISPATCHED" })).toBe("CARTON_NOT_EXPECTED");
    expect(code({ cartonStatus: "EXCEPTION" })).toBe("CARTON_NOT_EXPECTED");
  });

  it("names the other receipt", () => {
    const v = checkCartonScan({ ...base, belongsHere: false, otherReceipt: "RET-MZ-2026-0002" });
    expect(!v.ok && v.message).toContain("RET-MZ-2026-0002");
  });
});

describe("receiptProgress, closing and grouping", () => {
  it("counts the cartons on a deck", () => {
    expect(receiptProgress([{ status: "IN_STOCK" }, { status: "EXPECTED" }, { status: "IN_STOCK" }])).toEqual({ total: 3, stored: 2, remaining: 1, complete: false });
    expect(receiptProgress([{ status: "IN_STOCK" }]).complete).toBe(true);
    expect(receiptProgress([]).complete).toBe(false);
  });

  it("a dispatch closes once something was received and nothing is still being stored", () => {
    expect(checkCanCloseDispatch({ dispatchStatus: "DISPATCHED", confirmedReceipts: 1, openReceipts: 0 }).ok).toBe(true);
    expect(checkCanCloseDispatch({ dispatchStatus: "CLOSED", confirmedReceipts: 1, openReceipts: 0 })).toMatchObject({ ok: false, code: "DISPATCH_CLOSED" });
    expect(checkCanCloseDispatch({ dispatchStatus: "DISPATCHED", confirmedReceipts: 1, openReceipts: 2 })).toMatchObject({ ok: false, code: "RECEIPT_OPEN" });
    expect(checkCanCloseDispatch({ dispatchStatus: "DISPATCHED", confirmedReceipts: 0, openReceipts: 0 })).toMatchObject({ ok: false, code: "NOTHING_RECEIVED" });
  });

  it("groups cartons by grade, whatever the case, with the cartons and kg of each", () => {
    const g = groupByGrade([{ grade: "PL2", massKg: "10.5" }, { grade: "pl1", massKg: "20.0" }, { grade: "PL1", massKg: "0.1" }]);
    expect(g.map((x) => [x.grade, x.cartons, x.massKg])).toEqual([["pl1", 2, "20.1"], ["PL2", 1, "10.5"]]);
  });
});
