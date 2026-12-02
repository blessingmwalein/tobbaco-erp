/**
 * Missing bales. A bale that was bought but is not where the paperwork says: never dispatched, lost on the road, or not received at
 * the warehouse. A supervisor investigates (where it went and why), resolves it as FOUND or LOST, and approves; only an approved
 * shortfall stops blocking the shipment and the purchase from closing.
 */
export const SHORTFALL_REASONS = ["LOST_IN_TRANSIT", "NOT_DISPATCHED", "NOT_RECEIVED", "OTHER"] as const;
export type ShortfallReason = (typeof SHORTFALL_REASONS)[number];

/** OPEN (reported) → INVESTIGATING → RESOLVED (found or lost) → APPROVED (second sign-off). */
export const SHORTFALL_STATUSES = ["OPEN", "INVESTIGATING", "RESOLVED", "APPROVED"] as const;
export type ShortfallStatus = (typeof SHORTFALL_STATUSES)[number];

export const SHORTFALL_OUTCOMES = ["FOUND", "LOST"] as const;
export type ShortfallOutcome = (typeof SHORTFALL_OUTCOMES)[number];

export const SHORTFALL_REASON_LABELS: Record<ShortfallReason, string> = {
  LOST_IN_TRANSIT: "Lost in transit",
  NOT_DISPATCHED: "Not dispatched",
  NOT_RECEIVED: "Not received",
  OTHER: "Other",
};

export const SHORTFALL_STATUS_LABELS: Record<ShortfallStatus, string> = {
  OPEN: "Reported",
  INVESTIGATING: "Investigating",
  RESOLVED: "Awaiting approval",
  APPROVED: "Approved",
};

export const SHORTFALL_OUTCOME_LABELS: Record<ShortfallOutcome, string> = { FOUND: "Found", LOST: "Lost" };

export interface ShortfallDto {
  id: string;
  purchase: { id: string; reference: string };
  /** The shipment the bale was on; null when it was never dispatched. */
  shipment: { id: string; reference: string } | null;
  bale: { id: string; barcode: string; growerNo: string | null; lotNo: string | null; buyerGrade: string | null; massKg: string };
  reason: ShortfallReason;
  status: ShortfallStatus;
  outcome: ShortfallOutcome | null;
  /** Where it went / why — written during the investigation. */
  note: string | null;
  resolutionNote: string | null;
  approvalNote: string | null;
  raisedAt: string;
  raisedByName: string | null;
  investigatedAt: string | null;
  investigatedByName: string | null;
  resolvedAt: string | null;
  resolvedByName: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  /** The approver also resolved it (allowed only when nobody else could approve). */
  selfApproved: boolean;
}

export interface ShortfallListDto {
  /** Counts by status over the whole filtered set, not only the page. */
  summary: Record<ShortfallStatus, number> & { total: number };
  items: ShortfallDto[];
}

/** What raising shortfalls for a shipment or purchase created. */
export interface ShortfallRaiseResultDto {
  raised: number;
  /** Bales that already had a shortfall in progress (left as they were). */
  alreadyReported: number;
}
