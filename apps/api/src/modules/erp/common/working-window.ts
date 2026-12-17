import type { Prisma } from "@prisma/client";

/**
 * The WORKING WINDOW of the floor screens.
 *
 * The web keeps what the floor is working on in the browser (the hydration bridge copies the snapshots into its store). A season holds
 * millions of bales, so a snapshot cannot carry all of it: it would be megabytes per refresh and, once a row cap bit, would silently
 * drop the NEWEST rows. Each floor snapshot therefore carries the last `days` business days (today included) PLUS anything still open
 * however old (an unfinished delivery, an unprocessed sale, a pending approval, an open debt, a draft dispatch note). Older history is
 * read from the server on demand: reports, grower sales sheets and a dispatch note's detail do not use the snapshots.
 *
 * `ERP_FLOOR_WINDOW_DAYS` sets the length (default 3: receive the day before, sell and pay on the day, dispatch the day after; raise it if
 * the floor wants to see more, at the price of a bigger download after every action — measure it in the rehearsal). Nothing is deleted or hidden from the database or the reports; only the
 * floor lists stop showing finished work older than the window.
 */
export const DEFAULT_FLOOR_WINDOW_DAYS = 3;

export interface WorkingWindow {
  days: number;
  /** First business day inside the window, yyyy-mm-dd (Africa/Harare). */
  fromDay: string;
  /** `fromDay` as a value for a DATE column (midnight UTC of that calendar day). */
  fromDate: Date;
  /** The instant `fromDay` starts in Harare (UTC+2, no daylight saving) — the bound for timestamp columns. */
  fromInstant: Date;
}

const MS_DAY = 86_400_000;

/** `today` is the business day (yyyy-mm-dd); `days` ≥ 1 counts today as day one. */
export function workingWindow(today: string, days: number = DEFAULT_FLOOR_WINDOW_DAYS): WorkingWindow {
  const n = Number.isInteger(days) && days >= 1 ? days : DEFAULT_FLOOR_WINDOW_DAYS;
  const fromMs = Date.parse(`${today}T00:00:00.000Z`) - (n - 1) * MS_DAY;
  const fromDay = new Date(fromMs).toISOString().slice(0, 10);
  return { days: n, fromDay, fromDate: new Date(`${fromDay}T00:00:00.000Z`), fromInstant: new Date(`${fromDay}T00:00:00.000+02:00`) };
}

/** A delivery note the floor still shows: sold in the window, or not yet laid (finished work older than the window drops out). */
export const deliveryNoteOpenOrRecent = (w: WorkingWindow): Prisma.DeliveryNoteWhereInput => ({
  OR: [{ sellingDate: { gte: w.fromDate } }, { state: { not: "LAID" } }],
});
