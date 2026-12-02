import { describe, expect, it } from "vitest";
import { CODE39_CHARSET } from "./barcode";
import { code39Bars, code39Elements, code39Modules, code39Supports } from "./barcode-code39";

describe("Code 39 elements", () => {
  it("every character in the Code 39 set can be drawn", () => {
    for (const ch of CODE39_CHARSET) expect(code39Supports(ch), ch).toBe(true);
    expect(code39Supports("c")).toBe(false); // lower case is not in the set
    expect(code39Supports("1234 56")).toBe(true);
  });

  it("each character is 9 elements, 3 of them wide: two wide bars and one wide space, or three wide spaces for $ / + %", () => {
    for (const ch of CODE39_CHARSET) {
      const e = code39Elements(ch).slice(10, 19); // skip the start character and the gap
      expect(e).toHaveLength(9);
      const wideBars = e.filter((x, i) => i % 2 === 0 && x.wide).length;
      const wideSpaces = e.filter((x, i) => i % 2 === 1 && x.wide).length;
      expect(wideBars + wideSpaces, ch).toBe(3);
      expect(e.filter((x, i) => x.bar !== (i % 2 === 0)).length, ch).toBe(0); // alternates bar, space, bar …
      if ("$/+%".includes(ch)) expect([wideBars, wideSpaces], ch).toEqual([0, 3]);
      else expect([wideBars, wideSpaces], ch).toEqual([2, 1]);
    }
  });

  it("no two characters share a pattern", () => {
    const seen = new Set<string>();
    for (const ch of CODE39_CHARSET) {
      const p = code39Elements(ch).slice(10, 19).map((e) => (e.wide ? "w" : "n")).join("");
      expect(seen.has(p), ch).toBe(false);
      seen.add(p);
    }
    expect(seen.size).toBe(CODE39_CHARSET.length);
  });

  it("a symbol starts and ends with the * character, with a narrow space between characters", () => {
    const e = code39Elements("A");
    expect(e).toHaveLength(9 + 1 + 9 + 1 + 9);
    const pattern = (from: number) => e.slice(from, from + 9).map((x) => (x.wide ? "w" : "n")).join("");
    expect(pattern(0)).toBe("nwnnwnwnn"); // *
    expect(pattern(10)).toBe("wnnnnwnnw"); // A
    expect(pattern(20)).toBe("nwnnwnwnn"); // *
    expect(e[9]).toEqual({ bar: false, wide: false });
    expect(e[19]).toEqual({ bar: false, wide: false });
  });

  it("refuses a character it cannot draw, and a * inside the data", () => {
    expect(() => code39Elements("a")).toThrow();
    expect(() => code39Elements("A*B")).toThrow();
  });
});

describe("Code 39 width and bars", () => {
  it("the width in modules is the narrow and wide elements added up", () => {
    // each character: 6 narrow + 3 wide; a gap between characters
    expect(code39Modules("A", 3)).toBe(3 * (6 + 3 * 3) + 2);
    expect(code39Modules("A", 2)).toBe(3 * (6 + 3 * 2) + 2);
    expect(code39Modules("AB")).toBeGreaterThan(code39Modules("A"));
  });

  it("the bars are 5 per character, in order, never overlapping, and inside the symbol", () => {
    const bars = code39Bars("C00000001");
    expect(bars).toHaveLength(5 * 11); // 9 data characters + start + stop
    for (let i = 1; i < bars.length; i++) expect(bars[i]!.x).toBeGreaterThanOrEqual(bars[i - 1]!.x + bars[i - 1]!.width);
    const last = bars.at(-1)!;
    expect(last.x + last.width).toBeCloseTo(code39Modules("C00000001"), 5);
    expect(bars[0]!.x).toBe(0);
  });
});
