/**
 * The mock → API switch, module by module (ADR-0011).
 *
 *   NEXT_PUBLIC_ERP_API_MODULES=admin,registers,setup   → those modules run on the real API
 *   NEXT_PUBLIC_ERP_API_MODULES=admin,registers,setup,timb,floor → plus the sale-day floor chain (receiving → dispatch, ONE switch)
 *   NEXT_PUBLIC_ERP_API_MODULES=all                     → every module that has an API
 *   (unset / empty)                                     → today's behaviour: everything on the mock layer, demo user picker
 *
 * The mock layer stays as the fallback until a module's API is verified. Modules without an API yet keep running on the mock
 * and read the API-owned data through the hydration bridge (erp/bridge.tsx).
 */
/**
 * `floor` is ONE composite switch for receiving, tickets, floor summary, data capture, batches, sales, approvals, deductions, stop
 * orders, payments and dispatch: past TIMB the mock operations of each of these write to collections another one owns (a ticket run
 * updates bales, a sale reversal updates bales, tickets and approvals, …), so they cannot be moved one at a time without the
 * hydration bridge overwriting the mock's writes (ADR-0011, "the floor block").
 */
export const ERP_MODULES = ["admin", "registers", "setup", "timb", "floor"] as const;
export type ErpModule = (typeof ERP_MODULES)[number];

/** Modules whose data the bridge copies into the mock store (a module without an entry has no API-owned collections yet). */
export const BRIDGED_MODULES = ["admin", "registers", "setup", "timb", "floor"] as const satisfies readonly ErpModule[];

export function parseApiModules(raw: string | undefined): ReadonlySet<ErpModule> {
  const parts = (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.includes("all")) return new Set(ERP_MODULES);
  return new Set(parts.filter((p): p is ErpModule => (ERP_MODULES as readonly string[]).includes(p)));
}

/**
 * Combinations that run, but give surprising results while a neighbouring module is still on the mock (ADR-0011, "mixed-mode limits").
 * Shown as a console warning at start-up so a mis-configured environment is noticed.
 */
export function moduleWarnings(api: ReadonlySet<ErpModule>): string[] {
  const out: string[] = [];
  if (api.size > 0 && !api.has("admin")) out.push("Users, roles, settings and reference data come from the 'admin' module — switch it on too, or the sign-in has no users to resolve.");
  if (api.has("registers") && !api.has("timb")) out.push("'registers' is on the API but 'timb' is not: mock TIMB imports create growers/creditors in the mock store that the bridge overwrites on the next refresh. Do not import on the mock while 'registers' is on the API.");
  if (api.has("setup") && !api.has("admin")) out.push("'setup' needs the selling points of the 'admin' module.");
  if (api.has("timb") && !(api.has("registers") && api.has("setup"))) out.push("'timb' imports growers, creditors and bookings: switch 'registers' and 'setup' on with it.");
  if (api.has("floor") && !(api.has("admin") && api.has("registers") && api.has("setup") && api.has("timb"))) out.push("'floor' (receiving → dispatch) reads growers, bookings, sale dates, stop orders and the selling points: switch 'admin', 'registers', 'setup' and 'timb' on with it.");
  return out;
}

/** Resolved at build time (NEXT_PUBLIC_*). */
export const ERP_API_MODULES: ReadonlySet<ErpModule> = parseApiModules(process.env.NEXT_PUBLIC_ERP_API_MODULES);

if (typeof window !== "undefined") for (const w of moduleWarnings(ERP_API_MODULES)) console.warn(`[erp] ${w}`);

export const isErpApi = (module: ErpModule): boolean => ERP_API_MODULES.has(module);

/**
 * True when ANY module runs on the API. Real sign-in is then required (the API needs a bearer token), the demo user picker is
 * hidden, and the mock database is kept under its own storage key so demo state and API-backed state never mix.
 */
export const anyErpApi: boolean = ERP_API_MODULES.size > 0;
