"use client";

import { useQuery } from "@tanstack/react-query";
import type { ActivationLinkDto, AppUser, AuditEntry, BaleLocation, EditableSettings, Page, RoleDef, Season, SaveUserResultDto, SellingPoint, TimbGrade, Warehouse } from "@tobacco/shared";
import { staffApi, useStaffSession } from "@/lib/api/staff-session";
import {
  activateSeason,
  deleteBaleLocation,
  deleteRole,
  deleteTimbGrade,
  pickEditable,
  resetSettings,
  saveBaleLocation,
  saveRole,
  saveSeason,
  saveSellingPoint,
  saveSettings,
  saveTimbGrade,
  saveUser,
  saveWarehouse,
  setUserActive,
  setWarehouseActive,
  type SaveRoleInput,
  type SaveSellingPointInput,
  type SaveUserInput,
  type SaveWarehouseInput,
} from "@/mock/domain/admin";
import { useDbQuery, type ActionOptions } from "@/mock/hooks";
import { isErpApi } from "../config";
import { useErpAction } from "../use-erp-action";

/**
 * Administration module — facade hooks. Each one takes the mock operation (so the mock keeps working) and the API call (used when
 * `admin` is in NEXT_PUBLIC_ERP_API_MODULES). READS need no facade: the bridge copies users, roles, settings and reference data
 * from the API into the store, so the pages' existing selectors keep working in both modes (erp/bridge.tsx).
 */

// ── API calls (same input and result shapes as the mock operations) ─────────────────────────
export type SavedUser = AppUser & {
  /** API mode only, when a NEW user was invited: the one-time link the administrator hands over. */
  activation?: ActivationLinkDto;
};

const userBody = (i: SaveUserInput) => ({ name: i.name, email: i.email, roleIds: i.roleIds, sellingPointIds: i.sellingPointIds, grant: i.grant, deny: i.deny, active: i.active });

async function apiSaveUser(i: SaveUserInput): Promise<SavedUser> {
  const r = i.id ? await staffApi.put<SaveUserResultDto>(`/erp/users/${i.id}`, userBody(i)) : await staffApi.post<SaveUserResultDto>("/erp/users", userBody(i));
  return { ...r.user, activation: r.activation };
}

const apiSetUserActive = (i: { id: string; active: boolean; reason?: string }) => staffApi.post<AppUser>(`/erp/users/${i.id}/active`, { active: i.active, reason: i.reason });
const apiIssueUserLink = (i: { id: string }) => staffApi.post<ActivationLinkDto>(`/erp/users/${i.id}/activation-link`);

const roleBody = (i: SaveRoleInput) => ({ name: i.name, description: i.description, permissions: i.permissions, confirmSystemEdit: i.confirmSystemEdit });
const apiSaveRole = (i: SaveRoleInput) => (i.id ? staffApi.put<RoleDef>(`/erp/roles/${i.id}`, roleBody(i)) : staffApi.post<RoleDef>("/erp/roles", roleBody(i)));
const apiDeleteRole = (i: { id: string }) => staffApi.delete<void>(`/erp/roles/${i.id}`);

const apiSaveSettings = (i: EditableSettings) => staffApi.put<EditableSettings>("/erp/settings", i);
const apiResetSettings = () => staffApi.post<EditableSettings>("/erp/settings/reset");

const apiSaveSeason = (i: { year: number }) => staffApi.post<Season>("/erp/reference/seasons", i);
const apiActivateSeason = (i: { id: string }) => staffApi.post<Season>(`/erp/reference/seasons/${i.id}/activate`);
const apiSaveSellingPoint = (i: SaveSellingPointInput) => staffApi.put<SellingPoint>("/erp/reference/selling-points", { code: i.code, name: i.name, saleRooms: i.saleRooms, floorRows: i.floorRows, active: i.active });
const apiSaveBaleLocation = (i: { originalCode?: string; code: string; description: string }) => staffApi.put<BaleLocation>("/erp/reference/bale-locations", { code: i.code, description: i.description });
const apiDeleteBaleLocation = (i: { code: string }) => staffApi.delete<void>(`/erp/reference/bale-locations/${i.code}`);
const apiSaveWarehouse = (i: SaveWarehouseInput) => staffApi.put<Warehouse>("/erp/reference/warehouses", { code: i.code, name: i.name, buyerCodes: i.buyerCodes, active: i.active });
const apiSetWarehouseActive = (i: { code: string; active: boolean }) => staffApi.post<Warehouse>(`/erp/reference/warehouses/${i.code}/active`, { active: i.active });
const apiSaveTimbGrade = (i: { originalCode?: string; code: string; description?: string; isReason: boolean }) =>
  staffApi.put<TimbGrade>("/erp/reference/timb-grades", { code: i.code, description: i.description, isReason: i.isReason });
const apiDeleteTimbGrade = (i: { code: string }) => staffApi.delete<void>(`/erp/reference/timb-grades/${i.code}`);

// ── Hooks ──────────────────────────────────────────────────────────────────────────────────
type Opts<I, O> = ActionOptions<I, O>;
const M = "admin" as const;

export const useSaveUser = (o?: Opts<SaveUserInput, SavedUser>) => useErpAction<SaveUserInput, SavedUser>(M, saveUser, apiSaveUser, o);
export const useSetUserActive = (o?: Opts<{ id: string; active: boolean; reason?: string }, AppUser>) => useErpAction(M, setUserActive, apiSetUserActive, o);
/** API only (the mock has no invitations): issue a fresh activation / password-reset link. */
export const useIssueUserLink = (o?: Opts<{ id: string }, ActivationLinkDto>) => useErpAction<{ id: string }, ActivationLinkDto>(M, () => ({ kind: "activation", url: "", expiresAt: "", emailed: false }), apiIssueUserLink, o);

export const useSaveRole = (o?: Opts<SaveRoleInput, RoleDef>) => useErpAction(M, saveRole, apiSaveRole, o);
export const useDeleteRole = (o?: Opts<{ id: string }, void>) => useErpAction(M, deleteRole, apiDeleteRole, o);

export const useSaveSettings = (o?: Opts<EditableSettings, EditableSettings>) => useErpAction<EditableSettings, EditableSettings>(M, (ctx, i) => pickEditable(saveSettings(ctx, i)), apiSaveSettings, o);
export const useResetSettings = (o?: Opts<void, EditableSettings>) => useErpAction<void, EditableSettings>(M, (ctx) => pickEditable(resetSettings(ctx)), apiResetSettings, o);

export const useSaveSeason = (o?: Opts<{ year: number }, Season>) => useErpAction(M, saveSeason, apiSaveSeason, o);
export const useActivateSeason = (o?: Opts<{ id: string }, Season>) => useErpAction(M, activateSeason, apiActivateSeason, o);
export const useSaveSellingPoint = (o?: Opts<SaveSellingPointInput, SellingPoint>) => useErpAction(M, saveSellingPoint, apiSaveSellingPoint, o);
export const useSaveBaleLocation = (o?: Opts<{ originalCode?: string; code: string; description: string }, BaleLocation>) => useErpAction(M, saveBaleLocation, apiSaveBaleLocation, o);
export const useDeleteBaleLocation = (o?: Opts<{ code: string }, void>) => useErpAction(M, deleteBaleLocation, apiDeleteBaleLocation, o);
export const useSaveWarehouse = (o?: Opts<SaveWarehouseInput, Warehouse>) => useErpAction(M, saveWarehouse, apiSaveWarehouse, o);
export const useSetWarehouseActive = (o?: Opts<{ code: string; active: boolean }, Warehouse>) => useErpAction(M, setWarehouseActive, apiSetWarehouseActive, o);
export const useSaveTimbGrade = (o?: Opts<{ originalCode?: string; code: string; description?: string; isReason: boolean }, TimbGrade>) => useErpAction(M, saveTimbGrade, apiSaveTimbGrade, o);
export const useDeleteTimbGrade = (o?: Opts<{ code: string }, void>) => useErpAction(M, deleteTimbGrade, apiDeleteTimbGrade, o);

/**
 * The audit log. Mock mode: the simulated activity of the whole demo. API mode: the real server-side trail (latest 200 entries,
 * newest first; the page filters them client-side exactly as before).
 */
export function useAuditEntries(): { data: AuditEntry[] | undefined; isLoading: boolean } {
  const api = isErpApi(M);
  const authed = useStaffSession((s) => s.status === "authenticated");
  const mock = useDbQuery(["admin", "audit"], (db) => db.audit, { enabled: !api });
  const remote = useQuery({
    queryKey: ["erp", "audit", "latest"],
    queryFn: async () => (await staffApi.get<Page<AuditEntry>>("/erp/audit", { query: { page: 1, pageSize: 200 } })).items,
    enabled: api && authed,
    staleTime: 0,
  });
  return api ? { data: remote.data, isLoading: remote.isLoading } : { data: mock.data, isLoading: mock.isLoading };
}
