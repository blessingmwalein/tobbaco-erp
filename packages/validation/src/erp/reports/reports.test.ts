import { describe, expect, it } from "vitest";
import { createSeedDb } from "@tobacco/shared/fixtures";
import { REPORTS, REPORT_AREAS, businessDay, displayValue, exportValue, getReport, inRange, type ReportFilters } from "./index";

/**
 * The report library is the SAME code the browser's mock layer runs (apps/web/src/lib/reports — the web copy is deleted when the web is
 * wired to the API). These checks run every report over the seed data, so a report that cannot run on the server's data set is caught here.
 * The scenario-level checks (e.g. the documented $173.11 deduction reconciliation) stay with the web's own tests.
 */
describe("the report catalogue", () => {
  it("lists the 16 reports from the brief with unique slugs, each in a known area", () => {
    expect(REPORTS).toHaveLength(16);
    expect(new Set(REPORTS.map((r) => r.slug)).size).toBe(16);
    for (const r of REPORTS) expect(REPORT_AREAS).toContain(r.area);
    expect(getReport("daily-receiving")).toBeDefined();
    expect(getReport("nope")).toBeUndefined();
  });
});

describe("every report runs over a data set", () => {
  const db = createSeedDb();
  const windows: Array<[string, ReportFilters]> = [
    ["no filters", {}],
    ["the documented sale day", { from: "2026-09-17", to: "2026-09-17" }],
    ["a window with nothing in it", { from: "2001-01-01", to: "2001-01-02" }],
  ];

  for (const def of REPORTS.filter((r) => !r.externalHref)) {
    for (const [label, filters] of windows) {
      it(`${def.slug} — ${label}`, () => {
        const result = def.run(db, filters);
        expect(result.columns.length).toBeGreaterThan(0);
        for (const row of result.rows) {
          for (const v of Object.values(row)) expect(v === null || typeof v === "string" || typeof v === "number").toBe(true);
          // display and export must never throw, whatever the data
          for (const col of result.columns) {
            expect(typeof displayValue(col, row)).toBe("string");
            expect(typeof exportValue(col, row)).toBe("string");
          }
        }
        for (const t of result.tiles) expect(typeof t.value).toBe("string");
      });
    }
  }

  it("an external report (the grower sales sheet) points elsewhere and has no rows of its own", () => {
    const sheet = REPORTS.find((r) => r.externalHref)!;
    expect(sheet.externalHref).toBeTruthy();
    expect(sheet.run(db, {}).rows).toEqual([]);
  });

  it("a window with nothing in it gives no rows for the date-driven reports", () => {
    for (const slug of ["daily-receiving", "sales", "dispatch", "deductions"]) {
      const def = getReport(slug);
      if (def) expect(def.run(db, { from: "2001-01-01", to: "2001-01-02" }).rows).toEqual([]);
    }
  });
});

describe("inRange", () => {
  it("is inclusive at both ends and counts a timestamp on the Harare calendar day", () => {
    const f = { from: "2026-09-17", to: "2026-09-18" };
    expect(inRange("2026-09-17", f)).toBe(true);
    expect(inRange("2026-09-18", f)).toBe(true);
    expect(inRange("2026-09-16", f)).toBe(false);
    expect(inRange("2026-09-19", f)).toBe(false);
    expect(inRange("2026-09-17T12:00:00.000Z", f)).toBe(true);
    expect(inRange(undefined, f)).toBe(false);
    expect(inRange(undefined, {})).toBe(true);
  });

  it("22:00 UTC is already the next day in Harare (UTC+2): a late scan belongs to the day the floor calls it", () => {
    expect(businessDay("2026-09-17T21:59:59.000Z")).toBe("2026-09-17");
    expect(businessDay("2026-09-17T22:00:00.000Z")).toBe("2026-09-18");
    expect(businessDay("2026-09-18T00:30:00+02:00")).toBe("2026-09-18");
    expect(businessDay("2026-09-17")).toBe("2026-09-17");
    expect(inRange("2026-09-17T22:30:00.000Z", { from: "2026-09-18", to: "2026-09-18" })).toBe(true);
    expect(inRange("2026-09-17T22:30:00.000Z", { from: "2026-09-17", to: "2026-09-17" })).toBe(false);
    expect(inRange("2026-09-18T22:00:00.000Z", { from: "2026-09-18", to: "2026-09-18" })).toBe(false);
  });
});
