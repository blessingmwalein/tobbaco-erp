import type { Letterhead } from "./types";

/** Measures text in the unit the page uses (PDF points). Injected so the layout rules are testable without a font. */
export type Measure = (text: string) => number;

/**
 * Break `text` into lines no wider than `maxWidth`: at spaces where possible, inside a word that is wider than the column on its own,
 * and with an ellipsis on the last line when `maxLines` is not enough. Never returns an empty list (an empty cell is one blank line).
 */
export function wrapToWidth(text: string, maxWidth: number, measure: Measure, maxLines = Infinity): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let line = "";
  const push = (l: string) => lines.push(l);
  for (let word of words) {
    // a word wider than the column is cut into pieces that fit
    while (measure(word) > maxWidth && word.length > 1) {
      let cut = word.length - 1;
      while (cut > 1 && measure(word.slice(0, cut)) > maxWidth) cut -= 1;
      if (line) {
        push(line);
        line = "";
      }
      push(word.slice(0, cut));
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next) > maxWidth) {
      push(line);
      line = word;
    } else line = next;
  }
  if (line) push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1]!;
  while (last.length > 1 && measure(`${last}...`) > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}...`;
  return kept;
}

/**
 * Column widths for a table: proportional to `weights`, but never narrower than `mins` (so a header word is not cut in half) as long as
 * the minimums fit on the page. Columns that are wider than their minimum give up space to the ones that are not. Sums to `total`.
 */
export function balanceWidths(weights: readonly number[], mins: readonly number[], total: number): number[] {
  const n = weights.length;
  if (n === 0) return [];
  const sumW = weights.reduce((a, b) => a + b, 0) || 1;
  const widths = weights.map((w) => (total * w) / sumW);
  const sumMin = mins.reduce((a, b) => a + b, 0);
  if (sumMin >= total) {
    // the minimums alone do not fit: shrink them evenly (words will be broken, which beats running off the page)
    return mins.map((m) => (total * m) / (sumMin || 1));
  }
  for (let pass = 0; pass < n; pass++) {
    const deficit = widths.reduce((d, w, i) => d + Math.max(0, mins[i]! - w), 0);
    if (deficit < 0.001) break;
    const spare = widths.reduce((s, w, i) => s + Math.max(0, w - mins[i]!), 0);
    for (let i = 0; i < n; i++) {
      const w = widths[i]!;
      if (w < mins[i]!) widths[i] = mins[i]!;
      else widths[i] = w - ((w - mins[i]!) / (spare || 1)) * deficit;
    }
  }
  return widths;
}

/** The lines under the company name on a letterhead: address, contact, then tax / registration numbers. Empty parts are left out. */
export function letterheadDetailLines(lh: Letterhead): string[] {
  const clean = (v: string | null | undefined) => (v ? v.replace(/,?\s*[\r\n]+\s*/g, ", ").replace(/\s+/g, " ").trim() : "");
  const contact = [clean(lh.phone) ? `Tel ${clean(lh.phone)}` : "", clean(lh.email)].filter(Boolean).join("  ·  ");
  const ids = [clean(lh.taxNo) ? `Tax No ${clean(lh.taxNo)}` : "", clean(lh.registrationNo) ? `Reg No ${clean(lh.registrationNo)}` : ""].filter(Boolean).join("  ·  ");
  return [clean(lh.address), contact, ids].filter(Boolean);
}
