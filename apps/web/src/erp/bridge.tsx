"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import type {
  ErpAdminSnapshot,
  ErpApprovalsSnapshot,
  ErpDeductionsSnapshot,
  ErpDispatchSnapshot,
  ErpFloorSummarySnapshot,
  ErpPaymentsSnapshot,
  ErpReceivingSnapshot,
  ErpRegistersSnapshot,
  ErpSetupSnapshot,
  ErpTicketsSnapshot,
  ErpTimbSnapshot,
  Notification,
} from "@tobacco/shared";
import type { ErpNotificationList } from "@tobacco/validation";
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
 * registers → growers, growerBankAccounts, creditors, buyers; setup → receivingSaleDates, startOfDays; timb → importJobs, bookings, stopOrders;
 * floor (ONE composite: receiving, tickets, floor summary, approvals, deductions, payments, dispatch, notifications) → transporterNotes,
 * deliveryNotes, bales, scaleReadings, ticketEvents, userNextBarcode (the caller's own entry only), floorSummaries, floorScans, sales,
 * priceBatches, approvals, deductions, payBatches, internalInvoices, merchantLoans, growerCharges, paymentSchedules, paymentLines,
 * paymentTransactions, dispatchNotes, shipmentExports, notifications.
 *
 * `floor` fetches all of its snapshots together and applies them in ONE store update, so a page never sees a delivery note from one
 * moment and its bales from another. None of its snapshots ever refuses a signed-in user (content is filtered by permission on the
 * server), so a role without floor permissions still opens the app — with empty floor screens.
 *
 * NOT bridged: `audit` — the Audit page reads `/erp/audit` directly in API mode (so it shows server activity, not the mock modules'
 * simulated activity). While `floor` is off, `notifications` stays a mock collection the mock modules write themselves.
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

export function applyTimbSnapshot(s: ErpTimbSnapshot): void {
  setDb({ ...getDb(), importJobs: s.importJobs, bookings: s.bookings, stopOrders: s.stopOrders });
}

/** Everything the `floor` block owns, fetched together (see the header comment). */
export interface FloorSnapshots {
  receiving: ErpReceivingSnapshot;
  tickets: ErpTicketsSnapshot;
  floorSummary: ErpFloorSummarySnapshot;
  approvals: ErpApprovalsSnapshot;
  deductions: ErpDeductionsSnapshot;
  payments: ErpPaymentsSnapshot;
  dispatch: ErpDispatchSnapshot;
  notifications: ErpNotificationList;
}

export const loadFloorSnapshots = async (): Promise<FloorSnapshots> => {
  const [receiving, tickets, floorSummary, approvals, deductions, payments, dispatch, notifications] = await Promise.all([
    staffApi.get<ErpReceivingSnapshot>("/erp/receiving/snapshot"),
    staffApi.get<ErpTicketsSnapshot>("/erp/tickets/snapshot"),
    staffApi.get<ErpFloorSummarySnapshot>("/erp/floor-summary/snapshot"),
    staffApi.get<ErpApprovalsSnapshot>("/erp/approvals/snapshot"),
    staffApi.get<ErpDeductionsSnapshot>("/erp/deductions/snapshot"),
    staffApi.get<ErpPaymentsSnapshot>("/erp/payments/snapshot"),
    staffApi.get<ErpDispatchSnapshot>("/erp/dispatch/snapshot"),
    staffApi.get<ErpNotificationList>("/erp/notifications"),
  ]);
  return { receiving, tickets, floorSummary, approvals, deductions, payments, dispatch, notifications };
};

/** The API's bell line is the mock's `Notification` (read state is per person on the server). */
const toMockNotification = (n: ErpNotificationList["items"][number]): Notification => ({ id: n.id, at: n.at, level: n.level, title: n.title, body: n.body, ...(n.href ? { href: n.href } : {}), read: n.read });

export function applyFloorSnapshots(s: FloorSnapshots): void {
  const db = getDb();
  const me = useStaffSession.getState().principal?.id;
  // The server returns only the caller's own roll position; the mock keeps one per user, so only the caller's entry is meaningful.
  const userNextBarcode = me && s.tickets.nextBarcode ? { ...db.userNextBarcode, [me]: s.tickets.nextBarcode } : me ? Object.fromEntries(Object.entries(db.userNextBarcode).filter(([id]) => id !== me)) : db.userNextBarcode;
  setDb({
    ...db,
    transporterNotes: s.receiving.transporterNotes,
    deliveryNotes: s.receiving.deliveryNotes,
    bales: s.receiving.bales,
    scaleReadings: s.receiving.scaleReadings,
    ticketEvents: s.tickets.ticketEvents,
    userNextBarcode,
    floorSummaries: s.floorSummary.floorSummaries,
    floorScans: s.floorSummary.floorScans,
    sales: s.floorSummary.sales,
    priceBatches: s.floorSummary.priceBatches,
    approvals: s.approvals.approvals,
    deductions: s.deductions.deductions,
    payBatches: s.deductions.payBatches,
    internalInvoices: s.deductions.internalInvoices,
    merchantLoans: s.deductions.merchantLoans,
    growerCharges: s.deductions.growerCharges,
    paymentSchedules: s.payments.schedules,
    paymentLines: s.payments.lines,
    paymentTransactions: s.payments.transactions,
    dispatchNotes: s.dispatch.dispatchNotes,
    shipmentExports: s.dispatch.shipmentExports,
    notifications: s.notifications.items.map(toMockNotification),
  });
}

/** Fetches a module's snapshot while signed in and copies it into the store; reports first delivery to the readiness gate. */
function useSnapshot<T>(module: ErpModule, source: string | (() => Promise<T>), apply: (s: T) => void): void {
  const authed = useStaffSession((s) => s.status === "authenticated");
  const queryFn = typeof source === "string" ? () => staffApi.get<T>(source) : source;
  const q = useQuery({ queryKey: ["erp", "bridge", module], queryFn, enabled: anyErpApi && authed && isErpApi(module), staleTime: 0 });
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
  useSnapshot<ErpTimbSnapshot>("timb", "/erp/timb/snapshot", applyTimbSnapshot);
  useSnapshot<FloorSnapshots>("floor", loadFloorSnapshots, applyFloorSnapshots);

  // Signed out → forget the readiness (the next sign-in waits for fresh data).
  useEffect(() => {
    if (!authed) useErpBridge.setState({ loaded: new Set(), ready: false });
  }, [authed]);

  return null;
}
