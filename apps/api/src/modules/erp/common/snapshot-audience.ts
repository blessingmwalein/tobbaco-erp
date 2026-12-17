import type { StaffPrincipal } from "../../../common/principal";

/**
 * Who each floor snapshot is FOR.
 *
 * The web's hydration bridge waits for every switched module's first snapshot before it opens the app, so a snapshot may never
 * refuse a signed-in user (a 403 there would lock the role out entirely). Instead each one returns its collections EMPTY for staff
 * who hold none of the permissions below, and full (within their selling points) for everyone else. Writes keep their own
 * permission checks, and the dedicated read endpoints (reports, sales sheets, dispatch detail) keep theirs.
 *
 * The lists are generous on purpose: a screen reads collections that other modules own (a ticket page lists delivery notes, the
 * floor summary lists bales), so a role that works one step of the chain must also see the step before it.
 */
export const SNAPSHOT_AUDIENCE = {
  /** Transporter notes, delivery notes, bales, scale readings. */
  receiving: ["receiving.view", "tickets.view", "data-capture.view", "floor-summary.view", "batch.view", "sales.view", "approvals.view", "dispatch.view", "reports.view"],
  /** The ticket event log (the caller's own saved next barcode is theirs, so it is always returned). */
  tickets: ["tickets.view", "receiving.view", "data-capture.view", "floor-summary.view", "reports.view"],
  /** Floor summaries, scans, sales, price batches. */
  floorSummary: ["floor-summary.view", "data-capture.view", "batch.view", "sales.view", "approvals.view", "deductions.view", "payments.view", "dispatch.view", "reports.view"],
  /** Approval requests. */
  approvals: ["approvals.view", "approvals.request", "approvals.decide", "sales.view", "reports.view"],
  /** Deductions, pay batches, debts, floor charges. */
  deductions: ["deductions.view", "deductions.process", "payments.view", "reports.view"],
  /** Payment schedules, lines and history (bank accounts stay masked for anyone who does not handle payments). */
  payments: ["payments.view", "payments.generate-schedule", "payments.confirm-payment", "payments.export", "reports.view"],
  /** Dispatch notes and shipment files. */
  dispatch: ["dispatch.view", "dispatch.create", "dispatch.post", "dispatch.scan", "reports.view"],
} as const satisfies Record<string, readonly string[]>;

export type SnapshotAudience = keyof typeof SNAPSHOT_AUDIENCE;

/** True when the caller may be shown this snapshot's content. */
export function inSnapshotAudience(principal: StaffPrincipal, audience: SnapshotAudience): boolean {
  return SNAPSHOT_AUDIENCE[audience].some((permission) => principal.permissions.has(permission));
}
