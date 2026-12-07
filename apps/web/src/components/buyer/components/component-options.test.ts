import { describe, expect, it } from "vitest";
import type { StockByGradeDto, TobaccoComponentDto } from "@tobacco/shared";
import { componentChoices, componentNameOf, describeAssignResult, stockFor } from "./component-options";

const c = (code: string, name: string, active = true): TobaccoComponentDto => ({ id: code, code, name, sortOrder: 1, active, bales: 0 });
const list = [c("LAMINA", "Lamina"), c("FINES", "Fines", false), c("MIXED_STEM", "Mixed Stem")];
const s = (grade: string, component: string | null, available: number): StockByGradeDto => ({ grade, component, componentName: component, available });

describe("component choices", () => {
  it("offers the components that are switched on", () => {
    expect(componentChoices(list).map((o) => o.value)).toEqual(["LAMINA", "MIXED_STEM"]);
    expect(componentChoices(undefined)).toEqual([]);
  });

  it("keeps the one a bale already has, even when switched off, and says so", () => {
    expect(componentChoices(list, " fines ")).toContainEqual({ value: "FINES", label: "Fines (switched off)" });
  });

  it("names a component by its code; an unknown code shows as itself, none as null", () => {
    expect(componentNameOf(list, "lamina")).toBe("Lamina");
    expect(componentNameOf(list, "DUST")).toBe("DUST");
    expect(componentNameOf(list, null)).toBeNull();
    expect(componentNameOf(list, "")).toBeNull();
  });
});

describe("what a recipe line can be filled from", () => {
  const stock = [s("L4OMA", "LAMINA", 10), s("L4OMA", "FINES", 4), s("L4OMA", null, 3), s("L3OK", "LAMINA", 7)];

  it("a line with a component counts only that grade and component", () => {
    expect(stockFor(stock, "l4oma", "LAMINA")).toBe(10);
    expect(stockFor(stock, "L4OMA", "FINES")).toBe(4);
    expect(stockFor(stock, "L4OMA", "SHORT_STEMS")).toBe(0);
  });

  it("a line with no component counts every bale of the grade, classified or not", () => {
    expect(stockFor(stock, "L4OMA", null)).toBe(17);
    expect(stockFor(stock, "L4OMA", undefined)).toBe(17);
    expect(stockFor(stock, "L9", null)).toBe(0);
    expect(stockFor(undefined, "L4OMA", null)).toBe(0);
  });
});

describe("the sentence after a bulk change", () => {
  it("says what changed, what already had it and what was left alone", () => {
    expect(describeAssignResult({ component: "LAMINA", changed: 3, unchanged: 1, skipped: [{ barcode: "X", code: "BALE_RESERVED_FOR_COMPONENT", message: "m" }] }, "Lamina")).toBe("3 bales set to Lamina, 1 already had it, 1 left as they were");
    expect(describeAssignResult({ component: null, changed: 1, unchanged: 0, skipped: [] }, null)).toBe("1 bale cleared");
  });
});
