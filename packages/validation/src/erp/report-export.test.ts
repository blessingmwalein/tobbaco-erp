import { describe, expect, it } from "vitest";
import { MAX_REPORT_DAYS, csvCell, reportCsv, reportFilename, erpReportFiltersSchema, resolveReportWindow } from "./report-export";
import type { ReportColumn } from "./reports/types";

describe("resolveReportWindow", () => {
  it("defaults to the 30 days ending today, and fills in a missing end", () => {
    expect(resolveReportWindow({}, "2026-09-30")).toEqual({ ok: true, from: "2026-09-01", to: "2026-09-30" });
    expect(resolveReportWindow({ from: "2026-09-10" }, "2026-09-30")).toEqual({ ok: true, from: "2026-09-10", to: "2026-09-30" });
    expect(resolveReportWindow({ to: "2026-09-17" }, "2026-09-30")).toEqual({ ok: true, from: "2026-08-19", to: "2026-09-17" });
    expect(resolveReportWindow({ from: "2026-09-17", to: "2026-09-17" }, "2026-09-30")).toEqual({ ok: true, from: "2026-09-17", to: "2026-09-17" });
  });
  it("refuses a backwards window and one over the limit, naming the limit", () => {
    expect(resolveReportWindow({ from: "2026-09-18", to: "2026-09-17" }, "2026-09-30")).toEqual({ ok: false, message: "The report's From date is after its To date." });
    const long = resolveReportWindow({ from: "2025-01-01", to: "2026-09-30" }, "2026-09-30");
    expect(long.ok).toBe(false);
    expect(!long.ok && long.message).toContain(`at most ${MAX_REPORT_DAYS} days`);
    // exactly the limit is allowed
    expect(resolveReportWindow({ from: "2025-08-27", to: "2026-09-30" }, "2026-09-30").ok).toBe(true);
  });
  it("crosses a leap day and a year end correctly", () => {
    expect(resolveReportWindow({ to: "2028-03-01" }, "2028-03-01")).toEqual({ ok: true, from: "2028-02-01", to: "2028-03-01" });
    expect(resolveReportWindow({ to: "2027-01-10" }, "2027-01-10")).toEqual({ ok: true, from: "2026-12-12", to: "2027-01-10" });
  });
});

describe("erpReportFiltersSchema", () => {
  it("accepts real dates and a 4-digit season, and refuses anything else", () => {
    expect(erpReportFiltersSchema.safeParse({ from: "2026-09-17", season: "2026", grower: "V100060" }).success).toBe(true);
    expect(erpReportFiltersSchema.safeParse({ from: "2026-02-30" }).success).toBe(false);
    expect(erpReportFiltersSchema.safeParse({ season: "26" }).success).toBe(false);
    expect(erpReportFiltersSchema.safeParse({ grower: "x".repeat(61) }).success).toBe(false);
  });
});

describe("csvCell — spreadsheet formulas", () => {
  const text: ReportColumn = { key: "a", header: "A", format: "text" };
  it("prefixes an apostrophe to a TEXT cell that would run as a formula, and to nothing else", () => {
    for (const v of ["=1+1", "+44", "-x", "@SUM(A1)", "\tX", "\rX"]) expect(csvCell(text, v)).toBe(`'${v}`);
    expect(csvCell(text, "Chengetai")).toBe("Chengetai");
    expect(csvCell(text, "A=B")).toBe("A=B");
    expect(csvCell({ key: "a", header: "A" }, "=x")).toBe("'=x"); // no format means text
    expect(csvCell({ key: "a", header: "A", format: "mono" }, "-5")).toBe("'-5");
  });
  it("leaves numbers, amounts and dates alone (a negative amount is not a formula)", () => {
    for (const format of ["int", "mass", "amount", "date", "datetime"] as const) expect(csvCell({ key: "a", header: "A", format }, "-12.50")).toBe("-12.50");
  });
});

describe("reportCsv", () => {
  it("writes the headers, then the exported value of every cell, quoted as RFC 4180", () => {
    const columns: ReportColumn[] = [
      { key: "name", header: "Grower", format: "text" },
      { key: "bales", header: "Bales", format: "int" },
      { key: "value", header: "Value", format: "amount" },
    ];
    const csv = reportCsv({ columns, rows: [{ name: "Moyo, A", bales: 12, value: 12_345 }, { name: "=evil()", bales: 0, value: -500 }] });
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("Grower,Bales,Value");
    expect(lines[1]!.startsWith('"Moyo, A",12,')).toBe(true);
    expect(lines[2]!.startsWith("'=evil(),0,")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
  });
  it("names the file after the report and its window", () => {
    expect(reportFilename("daily-receiving", "2026-09-17", "2026-09-17")).toBe("daily-receiving_2026-09-17_2026-09-17.csv");
  });
});
