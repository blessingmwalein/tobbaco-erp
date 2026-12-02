import { describe, expect, it } from "vitest";
import { computeEffectivePermissions } from "./rbac";
import { ROLES } from "./roles";
import { documentedSettingsDefaults, SETTING_DEFS, SETTING_KEYS } from "./settings-registry";

const user = (over: Partial<Parameters<typeof computeEffectivePermissions>[0] & object> = {}) => ({
  active: true,
  roleIds: ["receiving-clerk"],
  permissionOverrides: { grant: [] as never[], deny: [] as never[] },
  ...over,
});

describe("computeEffectivePermissions (shared by the API, the web app and the mock)", () => {
  const receiving = ROLES.find((r) => r.id === "receiving-clerk")!;

  it("is the union of the user's roles", () => {
    const set = computeEffectivePermissions(user({ roleIds: ["receiving-clerk", "ticket-clerk"] }), ROLES);
    for (const p of receiving.permissions) expect(set.has(p)).toBe(true);
    expect(set.has("tickets.print")).toBe(true);
  });

  it("applies grants, then denies (deny wins)", () => {
    const set = computeEffectivePermissions(user({ permissionOverrides: { grant: ["audit.view"] as never[], deny: ["receiving.capture-bale", "audit.view"] as never[] } }), ROLES);
    expect(set.has("audit.view")).toBe(false);
    expect(set.has("receiving.capture-bale")).toBe(false);
    expect(set.has("receiving.view")).toBe(true);
  });

  it("an inactive user holds nothing; an unknown role contributes nothing; no user holds nothing", () => {
    expect(computeEffectivePermissions(user({ active: false }), ROLES).size).toBe(0);
    expect(computeEffectivePermissions(user({ roleIds: ["ghost"] }), ROLES).size).toBe(0);
    expect(computeEffectivePermissions(undefined, ROLES).size).toBe(0);
  });
});

describe("settings registry", () => {
  it("has a definition for every editable key and defaults that are complete", () => {
    expect(SETTING_DEFS.map((d) => d.key).sort()).toEqual(Object.keys(documentedSettingsDefaults()).sort());
    expect(new Set(SETTING_KEYS).size).toBe(SETTING_KEYS.length);
  });

  it("flags the business rules that nobody has confirmed with their open question", () => {
    const uq = Object.fromEntries(SETTING_DEFS.map((d) => [d.key, d.unverified?.uq]));
    expect(uq).toMatchObject({ localCurrencyCode: "UQ-04", unbookedPolicy: "UQ-09", approvalRequiredFor: "UQ-06", requireDifferentBatchUser: "UQ-21" });
  });

  it("the documented defaults are fresh copies (callers can mutate them safely)", () => {
    documentedSettingsDefaults().rejectedSaleCodes.push("ZZ");
    expect(documentedSettingsDefaults().rejectedSaleCodes).toEqual(["RO", "RH", "CO"]);
  });
});
