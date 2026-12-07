import type { ComponentAssignResultDto, StockByGradeDto, TobaccoComponentDto } from "@tobacco/shared";
import { componentKey, gradeKey } from "@tobacco/validation";

/** Select values: Radix selects cannot hold an empty value, so "not chosen" is a word. */
export const NO_CHOICE = "none";
export const ANY_COMPONENT = "any";

/**
 * The components a person may pick: the ones switched on, plus (when editing something that already carries one) that component even if it
 * has since been switched off, so the form never shows a blank for a value it holds.
 */
export function componentChoices(list: readonly TobaccoComponentDto[] | undefined, keep?: string | null): Array<{ value: string; label: string }> {
  const kept = componentKey(keep);
  return (list ?? [])
    .filter((c) => c.active || componentKey(c.code) === kept)
    .map((c) => ({ value: c.code, label: c.active ? c.name : `${c.name} (switched off)` }));
}

/** The name of a component by its code; a code the list no longer has shows as itself; none shows null. */
export function componentNameOf(list: readonly TobaccoComponentDto[] | undefined, code: string | null | undefined): string | null {
  const key = componentKey(code);
  if (!key) return null;
  return (list ?? []).find((c) => componentKey(c.code) === key)?.name ?? (code as string);
}

/**
 * Bales a recipe line can be filled from: the grade AND, when the line names a component, that component. A line with no component can
 * take any bale of the grade, so it counts all of them (classified or not).
 */
export function stockFor(stock: readonly StockByGradeDto[] | undefined, grade: string, component: string | null | undefined): number {
  const want = componentKey(component);
  return (stock ?? []).filter((s) => gradeKey(s.grade) === gradeKey(grade) && (!want || componentKey(s.component) === want)).reduce((n, s) => n + s.available, 0);
}

/** One line for the toast / dialog after a bulk change. */
export function describeAssignResult(r: ComponentAssignResultDto, componentName: string | null): string {
  const what = componentName ? `set to ${componentName}` : "cleared";
  const parts = [`${r.changed} bale${r.changed === 1 ? "" : "s"} ${what}`];
  if (r.unchanged) parts.push(`${r.unchanged} already ${componentName ? `had it` : "had none"}`);
  if (r.skipped.length) parts.push(`${r.skipped.length} left as they were`);
  return parts.join(", ");
}
