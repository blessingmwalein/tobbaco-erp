"use client";

import type { DispatchNote, ShipmentExport } from "@tobacco/shared";
import type { DispatchInitiateForm } from "@tobacco/validation";
import { staffApi } from "@/lib/api/staff-session";
import {
  cancelDispatch,
  deleteDispatch,
  finishLoading,
  generateShipmentFile,
  initiateDispatch,
  postDispatch,
  removeDispatchBale,
  resetDispatchToDraft,
  scanDispatchBale,
} from "@/mock/domain/dispatch";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Floor dispatch (Manual 09) — facade hooks. Reads need no facade: the bridge copies dispatch notes and shipment files into the store, and
 * the workspace's per-bale checks keep running in the browser against that copy. The server re-checks every rule (and claims each bale
 * with a conditional update), so two clerks can never put one bale on two notes.
 *
 * Shape difference: the mock's scan returns the whole `Bale`; the server returns only its id (`baleId`). The pages read just the note and
 * the two totals, so the hook's output is narrowed to those three fields (the mock's result is a superset and is still accepted).
 */
const M = "floor" as const;

type DispatchId = { dispatchId: string };
type DispatchReason = DispatchId & { reason: string };
type ScanInput = DispatchId & { barcode: string };
type ScanOut = Pick<ReturnType<typeof scanDispatchBale>, "note" | "totalBales" | "totalMass">;
type RemoveInput = DispatchId & { baleId: string };
type RemoveOut = ReturnType<typeof removeDispatchBale>;
type PostInput = DispatchId & { confirmWithoutDone?: boolean };

const note = (id: string, action: string) => `/erp/dispatch/notes/${encodeURIComponent(id)}/${action}`;

const apiInitiateDispatch = (i: DispatchInitiateForm) => staffApi.post<DispatchNote>("/erp/dispatch/notes", i);
const apiScanDispatchBale = (i: ScanInput) => staffApi.post<ScanOut>(note(i.dispatchId, "scan"), { barcode: i.barcode });
const apiRemoveDispatchBale = (i: RemoveInput) => staffApi.post<RemoveOut>(note(i.dispatchId, "remove-bale"), { baleId: i.baleId });
const apiFinishLoading = (i: DispatchId) => staffApi.post<DispatchNote>(note(i.dispatchId, "loading-done"));
const apiPostDispatch = (i: PostInput) => staffApi.post<DispatchNote>(note(i.dispatchId, "post"), { confirmWithoutDone: i.confirmWithoutDone });
const apiCancelDispatch = (i: DispatchReason) => staffApi.post<DispatchNote>(note(i.dispatchId, "cancel"), { reason: i.reason });
const apiResetDispatchToDraft = (i: DispatchReason) => staffApi.post<DispatchNote>(note(i.dispatchId, "reset"), { reason: i.reason });
const apiGenerateShipmentFile = (i: DispatchId) => staffApi.post<ShipmentExport>(note(i.dispatchId, "shipment-file"));
/** The server's DELETE route always refuses with the documented message ("cancel instead") and writes nothing — same as the mock. */
const apiDeleteDispatch = (i: DispatchId) => staffApi.delete<never>(`/erp/dispatch/notes/${encodeURIComponent(i.dispatchId)}`);

export const useInitiateDispatch = (o?: ActionOptions<DispatchInitiateForm, DispatchNote>) => useErpAction(M, initiateDispatch, apiInitiateDispatch, o);
export const useScanDispatchBale = (o?: ActionOptions<ScanInput, ScanOut>) => useErpAction<ScanInput, ScanOut>(M, scanDispatchBale, apiScanDispatchBale, o);
export const useRemoveDispatchBale = (o?: ActionOptions<RemoveInput, RemoveOut>) => useErpAction(M, removeDispatchBale, apiRemoveDispatchBale, o);
export const useFinishLoading = (o?: ActionOptions<DispatchId, DispatchNote>) => useErpAction(M, finishLoading, apiFinishLoading, o);
export const usePostDispatch = (o?: ActionOptions<PostInput, DispatchNote>) => useErpAction(M, postDispatch, apiPostDispatch, o);
export const useCancelDispatch = (o?: ActionOptions<DispatchReason, DispatchNote>) => useErpAction(M, cancelDispatch, apiCancelDispatch, o);
export const useResetDispatchToDraft = (o?: ActionOptions<DispatchReason, DispatchNote>) => useErpAction(M, resetDispatchToDraft, apiResetDispatchToDraft, o);
export const useGenerateShipmentFile = (o?: ActionOptions<DispatchId, ShipmentExport>) => useErpAction(M, generateShipmentFile, apiGenerateShipmentFile, o);
export const useDeleteDispatch = (o?: ActionOptions<DispatchId, never>) => useErpAction(M, deleteDispatch, apiDeleteDispatch, o);
