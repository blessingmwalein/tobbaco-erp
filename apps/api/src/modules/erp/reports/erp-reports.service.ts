import { Inject, Injectable } from "@nestjs/common";
import {
  erpReports,
  reportCatalogueEntry,
  reportCsv,
  reportFilename,
  resolveReportWindow,
  type ErpReportCatalogueEntry,
  type ErpReportFiltersInput,
  type ErpReportResponse,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { AppError } from "../../../common/app-error";
import { failText, notFoundText } from "../common/erp-error";
import { assertSellingPoint } from "../common/selling-point";
import { ErpSettingsService } from "../settings/erp-settings.service";
import { LOADABLE_REPORTS, ReportData } from "./report-data";

/**
 * Operational and financial reports (brief Part 11, Phase 11). The 16 report builders are the pure functions in
 * `@tobacco/validation` (`erpReports`) — the same code the browser's mock layer runs — so what the API serves is what the floor already
 * knows. This service only decides WHO may run which report, bounds the date window, loads exactly the rows that window needs
 * (`ReportData`) and audits every export.
 *
 *  - `reports.view` runs a report; the CSV needs `reports.export`; a report may ask for one more permission (`def.permission`).
 *  - A staff user restricted to some selling points only ever sees those selling points' rows (and may not ask for another one).
 *  - The window is at most 400 days and defaults to the last 30; a window that would hold more than 100,000 rows is refused, not cut.
 */
@Injectable()
export class ErpReportsService {
  private readonly data: ReportData;

  constructor(
    @Inject(PrismaService) prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {
    this.data = new ReportData(prisma);
  }

  /** Every report, with whether this user may run it. */
  catalogue(actor: StaffPrincipal): ErpReportCatalogueEntry[] {
    return erpReports.REPORTS.map((def) => reportCatalogueEntry(def, (p) => actor.permissions.has(p)));
  }

  async run(actor: StaffPrincipal, slug: string, input: ErpReportFiltersInput): Promise<ErpReportResponse> {
    const def = this.definition(actor, slug);
    const ctx = await this.settings.context(actor);
    const window = resolveReportWindow(input, ctx.businessDate);
    if (!window.ok) throw failText(window.message, "from");
    if (input.sellingPoint) assertSellingPoint(actor, input.sellingPoint);

    const filters = { ...input, from: window.from, to: window.to };
    const db = await this.data.load(slug, { from: window.from, to: window.to, sellingPointIds: actor.sellingPointIds, today: ctx.businessDate });
    const result = def.run(db, filters);
    return { ...result, slug: def.slug, title: def.title, window: { from: window.from, to: window.to }, filters, generatedAt: new Date().toISOString() };
  }

  /** The report as a CSV file (every matching row, money as plain decimals, text that looks like a formula neutralised). Audited. */
  async csv(actor: StaffPrincipal, slug: string, input: ErpReportFiltersInput, meta: RequestMeta): Promise<{ filename: string; csv: string; rowCount: number }> {
    const report = await this.run(actor, slug, input);
    const csv = reportCsv(report);
    await this.audit.record(
      undefined,
      actor,
      { action: "report.export", entityType: "Report", entityId: slug, entityRef: report.title, next: { from: report.window.from, to: report.window.to, filters: report.filters, rows: report.rows.length, format: "csv" } },
      meta,
    );
    return { filename: reportFilename(slug, report.window.from, report.window.to), csv, rowCount: report.rows.length };
  }

  private definition(actor: StaffPrincipal, slug: string) {
    const def = erpReports.getReport(slug);
    if (!def) throw notFoundText("That report does not exist.");
    if (def.externalHref || !(LOADABLE_REPORTS as readonly string[]).includes(slug)) throw failText("This report is not run here — open it from its own page.");
    if (def.permission && !actor.permissions.has(def.permission)) {
      throw AppError.forbidden(`You need the "${def.permission}" permission to run this report.`, "PERMISSION_DENIED", { permission: def.permission });
    }
    return def;
  }
}
