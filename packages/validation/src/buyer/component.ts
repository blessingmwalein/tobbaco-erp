import { z } from "zod";
import { uuidSchema } from "./common";
import type { Verdict } from "./shortfall";

/**
 * Tobacco components: the PURE rules (no I/O). A component (Lamina, Fines, Short Stems, Long Stems, Mixed Stem by default) classifies a
 * bale next to its buyer grade and TIMB grade. It is assigned when the bale is received or registered in the warehouse, can be changed by
 * an authorised user (every change is audited), and decides which bales a blend line may draw on. The LIST of components is the company's
 * to configure: nothing here attaches a processing rule, a ratio or a yield to a component.
 */

/** Components compare by code, ignoring case and spaces at the ends; "no component" is the empty key. */
export const componentKey = (code: string | null | undefined): string => (code ?? "").trim().toUpperCase();

/** "Short Stems" → "SHORT_STEMS": the code a component gets when only its name is given. */
export function componentCodeFromName(name: string): string {
  return name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
}

const CODE = /^[A-Z][A-Z0-9_]{0,29}$/;
const codeSchema = z.string().trim().transform((v) => v.toUpperCase().replace(/[\s-]+/g, "_")).refine((v) => CODE.test(v), "Use letters, numbers and underscores (start with a letter, 30 at most)");

// ── request bodies ──────────────────────────────────────────────
export const createComponentSchema = z
  .object({
    name: z.string({ error: "Name the component" }).trim().min(1, "Name the component").max(60),
    /** Optional: made from the name when left out. Fixed once created. */
    code: codeSchema.optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  })
  .transform((v) => ({ ...v, code: v.code ?? componentCodeFromName(v.name) }))
  .refine((v) => CODE.test(v.code), { path: ["name"], message: "Use letters or numbers in the name" });
export type CreateComponentInput = z.output<typeof createComponentSchema>;

/** The code never changes (bales and blend lines store it): rename, reorder or switch off. */
export const updateComponentSchema = z.object({
  name: z.string().trim().min(1, "Name the component").max(60).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  active: z.boolean().optional(),
});
export type UpdateComponentInput = z.output<typeof updateComponentSchema>;

/** Set (or clear, with null) the component of up to 500 bales at once. */
export const assignComponentSchema = z.object({
  baleIds: z.array(uuidSchema).min(1, "Choose at least one bale").max(500, "At most 500 bales at a time"),
  component: codeSchema.nullable(),
  reason: z.string().trim().max(500).optional().transform((v) => (v ? v : undefined)),
});
export type AssignComponentInput = z.output<typeof assignComponentSchema>;

/** Component filter for bale lists: a code, or "NONE" for bales not classified yet. */
export const NO_COMPONENT = "NONE";

// ── rules ───────────────────────────────────────────────────────
/** Is this a component the company can assign now? Clearing (null) is always allowed. */
export function checkComponentChoice(code: string | null | undefined, components: ReadonlyArray<{ code: string; name: string; active: boolean }>): Verdict {
  const key = componentKey(code);
  if (!key) return { ok: true };
  const found = components.find((c) => componentKey(c.code) === key);
  if (!found) return { ok: false, code: "UNKNOWN_COMPONENT", message: `"${code}" is not one of this company's tobacco components` };
  if (!found.active) return { ok: false, code: "COMPONENT_INACTIVE", message: `${found.name} is switched off: switch it on before assigning it` };
  return { ok: true };
}

export interface ComponentChangeFacts {
  /** Bale status (a superseded bale was replaced by a processed one and is not classified any more). */
  status: string;
  /** The component to set (null clears it). */
  next: string | null;
  /** The blend holding the bale right now, and the component its line asked for (null = any). */
  reservation: { blendReference: string; lineComponent: string | null; lineComponentLabel?: string | null } | null;
}

/** May this bale's component change? Not while a blend holds it for a different component: the blend's recipe would no longer be true. */
export function checkComponentChange(f: ComponentChangeFacts): Verdict {
  if (f.status === "SUPERSEDED") return { ok: false, code: "BALE_SUPERSEDED", message: "That bale was replaced by a processed bale: classify the new one instead" };
  const needs = componentKey(f.reservation?.lineComponent);
  if (f.reservation && needs && needs !== componentKey(f.next)) {
    return { ok: false, code: "BALE_RESERVED_FOR_COMPONENT", message: `That bale is held for ${f.reservation.blendReference} as ${f.reservation.lineComponentLabel ?? f.reservation.lineComponent}: swap it out of the blend first` };
  }
  return { ok: true };
}

/** How a component shows next to a grade: "L4OMA · Lamina", or just the grade when none is asked for. */
export const gradeWithComponent = (grade: string, componentLabel: string | null | undefined): string => (componentLabel ? `${grade} · ${componentLabel}` : grade);
