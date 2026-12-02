import { CODE39_CHARSET } from "./barcode";

/**
 * Code 39 symbol drawing. Each character is 9 elements, alternating bar and space, starting with a bar (5 bars, 4 spaces); exactly 3 of the 9
 * are wide ("w") and the rest narrow ("n"). A symbol is `*` + the data + `*`, with one narrow space between characters. This is the standard
 * pattern table; the encoding is pure so a PDF, a canvas or an SVG can all draw the same bars.
 */
const PATTERNS: Record<string, string> = {
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw", "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
  A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn", F: "nnwnwwnnn", G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn",
  K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww", O: "wnnnwnnwn", P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn", S: "nnwnnnwwn", T: "nnnnwnwwn",
  U: "wwnnnnnnw", V: "nwwnnnnnw", W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn", Z: "nwwnwnnnn",
  "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn", "*": "nwnnwnwnn", $: "nwnwnwnnn", "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn",
};

export interface Code39Element {
  /** A bar (printed) or a space (blank). */
  bar: boolean;
  wide: boolean;
}

export const code39Supports = (text: string): boolean => [...text].every((c) => CODE39_CHARSET.includes(c) && c in PATTERNS);

/** The elements of a Code 39 symbol for `data` (start and stop characters added). Throws for a character the set does not have. */
export function code39Elements(data: string): Code39Element[] {
  const out: Code39Element[] = [];
  const chars = ["*", ...data, "*"];
  chars.forEach((ch, i) => {
    const pattern = PATTERNS[ch];
    if (!pattern || (ch === "*" && i > 0 && i < chars.length - 1)) throw new Error(`"${ch}" cannot be printed in Code 39`);
    if (i > 0) out.push({ bar: false, wide: false }); // the narrow space between characters
    [...pattern].forEach((w, k) => out.push({ bar: k % 2 === 0, wide: w === "w" }));
  });
  return out;
}

/** Width of the symbol in narrow modules, for a wide-to-narrow ratio (2 to 3; 2.5 is the usual). */
export function code39Modules(data: string, ratio = 2.5): number {
  return code39Elements(data).reduce((n, e) => n + (e.wide ? ratio : 1), 0);
}

/** The bars as [x, width] pairs in narrow modules from the left edge — what a drawing routine needs. */
export function code39Bars(data: string, ratio = 2.5): Array<{ x: number; width: number }> {
  const bars: Array<{ x: number; width: number }> = [];
  let x = 0;
  for (const e of code39Elements(data)) {
    const width = e.wide ? ratio : 1;
    if (e.bar) bars.push({ x, width });
    x += width;
  }
  return bars;
}
