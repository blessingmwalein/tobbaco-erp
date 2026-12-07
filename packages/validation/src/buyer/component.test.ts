import { describe, expect, it } from "vitest";
import {
  assignComponentSchema,
  checkComponentChange,
  checkComponentChoice,
  componentCodeFromName,
  componentKey,
  createComponentSchema,
  gradeWithComponent,
  updateComponentSchema,
} from "./component";

const id = "11111111-1111-4111-8111-111111111111";
const list = [
  { code: "LAMINA", name: "Lamina", active: true },
  { code: "FINES", name: "Fines", active: false },
];

describe("component codes", () => {
  it("compares by code, ignoring case and the spaces at the ends; no component is the empty key", () => {
    expect(componentKey(" lamina ")).toBe("LAMINA");
    expect(componentKey(null)).toBe("");
    expect(componentKey(undefined)).toBe("");
  });

  it("makes a code from a name", () => {
    expect(componentCodeFromName("Short Stems")).toBe("SHORT_STEMS");
    expect(componentCodeFromName("  Mixed-Stem (dry) ")).toBe("MIXED_STEM_DRY");
    expect(componentCodeFromName("%%")).toBe("");
  });

  it("shows a component next to its grade", () => {
    expect(gradeWithComponent("L4OMA", "Lamina")).toBe("L4OMA · Lamina");
    expect(gradeWithComponent("L4OMA", null)).toBe("L4OMA");
  });
});

describe("configuring the list", () => {
  it("a new component needs a name; its code is made from the name unless given", () => {
    expect(createComponentSchema.parse({ name: " Short Stems " })).toMatchObject({ name: "Short Stems", code: "SHORT_STEMS" });
    expect(createComponentSchema.parse({ name: "Scraps", code: "scrap-bin" }).code).toBe("SCRAP_BIN");
    expect(createComponentSchema.safeParse({ name: "" }).success).toBe(false);
    expect(createComponentSchema.safeParse({ name: "123" }).success).toBe(false); // a code starts with a letter
    expect(createComponentSchema.safeParse({ name: "Ok", code: "9x" }).success).toBe(false);
    expect(createComponentSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
  });

  it("an edit changes the name, order or switch, never the code", () => {
    expect(updateComponentSchema.parse({ name: "Fine cut", active: false, sortOrder: 7, code: "NEW" })).toEqual({ name: "Fine cut", active: false, sortOrder: 7 });
    expect(updateComponentSchema.safeParse({ name: "" }).success).toBe(false);
  });
});

describe("assigning a component to bales", () => {
  it("takes up to 500 bales and a component, or null to clear it", () => {
    expect(assignComponentSchema.parse({ baleIds: [id], component: "lamina" }).component).toBe("LAMINA");
    expect(assignComponentSchema.parse({ baleIds: [id], component: null }).component).toBeNull();
    expect(assignComponentSchema.safeParse({ baleIds: [], component: "LAMINA" }).success).toBe(false);
    expect(assignComponentSchema.safeParse({ baleIds: Array(501).fill(id), component: "LAMINA" }).success).toBe(false);
    expect(assignComponentSchema.safeParse({ baleIds: ["nope"], component: "LAMINA" }).success).toBe(false);
    expect(assignComponentSchema.safeParse({ baleIds: [id] }).success).toBe(false); // say which, or null to clear
  });

  it("only a component the company has, and has switched on, can be assigned; clearing is always allowed", () => {
    expect(checkComponentChoice("lamina", list)).toEqual({ ok: true });
    expect(checkComponentChoice(null, list)).toEqual({ ok: true });
    expect(checkComponentChoice("", list)).toEqual({ ok: true });
    const unknown = checkComponentChoice("DUST", list);
    expect(!unknown.ok && unknown.code).toBe("UNKNOWN_COMPONENT");
    const off = checkComponentChoice("FINES", list);
    expect(!off.ok && off.code).toBe("COMPONENT_INACTIVE");
    expect(!off.ok && off.message).toContain("Fines");
  });

  it("a bale held by a blend for a component keeps that component", () => {
    const held = { blendReference: "BLD-MZ-2026-0001", lineComponent: "LAMINA", lineComponentLabel: "Lamina" };
    const v = checkComponentChange({ status: "IN_STOCK", next: "FINES", reservation: held });
    expect(!v.ok && v.code).toBe("BALE_RESERVED_FOR_COMPONENT");
    expect(!v.ok && v.message).toContain("BLD-MZ-2026-0001");
    expect(checkComponentChange({ status: "IN_STOCK", next: null, reservation: held }).ok).toBe(false);
    expect(checkComponentChange({ status: "IN_STOCK", next: "lamina", reservation: held }).ok).toBe(true); // unchanged in effect
  });

  it("a bale held by a line that takes any component, or by no blend, can change", () => {
    expect(checkComponentChange({ status: "IN_STOCK", next: "FINES", reservation: { blendReference: "B", lineComponent: null } }).ok).toBe(true);
    expect(checkComponentChange({ status: "IN_STOCK", next: "FINES", reservation: null }).ok).toBe(true);
    expect(checkComponentChange({ status: "EXPECTED", next: "FINES", reservation: null }).ok).toBe(true); // may be set before it is received
  });

  it("a bale replaced by a processed one is not classified any more", () => {
    const v = checkComponentChange({ status: "SUPERSEDED", next: "FINES", reservation: null });
    expect(!v.ok && v.code).toBe("BALE_SUPERSEDED");
  });
});
