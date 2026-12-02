import { z } from "zod";
import { SHORTFALL_OUTCOMES, SHORTFALL_REASONS, type ShortfallOutcome, type ShortfallReason, type ShortfallStatus } from "@tobacco/shared";
import { isoDateSchema, uuidSchema } from "./common";

/**
 * Missing bales — the PURE rules (no I/O). A bale that was bought but is not where the paperwork says is reported as a shortfall.
 * A supervisor investigates (where it went, why), resolves it as FOUND or LOST, and a second sign-off APPROVES it. Only an approved
 * shortfall stops blocking the shipment and the purchase from closing; the service loads the facts, asks these functions, and applies
 * the answer.
 */

const note = (label: string, min: number) =>
  z.string({ error: `${label} is required` }).trim().min(min, min > 1 ? `${label} must be at least ${min} characters` : `${label} is required`).max(1000);

// ── request bodies ──────────────────────────────────────────────
/** Report missing bales: those of one shipment that were not received, or those of the purchase that were never dispatched. */
export const raiseShortfallSchema = z.object({
  purchaseId: uuidSchema,
  /** Omit for the bales that were never dispatched. */
  shipmentId: uuidSchema.optional(),
  /** Report only these bales (omit for every missing bale in the scope). */
  baleIds: z.array(uuidSchema).min(1).max(5000).optional(),
  reason: z.enum(SHORTFALL_REASONS).optional(),
  note: z.string().trim().max(1000).optional().transform((v) => (v ? v : undefined)),
});
export type RaiseShortfallInput = z.output<typeof raiseShortfallSchema>;

/** Start or continue investigating: where the bale went and why. */
export const investigateShortfallSchema = z.object({
  reason: z.enum(SHORTFALL_REASONS),
  note: note("Say where the bale went or what you found out", 5),
});
export type InvestigateShortfallInput = z.output<typeof investigateShortfallSchema>;

export const resolveShortfallSchema = z.object({
  outcome: z.enum(SHORTFALL_OUTCOMES),
  resolutionNote: note("Explain how it was resolved", 5),
});
export type ResolveShortfallInput = z.output<typeof resolveShortfallSchema>;

export const approveShortfallSchema = z.object({ approvalNote: z.string().trim().max(1000).optional().transform((v) => (v ? v : undefined)) });
export type ApproveShortfallInput = z.output<typeof approveShortfallSchema>;

export const reopenShortfallSchema = z.object({ note: note("Say why it is being sent back", 5) });
export type ReopenShortfallInput = z.output<typeof reopenShortfallSchema>;

export const shortfallQuerySchema = z.object({
  status: z.enum(["OPEN", "INVESTIGATING", "RESOLVED", "APPROVED"]).optional(),
  reason: z.enum(SHORTFALL_REASONS).optional(),
  purchaseId: uuidSchema.optional(),
  shipmentId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  search: z.string().trim().max(100).optional(),
});
export type ShortfallQuery = z.infer<typeof shortfallQuerySchema>;

// ── rules ───────────────────────────────────────────────────────
export type Verdict = { ok: true } | { ok: false; code: string; message: string };
const ok: Verdict = { ok: true };
const refuse = (code: string, message: string): Verdict => ({ ok: false, code, message });

/** Shipment statuses in which the truck has arrived: only from here can a bale be "not received". */
const ARRIVED_OR_LATER = new Set(["ARRIVED", "RECEIVING", "RECONCILIATION_REQUIRED", "CONFIRMED", "STORAGE_IN_PROGRESS", "ALLOCATED"]);

/** What the reason is until the investigation says otherwise: on a shipment it did not turn up; with none it was never dispatched. */
export function defaultShortfallReason(onShipment: boolean): ShortfallReason {
  return onShipment ? "NOT_RECEIVED" : "NOT_DISPATCHED";
}

export interface RaiseFacts {
  baleStatus: string;
  /** The bale's line on a shipment, when it has one (null: it was never put on a shipment). */
  line: { shipmentStatus: string; lineStatus: string } | null;
  /** The bale has a shortfall that is not approved yet. */
  hasShortfallInProgress: boolean;
  /** For a bale with no shipment line: no shipment of the purchase is still being loaded (so it is not about to be put on a truck). */
  purchaseFullyDispatched: boolean;
}

/** May this bale be reported missing? Refused when it is not actually missing yet, or is already reported. */
export function checkRaiseShortfall(f: RaiseFacts): Verdict {
  if (f.hasShortfallInProgress) return refuse("SHORTFALL_ALREADY_REPORTED", "This bale is already reported missing and is being investigated");
  if (f.baleStatus === "IN_STOCK" || f.line?.lineStatus === "RECEIVED" || f.line?.lineStatus === "ALLOCATED") return refuse("BALE_ALREADY_RECEIVED", "This bale has been received, so it is not missing");
  if (f.line?.lineStatus === "MISSING") return refuse("SHORTFALL_ALREADY_APPROVED", "This bale was already written off as missing");
  if (f.line) {
    if (f.line.shipmentStatus === "DRAFT") return refuse("SHIPMENT_STILL_LOADING", "The shipment is still being loaded: dispatch it or cancel it first");
    if (!ARRIVED_OR_LATER.has(f.line.shipmentStatus)) return refuse("TRUCK_NOT_ARRIVED", "The truck has not arrived yet: nothing is missing until it is received");
    return ok;
  }
  if (f.baleStatus !== "EXPECTED") return refuse("BALE_NOT_MISSING", "This bale is not waiting to be dispatched");
  if (!f.purchaseFullyDispatched) return refuse("STILL_DISPATCHING", "Other bales of this purchase are still being dispatched: load these on a shipment, or report them once dispatching is finished");
  return ok;
}

export type ShortfallAction = "investigate" | "resolve" | "approve" | "reopen";

const TRANSITIONS: Record<ShortfallAction, { from: ShortfallStatus[]; message: string }> = {
  investigate: { from: ["OPEN", "INVESTIGATING"], message: "Only a reported or in-progress investigation can be updated" },
  resolve: { from: ["INVESTIGATING"], message: "Record the investigation first; only an investigation in progress can be resolved" },
  approve: { from: ["RESOLVED"], message: "Only a resolved investigation can be approved" },
  reopen: { from: ["RESOLVED"], message: "Only a resolved investigation awaiting approval can be sent back" },
};

/** Is this action allowed in the shortfall's current status? Approved is final. */
export function checkShortfallTransition(action: ShortfallAction, status: ShortfallStatus): Verdict {
  if (status === "APPROVED") return refuse("SHORTFALL_APPROVED", "This missing-bale record is approved and can no longer be changed");
  const rule = TRANSITIONS[action];
  return rule.from.includes(status) ? ok : refuse("SHORTFALL_WRONG_STATE", rule.message);
}

export type ApprovalVerdict = { ok: true; selfApproved: boolean } | { ok: false; code: string; message: string };

/**
 * Who may approve. The person who resolved the investigation does not approve their own work — unless nobody else could (the company
 * has a single user with the approve permission), in which case it is allowed and recorded as self-approved.
 * `eligibleApproverIds` are the company's active users who hold the approve permission.
 */
export function checkShortfallApproval(input: { approverId: string; resolvedById: string | null; eligibleApproverIds: readonly string[] }): ApprovalVerdict {
  const eligible = new Set(input.eligibleApproverIds);
  eligible.add(input.approverId); // the caller was already authorised by the permission guard
  if (input.resolvedById && input.resolvedById === input.approverId) {
    const others = [...eligible].filter((id) => id !== input.approverId);
    if (others.length > 0) return { ok: false, code: "SELF_APPROVAL_NOT_ALLOWED", message: "A different supervisor or manager must approve this: you resolved it yourself" };
    return { ok: true, selfApproved: true };
  }
  return { ok: true, selfApproved: false };
}

/** What approving a shortfall does to the stock: a LOST bale is written off; a FOUND bale simply goes back to normal handling. */
export const writesOffBale = (outcome: ShortfallOutcome): boolean => outcome === "LOST";

// ── what shortfalls do to closing ───────────────────────────────
export interface ShortfallTally {
  status: ShortfallStatus;
  outcome: ShortfallOutcome | null;
  /** On a shipment line (dispatched) or never dispatched. */
  shipmentId: string | null;
}

export interface ShortfallPosition {
  /** Reported but not approved yet: they still block. */
  pending: number;
  /** Approved as lost: written off, no longer expected anywhere. */
  lost: number;
  /** Of `lost`, those that were never dispatched. */
  lostNotDispatched: number;
}

export function shortfallPosition(rows: readonly ShortfallTally[]): ShortfallPosition {
  let pending = 0;
  let lost = 0;
  let lostNotDispatched = 0;
  for (const r of rows) {
    if (r.status !== "APPROVED") pending += 1;
    else if (r.outcome === "LOST") {
      lost += 1;
      if (!r.shipmentId) lostNotDispatched += 1;
    }
  }
  return { pending, lost, lostNotDispatched };
}

export interface CloseFacts {
  reconciliationStatus: string;
  /** Shipments of the purchase by status. */
  shipmentStatuses: readonly string[];
  totalBales: number;
  /** Bales on a dispatched shipment / physically received. */
  dispatchedBales: number;
  receivedBales: number;
  openExceptions: number;
  shortfalls: ShortfallPosition;
}

/**
 * May the purchase-level reconciliation close? Same checks, same codes and wording as before missing bales were handled, with the
 * written-off (approved lost) bales no longer expected to be dispatched or received, and unapproved shortfalls named as the reason.
 */
export function checkCanClosePurchase(f: CloseFacts): Verdict {
  if (f.reconciliationStatus === "CLOSED") return refuse("RECONCILIATION_CLOSED", "This reconciliation is already closed");
  if (f.reconciliationStatus === "AWAITING_SHIPMENTS") return refuse("AWAITING_SHIPMENTS", "Create and dispatch at least one shipment before reconciling");
  const loading = f.shipmentStatuses.filter((s) => s === "DRAFT").length;
  if (loading) return refuse("SHIPMENT_STILL_LOADING", `Dispatch or cancel ${loading} shipment(s) still being loaded before closing`);
  const unresolved = f.shipmentStatuses.filter((s) => !["CONFIRMED", "ALLOCATED", "CANCELLED"].includes(s)).length;
  if (unresolved) return refuse("SHIPMENTS_UNRESOLVED", `Resolve ${unresolved} shipment(s) still in transit or receiving before closing`);
  if (f.shortfalls.pending) return refuse("SHORTFALLS_UNAPPROVED", `${f.shortfalls.pending} missing bale(s) still need a supervisor to investigate and approve before closing`);
  if (f.dispatchedBales + f.shortfalls.lostNotDispatched < f.totalBales) return refuse("PURCHASE_NOT_FULLY_DISPATCHED", "Every purchased bale must be dispatched, or reported missing and approved, before the reconciliation can close");
  if (f.receivedBales + f.shortfalls.lost < f.totalBales) return refuse("PURCHASE_NOT_FULLY_RECEIVED", "Every purchased bale must be physically received, or reported missing and approved, before the reconciliation can close");
  if (f.openExceptions) return refuse("EXCEPTIONS_UNRESOLVED", "Resolve all receiving exceptions before closing the reconciliation");
  return ok;
}

export interface ConfirmReceivingFacts {
  /** Barcodes of the shipment's bales that were not scanned in, with their shortfall (if any). */
  unreceived: ReadonlyArray<{ barcode: string; shortfall: { status: ShortfallStatus; outcome: ShortfallOutcome | null } | null }>;
  openExceptions: number;
}

/**
 * May the receiving session be confirmed? Every dispatched bale must be received — or have an APPROVED lost shortfall. The refusal says
 * what is still to do: report the bale missing, or get the investigation approved.
 */
export function checkCanConfirmReceiving(f: ConfirmReceivingFacts): Verdict {
  const blocking = f.unreceived.filter((u) => !(u.shortfall?.status === "APPROVED" && u.shortfall.outcome === "LOST"));
  if (blocking.length) {
    const unreported = blocking.filter((u) => !u.shortfall).length;
    const awaiting = blocking.length - unreported;
    const parts = [
      unreported ? `${unreported} not received and not reported — receive them or report them missing` : null,
      awaiting ? `${awaiting} reported missing and waiting for a supervisor to investigate and approve` : null,
    ].filter(Boolean);
    return refuse("RECONCILIATION_UNRESOLVED", `${blocking.length} dispatched bale(s) are still unaccounted for: ${parts.join("; ")}`);
  }
  if (f.openExceptions) return refuse("RECONCILIATION_UNRESOLVED", "Resolve all receiving exceptions before confirmation");
  return ok;
}
