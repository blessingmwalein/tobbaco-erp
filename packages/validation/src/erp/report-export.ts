import { z } from "zod";
import { toCsvText } from "./payments";
import { erpIsoDateSchema } from "./registers";
import { exportValue } from "./reports/helpers";
import type { Permission } from "@tobacco/shared";
import type { FilterKey, ReportArea, ReportColumn, ReportDef, ReportFilters, ReportResult } from "./reports/types";

/**
 * Serving reports from the server: the date window that bounds what is loaded, and the CSV export. Pure.
 * The report builders themselves (`./reports`) are the same code the browser's mock layer runs.
 */

/** The longest window one report may cover — a season fits; the whole history does not. */
export const MAX_REPORT_DAYS = 400;
export const DEFAULT_REPORT_DAYS = 30;

const day = z.string().trim().max(60).optional();
export const erpReportFiltersSchema = z.object({
  from: erpIsoDateSchema.optional(),
  to: erpIsoDateSchema.optional(),
  season: z.string().regex(/^\d{4}$/, "Season is a year like 2026").optional(),
  sellingPoint: day,
  grower: day,
  buyer: day,
  creditor: day,
  batch: day,
  status: day,
  user: day,
});
export type ErpReportFiltersInput = z.infer<typeof erpReportFiltersSchema>;

const MS_DAY = 86_400_000;
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00.000Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type ReportWindow = { ok: true; from: string; to: string } | { ok: false; message: string };

/** `to` defaults to today, `from` to 30 days before it; refuses a backwards window and one longer than `MAX_REPORT_DAYS`. */
export function resolveReportWindow(filters: { from?: string; to?: string }, today: string): ReportWindow {
  const to = filters.to ?? today;
  const from = filters.from ?? toIso(toMs(to) - (DEFAULT_REPORT_DAYS - 1) * MS_DAY);
  if (from > to) return { ok: false, message: "The report's From date is after its To date." };
  const days = Math.round((toMs(to) - toMs(from)) / MS_DAY) + 1;
  if (days > MAX_REPORT_DAYS) return { ok: false, message: `A report covers at most ${MAX_REPORT_DAYS} days (you asked for ${days}). Choose a shorter range.` };
  return { ok: true, from, to };
}

/**
 * A text cell that STARTS with = + - @ (or a tab / carriage return) would run as a formula when the file is opened in a spreadsheet.
 * Report text comes from imported files and typed names, so such a cell gets a leading apostrophe. Numbers, amounts and dates are
 * left exactly as they are (a negative amount is not a formula).
 */
const NUMERIC_FORMATS = new Set(["int", "mass", "amount", "date", "datetime"]);
export function csvCell(col: ReportColumn, value: string): string {
  if (NUMERIC_FORMATS.has(col.format ?? "text")) return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function reportCsv(result: Pick<ReportResult, "columns" | "rows">): string {
  return toCsvText(
    result.columns.map((c) => c.header),
    result.rows.map((r) => result.columns.map((c) => csvCell(c, exportValue(c, r)))),
  );
}

export const reportFilename = (slug: string, from: string, to: string): string => `${slug}_${from}_${to}.csv`;

/** One line of the report catalogue as the server serves it (the builder function stays on the server). */
export interface ErpReportCatalogueEntry {
  slug: string;
  title: string;
  description: string;
  area: ReportArea;
  filters: FilterKey[];
  statusLabel?: string;
  statusOptions?: Array<{ value: string; label: string }>;
  batchKind?: "pay" | "price";
  /** The extra permission the report needs on top of `reports.view`. */
  permission?: Permission;
  externalHref?: string;
  /** Whether the signed-in user may run it. */
  allowed: boolean;
}

/** A report run for one window: the rows and key figures, plus what produced them. */
export interface ErpReportResponse extends ReportResult {
  slug: string;
  title: string;
  window: { from: string; to: string };
  filters: ReportFilters;
  generatedAt: string;
}

export function reportCatalogueEntry(def: ReportDef, has: (permission: Permission) => boolean): ErpReportCatalogueEntry {
  return {
    slug: def.slug,
    title: def.title,
    description: def.description,
    area: def.area,
    filters: def.filters,
    ...(def.statusLabel ? { statusLabel: def.statusLabel } : {}),
    ...(def.statusOptions ? { statusOptions: def.statusOptions } : {}),
    ...(def.batchKind ? { batchKind: def.batchKind } : {}),
    ...(def.permission ? { permission: def.permission } : {}),
    ...(def.externalHref ? { externalHref: def.externalHref } : {}),
    allowed: !def.permission || has(def.permission),
  };
}
