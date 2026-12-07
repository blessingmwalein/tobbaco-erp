import { z } from "zod";
import { BLEND_STATUSES, type BlendStatus } from "@tobacco/shared";
import { gradeKey, compareDecks } from "./deck-arrange";
import { componentKey, gradeWithComponent } from "./component";
import { isoDateSchema, pageQuerySchema, uuidSchema } from "./common";
import type { Verdict } from "./shortfall";

/**
 * Factory blends — the PURE rules (no I/O). A blend is a recipe by grade (how many bales of each grade the factory is to get). Staff
 * prepare it, a supervisor approves it — which RESERVES the oldest bales of each grade — staff print the picking instructions, walk the
 * warehouse and scan each reserved bale to confirm it was collected, and the blend is then dispatched to the factory. The service loads
 * the records, asks these functions, and applies the answer.
 */

// ── request bodies ──────────────────────────────────────────────
export const blendLineSchema = z.object({
  grade: z.string({ error: "Choose a grade" }).trim().min(1, "Choose a grade").max(40),
  /** Optional tobacco component (its code): the line then draws only on bales of that grade AND component; left out = any component. */
  component: z.string().trim().max(30).nullish().transform((v) => (v ? v.toUpperCase() : undefined)),
  bales: z.number({ error: "Enter how many bales" }).int("Bales must be a whole number").min(1, "At least 1 bale").max(100_000),
});

/** A recipe line is one grade + component (no component = any). */
const lineKey = (l: { grade: string; component?: string | null }) => `${gradeKey(l.grade)}|${componentKey(l.component)}`;

const recipeLines = z
  .array(blendLineSchema)
  .min(1, "Add at least one grade")
  .max(60)
  .refine((lines) => new Set(lines.map(lineKey)).size === lines.length, "Each grade can appear once per component: add the bales to one line");

export const createBlendSchema = z.object({
  name: z.string().trim().min(1, "Name the blend").max(120),
  processingCompanyId: uuidSchema,
  notes: z.string().trim().max(1000).optional().transform((v) => (v ? v : undefined)),
  lines: recipeLines,
});
export type CreateBlendInput = z.output<typeof createBlendSchema>;
export type CreateBlendFormInput = z.input<typeof createBlendSchema>;

/** Edit a draft: any of the details. */
export const updateBlendSchema = createBlendSchema.partial();
export type UpdateBlendInput = z.output<typeof updateBlendSchema>;

const optionalNote = z.string().trim().max(1000).optional().transform((v) => (v ? v : undefined));
const reason = (label: string, min = 3) => z.string({ error: `${label} is required` }).trim().min(min, `${label} is required`).max(1000);

export const approveBlendSchema = z.object({ note: optionalNote });
export type ApproveBlendInput = z.output<typeof approveBlendSchema>;
export const rejectBlendSchema = z.object({ note: reason("Say what has to change", 5) });
export type RejectBlendInput = z.output<typeof rejectBlendSchema>;
export const cancelBlendSchema = z.object({ reason: reason("A reason") });
export type CancelBlendInput = z.output<typeof cancelBlendSchema>;
/** Swap a reserved bale for another of the same grade (the next oldest when `toBaleId` is not given). */
export const swapBaleSchema = z.object({ baleId: uuidSchema, toBaleId: uuidSchema.optional(), reason: reason("A reason", 3).optional() });
export type SwapBaleInput = z.output<typeof swapBaleSchema>;
export const collectBaleSchema = z.object({ barcode: z.string().min(1, "Scan or type a barcode").max(40) });
export type CollectBaleInput = z.output<typeof collectBaleSchema>;
export const uncollectBaleSchema = z.object({ baleId: uuidSchema });
export type UncollectBaleInput = z.output<typeof uncollectBaleSchema>;
export const dispatchBlendSchema = z.object({ dispatchDate: isoDateSchema.optional(), notes: optionalNote });
export type DispatchBlendInput = z.output<typeof dispatchBlendSchema>;
/** Which bales could a recipe line draw on: a grade, and optionally a tobacco component (its code). */
export const eligibleQuerySchema = z.object({
  grade: z.string({ error: "Choose a grade" }).trim().min(1, "Choose a grade").max(40),
  component: z.string().trim().max(30).optional().transform((v) => (v ? v.toUpperCase() : undefined)),
});
export type EligibleQuery = z.output<typeof eligibleQuerySchema>;
export const blendQuerySchema = pageQuerySchema.extend({ status: z.enum(BLEND_STATUSES).optional() });
export type BlendQuery = z.output<typeof blendQuerySchema>;

// ── status changes ──────────────────────────────────────────────
export type BlendAction = "edit" | "submit" | "approve" | "reject" | "cancel" | "print" | "swap" | "collect" | "uncollect" | "dispatch";

const ALLOWED: Record<BlendAction, { from: BlendStatus[]; message: string }> = {
  edit: { from: ["DRAFT"], message: "Only a draft can be edited: send it back for changes first" },
  submit: { from: ["DRAFT"], message: "Only a draft can be submitted for approval" },
  approve: { from: ["PENDING_APPROVAL"], message: "Only a blend that is waiting for approval can be approved" },
  reject: { from: ["PENDING_APPROVAL"], message: "Only a blend that is waiting for approval can be sent back" },
  cancel: { from: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PICKING", "COLLECTED"], message: "A blend that has been sent to the factory (or cancelled) cannot be cancelled" },
  print: { from: ["APPROVED", "PICKING", "COLLECTED"], message: "The picking instructions exist once the blend is approved (the bales are reserved)" },
  swap: { from: ["APPROVED", "PICKING"], message: "A reserved bale can be swapped while the blend is approved and being picked" },
  collect: { from: ["APPROVED", "PICKING"], message: "Collection is confirmed once the blend is approved, and until every bale is collected" },
  uncollect: { from: ["PICKING", "COLLECTED"], message: "Only a collection that has not been sent yet can be undone" },
  dispatch: { from: ["COLLECTED"], message: "Every reserved bale must be collected before the blend is sent to the factory" },
};

export function checkBlendTransition(action: BlendAction, status: BlendStatus): Verdict {
  if (ALLOWED[action].from.includes(status)) return { ok: true };
  return { ok: false, code: status === "CANCELLED" || status === "DISPATCHED" ? "BLEND_CLOSED" : "BLEND_WRONG_STATE", message: ALLOWED[action].message };
}

export type BlendApprovalVerdict = { ok: true; selfApproved: boolean } | { ok: false; code: string; message: string };

/**
 * Who may approve. The person who created the blend does not approve it too, unless nobody else could (the company has a single user
 * with the approve permission), in which case it is allowed and recorded as self-approved.
 */
export function checkBlendApproval(input: { approverId: string; createdById: string; eligibleApproverIds: readonly string[] }): BlendApprovalVerdict {
  const eligible = new Set(input.eligibleApproverIds);
  eligible.add(input.approverId); // already authorised by the permission guard
  if (input.createdById === input.approverId) {
    const others = [...eligible].filter((id) => id !== input.approverId);
    if (others.length > 0) return { ok: false, code: "SELF_APPROVAL_NOT_ALLOWED", message: "A different supervisor or manager must approve this blend: you prepared it yourself" };
    return { ok: true, selfApproved: true };
  }
  return { ok: true, selfApproved: false };
}

// ── reserving the bales ─────────────────────────────────────────
export interface StockCandidate {
  id: string;
  barcode: string;
  grade: string;
  /** The bale's tobacco component (its code); null/absent = not classified yet. */
  component?: string | null;
  /** When the bale entered the warehouse; null (unknown) counts as the newest. */
  receivedAt: Date | null;
}

/** The oldest first (earliest received), ties broken by barcode so the choice is the same every time. */
export function oldestFirst<T extends Pick<StockCandidate, "barcode" | "receivedAt">>(candidates: readonly T[]): T[] {
  return [...candidates].sort((a, b) => {
    const x = a.receivedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const y = b.receivedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    return x !== y ? x - y : a.barcode.localeCompare(b.barcode);
  });
}

export interface Shortage {
  grade: string;
  /** The component the line asked for (its code), when it asked for one. */
  component?: string | null;
  /** What to call that component in the message (its name); falls back to the code. */
  componentLabel?: string | null;
  needed: number;
  available: number;
}

export type ReservationPlan = { ok: true; picks: Array<{ lineId: string; grade: string; component: string | null; baleIds: string[] }> } | { ok: false; shortages: Shortage[]; message: string };

export const shortageMessage = (shortages: readonly Shortage[]): string =>
  `Not enough stock to approve this blend: ${shortages
    .map((s) => `${gradeWithComponent(s.grade, s.component ? (s.componentLabel ?? s.component) : null)} needs ${s.needed}, ${s.available === 0 ? "none" : s.available} available`)
    .join("; ")}`;

export interface PlanLine {
  id: string;
  grade: string;
  /** The component the line asks for (its code); null/absent = any component, including bales not classified yet. */
  component?: string | null;
  componentLabel?: string | null;
  bales: number;
}

/** May a bale of this component serve a line? A line with no component takes any bale; one with a component takes only that component. */
export const baleMatchesLine = (bale: Pick<StockCandidate, "grade" | "component">, line: Pick<PlanLine, "grade" | "component">): boolean =>
  gradeKey(bale.grade) === gradeKey(line.grade) && (!componentKey(line.component) || componentKey(bale.component) === componentKey(line.component));

/**
 * Which bales a blend reserves: for each line, the oldest `bales` available bales of its grade (and of its component, when it asks for
 * one). All or nothing: when any line is short nothing is planned and every shortage is named at once. `available` must already exclude
 * bales reserved by another blend. A bale serves one line only: lines that ask for a component are filled first, so a line that takes any
 * component never uses up the bales a component line needs.
 */
export function planReservations(lines: readonly PlanLine[], available: readonly StockCandidate[]): ReservationPlan {
  const byGrade = new Map<string, StockCandidate[]>();
  for (const c of available) {
    const key = gradeKey(c.grade);
    (byGrade.get(key) ?? byGrade.set(key, []).get(key)!).push(c);
  }
  const taken = new Set<string>();
  const shortages: Array<Shortage & { index: number }> = [];
  const picks: Array<{ index: number; lineId: string; grade: string; component: string | null; baleIds: string[] }> = [];
  const order = lines.map((line, index) => ({ line, index })).sort((a, b) => Number(Boolean(componentKey(b.line.component))) - Number(Boolean(componentKey(a.line.component))) || a.index - b.index);
  for (const { line, index } of order) {
    const component = componentKey(line.component) || null;
    const pool = oldestFirst((byGrade.get(gradeKey(line.grade)) ?? []).filter((c) => !taken.has(c.id) && baleMatchesLine(c, line)));
    if (pool.length < line.bales) {
      shortages.push({ index, grade: line.grade, ...(component ? { component, componentLabel: line.componentLabel ?? null } : {}), needed: line.bales, available: pool.length });
    } else {
      const baleIds = pool.slice(0, line.bales).map((c) => c.id);
      for (const id of baleIds) taken.add(id);
      picks.push({ index, lineId: line.id, grade: line.grade, component, baleIds });
    }
  }
  if (shortages.length) {
    const named = shortages.sort((a, b) => a.index - b.index).map(({ index: _i, ...s }) => s);
    return { ok: false, shortages: named, message: shortageMessage(named) };
  }
  return { ok: true, picks: picks.sort((a, b) => a.index - b.index).map(({ index: _i, ...p }) => p) };
}

export interface SwapFacts {
  blendStatus: BlendStatus;
  /** The reservation being replaced. */
  reservation: { collected: boolean; released: boolean; grade: string; /** The component the blend line asks for (null/absent = any). */ component?: string | null; componentLabel?: string | null };
  /** The bale that takes its place. */
  replacement: { grade: string; component?: string | null; inStock: boolean; onDeck: boolean; reservedBy: string | null };
}

/** May this reserved bale be swapped for that one? Same grade (and the line's component, when it asks for one), in stock on a deck, not held by another blend; the old one not yet collected. */
export function checkSwap(f: SwapFacts): Verdict {
  const open = checkBlendTransition("swap", f.blendStatus);
  if (!open.ok) return open;
  if (f.reservation.released) return { ok: false, code: "RESERVATION_RELEASED", message: "That bale is no longer reserved for this blend" };
  if (f.reservation.collected) return { ok: false, code: "ALREADY_COLLECTED", message: "That bale has been collected: take its collection back first" };
  if (gradeKey(f.replacement.grade) !== gradeKey(f.reservation.grade)) return { ok: false, code: "GRADE_MISMATCH", message: `The replacement is grade ${f.replacement.grade}, not ${f.reservation.grade}` };
  const needs = componentKey(f.reservation.component);
  if (needs && componentKey(f.replacement.component) !== needs) {
    return { ok: false, code: "COMPONENT_MISMATCH", message: `The replacement is not ${f.reservation.componentLabel ?? f.reservation.component}: this line needs that component` };
  }
  if (!f.replacement.inStock) return { ok: false, code: "BALE_NOT_IN_STOCK", message: "The replacement bale is not in stock" };
  if (!f.replacement.onDeck) return { ok: false, code: "BALE_NOT_ON_DECK", message: "The replacement bale is not on a deck yet, so it cannot be found for picking" };
  if (f.replacement.reservedBy) return { ok: false, code: "BALE_RESERVED", message: `The replacement bale is reserved for ${f.replacement.reservedBy}` };
  return { ok: true };
}

// ── collecting ──────────────────────────────────────────────────
export interface CollectFacts {
  blendStatus: BlendStatus;
  /** The barcode passed the Code 39 check. */
  barcodeValid: boolean;
  baleKnown: boolean;
  /** The bale's active reservation: for this blend, or for another (its reference), or none. */
  reservation: { forThisBlend: boolean; otherBlend: string | null; collected: boolean } | null;
  baleInStock: boolean;
}

/** May this scan confirm a collection? The refusal order is fixed so the worker always hears the first thing that is wrong. */
export function checkCollectScan(f: CollectFacts): Verdict {
  const open = checkBlendTransition("collect", f.blendStatus);
  if (!open.ok) return open;
  if (!f.barcodeValid) return { ok: false, code: "INVALID_BARCODE", message: "That barcode's check character is wrong: scan it again" };
  if (!f.baleKnown) return { ok: false, code: "UNKNOWN_BALE", message: "That bale is not in this company's stock" };
  if (!f.reservation) return { ok: false, code: "NOT_RESERVED", message: "That bale is not reserved for this blend: leave it where it is" };
  if (!f.reservation.forThisBlend) return { ok: false, code: "RESERVED_FOR_ANOTHER_BLEND", message: `That bale is reserved for ${f.reservation.otherBlend ?? "another blend"}` };
  if (f.reservation.collected) return { ok: false, code: "ALREADY_COLLECTED", message: "That bale was already collected" };
  if (!f.baleInStock) return { ok: false, code: "BALE_NOT_IN_STOCK", message: "That bale is no longer in stock" };
  return { ok: true };
}

export interface CollectionProgress {
  total: number;
  collected: number;
  remaining: number;
  complete: boolean;
}

export function collectionProgress(reservations: ReadonlyArray<{ collected: boolean }>): CollectionProgress {
  const collected = reservations.filter((r) => r.collected).length;
  return { total: reservations.length, collected, remaining: reservations.length - collected, complete: reservations.length > 0 && collected === reservations.length };
}

/** The blend is being picked until the last bale is collected, then it is collected. */
export const statusAfterCollection = (progress: Pick<CollectionProgress, "complete">): "PICKING" | "COLLECTED" => (progress.complete ? "COLLECTED" : "PICKING");

/** May the blend go to the factory? Collected, with every reserved bale collected and at least one reserved. */
export function checkCanDispatch(f: { status: BlendStatus; progress: CollectionProgress }): Verdict {
  const open = checkBlendTransition("dispatch", f.status);
  if (!open.ok) return open;
  if (f.progress.total === 0) return { ok: false, code: "NOTHING_RESERVED", message: "This blend has no reserved bales" };
  if (!f.progress.complete) return { ok: false, code: "NOT_ALL_COLLECTED", message: `${f.progress.remaining} reserved bale${f.progress.remaining === 1 ? " has" : "s have"} not been collected yet` };
  return { ok: true };
}

// ── the picking instructions ────────────────────────────────────
export interface PickingBale {
  barcode: string;
  grade: string;
  /** The bale's tobacco component, as people name it; null when not classified. */
  component?: string | null;
  /** Already scanned as collected (a reprint of the sheet shows it). */
  collected?: boolean;
  growerNo: string | null;
  lotNo: string | null;
  massKg: string;
  /** Where it is: the deck (row) and bay, and the pallet label at the bottom of the deck. */
  deckCode: string | null;
  bayCode: string | null;
  palletLabel: string | null;
}

/** Location order for walking the warehouse: bay, then deck (D2 before D10), then barcode; bales with no deck last. */
export function sortForPicking<T extends Pick<PickingBale, "barcode" | "deckCode" | "bayCode">>(bales: readonly T[]): T[] {
  return [...bales].sort((a, b) => {
    if (!a.deckCode !== !b.deckCode) return a.deckCode ? -1 : 1;
    if (a.deckCode && b.deckCode) {
      const order = compareDecks({ bayCode: a.bayCode ?? "", code: a.deckCode }, { bayCode: b.bayCode ?? "", code: b.deckCode });
      if (order) return order;
    }
    return a.barcode.localeCompare(b.barcode);
  });
}

export interface CollectionTotals {
  reserved: { bales: number; massKg: string };
  collected: { bales: number; massKg: string };
  outstanding: { bales: number; massKg: string };
}

/** Reserved, collected and still outstanding: bales and kilograms (summed in tenths, so it never drifts). Reserved = collected + outstanding. */
export function collectionTotals(bales: ReadonlyArray<Pick<PickingBale, "massKg" | "collected">>): CollectionTotals {
  const tenths = (m: string) => Math.round(Number(m) * 10);
  const sum = (rows: ReadonlyArray<Pick<PickingBale, "massKg">>) => ({ bales: rows.length, massKg: (rows.reduce((n, b) => n + tenths(b.massKg), 0) / 10).toFixed(1) });
  return { reserved: sum(bales), collected: sum(bales.filter((b) => b.collected)), outstanding: sum(bales.filter((b) => !b.collected)) };
}

export interface PickingSummary {
  bales: number;
  /** Total mass in kg, to one decimal. */
  massKg: string;
  decks: number;
  byGrade: Array<{ grade: string; bales: number; massKg: string }>;
  /** Totals per tobacco component; bales not classified are one group with component null. */
  byComponent: Array<{ component: string | null; bales: number; massKg: string }>;
}

/** Totals for the top of the sheet. Mass is summed in tenths of a kilogram so it never drifts. */
export function pickingSummary(bales: readonly Pick<PickingBale, "grade" | "massKg" | "deckCode" | "bayCode" | "component">[]): PickingSummary {
  const tenths = (m: string) => Math.round(Number(m) * 10);
  const grades = new Map<string, { grade: string; bales: number; tenths: number }>();
  const components = new Map<string, { component: string | null; bales: number; tenths: number }>();
  let total = 0;
  for (const b of bales) {
    total += tenths(b.massKg);
    const g = grades.get(gradeKey(b.grade)) ?? { grade: b.grade, bales: 0, tenths: 0 };
    g.bales += 1;
    g.tenths += tenths(b.massKg);
    grades.set(gradeKey(b.grade), g);
    const ck = componentKey(b.component);
    const c = components.get(ck) ?? { component: ck ? (b.component ?? null) : null, bales: 0, tenths: 0 };
    c.bales += 1;
    c.tenths += tenths(b.massKg);
    components.set(ck, c);
  }
  return {
    bales: bales.length,
    massKg: (total / 10).toFixed(1),
    decks: new Set(bales.filter((b) => b.deckCode).map((b) => `${b.bayCode ?? ""}/${b.deckCode}`)).size,
    byGrade: [...grades.values()].sort((a, b) => gradeKey(a.grade).localeCompare(gradeKey(b.grade))).map((g) => ({ grade: g.grade, bales: g.bales, massKg: (g.tenths / 10).toFixed(1) })),
    byComponent: [...components.entries()]
      .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))) // classified ones A-Z, the unclassified last
      .map(([, c]) => ({ component: c.component, bales: c.bales, massKg: (c.tenths / 10).toFixed(1) })),
  };
}
