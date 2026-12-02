import { z } from "zod";
import { yymmdd, type DeliveryNoteState, type MessageKey } from "@tobacco/shared";
import { findRepeatedGroupLot, validateGroup, validateLot } from "../rules";
import { reasonSchema, transporterNoteFormSchema } from "../schemas";

/**
 * Receiving (Manual 03) — the PURE rules: lot ordering, the booking check, the order in which completing a delivery checks things,
 * the eject rule, and the request schemas. No I/O: the service loads the records and applies the decision.
 * Port of apps/web/src/mock/domain/receiving.ts with the same rules and messages.
 */

/** A rule that failed: the catalogue key and its parameters (the service turns it into the verbatim message). */
export interface RuleFailure {
  key: MessageKey;
  params?: Record<string, string | number>;
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

// ── lot ordering ────────────────────────────────────────────────
/** Numeric sort key for lots like "3" or "12/3". */
export const lotKey = (lot: string): number[] => lot.split("/").map((p) => Number(p));

export function compareGroupLot(a: { group: number; lot: string }, b: { group: number; lot: string }): number {
  if (a.group !== b.group) return a.group - b.group;
  const ka = lotKey(a.lot);
  const kb = lotKey(b.lot);
  for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
    const d = (ka[i] ?? -1) - (kb[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

// ── adding a grower to a transporter note ───────────────────────
/** The sale day/month default to the active sale date's; "change them only if you are told to" (Manual 03). */
export function sellDateFor(saleDate: string, saleDay?: number, saleMonth?: number): { saleDay: number; saleMonth: number; sellDate: string } {
  const year = Number(saleDate.slice(0, 4));
  const day = saleDay ?? Number(saleDate.slice(8, 10));
  const month = saleMonth ?? Number(saleDate.slice(5, 7));
  return { saleDay: day, saleMonth: month, sellDate: `${year}-${pad(month, 2)}-${pad(day, 2)}` };
}

export interface BookingCheck {
  declared: number;
  booked: number;
  /** True when more bales are declared than booked. */
  short: boolean;
  /** `blocked`: the policy refuses the line; otherwise `short` is only a warning. Whether a shortfall blocks is not documented (UQ-09). */
  blocked: boolean;
  params: { grower: string; declared: number; booked: number; unbooked: number };
}

/** "Receiving and balancing check the bales delivered against these bookings" (Manual 02). */
export function checkBookings(input: { growerNo: string; booked: number; alreadyDeclared: number; bales: number; policy: "WARN" | "BLOCK" }): BookingCheck {
  const declared = input.alreadyDeclared + input.bales;
  const short = declared > input.booked;
  return { declared, booked: input.booked, short, blocked: short && input.policy === "BLOCK", params: { grower: input.growerNo, declared, booked: input.booked, unbooked: declared - input.booked } };
}

// ── completing the transporter note ─────────────────────────────
/**
 * One grower delivery note per grower. Numbering: GDNs are created in REVERSE of the order the growers were added — the documented
 * run gave V100061 (added second) GDN0000004 and V100060 (added first) GDN0000005. The reason is not documented (UQ-26).
 */
export const gdnCreationOrder = <T>(lines: readonly T[]): T[] => [...lines].reverse();

// ── completing a grower's delivery ──────────────────────────────
/** Manual 03 Step 5, in the manual's order: tally, groups, lots, then a repeated group + lot. `null` = may complete. */
export function checkDeliveryComplete(bales: ReadonlyArray<{ group: number; lot: string }>, declared: number): RuleFailure | null {
  if (bales.length < declared) return { key: "TALLY_LESS" };
  if (bales.length > declared) return { key: "TALLY_GREATER" };
  for (const b of bales) {
    const g = validateGroup(b.group);
    if (!g.ok && g.key) return { key: g.key };
  }
  for (const b of bales) {
    const l = validateLot(b.lot);
    if (!l.ok && l.key) return { key: l.key };
  }
  const repeat = findRepeatedGroupLot(bales as Array<{ group: number; lot: string }>);
  return repeat === null ? null : { key: "GROUP_LOT_REPEATED", params: { line: repeat } };
}

/** The highest and lowest lot (by the first lot number) recorded when a delivery closes. */
export function lotRange(bales: ReadonlyArray<{ lot: string }>): { highest: number; lowest: number } {
  const lots = bales.map((b) => lotKey(b.lot)[0] ?? 0);
  return { highest: Math.max(...lots), lowest: Math.min(...lots) };
}

// ── ejecting a bale ─────────────────────────────────────────────
export type EjectDecision = { ok: true; reopen: boolean } | { ok: false; message: string };

/**
 * Whether ejecting needs approval, and whether a CLOSED delivery may be reopened, is not documented (UQ-17). Rule used: allowed on an
 * Open delivery; on a Tickets Printing delivery only if no ticket barcodes are allocated yet (the delivery reopens, because its tally
 * no longer matches); never once barcodes are confirmed — reverse printing first.
 */
export function planEject(input: { state: DeliveryNoteState; docNo: string; hasTicketBarcodes: boolean }): EjectDecision {
  if (input.state === "OPEN") return { ok: true, reopen: false };
  if (input.state === "TICKETS_PRINTING") {
    if (input.hasTicketBarcodes) return { ok: false, message: "Ticket barcodes are already allocated for this delivery. Reverse/re-allocate them before ejecting a bale (UQ-17)." };
    return { ok: true, reopen: true };
  }
  return { ok: false, message: `Delivery ${input.docNo} is ${input.state === "CHECKED" ? "Checked" : "Laid"}; its tickets are confirmed. Reverse printing status first (UQ-17).` };
}

// ── the simulated scale (development only) ──────────────────────
/** Scale barcode = yymmdd + a 4-digit running number (e.g. 2609170001). */
export const scaleBarcodeFor = (today: string, n: number): string => `${yymmdd(today)}${pad(n, 4)}`;
/** A plausible bale mass for the simulator: 80–129 kg, deterministic in `n`. */
export const simulatedMass = (n: number): number => 80 + ((n * 37) % 50);

// ── request schemas ─────────────────────────────────────────────
export const transporterNoteBodySchema = transporterNoteFormSchema;
export type TransporterNoteBody = z.output<typeof transporterNoteBodySchema>;

export const addGrowerBodySchema = z.object({
  growerNo: z.string().trim().min(1, "Grower number is required").max(20),
  location: z.string().trim().min(1, "Location is required").max(10),
  bales: z.number({ error: "Number of bales must be a whole number of 1 or more." }).int("Number of bales must be a whole number of 1 or more.").min(1, "Number of bales must be a whole number of 1 or more.").max(100_000),
  saleDay: z.number().int().min(1).max(31).optional(),
  saleMonth: z.number().int().min(1).max(12).optional(),
});
export type AddGrowerBody = z.infer<typeof addGrowerBodySchema>;

export const removeGrowerBodySchema = z.object({ index: z.number().int().min(0).max(100_000) });

export const captureBaleBodySchema = z.object({
  scaleBarcode: z.string().trim().min(1, "Scale barcode is required").max(20),
  growerNo: z.string().trim().min(1, "Grower number is required").max(20),
  /** Number or numeric text — the rule's own message ("Group # …") is what the clerk sees when it is wrong. */
  group: z.union([z.number(), z.string().max(20)]),
  lot: z.string().max(40),
});
export type CaptureBaleBody = z.infer<typeof captureBaleBodySchema>;

export const completeDeliveryBodySchema = z.object({ growerNo: z.string().trim().min(1, "Grower number is required").max(20), gdnId: z.string().trim().min(1).max(60).optional() });
export type CompleteDeliveryBody = z.infer<typeof completeDeliveryBodySchema>;

export const ejectBaleBodySchema = z.object({ scaleBarcode: z.string().trim().min(1, "Scale barcode is required").max(20), reason: reasonSchema.shape.reason });
export type EjectBaleBody = z.infer<typeof ejectBaleBodySchema>;

export const weighBodySchema = z.object({ mass: z.number().min(1).max(2000).optional() });
export type WeighBody = z.infer<typeof weighBodySchema>;
