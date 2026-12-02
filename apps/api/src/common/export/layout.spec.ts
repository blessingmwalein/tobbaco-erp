import { balanceWidths, letterheadDetailLines, wrapToWidth } from "./layout";

/** One unit per character: the width of a string is its length, so the rules can be checked by counting. */
const chars = (t: string) => t.length;

describe("wrapToWidth", () => {
  it("keeps a short text on one line", () => {
    expect(wrapToWidth("fell off at the gate", 40, chars)).toEqual(["fell off at the gate"]);
  });

  it("breaks at spaces", () => {
    expect(wrapToWidth("fell off the truck at the weighbridge", 16, chars)).toEqual(["fell off the", "truck at the", "weighbridge"]);
  });

  it("collapses runs of whitespace and newlines", () => {
    expect(wrapToWidth("a   b\n\nc", 10, chars)).toEqual(["a b c"]);
  });

  it("an empty text is one blank line", () => {
    expect(wrapToWidth("", 10, chars)).toEqual([""]);
    expect(wrapToWidth("   ", 10, chars)).toEqual([""]);
  });

  it("cuts a word that is wider than the column", () => {
    const lines = wrapToWidth("ABCDEFGHIJKLMNOP", 6, chars);
    expect(lines.every((l) => l.length <= 6)).toBe(true);
    expect(lines.join("")).toBe("ABCDEFGHIJKLMNOP");
  });

  it("a long word after a short one starts on its own line", () => {
    expect(wrapToWidth("ab ABCDEFGHIJ", 6, chars)).toEqual(["ab", "ABCDEF", "GHIJ"]);
  });

  it("ends with an ellipsis when it needs more lines than allowed", () => {
    const lines = wrapToWidth("one two three four five six seven eight", 9, chars, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith("...")).toBe(true);
    expect(lines.every((l) => l.length <= 9)).toBe(true);
  });

  it("does not add an ellipsis when it fits in the allowed lines", () => {
    expect(wrapToWidth("one two three", 9, chars, 2)).toEqual(["one two", "three"]);
  });
});

describe("balanceWidths", () => {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  it("is proportional to the weights when every minimum is met", () => {
    const w = balanceWidths([1, 3], [5, 5], 100);
    expect(w[0]).toBeCloseTo(25);
    expect(w[1]).toBeCloseTo(75);
  });

  it("lifts a narrow column to its minimum and takes the space from the wide ones", () => {
    const w = balanceWidths([1, 1, 8], [30, 30, 30], 200);
    expect(w[0]).toBeGreaterThanOrEqual(30 - 0.001);
    expect(w[1]).toBeGreaterThanOrEqual(30 - 0.001);
    expect(sum(w)).toBeCloseTo(200);
    expect(w[2]).toBeCloseTo(140);
  });

  it("always adds up to the total", () => {
    for (const mins of [[10, 10, 10], [50, 5, 5], [40, 40, 40]]) expect(sum(balanceWidths([1, 2, 3], mins, 150))).toBeCloseTo(150);
  });

  it("shrinks the minimums evenly when they cannot all fit", () => {
    const w = balanceWidths([1, 1], [100, 100], 100);
    expect(w[0]).toBeCloseTo(50);
    expect(sum(w)).toBeCloseTo(100);
  });

  it("handles no columns", () => {
    expect(balanceWidths([], [], 100)).toEqual([]);
  });
});

describe("letterheadDetailLines", () => {
  it("is empty for a name-only letterhead", () => {
    expect(letterheadDetailLines({ name: "MOROZ TOBACCO" })).toEqual([]);
  });

  it("gives address, contact, then tax and registration numbers", () => {
    expect(letterheadDetailLines({ name: "X", address: "12 Samora Machel Ave,\nHarare", phone: "+263 77 000 0001", email: "office@moroz.test", taxNo: "10012345", registrationNo: "DEMO-MZ-001" })).toEqual([
      "12 Samora Machel Ave, Harare",
      "Tel +263 77 000 0001  ·  office@moroz.test",
      "Tax No 10012345  ·  Reg No DEMO-MZ-001",
    ]);
  });

  it("leaves out the parts that are not filled in", () => {
    expect(letterheadDetailLines({ name: "X", email: "a@b.test", taxNo: "  " })).toEqual(["a@b.test"]);
    expect(letterheadDetailLines({ name: "X", registrationNo: "R1" })).toEqual(["Reg No R1"]);
  });
});
