import { describe, expect, it } from "vitest";
import { AppError } from "@tobacco/shared";
import { ApiError } from "@/lib/api/client";
import { BRIDGED_MODULES, ERP_MODULES, moduleWarnings, parseApiModules } from "./config";
import { ErpRuleError, toErpError } from "./errors";

describe("switch config (NEXT_PUBLIC_ERP_API_MODULES)", () => {
  it("is empty by default: everything stays on the mock layer", () => {
    expect(parseApiModules(undefined).size).toBe(0);
    expect(parseApiModules("").size).toBe(0);
    expect(parseApiModules("  , ,").size).toBe(0);
  });

  it("selects modules by name (trimmed, case-insensitive) and ignores unknown names", () => {
    expect([...parseApiModules(" Admin , setup,nonsense")].sort()).toEqual(["admin", "setup"]);
  });

  it("'all' turns on every module that has an API", () => {
    expect([...parseApiModules("all")].sort()).toEqual([...ERP_MODULES].sort());
  });
});

describe("moduleWarnings (combinations that behave surprisingly while a neighbour is still on the mock)", () => {
  const w = (raw: string) => moduleWarnings(parseApiModules(raw));

  it("is silent for the default and for consistent sets", () => {
    expect(w("")).toEqual([]);
    expect(w("admin")).toEqual([]);
    expect(w("admin,registers,setup,timb")).toEqual([]);
    expect(w("all")).toEqual([]);
  });

  it("warns that the API needs the admin module for users, roles and selling points", () => {
    expect(w("registers,setup,timb").join(" ")).toMatch(/admin/);
    expect(w("setup").join(" ")).toMatch(/selling points/);
  });

  it("warns that mock TIMB imports would write growers the bridge overwrites", () => {
    expect(w("admin,registers").join(" ")).toMatch(/mock TIMB imports/);
  });

  it("warns that TIMB imports need the registers and setup they fill", () => {
    expect(w("admin,timb").join(" ")).toMatch(/switch 'registers' and 'setup' on/);
  });

  it("warns that the floor block needs admin, registers, setup and timb on with it, and is silent when they are", () => {
    expect(w("admin,registers,setup,floor").join(" ")).toMatch(/'floor'.*switch 'admin', 'registers', 'setup' and 'timb' on/);
    expect(w("floor").join(" ")).toMatch(/'floor'/);
    expect(w("admin,registers,setup,timb,floor")).toEqual([]);
  });
});

describe("toErpError (API error → the error the pages already know how to show)", () => {
  it("rebuilds a catalogue failure as AppError with the verbatim message and the form field", () => {
    const api = new ApiError("PERMISSION_DENIED", "ignored", 403, { key: "PERMISSION_DENIED", params: { permission: "sales.balance" }, field: undefined });
    const e = toErpError(api);
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).key).toBe("PERMISSION_DENIED");
    const withField = toErpError(new ApiError("SCALE_BARCODE_DUPLICATE", "x", 422, { key: "PERMISSION_DENIED", params: {}, field: "scaleBarcode" }));
    expect((withField as AppError).field).toBe("scaleBarcode");
  });

  it("an unknown catalogue key never throws — it falls back to the server's message", () => {
    const e = toErpError(new ApiError("RULE_VIOLATION", "Another user already uses a@b.test", 422, { key: "NOT_A_REAL_KEY", field: "email" }));
    expect(e).toBeInstanceOf(ErpRuleError);
    expect(e.message).toBe("Another user already uses a@b.test");
    expect((e as ErpRuleError).field).toBe("email");
  });

  it("a plain rule failure keeps its prose and field", () => {
    const e = toErpError(new ApiError("RULE_VIOLATION", "Season 2027 already exists", 422, { field: "year" })) as ErpRuleError;
    expect(e).toMatchObject({ message: "Season 2027 already exists", code: "RULE_VIOLATION", status: 422, field: "year" });
  });

  it("a validation failure shows the first field's message against that field", () => {
    const e = toErpError(new ApiError("VALIDATION_FAILED", "Some fields are invalid", 422, [{ path: "email", message: "Enter a valid email address" }, { path: "roleIds", message: "Assign at least one role" }])) as ErpRuleError;
    expect(e.message).toBe("Enter a valid email address");
    expect(e.field).toBe("email");
  });

  it("network and unexpected errors pass through unchanged", () => {
    const net = new ApiError("NETWORK", "Cannot reach the server. Check your connection and try again.", 0);
    expect(toErpError(net).message).toBe("Cannot reach the server. Check your connection and try again.");
    expect(toErpError(new Error("boom")).message).toBe("boom");
    expect(toErpError("text").message).toBe("text");
  });
});

describe("bridged modules", () => {
  it("every bridged module is a switchable module, and TIMB (import jobs, bookings, stop orders) is bridged", () => {
    for (const m of BRIDGED_MODULES) expect(ERP_MODULES).toContain(m);
    expect(BRIDGED_MODULES).toContain("timb");
    expect(BRIDGED_MODULES).toContain("floor");
  });
});
