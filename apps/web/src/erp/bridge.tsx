"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import type { ErpAdminSnapshot, ErpRegistersSnapshot, ErpSetupSnapshot } from "@tobacco/shared";
import { staffApi, useStaffSession } from "@/lib/api/staff-session";
import { getDb, setDb } from "@/mock/store";
import { BRIDGED_MODULES, anyErpApi, isErpApi, type ErpModule } from "./config";

/**
 * HYDRATION BRIDGE (ADR-0011).
 *
 * Modules that run on the API own their data on the server. Modules that still run on the mock layer (receiving, tickets, …) read
 * that data from the mock database — so the bridge copies the API-owned collections into the mock store, READ-ONLY, whenever they
 * change. Mock operations must not write to a bridged collection (the next refresh would overwrite the change); the bridge shrinks
 * as modules move to the API and is deleted when the last one does.
 *
 * It also makes the current user's permissions work in the UI without any page change: users and roles arrive here, the session
 * holds the API user's id, and `lib/permissions.tsx` keeps reading `db.users` / `db.roles` — through the SAME
 * `computeEffectivePermissions` the server uses (packages/shared/src/rbac.ts).
 *
 * Owned collections: admin → users, roles, settings, seasons, sellingPoints, baleLocations, timbGrades, buyers, warehouses;
 * registers → growers, growerBankAccounts, creditors, buyers; setup → receivingSaleDates, startOfDays.
 *
 * NOT bridged: `audit` and `notifications` — mock modules keep writing their own until they migrate; the Audit page reads
 * `/erp/audit` directly in API mode (so it shows server activity, not the mock modules' simulated activity).
 */
interface BridgeState {
  loaded: ReadonlySet<ErpModule>;
  /** True once EVERY module that runs on the API has delivered its first snapshot. */
  ready: boolean;
}

const required = (): ErpModule[] => BRIDGED_MODULES.filter((m) => isErpApi(m));

export const useErpBridge = create<BridgeState>(() => ({ loaded: new Set(), ready: false }));

function markLoaded(module: ErpModule): void {
  const loaded = new Set(useErpBridge.getState().loaded).add(module);
  useErpBridge.setState({ loaded, ready: required().every((m) => loaded.has(m)) });
}

export function applyAdminSnapshot(s: ErpAdminSnapshot): void {
  const db = getDb();
  setDb({
    ...db,
    users: s.users,
    roles: s.roles,
    seasons: s.seasons,
    sellingPoints: s.sellingPoints,
    baleLocations: s.baleLocations,
    timbGrades: s.timbGrades,
    buyers: s.buyers,
    warehouses: s.warehouses,
    settings: {
      ...db.settings,
      ...s.settings,
      // The server's clock is the truth: the real Africa/Harare day replaces the mock's pinned demo day.
      demoToday: s.me.context.businessDate,
      sellingPointId: s.me.context.sellingPointId,
      seasonYear: s.me.context.seasonYear,
    },
  });
}

export function applyRegistersSnapshot(s: ErpRegistersSnapshot): void {
  setDb({ ...getDb(), growers: s.growers, growerBankAccounts: s.growerBankAccounts, creditors: s.creditors, buyers: s.buyers });
}

export function applySetupSnapshot(s: ErpSetupSnapshot): void {
  setDb({ ...getDb(), receivingSaleDates: s.receivingSaleDates, startOfDays: s.startOfDays });
}

/** Fetches a module's snapshot while signed in and copies it into the store; reports first delivery to the readiness gate. */
function useSnapshot<T>(module: ErpModule, path: string, apply: (s: T) => void): void {
  const authed = useStaffSession((s) => s.status === "authenticated");
  const q = useQuery({ queryKey: ["erp", "bridge", module], queryFn: () => staffApi.get<T>(path), enabled: anyErpApi && authed && isErpApi(module), staleTime: 0 });
  useEffect(() => {
    if (!q.data) return;
    apply(q.data);
    markLoaded(module);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `apply` is a module-level function
  }, [q.data, module]);
}

/** Mounted once inside the query client. Renders nothing. */
export function ErpBridge() {
  const authed = useStaffSession((s) => s.status === "authenticated");

  useEffect(() => {
    if (anyErpApi) void useStaffSession.getState().restore();
  }, []);

  // The module list is fixed at build time, so these hooks always run in the same order.
  useSnapshot<ErpAdminSnapshot>("admin", "/erp/admin/snapshot", applyAdminSnapshot);
  useSnapshot<ErpRegistersSnapshot>("registers", "/erp/registers/snapshot", applyRegistersSnapshot);
  useSnapshot<ErpSetupSnapshot>("setup", "/erp/setup/snapshot", applySetupSnapshot);

  // Signed out → forget the readiness (the next sign-in waits for fresh data).
  useEffect(() => {
    if (!authed) useErpBridge.setState({ loaded: new Set(), ready: false });
  }, [authed]);

  return null;
}
