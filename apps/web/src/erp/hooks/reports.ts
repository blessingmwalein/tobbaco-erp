"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ErpReportResponse } from "@tobacco/validation";
import { saveBlob } from "@/lib/api/client";
import { staffApi } from "@/lib/api/staff-session";
import type { ReportFilters } from "@/lib/reports";
import { isErpApi } from "../config";

/**
 * Reports on the server (`floor` block). The pages keep running the reports in the browser over the bridged store while `floor` is
 * off; once it is on they ask the API instead, which reads the database for the chosen window (no 5 000-row snapshot cap), applies
 * the caller's per-report permission and selling points, and writes an audit entry for every CSV it hands out.
 *
 * Both sides build rows with the SAME pure functions (packages/validation/src/erp/reports), so the screen does not change.
 */
export const reportsOnApi = (): boolean => isErpApi("floor");

const FILTER_KEYS = ["from", "to", "season", "sellingPoint", "grower", "buyer", "creditor", "batch", "status", "user"] as const;

/** The query string the report routes accept (empty filters are left out). */
export function reportQueryString(filters: ReportFilters): string {
  const qs = new URLSearchParams();
  for (const k of FILTER_KEYS) {
    const v = filters[k];
    if (v !== undefined && v !== "") qs.set(k, String(v));
  }
  return qs.toString();
}

const reportPath = (slug: string, filters: ReportFilters, suffix = ""): string => {
  const qs = reportQueryString(filters);
  return `/erp/reports/${encodeURIComponent(slug)}${suffix}${qs ? `?${qs}` : ""}`;
};

/** One report run on the server. Disabled unless `enabled` (pass false while the screen is on the mock layer). */
export function useApiReport(slug: string, filters: ReportFilters, enabled: boolean) {
  return useQuery({
    queryKey: ["erp", "report", slug, reportQueryString(filters)],
    queryFn: () => staffApi.get<ErpReportResponse>(reportPath(slug, filters)),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/** Downloads the server's CSV for the same window (audited as `report.export`; needs `reports.export`). */
export async function downloadApiReportCsv(slug: string, filters: ReportFilters, fallbackName: string): Promise<void> {
  const file = await staffApi.download(reportPath(slug, filters, "/csv"));
  saveBlob(file.blob, file.filename === "download" ? fallbackName : file.filename);
}
