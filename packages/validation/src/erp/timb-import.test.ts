import { describe, expect, it } from "vitest";
import { MESSAGES } from "@tobacco/shared";
import {
  MAX_IMPORT_ROWS,
  PREVIEW_ERROR_LIMIT,
  PREVIEW_ROW_LIMIT,
  analyseTimbFile,
  bookingRecords,
  capPreview,
  creditorRecords,
  emptyLookup,
  growerRecords,
  importFileSchema,
  isRealIsoDate,
  parseSampleCsv,
  stopOrderPlan,
  type AnalyseInput,
  type TimbLookup,
} from "./timb-import";

const lookup = (p: Partial<TimbLookup> = {}): TimbLookup => ({ ...emptyLookup(), ...p });
const input = (type: AnalyseInput["type"], filename: string, content: string): AnalyseInput => ({ type, filename, content, sizeBytes: content.length, checksum: "sum" });
const csv = (...lines: string[]) => lines.join("\n");

const BOOKING_HEAD = "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked";
const STOP_HEAD = "stop_order_no,grower_no,creditor_code,creditor_name,amount_1,amount_2,amount_3,priority,rec_type,percent";

describe("parseSampleCsv", () => {
  it("reads a header and rows, skipping blank and # lines and trimming cells", () => {
    const p = parseSampleCsv("# note\n\n a , b \n 1 , 2 \n3\n");
    expect(p.headers).toEqual(["a", "b"]);
    expect(p.rows).toEqual([{ a: "1", b: "2" }, { a: "3", b: "" }]);
  });
  it("an empty file has no headers and no rows", () => {
    expect(parseSampleCsv("  \n# only a comment")).toEqual({ headers: [], rows: [] });
  });
});

describe("isRealIsoDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isRealIsoDate("2026-09-17")).toBe(true);
    expect(isRealIsoDate("2028-02-29")).toBe(true);
    for (const bad of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-9-17", "17/09/2026", "", "2026-09-17T00:00"]) expect(isRealIsoDate(bad)).toBe(false);
  });
});

describe("file-level checks", () => {
  it("a booking file must start with ELS, a stop-order file with EL; register files take any name (UQ-13)", () => {
    const body = csv(BOOKING_HEAD, "EL1,V100060,A,B,2026-09-17,2026-09-16,3");
    expect(analyseTimbFile(lookup({ growerNos: new Set(["V100060"]) }), input("GROWER_BOOKING", "XYZ_booking.txt", body))).toMatchObject({ canImport: false, prefix: { ok: false } });
    expect(analyseTimbFile(lookup({ growerNos: new Set(["V100060"]) }), input("GROWER_BOOKING", "ELS_booking.txt", body)).canImport).toBe(true);
    const reg = csv("grower_no,first_name,surname,district", "V100060,A,B,5");
    expect(analyseTimbFile(lookup(), input("GROWER_REGISTER", "anything.txt", reg)).canImport).toBe(true);
  });

  it("refuses an empty file, a file with no data rows and a file missing columns, with the catalogue's / a clear message", () => {
    expect(analyseTimbFile(lookup(), input("GROWER_REGISTER", "r.txt", "")).blockingMessage).toBe(MESSAGES.STOP_NO_VALID_RECORDS.text);
    expect(analyseTimbFile(lookup(), input("GROWER_REGISTER", "r.txt", "grower_no,first_name,surname,district")).blockingMessage).toBe(MESSAGES.STOP_NO_VALID_RECORDS.text);
    const missing = analyseTimbFile(lookup(), input("GROWER_REGISTER", "r.txt", csv("grower_no,surname", "V100060,B")));
    expect(missing.missingColumns).toEqual(["first_name", "district"]);
    expect(missing.blockingMessage).toBe("The file is missing required column(s): first_name, district.");
    expect(missing.canImport).toBe(false);
  });

  it("refuses a file over the row cap", () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `C${i},Name`);
    const p = analyseTimbFile(lookup(), input("CREDITOR_REGISTER", "c.txt", csv("creditor_code,creditor_name", ...rows)));
    expect(p.canImport).toBe(false);
    expect(p.blockingMessage).toContain(`at most ${MAX_IMPORT_ROWS}`);
  });

  it("carries the caller's checksum and a previous import of the same content", () => {
    const p = analyseTimbFile(lookup({ duplicateOf: { id: "x", ref: "IMP-0001" } }), input("CREDITOR_REGISTER", "c.txt", csv("creditor_code,creditor_name", "C1,Name")));
    expect(p.checksum).toBe("sum");
    expect(p.duplicateOf).toEqual({ id: "x", ref: "IMP-0001" });
  });
});

describe("grower register", () => {
  const head = "grower_no,first_name,surname,district,cellphone";
  it("creates new growers, updates known ones, normalises the number, and reports each bad row", () => {
    const p = analyseTimbFile(
      lookup({ growerNos: new Set(["V100060"]) }),
      input("GROWER_REGISTER", "g.txt", csv(head, "100060,Ann,Moyo,5,0771", "V100099,Bob,Ncube,7,", "bad,No,No,1,", "V100001,,Dube,2,", "V100002,Eve,,3,", "V100003,Fay,Sibanda,x,", "V100099,Dup,Dup,1,")),
    );
    expect(p.rows.map((r) => r.action)).toEqual(["update", "create", undefined, undefined, undefined, undefined, undefined]);
    expect(p.rowErrors.map((e) => [e.row, e.field])).toEqual([[3, "grower_no"], [4, "first_name"], [5, "surname"], [6, "district"], [7, "grower_no"]]);
    expect(p.rowErrors[0]!.message).toBe(MESSAGES.GROWER_INVALID.text);
    expect(p.rowErrors[4]!.message).toBe("Duplicate grower number in this file.");
    expect([p.validCount, p.wouldCreate, p.wouldUpdate]).toEqual([2, 1, 1]);
  });

  it("builds normalised records from the valid rows only", () => {
    const p = analyseTimbFile(lookup(), input("GROWER_REGISTER", "g.txt", csv(head, " 100060 , Ann , Moyo , 5 , 0771 ", "V100099,Bob,Ncube,7,", "bad,x,y,1,")));
    expect(growerRecords(p.rows)).toEqual([
      { growerNo: "V100060", firstName: "Ann", surname: "Moyo", district: 5, cellphone: "0771" },
      { growerNo: "V100099", firstName: "Bob", surname: "Ncube", district: 7, cellphone: undefined },
    ]);
  });
});

describe("creditor register", () => {
  it("validates code and name, flags duplicates, and tells create from update", () => {
    const p = analyseTimbFile(lookup({ creditorCodes: new Set(["C1"]) }), input("CREDITOR_REGISTER", "c.txt", csv("creditor_code,creditor_name", "C1,One", "C2,Two", "C2,Again", ",NoCode", "C-3,Dash", "C4,")));
    expect(p.rows.map((r) => r.action)).toEqual(["update", "create", undefined, undefined, undefined, undefined]);
    expect(p.rowErrors.map((e) => e.message)).toEqual([
      "Duplicate creditor code in this file.",
      "Creditor code is missing or not alphanumeric.",
      "Creditor code is missing or not alphanumeric.",
      "Creditor name is required.",
    ]);
    expect(creditorRecords(p.rows)).toEqual([
      { code: "C1", name: "One", cellphone: undefined },
      { code: "C2", name: "Two", cellphone: undefined },
    ]);
  });
});

describe("grower bookings", () => {
  const known = lookup({ growerNos: new Set(["V100060"]), bookingIds: new Set(["EL0002"]) });
  it("validates each field, requires a registered grower, and tells create from update", () => {
    const p = analyseTimbFile(
      known,
      input(
        "GROWER_BOOKING",
        "ELS_b.txt",
        csv(
          BOOKING_HEAD,
          "el0001,100060,A,B,2026-09-17,2026-09-16,40", // ok → create (ref upper-cased, number normalised)
          "EL0002,V100060,A,B,2026-09-17,2026-09-16,12", // ok → update
          "EL0003,V999999,A,B,2026-09-17,2026-09-16,1", // grower not registered
          "EL0004,V100060,A,B,2026-02-30,2026-09-16,1", // not a real date
          "EL0005,V100060,A,B,2026-09-17,16/09/2026,1", // bad book date
          "EL0006,V100060,A,B,2026-09-17,2026-09-16,0", // zero bales
          "EL0006,V100060,A,B,2026-09-17,2026-09-16,1", // duplicate ref in file
          ",V100060,A,B,2026-09-17,2026-09-16,1", // no ref
          "EL0008,zz,A,B,2026-09-17,2026-09-16,1", // invalid grower number
        ),
      ),
    );
    expect(p.rows.map((r) => r.action)).toEqual(["create", "update", undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(p.rowErrors.map((e) => [e.row, e.field])).toEqual([[3, "grower_no"], [4, "sell_date"], [5, "book_date"], [6, "bales_booked"], [7, "booking_ref"], [8, "booking_ref"], [9, "grower_no"]]);
    expect(p.rowErrors[0]!.message).toBe("Grower V999999 is not registered. Import the grower register, then import the booking file again.");
    expect(p.rowErrors[1]!.message).toBe("Sell date must be a date like 2026-09-17.");
  });

  it("builds booking records: reference upper-cased, grower number normalised, season from the sell date", () => {
    const p = analyseTimbFile(known, input("GROWER_BOOKING", "ELS_b.txt", csv(BOOKING_HEAD, "el0001,100060,A,B,2026-09-17,2026-09-16,40")));
    expect(bookingRecords(p.rows)).toEqual([{ bookedId: "EL0001", sellDate: "2026-09-17", season: 2026, growerNo: "V100060", bookDate: "2026-09-16", balesBooked: 40 }]);
  });
});

describe("stop orders", () => {
  const line = (no: number | string, g = "V100060", c = "ZB", amounts = "10.00,0.00,0.00") => `${no},${g},${c},Creditor ${c},${amounts},1,06,100`;
  const existing = (no: number, paid: boolean, g = "V100060", c = "ZB") => ({ fileDate: "2026-09-17", stopOrderNo: no, growerNo: g, creditorCode: c, paid });

  it("needs a sale date in the file name", () => {
    const p = analyseTimbFile(lookup(), input("STOP_ORDER", "EL_stoporders.txt", csv(STOP_HEAD, line(1))));
    expect(p.canImport).toBe(false);
    expect(p.blockingMessage).toContain("does not contain a valid sale date");
    expect(analyseTimbFile(lookup(), input("STOP_ORDER", "EL_stoporders_20260230.txt", csv(STOP_HEAD, line(1)))).blockingMessage).toContain("valid sale date");
    expect(analyseTimbFile(lookup(), input("STOP_ORDER", "XX_stoporders_20260917.txt", csv(STOP_HEAD, line(1)))).prefix.ok).toBe(false);
  });

  it("validates each field and tells create from update; reports what the new file would replace and auto-create", () => {
    const p = analyseTimbFile(
      lookup({ growerNos: new Set(["V100060"]), creditorCodes: new Set(["ZB"]), stopOrders: [existing(1, false), existing(2, false), existing(3, true)] }),
      input("STOP_ORDER", "EL_stoporders_20260917.txt", csv(STOP_HEAD, line(1), line(4, "V100070", "NEW"), line(5, "V100060", "ZB", "abc,0,0"), line(1), line("x"))),
    );
    expect(p.fileDate).toBe("2026-09-17");
    expect(p.rows.map((r) => r.action)).toEqual(["update", "create", undefined, undefined, undefined]);
    expect(p.rowErrors.map((e) => [e.row, e.field])).toEqual([[3, "amount_1"], [4, "stop_order_no"], [5, "stop_order_no"]]);
    expect(p.rowErrors[1]!.message).toBe("Duplicate stop order line in this file.");
    expect(p.autoCreate).toEqual({ growers: 1, creditors: 1 });
    // order 2 is unpaid and absent → replaced; order 3 is paid → kept; order 1 is in the file
    expect(p.wouldRemove).toBe(1);
  });

  it("a file with no valid line is refused as wrong or corrupted (Manual 07)", () => {
    const p = analyseTimbFile(lookup(), input("STOP_ORDER", "EL_stoporders_20260917.txt", csv(STOP_HEAD, line("x"))));
    expect(p.blockingMessage).toBe(MESSAGES.STOP_NO_VALID_RECORDS.text);
    expect(p.canImport).toBe(false);
  });

  it("builds records with amounts in whole cents (half-up) and plans the growers/creditors to auto-create", () => {
    const p = analyseTimbFile(
      lookup({ growerNos: new Set(["V100060"]), creditorCodes: new Set(["ZB"]) }),
      input("STOP_ORDER", "EL_stoporders_20260917.txt", csv(STOP_HEAD, line(1, "V100060", "ZB", "12.50,0.1,0"), line(2, "70", "NEW1"), line(3, "V100070", "NEW1"), "4,V100071,NEW2,,1,1,1,1,06,50.5")),
    );
    // line 2 has an invalid grower number ("70") → dropped, so only V100070 and V100071 are new
    const plan = stopOrderPlan(p.rows, "2026-09-17", { growerNos: new Set(["V100060"]), creditorCodes: new Set(["ZB"]) });
    expect(plan.orders.map((o) => [o.stopOrderNo, o.growerNo, o.creditorCode, o.amount1Cents, o.amount2Cents])).toEqual([[1, "V100060", "ZB", 1250, 10], [3, "V100070", "NEW1", 1000, 0], [4, "V100071", "NEW2", 100, 100]]);
    expect(plan.orders[2]).toMatchObject({ percent: 50.5, priority: 1, recType: "06", fileDate: "2026-09-17" });
    expect(plan.newGrowers.sort()).toEqual(["V100070", "V100071"]);
    expect(plan.newCreditors).toEqual([{ code: "NEW1", name: "Creditor NEW1" }, { code: "NEW2", name: "Creditor NEW2" }]);
  });
});

describe("bounds that keep values inside the database columns", () => {
  it("a huge whole number, amount or percent is a row error, never an overflow", () => {
    const g = analyseTimbFile(lookup(), input("GROWER_REGISTER", "g.txt", csv("grower_no,first_name,surname,district", "V100060,A,B,99999999999999999999")));
    expect(g.rowErrors[0]).toMatchObject({ field: "district", message: "District must be a whole number." });
    const so = (amount: string, percent: string) => analyseTimbFile(lookup(), input("STOP_ORDER", "EL_s_20260917.txt", csv(STOP_HEAD, `1,V100060,ZB,Z,${amount},0,0,1,06,${percent}`)));
    expect(so("9999999.99", "100").validCount).toBe(1);
    expect(so("10000000.00", "100").rowErrors[0]).toMatchObject({ field: "amount_1" });
    expect(so("1", "123456").rowErrors[0]).toMatchObject({ field: "percent" });
    expect(so("1", "1.12345").rowErrors[0]).toMatchObject({ field: "percent" });
  });
});

describe("request schema", () => {
  it("reduces the file name to a plain name and refuses an empty one or an over-long file", () => {
    expect(importFileSchema.parse({ type: "STOP_ORDER", filename: "C:\\temp\\..\\EL_stoporders_20260917.txt", content: "x" }).filename).toBe("EL_stoporders_20260917.txt");
    expect(importFileSchema.parse({ type: "STOP_ORDER", filename: "a/b/c.txt\u0000\n", content: "x" }).filename).toBe("c.txt");
    expect(importFileSchema.safeParse({ type: "STOP_ORDER", filename: "///", content: "x" }).success).toBe(false);
    expect(importFileSchema.safeParse({ type: "NOPE", filename: "a.txt", content: "x" }).success).toBe(false);
    expect(importFileSchema.safeParse({ type: "GROWER_REGISTER", filename: "a.txt", content: "x".repeat(4_000_001) }).success).toBe(false);
  });
});

describe("capPreview", () => {
  it("keeps the first rows and errors and reports the totals, so a big file is not a big response", () => {
    const rows = Array.from({ length: 1300 }, (_, i) => `C${i},${i % 2 ? "" : "Name"}`); // every odd row has no name → an error
    const full = analyseTimbFile(lookup(), input("CREDITOR_REGISTER", "c.txt", csv("creditor_code,creditor_name", ...rows)));
    const capped = capPreview(full);
    expect(capped.rows).toHaveLength(PREVIEW_ROW_LIMIT);
    expect(capped.rowErrors).toHaveLength(PREVIEW_ERROR_LIMIT);
    expect([capped.rowsTotal, capped.rowErrorsTotal]).toEqual([1300, 650]);
    expect(capped.validCount).toBe(650); // the counts still describe the WHOLE file
  });
});

describe("echoed values", () => {
  it("never echo more than 100 characters of a bad value into a report", () => {
    const long = "x".repeat(500);
    const p = analyseTimbFile(lookup(), input("CREDITOR_REGISTER", "c.txt", csv("creditor_code,creditor_name", `${long}!,Name`)));
    expect(p.rowErrors[0]!.value).toHaveLength(100);
  });
});
