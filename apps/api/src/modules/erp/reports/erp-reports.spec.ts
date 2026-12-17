import "reflect-metadata";
import { erpReports, resolveReportWindow } from "@tobacco/validation";
import type { Permission } from "@tobacco/shared";
import type { StaffPrincipal } from "../../../common/principal";
import { ErpReportsService } from "./erp-reports.service";
import { LOADABLE_REPORTS, ReportData } from "./report-data";

/** Unit checks with stubbed collaborators: who may run what, the window rules, the audit on export. The database path is the integration spec's job. */

const staff = (permissions: Permission[], sellingPointIds: string[] = []): StaffPrincipal => ({ type: "STAFF", id: "u1", name: "Reporter", email: "r@x.test", roleIds: ["r"], permissions: new Set(permissions), sellingPointIds });
const empty = { findMany: jest.fn(async () => []) };
const prisma = { floorDispatchNote: empty, floorWarehouse: empty, staffUser: empty, shipmentExport: empty } as never;

function service() {
  const audit = { record: jest.fn(async (..._args: unknown[]) => undefined) };
  const settings = { context: jest.fn(async () => ({ businessDate: "2026-12-16", seasonYear: 2026, sellingPointId: "EL" })) };
  return { svc: new ErpReportsService(prisma, audit as never, settings as never), audit };
}

describe("the report loader covers the catalogue", () => {
  it("has a data loader for every report that is not an external link — and for nothing else", () => {
    const wanted = erpReports.REPORTS.filter((r) => !r.externalHref).map((r) => r.slug).sort();
    expect([...LOADABLE_REPORTS].sort()).toEqual(wanted);
  });

  it("refuses a slug it has no loader for rather than returning an empty report", async () => {
    await expect(new ReportData(prisma).load("nope", { from: "2026-12-01", to: "2026-12-16", sellingPointIds: [], today: "2026-12-16" })).rejects.toThrow(/no data loader/);
  });
});

describe("ErpReportsService", () => {
  it("lists every report and marks the ones this user may not run", () => {
    const { svc } = service();
    const all = svc.catalogue(staff(["reports.view"]));
    expect(all).toHaveLength(16);
    const gated = all.filter((r) => r.permission);
    for (const r of gated) expect(r.allowed).toBe(false);
    for (const r of all.filter((x) => !x.permission)) expect(r.allowed).toBe(true);
    const withAll = svc.catalogue(staff(["reports.view", ...gated.map((g) => g.permission!)]));
    expect(withAll.every((r) => r.allowed)).toBe(true);
  });

  it("an unknown report is 404 and an external one is refused", async () => {
    const { svc } = service();
    await expect(svc.run(staff(["reports.view"]), "nope", {})).rejects.toMatchObject({ status: 404 });
    await expect(svc.run(staff(["reports.view"]), "grower-sales-sheet", {})).rejects.toThrow(/not run here/);
  });

  it("a report that needs its own permission is 403 without it", async () => {
    const { svc } = service();
    const def = erpReports.REPORTS.find((r) => r.permission);
    if (!def) return; // no report asks for an extra permission today
    await expect(svc.run(staff(["reports.view"]), def.slug, {})).rejects.toMatchObject({ status: 403, code: "PERMISSION_DENIED" });
  });

  it("refuses a backwards or over-long window with the reason", async () => {
    const { svc } = service();
    await expect(svc.run(staff(["reports.view"]), "dispatch", { from: "2026-12-10", to: "2026-12-01" })).rejects.toThrow(/From date is after/);
    await expect(svc.run(staff(["reports.view"]), "dispatch", { from: "2025-01-01", to: "2026-12-16" })).rejects.toThrow(/at most 400 days/);
  });

  it("a user limited to one selling point cannot ask for another", async () => {
    const { svc } = service();
    await expect(svc.run(staff(["reports.view"], ["EL"]), "dispatch", { sellingPoint: "BU" })).rejects.toMatchObject({ status: 403, code: "SELLING_POINT_FORBIDDEN" });
  });

  it("runs a report over the window and says which window it used (default: the last 30 days)", async () => {
    const { svc } = service();
    const res = await svc.run(staff(["reports.view"]), "dispatch", {});
    const expected = resolveReportWindow({}, "2026-12-16");
    expect(expected.ok && res.window).toEqual(expected.ok ? { from: expected.from, to: expected.to } : null);
    expect(res.window).toEqual({ from: "2026-11-17", to: "2026-12-16" });
    expect(res.slug).toBe("dispatch");
    expect(res.rows).toEqual([]);
    expect(res.columns.length).toBeGreaterThan(0);
    expect(res.filters).toMatchObject({ from: "2026-11-17", to: "2026-12-16" });
  });

  it("an export returns the CSV and writes an audit entry with the window and the row count", async () => {
    const { svc, audit } = service();
    const out = await svc.csv(staff(["reports.view", "reports.export"]), "dispatch", { from: "2026-12-01", to: "2026-12-15" }, {});
    expect(out.filename).toBe("dispatch_2026-12-01_2026-12-15.csv");
    expect(out.rowCount).toBe(0);
    expect(out.csv.split(/\r?\n/)[0]).toContain("Dispatch");
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record.mock.calls[0]![2]).toMatchObject({ action: "report.export", entityType: "Report", entityId: "dispatch", next: { from: "2026-12-01", to: "2026-12-15", rows: 0, format: "csv" } });
  });
});
