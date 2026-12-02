import { BUSINESS_TIME_ZONE } from "../../../common/date-range";

/**
 * The ERP's "today" and "now" — the REAL Africa/Harare business day (the mock layer pins `settings.demoToday`; the server never does,
 * except in development/test where `ERP_BUSINESS_DATE` makes sale-day scenarios repeatable; env.ts refuses it in production).
 */
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: BUSINESS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** "yyyy-mm-dd" of `at` in Harare. */
export function harareDay(at: Date = new Date()): string {
  return dayFormat.format(at); // en-CA formats as yyyy-mm-dd
}

export function businessDate(pinned: string | undefined, at: Date = new Date()): string {
  return pinned ?? harareDay(at);
}
