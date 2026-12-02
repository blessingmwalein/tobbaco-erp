import { z } from "zod";
import { Decimal, MESSAGES, isValidGrowerNo, normaliseGrowerNo, type ImportRowError, type ImportType, type Permission } from "@tobacco/shared";
import { dateFromStopOrderFilename, validateImportFilename } from "../rules";

/**
 * TIMB data imports (Manual 02, plus the stop-order import of Manual 07) — the PURE core: parsing, validation, preview analysis and
 * the normalised records an import writes. No I/O: the caller supplies what already exists (`TimbLookup`) and applies the result.
 * Port of apps/web/src/mock/domain/timb.ts with the same rules and messages (ADR-0009).
 *
 * DEV ADAPTER: parses plain-text sample files. Real TIMB files are encrypted with a key chosen by the file-name prefix; real
 * decryption is NOT implemented (UQ-13).
 */

export const IMPORT_PERMISSION: Record<ImportType, Permission> = {
  GROWER_REGISTER: "timb.import-growers",
  CREDITOR_REGISTER: "timb.import-creditors",
  GROWER_BOOKING: "timb.import-bookings",
  STOP_ORDER: "timb.import-stop-orders",
};

export const IMPORT_COLUMNS: Record<ImportType, { required: string[]; optional: string[] }> = {
  GROWER_BOOKING: { required: ["booking_ref", "grower_no", "first_name", "surname", "sell_date", "book_date", "bales_booked"], optional: [] },
  STOP_ORDER: { required: ["stop_order_no", "grower_no", "creditor_code", "creditor_name", "amount_1", "amount_2", "amount_3", "priority", "rec_type", "percent"], optional: [] },
  GROWER_REGISTER: { required: ["grower_no", "first_name", "surname", "district"], optional: ["cellphone"] },
  CREDITOR_REGISTER: { required: ["creditor_code", "creditor_name"], optional: ["cellphone"] },
};

/** Files are limited by the 4 MB request cap; this keeps one import within a transaction's time budget. */
export const MAX_IMPORT_ROWS = 60_000;

export type RawRecord = Record<string, string>;

export interface PreviewRow {
  /** 1-based data row (the header is not counted). */
  row: number;
  record: RawRecord;
  errors: ImportRowError[];
  action?: "create" | "update";
}

export interface TimbPreview {
  type: ImportType;
  filename: string;
  sizeBytes: number;
  lineCount: number;
  prefix: { ok: boolean; prefix?: string; message?: string };
  headers: string[];
  missingColumns: string[];
  headerOk: boolean;
  rows: PreviewRow[];
  rowErrors: ImportRowError[];
  validCount: number;
  wouldCreate: number;
  wouldUpdate: number;
  /** Stop orders: earlier same-date lines that the new file would replace (unpaid only). */
  wouldRemove: number;
  /** Stop orders: growers/creditors not in the system, created automatically (Manual 07). */
  autoCreate: { growers: number; creditors: number };
  fileDate?: string;
  checksum: string;
  /** A previous successful import of exactly this content. */
  duplicateOf?: { id: string; ref: string };
  /** Set when the file cannot be imported at all. */
  blockingMessage?: string;
  canImport: boolean;
}

/** What already exists — the caller loads only what the import type needs (the others stay empty). */
export interface TimbLookup {
  growerNos: ReadonlySet<string>;
  creditorCodes: ReadonlySet<string>;
  bookingIds: ReadonlySet<string>;
  /** Stop orders already stored FOR THE FILE'S DATE. */
  stopOrders: ReadonlyArray<{ fileDate: string; stopOrderNo: number; growerNo: string; creditorCode: string; paid: boolean }>;
  duplicateOf?: { id: string; ref: string };
}

export const emptyLookup = (): TimbLookup => ({ growerNos: new Set(), creditorCodes: new Set(), bookingIds: new Set(), stopOrders: [] });

export interface AnalyseInput {
  type: ImportType;
  filename: string;
  content: string;
  sizeBytes: number;
  /** Computed by the caller (SHA-256 on the server) — identical content gives an identical checksum. */
  checksum: string;
}

// ── parsing and field checks ────────────────────────────────────
/** Parse the dev sample files (header line + comma-separated rows; `#` lines ignored). NOT the real TIMB format. */
export function parseSampleCsv(text: string): { headers: string[]; rows: RawRecord[] } {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = lines[0]!.split(",").map((h) => h.trim());
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(",").map((c) => c.trim());
    return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ""]));
  });
  return { headers, rows };
}

/** A real calendar date written yyyy-mm-dd ("2026-02-30" is refused). */
export function isRealIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// Whole numbers and money are bounded so they always fit the database columns (a 20-digit "district" must be a row error, not a crash).
const isWholeNumber = (s: string) => /^\d{1,9}$/.test(s.trim());
const isMoney = (s: string) => /^\d{1,7}(\.\d{1,2})?$/.test(s.trim());
const toCents = (s: string) => new Decimal(s.trim()).mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
const val = (v: string | undefined) => (v === undefined ? undefined : v.slice(0, 100)); // an echoed value never bloats a report

const err = (row: number, field: string | undefined, value: string | undefined, message: string): ImportRowError => ({ row, field, value: val(value), message });

export const stopOrderKey = (fileDate: string, no: number, growerNo: string, creditorCode: string) => `${fileDate}|${no}|${growerNo}|${creditorCode}`;

// ── preview analysis (pure) ─────────────────────────────────────
/** Validate and analyse a file WITHOUT writing anything. The import runs the same analysis. */
export function analyseTimbFile(lookup: TimbLookup, input: AnalyseInput): TimbPreview {
  const cols = IMPORT_COLUMNS[input.type];
  const parsed = parseSampleCsv(input.content);
  const lineCount = input.content.split(/\r?\n/).filter((l) => l.trim().length > 0 && !l.trim().startsWith("#")).length;
  const prefixCheck = validateImportFilename(input.type, input.filename);
  const missingColumns = cols.required.filter((c) => !parsed.headers.includes(c));
  const headerOk = parsed.headers.length > 0 && missingColumns.length === 0;

  const base: TimbPreview = {
    type: input.type,
    filename: input.filename,
    sizeBytes: input.sizeBytes,
    lineCount,
    prefix: { ok: prefixCheck.ok, prefix: prefixCheck.prefix, message: prefixCheck.message },
    headers: parsed.headers,
    missingColumns,
    headerOk,
    rows: [],
    rowErrors: [],
    validCount: 0,
    wouldCreate: 0,
    wouldUpdate: 0,
    wouldRemove: 0,
    autoCreate: { growers: 0, creditors: 0 },
    checksum: input.checksum,
    canImport: false,
  };
  if (lookup.duplicateOf) base.duplicateOf = lookup.duplicateOf;

  if (!prefixCheck.ok) {
    base.blockingMessage = prefixCheck.message;
    return base;
  }
  if (!headerOk) {
    base.blockingMessage = parsed.headers.length === 0 ? MESSAGES.STOP_NO_VALID_RECORDS.text : `The file is missing required column(s): ${missingColumns.join(", ")}.`;
    return base;
  }
  if (parsed.rows.length === 0) {
    base.blockingMessage = MESSAGES.STOP_NO_VALID_RECORDS.text;
    return base;
  }
  if (parsed.rows.length > MAX_IMPORT_ROWS) {
    base.blockingMessage = `The file has ${parsed.rows.length} records; one import takes at most ${MAX_IMPORT_ROWS}. Split the file and import the parts.`;
    return base;
  }

  const rows: PreviewRow[] = parsed.rows.map((record, i) => ({ row: i + 1, record, errors: [] }));
  switch (input.type) {
    case "GROWER_BOOKING":
      analyseBookings(lookup, rows);
      break;
    case "GROWER_REGISTER":
      analyseGrowers(lookup, rows);
      break;
    case "CREDITOR_REGISTER":
      analyseCreditors(lookup, rows);
      break;
    case "STOP_ORDER":
      analyseStopOrders(lookup, rows, base, input.filename);
      break;
  }
  base.rows = rows;
  base.rowErrors = rows.flatMap((r) => r.errors);
  base.validCount = rows.filter((r) => r.errors.length === 0).length;
  base.wouldCreate = rows.filter((r) => r.errors.length === 0 && r.action === "create").length;
  base.wouldUpdate = rows.filter((r) => r.errors.length === 0 && r.action === "update").length;
  // Stop orders: a file with no valid line is "wrong or corrupted" (Manual 07).
  if (input.type === "STOP_ORDER" && base.validCount === 0 && !base.blockingMessage) base.blockingMessage = MESSAGES.STOP_NO_VALID_RECORDS.text;
  base.canImport = !base.blockingMessage;
  return base;
}

function analyseBookings(lookup: TimbLookup, rows: PreviewRow[]) {
  const seen = new Set<string>();
  for (const r of rows) {
    const rec = r.record;
    const ref = (rec.booking_ref ?? "").trim().toUpperCase();
    const growerNo = normaliseGrowerNo(rec.grower_no ?? "");
    if (!ref || !/^[A-Z0-9]+$/.test(ref)) r.errors.push(err(r.row, "booking_ref", rec.booking_ref, "Booking reference is missing or not alphanumeric."));
    else if (seen.has(ref)) r.errors.push(err(r.row, "booking_ref", ref, "Duplicate booking reference in this file."));
    seen.add(ref);
    if (!isValidGrowerNo(growerNo)) r.errors.push(err(r.row, "grower_no", rec.grower_no, MESSAGES.GROWER_INVALID.text));
    else if (!lookup.growerNos.has(growerNo)) r.errors.push(err(r.row, "grower_no", growerNo, `Grower ${growerNo} is not registered. Import the grower register, then import the booking file again.`));
    if (!isWholeNumber(rec.bales_booked ?? "") || Number(rec.bales_booked) < 1) r.errors.push(err(r.row, "bales_booked", rec.bales_booked, "Bales booked must be a whole number of 1 or more."));
    if (!isRealIsoDate((rec.sell_date ?? "").trim())) r.errors.push(err(r.row, "sell_date", rec.sell_date, "Sell date must be a date like 2026-09-17."));
    if (!isRealIsoDate((rec.book_date ?? "").trim())) r.errors.push(err(r.row, "book_date", rec.book_date, "Book date must be a date like 2026-09-16."));
    if (r.errors.length === 0) r.action = lookup.bookingIds.has(ref) ? "update" : "create";
  }
}

function analyseGrowers(lookup: TimbLookup, rows: PreviewRow[]) {
  const seen = new Set<string>();
  for (const r of rows) {
    const rec = r.record;
    const growerNo = normaliseGrowerNo(rec.grower_no ?? "");
    if (!isValidGrowerNo(growerNo)) r.errors.push(err(r.row, "grower_no", rec.grower_no, MESSAGES.GROWER_INVALID.text));
    else if (seen.has(growerNo)) r.errors.push(err(r.row, "grower_no", growerNo, "Duplicate grower number in this file."));
    seen.add(growerNo);
    if (!(rec.first_name ?? "").trim()) r.errors.push(err(r.row, "first_name", rec.first_name, "First name is required."));
    if (!(rec.surname ?? "").trim()) r.errors.push(err(r.row, "surname", rec.surname, "Surname is required."));
    if (!isWholeNumber(rec.district ?? "")) r.errors.push(err(r.row, "district", rec.district, "District must be a whole number."));
    if (r.errors.length === 0) r.action = lookup.growerNos.has(growerNo) ? "update" : "create";
  }
}

function analyseCreditors(lookup: TimbLookup, rows: PreviewRow[]) {
  const seen = new Set<string>();
  for (const r of rows) {
    const rec = r.record;
    const code = (rec.creditor_code ?? "").trim();
    if (!code || !/^[A-Za-z0-9]+$/.test(code)) r.errors.push(err(r.row, "creditor_code", rec.creditor_code, "Creditor code is missing or not alphanumeric."));
    else if (seen.has(code)) r.errors.push(err(r.row, "creditor_code", code, "Duplicate creditor code in this file."));
    seen.add(code);
    if (!(rec.creditor_name ?? "").trim()) r.errors.push(err(r.row, "creditor_name", rec.creditor_name, "Creditor name is required."));
    if (r.errors.length === 0) r.action = lookup.creditorCodes.has(code) ? "update" : "create";
  }
}

function analyseStopOrders(lookup: TimbLookup, rows: PreviewRow[], out: TimbPreview, filename: string) {
  const fileDate = dateFromStopOrderFilename(filename);
  if (!fileDate || !isRealIsoDate(fileDate)) {
    out.blockingMessage = "The file name does not contain a valid sale date (…YYYYMMDD…), so the stop orders cannot be linked to a day's sales.";
    return;
  }
  out.fileDate = fileDate;
  const existing = new Set(lookup.stopOrders.map((s) => stopOrderKey(s.fileDate, s.stopOrderNo, s.growerNo, s.creditorCode)));
  const seen = new Set<string>();
  const newGrowers = new Set<string>();
  const newCreditors = new Set<string>();
  for (const r of rows) {
    const rec = r.record;
    const growerNo = normaliseGrowerNo(rec.grower_no ?? "");
    const code = (rec.creditor_code ?? "").trim();
    const no = Number((rec.stop_order_no ?? "").trim());
    if (!isWholeNumber(rec.stop_order_no ?? "") || no < 1) r.errors.push(err(r.row, "stop_order_no", rec.stop_order_no, "Stop order number must be a whole number of 1 or more."));
    if (!isValidGrowerNo(growerNo)) r.errors.push(err(r.row, "grower_no", rec.grower_no, MESSAGES.GROWER_INVALID.text));
    if (!code || !/^[A-Za-z0-9]+$/.test(code)) r.errors.push(err(r.row, "creditor_code", rec.creditor_code, "Creditor code is missing or not alphanumeric."));
    for (const f of ["amount_1", "amount_2", "amount_3"] as const) if (!isMoney(rec[f] ?? "")) r.errors.push(err(r.row, f, rec[f], "Amount must be a decimal like 50.00 (at most 9999999.99)."));
    if (!isWholeNumber(rec.priority ?? "")) r.errors.push(err(r.row, "priority", rec.priority, "Priority must be a whole number."));
    if (!(rec.rec_type ?? "").trim()) r.errors.push(err(r.row, "rec_type", rec.rec_type, "Record type is required."));
    if (!/^\d{1,5}(\.\d{1,4})?$/.test((rec.percent ?? "").trim())) r.errors.push(err(r.row, "percent", rec.percent, "Percent must be a number."));
    if (r.errors.length === 0) {
      const key = stopOrderKey(fileDate, no, growerNo, code);
      if (seen.has(key)) r.errors.push(err(r.row, "stop_order_no", rec.stop_order_no, "Duplicate stop order line in this file."));
      else {
        seen.add(key);
        r.action = existing.has(key) ? "update" : "create";
        if (!lookup.growerNos.has(growerNo)) newGrowers.add(growerNo);
        if (!lookup.creditorCodes.has(code)) newCreditors.add(code);
      }
    }
  }
  out.autoCreate = { growers: newGrowers.size, creditors: newCreditors.size };
  // "Importing a file … replaces that earlier import" (Manual 07; scope unverified, UQ-07): unpaid same-date lines absent from the new file are replaced.
  out.wouldRemove = lookup.stopOrders.filter((s) => s.fileDate === fileDate && !s.paid && !seen.has(stopOrderKey(s.fileDate, s.stopOrderNo, s.growerNo, s.creditorCode))).length;
}

// ── the normalised records an import writes (pure) ──────────────
const validRows = (rows: PreviewRow[]) => rows.filter((r) => r.errors.length === 0);
const optional = (v: string | undefined) => (v ?? "").trim() || undefined;

export interface GrowerRecord {
  growerNo: string;
  firstName: string;
  surname: string;
  district: number;
  cellphone?: string;
}
export const growerRecords = (rows: PreviewRow[]): GrowerRecord[] =>
  validRows(rows).map((r) => ({
    growerNo: normaliseGrowerNo(r.record.grower_no!),
    firstName: r.record.first_name!.trim(),
    surname: r.record.surname!.trim(),
    district: Number(r.record.district),
    cellphone: optional(r.record.cellphone),
  }));

export interface CreditorRecord {
  code: string;
  name: string;
  cellphone?: string;
}
export const creditorRecords = (rows: PreviewRow[]): CreditorRecord[] =>
  validRows(rows).map((r) => ({ code: r.record.creditor_code!.trim(), name: r.record.creditor_name!.trim(), cellphone: optional(r.record.cellphone) }));

export interface BookingRecord {
  bookedId: string;
  sellDate: string;
  season: number;
  growerNo: string;
  bookDate: string;
  balesBooked: number;
}
export const bookingRecords = (rows: PreviewRow[]): BookingRecord[] =>
  validRows(rows).map((r) => {
    const sellDate = r.record.sell_date!.trim();
    return {
      bookedId: r.record.booking_ref!.trim().toUpperCase(),
      sellDate,
      season: Number(sellDate.slice(0, 4)),
      growerNo: normaliseGrowerNo(r.record.grower_no!),
      bookDate: r.record.book_date!.trim(),
      balesBooked: Number(r.record.bales_booked),
    };
  });

export interface StopOrderRecord {
  fileDate: string;
  growerNo: string;
  creditorCode: string;
  stopOrderNo: number;
  amount1Cents: number;
  amount2Cents: number;
  amount3Cents: number;
  priority: number;
  recType: string;
  percent: number;
}
export interface StopOrderPlan {
  orders: StopOrderRecord[];
  /** "Creditors and growers that aren't in the system yet are created automatically." (Manual 07) */
  newGrowers: string[];
  newCreditors: Array<{ code: string; name: string }>;
}
export function stopOrderPlan(rows: PreviewRow[], fileDate: string, lookup: Pick<TimbLookup, "growerNos" | "creditorCodes">): StopOrderPlan {
  const newGrowers = new Set<string>();
  const newCreditors = new Map<string, string>();
  const orders = validRows(rows).map((r): StopOrderRecord => {
    const rec = r.record;
    const growerNo = normaliseGrowerNo(rec.grower_no!);
    const creditorCode = rec.creditor_code!.trim();
    if (!lookup.growerNos.has(growerNo)) newGrowers.add(growerNo);
    if (!lookup.creditorCodes.has(creditorCode) && !newCreditors.has(creditorCode)) newCreditors.set(creditorCode, (rec.creditor_name ?? "").trim() || `Creditor ${creditorCode}`);
    return {
      fileDate,
      growerNo,
      creditorCode,
      stopOrderNo: Number(rec.stop_order_no),
      amount1Cents: toCents(rec.amount_1!),
      amount2Cents: toCents(rec.amount_2!),
      amount3Cents: toCents(rec.amount_3!),
      priority: Number(rec.priority),
      recType: rec.rec_type!.trim(),
      percent: Number(rec.percent),
    };
  });
  return { orders, newGrowers: [...newGrowers], newCreditors: [...newCreditors].map(([code, name]) => ({ code, name })) };
}

/** A preview of a 60 000-row file must not be a 60 000-row response: the first rows and errors, and the totals. */
export const PREVIEW_ROW_LIMIT = 100;
export const PREVIEW_ERROR_LIMIT = 500;
export interface TimbPreviewResponse extends TimbPreview {
  rowsTotal: number;
  rowErrorsTotal: number;
}
export const capPreview = (p: TimbPreview): TimbPreviewResponse => ({
  ...p,
  rows: p.rows.slice(0, PREVIEW_ROW_LIMIT),
  rowErrors: p.rowErrors.slice(0, PREVIEW_ERROR_LIMIT),
  rowsTotal: p.rows.length,
  rowErrorsTotal: p.rowErrors.length,
});

// ── request schema ──────────────────────────────────────────────
/** The uploaded name, reduced to a plain file name: no directories, no control characters (it is stored, shown and echoed in audit rows). */
export const cleanFilename = (raw: string): string =>
  raw
    .replace(/[\x00-\x1f\x7f]/g, "")
    .split(/[\\/]/)
    .pop()!
    .trim();

export const importFileSchema = z.object({
  type: z.enum(["GROWER_REGISTER", "CREDITOR_REGISTER", "GROWER_BOOKING", "STOP_ORDER"]),
  filename: z.string().max(300).transform(cleanFilename).refine((f) => f.length > 0 && f.length <= 200, "Choose a file name (up to 200 characters)."),
  /** The file's text. The request body is capped at 4 MB by the server. */
  content: z.string().max(4_000_000, "The file is larger than 4 MB."),
});
export type ImportFileInput = z.infer<typeof importFileSchema>;
