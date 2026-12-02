"use client";

import { AppError, type ReceivingSaleDate, type StartOfDay } from "@tobacco/shared";
import { validateStartOfDayPrerequisites } from "@tobacco/validation";
import { staffApi } from "@/lib/api/staff-session";
import { createSaleDate, postStartOfDay, setFloorScanning, setSaleDateActive, type CreateSaleDateInput, type PostStartOfDayInput } from "@/mock/domain/daily-setup";
import type { ActionOptions } from "@/mock/hooks";
import { getDb } from "@/mock/store";
import { useErpAction } from "../use-erp-action";

/**
 * Daily setup module — facade hooks (sale dates, floor-summary scanning, Start of Day). Reads need no facade: the bridge copies the
 * sale dates and Start of Day records from the API into the store (erp/bridge.tsx).
 */
const M = "setup" as const;

const apiCreateSaleDate = (i: CreateSaleDateInput) => staffApi.post<ReceivingSaleDate>("/erp/setup/sale-dates", i);
const apiSetSaleDateActive = (i: { id: string; isActive: boolean }) => staffApi.post<ReceivingSaleDate>(`/erp/setup/sale-dates/${encodeURIComponent(i.id)}/active`, { isActive: i.isActive });
const apiSetFloorScanning = (i: { enabled: boolean }) => staffApi.post<ReceivingSaleDate>("/erp/setup/floor-scanning", i);

/**
 * MIXED-MODE COMPENSATION (ADR-0011): Start of Day refuses while an EARLIER sale is still Draft or Balanced (Manual 01). Sales are not on
 * the API yet (Phase 7) — they live in the mock store — so the server cannot run that check. Until they move, it runs here against the
 * mock sales, with the manual's own message, BEFORE the request is sent. Delete this when sales are served by the API.
 */
async function apiPostStartOfDay(i: PostStartOfDayInput): Promise<StartOfDay> {
  const prereq = validateStartOfDayPrerequisites({ selectedDate: i.sellingDate, sales: getDb().sales.map((s) => ({ saleDate: s.saleDate, status: s.status })) });
  if (!prereq.ok && prereq.key) throw new AppError(prereq.key);
  return staffApi.post<StartOfDay>("/erp/setup/start-of-day", { sellingDate: i.sellingDate, exchangeRate: i.exchangeRate });
}

export const useCreateSaleDate = (o?: ActionOptions<CreateSaleDateInput, ReceivingSaleDate>) => useErpAction(M, createSaleDate, apiCreateSaleDate, o);
export const useSetSaleDateActive = (o?: ActionOptions<{ id: string; isActive: boolean }, ReceivingSaleDate>) => useErpAction(M, setSaleDateActive, apiSetSaleDateActive, o);
export const useSetFloorScanning = (o?: ActionOptions<{ enabled: boolean }, ReceivingSaleDate>) => useErpAction(M, setFloorScanning, apiSetFloorScanning, o);
export const usePostStartOfDay = (o?: ActionOptions<PostStartOfDayInput, StartOfDay>) => useErpAction(M, postStartOfDay, apiPostStartOfDay, o);
