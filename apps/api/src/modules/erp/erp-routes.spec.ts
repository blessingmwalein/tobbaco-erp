import "reflect-metadata";
import { readdirSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";
import { ALL_PERMISSIONS } from "@tobacco/shared";
import { PRINCIPAL_TYPE_KEY, STAFF_PERMISSIONS_KEY } from "../../common/decorators";
import { ErpModule } from "./erp.module";

/**
 * The route sweep for the internal ERP (Phase 11 hardening). Every handler under `erp/**` is listed from the controllers' own metadata
 * and checked against the rules the global AuthGuard relies on, so a route added without them fails here instead of shipping open:
 *
 *  1. every route is STAFF-only — a handler with no principal type would accept a Buyer Portal token too;
 *  2. every permission key a route names is a real one (a typo would make the route unreachable, or worse, never match);
 *  3. every route that WRITES (POST/PUT/PATCH/DELETE) names a permission — except the short, reasoned list below;
 *  4. every route that names no permission is on the list of "any signed-in staff user" routes, each with the reason it is open.
 */
type Route = { controller: string; method: string; verb: string; path: string; permissions: string[]; principal: string | undefined };

const VERB = { [RequestMethod.GET]: "GET", [RequestMethod.POST]: "POST", [RequestMethod.PUT]: "PUT", [RequestMethod.DELETE]: "DELETE", [RequestMethod.PATCH]: "PATCH", [RequestMethod.ALL]: "ALL", [RequestMethod.OPTIONS]: "OPTIONS", [RequestMethod.HEAD]: "HEAD", [RequestMethod.SEARCH]: "SEARCH" } as Record<number, string>;
const join = (a: string, b: string) => `/${[a, b].filter(Boolean).join("/")}`.replace(/\/+/g, "/").replace(/\/$/, "") || "/";

function routes(): Route[] {
  const controllers = Reflect.getMetadata("controllers", ErpModule) as Array<new (...a: never[]) => object>;
  const out: Route[] = [];
  for (const C of controllers) {
    const base = (Reflect.getMetadata(PATH_METADATA, C) as string | undefined) ?? "";
    const classPrincipal = Reflect.getMetadata(PRINCIPAL_TYPE_KEY, C) as string | undefined;
    for (const name of Object.getOwnPropertyNames(C.prototype)) {
      if (name === "constructor") continue;
      const handler = (C.prototype as Record<string, unknown>)[name] as object;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
      if (method === undefined) continue;
      out.push({
        controller: C.name,
        method: name,
        verb: VERB[method] ?? String(method),
        path: join(base, (Reflect.getMetadata(PATH_METADATA, handler) as string | undefined) ?? ""),
        permissions: ((Reflect.getMetadata(STAFF_PERMISSIONS_KEY, handler) as string[] | undefined) ?? (Reflect.getMetadata(STAFF_PERMISSIONS_KEY, C) as string[] | undefined)) ?? [],
        principal: (Reflect.getMetadata(PRINCIPAL_TYPE_KEY, handler) as string | undefined) ?? classPrincipal,
      });
    }
  }
  return out;
}

/** Open to any signed-in staff user, and why. What is IN the answer is filtered by the user's permissions inside the service. */
const REFERENCE = "reference data for the drop-downs every screen uses (seasons, floors, grades, warehouses, buyers)";
const ANY_STAFF: Record<string, string> = {
  "GET /erp/me": "the caller's own profile, permissions and context",
  "GET /erp/roles": "role definitions are readable by every staff user (the UI explains which roles hold a permission)",
  "GET /erp/settings": "settings the app reads on every screen; bank-related values are masked inside the service unless the caller may see them",
  "GET /erp/reference/seasons": REFERENCE,
  "GET /erp/reference/selling-points": REFERENCE,
  "GET /erp/reference/bale-locations": REFERENCE,
  "GET /erp/reference/timb-grades": REFERENCE,
  "GET /erp/reference/warehouses": REFERENCE,
  "GET /erp/reference/buyers": REFERENCE,
  "GET /erp/notifications": "the bell: each person's own notifications",
  "POST /erp/notifications/read": "marks the caller's own notifications read",
};
const ANY_STAFF_PREFIXES: Array<[RegExp, string]> = [
  [/^GET \/erp\/[a-z-]+\/snapshot$/, "a bridged snapshot must never refuse a signed-in user (ADR-0011): the app waits for every snapshot before it opens; the content is filtered by permission"],
];

const all = routes();
const key = (r: Route) => `${r.verb} ${r.path}`;

describe("internal ERP route sweep", () => {
  it("finds the routes (the sweep itself is not empty)", () => {
    expect(all.length).toBeGreaterThan(100);
    expect(new Set(all.map(key)).size).toBe(all.length); // no two handlers answer the same verb and path
  });

  it("every route lives under /erp and is staff-only", () => {
    expect(all.filter((r) => !r.path.startsWith("/erp/")).map(key)).toEqual([]);
    expect(all.filter((r) => r.principal !== "STAFF").map(key)).toEqual([]);
  });

  it("every permission a route names exists", () => {
    const known = new Set<string>(ALL_PERMISSIONS);
    expect(all.flatMap((r) => r.permissions.filter((p) => !known.has(p)).map((p) => `${key(r)} → ${p}`))).toEqual([]);
  });

  it("every route that changes data names a permission, except the reasoned list", () => {
    const writes = all.filter((r) => r.verb !== "GET" && r.permissions.length === 0);
    expect(writes.map(key).filter((k) => !(k in ANY_STAFF))).toEqual([]);
  });

  it("every route without a permission is on the any-signed-in-staff list, with its reason", () => {
    const open = all.filter((r) => r.permissions.length === 0).map(key);
    const unexplained = open.filter((k) => !(k in ANY_STAFF) && !ANY_STAFF_PREFIXES.some(([re]) => re.test(k)));
    expect(unexplained).toEqual([]);
    // …and the list has no stale entries (a route that was removed or given a permission)
    expect(Object.keys(ANY_STAFF).filter((k) => !open.includes(k))).toEqual([]);
  });

  /**
   * The web calls the API from one place per module (apps/web/src/erp/hooks/*.ts and the bridge). A hook that names a route which does
   * not exist (a renamed path, a wrong verb, a typo) would only fail in the browser, on the day someone clicks it — so every
   * `staffApi.<verb>("/erp/…")` call there is matched against the controllers' real routes here.
   */
  it("every route the web's facade hooks and bridge call exists on the API", () => {
    const webErp = joinPath(__dirname, "../../../../web/src/erp");
    const files = [joinPath(webErp, "bridge.tsx"), ...readdirSync(joinPath(webErp, "hooks")).filter((f) => f.endsWith(".ts")).map((f) => joinPath(webErp, "hooks", f))];
    const table = all.map((r) => ({ verb: r.verb, re: new RegExp(`^${r.path.replace(/:[A-Za-z]+/g, "[^/]+")}$`) }));
    const call = /staffApi\.(get|post|put|patch|delete)(?:<[^()]*?>)?\(\s*([`"])(\/erp\/[^`"?]*)/g;
    const calls: string[] = [];
    const missing: string[] = [];
    for (const file of files) {
      for (const m of readFileSync(file, "utf8").matchAll(call)) {
        const verb = m[1]!.toUpperCase();
        const path = m[3]!.replace(/\$\{[^}]*\}/g, "x").replace(/\/$/, "");
        calls.push(`${verb} ${path}`);
        if (!table.some((t) => t.verb === verb && t.re.test(path))) missing.push(`${verb} ${path}  (${file.split(/[\\/]/).pop()})`);
      }
    }
    expect(calls.length).toBeGreaterThan(40); // the scan found the hooks (it is not silently empty)
    expect(missing).toEqual([]);
  });
});
