import { z } from "zod";
import { formatMessage, ticketValueCents, type ApprovalStatus, type MessageKey } from "@tobacco/shared";
import { reasonSchema } from "../schemas";

/**
 * Sales balancing (Manual 06, Step 5) and approvals — the PURE rules. Port of apps/web/src/mock/domain/{sales,approvals}.ts.
 *
 * `analyseBalance` lists every check for every bale — it never silently ignores an invalid bale. The service re-runs it inside the
 * transaction that balances, and refuses unless every check passes: the frontend never decides that a sale is balanced.
 */

export type SaleStatus = "DRAFT" | "BALANCED" | "PROCESSED";

export type CheckId = "sale-state" | "classification" | "buyer" | "buyer-grade" | "price" | "batch-posted" | "price-match" | "unsold-reason" | "approvals";

export interface BalanceIssue {
  id: string;
  check: CheckId;
  severity: "error" | "warning";
  barcode?: string;
  message: string;
  key?: MessageKey;
  params?: Record<string, string | number>;
  /** True when the rule is our assumption rather than documented. */
  assumption?: boolean;
}

export interface BalanceCheck {
  id: CheckId;
  label: string;
  passed: boolean;
  count: number;
  assumption?: boolean;
}

export interface BalancePreview {
  saleId: string;
  refNo: number;
  status: SaleStatus;
  baleCount: number;
  purchasedCount: number;
  unsoldCount: number;
  totalMassKg: number;
  grossValueCents: number;
  checks: BalanceCheck[];
  issues: BalanceIssue[];
  pendingApprovals: number;
  canBalance: boolean;
  /** Why the Balance button is disabled (first blocking reason). */
  blockedReason?: string;
}

export const CHECK_LABELS: Record<CheckId, { label: string; assumption?: boolean }> = {
  "sale-state": { label: "Sale is Draft (not already balanced or processed)" },
  classification: { label: "Every purchased bale has a TIMB grade" },
  buyer: { label: "Every purchased bale has a buyer" },
  "buyer-grade": { label: "Every purchased bale has a buyer grade that belongs to its buyer" },
  price: { label: "Every purchased bale has a valid price" },
  "batch-posted": { label: "Price batch is posted", assumption: true },
  "price-match": { label: "Captured prices match the batch prices" },
  "unsold-reason": { label: "Unsold bales have a valid sale code and TIMB reason" },
  approvals: { label: "No outstanding approvals for this sale", assumption: true },
};

export interface BalanceBale {
  ticketBarcode: string;
  mass: number;
  timbGrade?: string | null;
  buyerCode?: string | null;
  buyerGrade?: string | null;
  priceCents?: number | null;
  saleCode?: string | null;
  batchPriceCents?: number | null;
}

export interface BalanceInput {
  sale: { id: string; refNo: number; status: SaleStatus };
  /** The sale's price batch, if it has one. */
  batch?: { refNo: number; status: "DRAFT" | "POSTED" } | null;
  /** Non-ejected bales with a ticket barcode, in ticket order. */
  bales: readonly BalanceBale[];
  /** Buyer code → the grades that buyer may use. */
  buyers: ReadonlyMap<string, readonly string[]>;
  /** TIMB grade code → whether it is a REASON code (valid on an unsold bale). */
  timbGrades: ReadonlyMap<string, { isReason: boolean }>;
  pendingApprovals: number;
}

/** Gross sale value in cents: Σ price (US cents/kg) × mass (kg) over purchased bales. Formula and rounding are unverified (UQ-05). */
export function grossValueCents(bales: readonly BalanceBale[]): number {
  return bales.filter((b) => !b.saleCode && b.priceCents).reduce((a, b) => a + ticketValueCents(b.priceCents!, b.mass), 0);
}

export function analyseBalance(input: BalanceInput): BalancePreview {
  const { sale, batch, bales } = input;
  const issues: BalanceIssue[] = [];
  let seq = 0;
  const add = (i: Omit<BalanceIssue, "id" | "severity"> & { severity?: BalanceIssue["severity"] }) => issues.push({ id: `iss-${++seq}`, severity: "error", ...i });
  const missing = (check: CheckId, barcode: string, field: string) => add({ check, barcode, key: "SALE_MISSING_FIELD", params: { barcode, field }, message: formatMessage("SALE_MISSING_FIELD", { barcode, field }) });

  if (sale.status !== "DRAFT") add({ check: "sale-state", key: "BARCODE_ALREADY_PROCESSED", params: { sale: `#${sale.refNo}` }, message: formatMessage("BARCODE_ALREADY_PROCESSED", { sale: `#${sale.refNo}` }) });

  if (input.pendingApprovals > 0) add({ check: "approvals", assumption: true, message: `${input.pendingApprovals} approval(s) for this sale are still pending.` });

  if (bales.length === 0) add({ check: "classification", message: "This sale has no bales." });
  if (batch && batch.status !== "POSTED" && sale.status === "DRAFT") {
    add({ check: "batch-posted", assumption: true, message: `Price batch ${batch.refNo} has not been posted. Post the batch before balancing (assumption — the manual lists batch posting before balancing).` });
  }

  for (const b of bales) {
    const barcode = b.ticketBarcode;
    if (b.saleCode) {
      const grade = b.timbGrade ? input.timbGrades.get(b.timbGrade) : undefined;
      if (!grade?.isReason) add({ check: "unsold-reason", barcode, key: "INVALID_REASON_REJECTED", message: `${formatMessage("INVALID_REASON_REJECTED")} (ticket ${barcode}, sale code ${b.saleCode})` });
      continue;
    }
    if (!b.timbGrade) missing("classification", barcode, "TIMB grade");
    if (!b.buyerCode) missing("buyer", barcode, "buyer");
    const buyerGrades = b.buyerCode ? input.buyers.get(b.buyerCode) : undefined;
    if (b.buyerCode && !buyerGrades) add({ check: "buyer", barcode, key: "INVALID_BUYER", params: { value: b.buyerCode }, message: `${formatMessage("INVALID_BUYER", { value: b.buyerCode })} (ticket ${barcode})` });
    if (!b.buyerGrade) missing("buyer-grade", barcode, "buyer grade");
    else if (buyerGrades && !buyerGrades.includes(b.buyerGrade)) {
      add({ check: "buyer-grade", barcode, key: "INVALID_BUYER_GRADE", params: { value: b.buyerGrade }, message: `${formatMessage("INVALID_BUYER_GRADE", { value: b.buyerGrade })} — not a grade of buyer ${b.buyerCode} (ticket ${barcode})` });
    }
    if (!b.priceCents || b.priceCents <= 0) missing("price", barcode, "price");
    else if (batch) {
      if (b.batchPriceCents === undefined || b.batchPriceCents === null) {
        if (batch.status === "POSTED") add({ check: "price-match", barcode, message: `Ticket ${barcode} has no batch price.` });
      } else if (b.batchPriceCents !== b.priceCents) {
        add({ check: "price-match", barcode, key: "BALANCE_PRICE_MISMATCH", params: { barcode, captured: b.priceCents, batch: b.batchPriceCents }, message: formatMessage("BALANCE_PRICE_MISMATCH", { barcode, captured: b.priceCents, batch: b.batchPriceCents }) });
      }
    }
  }

  const checks: BalanceCheck[] = (Object.keys(CHECK_LABELS) as CheckId[]).map((id) => {
    const count = issues.filter((i) => i.check === id).length;
    return { id, label: CHECK_LABELS[id].label, passed: count === 0, count, assumption: CHECK_LABELS[id].assumption };
  });
  const purchased = bales.filter((b) => !b.saleCode);
  const errors = issues.filter((i) => i.severity === "error");
  return {
    saleId: sale.id,
    refNo: sale.refNo,
    status: sale.status,
    baleCount: bales.length,
    purchasedCount: purchased.length,
    unsoldCount: bales.length - purchased.length,
    totalMassKg: bales.reduce((a, b) => a + b.mass, 0),
    grossValueCents: grossValueCents(bales),
    checks,
    issues,
    pendingApprovals: input.pendingApprovals,
    canBalance: sale.status === "DRAFT" && errors.length === 0,
    blockedReason: sale.status !== "DRAFT" ? `Sale is already ${sale.status.toLowerCase()}.` : errors.length > 0 ? `${errors.length} check(s) failed — fix them before balancing.` : undefined,
  };
}

/** The first blocking issue, which is what Balance Sale refuses with (verbatim catalogue message when it has a key). */
export const firstBalanceError = (p: BalancePreview): BalanceIssue | undefined => p.issues.find((i) => i.severity === "error");

// ── release and reversal ────────────────────────────────────────
/** Who releases a sale at Ethical, and where, is unknown (UQ-03). Rule used: any sale that is no longer Draft, once. `null` = may release. */
export function checkRelease(sale: { status: SaleStatus; released: boolean }): string | null {
  if (sale.status === "DRAFT") return "A Draft sale cannot be released. Balance it first.";
  if (sale.released) return "This sale is already released.";
  return null;
}

/** Only a BALANCED sale can be reversed; a Processed one needs a financial reversal the manuals do not specify (UQ-06). `null` = may reverse. */
export function checkReversal(status: SaleStatus): string | null {
  if (status === "PROCESSED") return "A Processed sale needs a financial reversal, which the manuals do not specify (UQ-06). Only Balanced sales can be reversed.";
  if (status !== "BALANCED") return "Only a Balanced sale can be reversed.";
  return null;
}

// ── approvals ───────────────────────────────────────────────────
export const APPROVAL_ACTIONS = ["sale.reverse", "bale.correct", "dispatch.cancel", "payment.override", "financial.adjust"] as const;
export type ApprovalAction = (typeof APPROVAL_ACTIONS)[number];

export const APPROVAL_ACTION_LABEL: Record<ApprovalAction, string> = {
  "sale.reverse": "Reverse a balanced sale",
  "bale.correct": "Correct a bale",
  "dispatch.cancel": "Cancel a dispatch note",
  "payment.override": "Payment override",
  "financial.adjust": "Financial adjustment",
};

/** A request needs a reason of 3+ characters and must not duplicate a pending one. `null` = fine. */
export function checkApprovalRequest(reason: string, hasPendingDuplicate: boolean): string | null {
  if (reason.trim().length < 3) return "A reason is required (at least 3 characters).";
  if (hasPendingDuplicate) return "There is already a pending approval for this action.";
  return null;
}

/** Approvers never decide their own requests (the explicit-setting exception from the brief is not offered). `null` = may decide. */
export function checkDecision(a: { status: ApprovalStatus; requestedBy: string }, decider: string, decision: "APPROVED" | "REJECTED", reason: string): string | null {
  if (a.status !== "PENDING") return `This request was already ${a.status.toLowerCase()}.`;
  if (a.requestedBy === decider) return "You cannot approve your own request. Another approver must decide it.";
  if (decision === "REJECTED" && reason.trim().length < 3) return "A reason is required to reject a request.";
  return null;
}

/** The requester may withdraw a pending request; so may an approver. `null` = may cancel. */
export function checkCancel(a: { status: ApprovalStatus; requestedBy: string }, user: string, isApprover: boolean): string | null {
  if (a.status !== "PENDING") return `This request was already ${a.status.toLowerCase()}.`;
  if (a.requestedBy !== user && !isApprover) return "Only the requester or an approver can cancel this request.";
  return null;
}

// ── request schemas ─────────────────────────────────────────────
export const reasonBodySchema = z.object({ reason: reasonSchema.shape.reason });
export type ReasonBody = z.infer<typeof reasonBodySchema>;

export const requestApprovalBodySchema = z.object({
  entityType: z.string().trim().min(1).max(40),
  entityId: z.string().trim().min(1).max(80),
  entityRef: z.string().trim().min(1).max(120),
  action: z.enum(APPROVAL_ACTIONS),
  reason: z.string().max(500),
});
export type RequestApprovalBody = z.infer<typeof requestApprovalBodySchema>;

export const decideApprovalBodySchema = z.object({ decision: z.enum(["APPROVED", "REJECTED"]), reason: z.string().max(500).optional() });
export type DecideApprovalBody = z.infer<typeof decideApprovalBodySchema>;
