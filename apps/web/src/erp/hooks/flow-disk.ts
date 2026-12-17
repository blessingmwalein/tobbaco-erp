"use client";

import { useQuery } from "@tanstack/react-query";
import type { ErpFlowDiskGenerated, ErpFlowDiskList, FlowDiskQuery } from "@tobacco/validation";
import { staffApi } from "@/lib/api/staff-session";
import { isErpApi } from "../config";
import { useApiAction } from "../use-erp-action";

/**
 * The Flow Disk the ERP generates for a buyer after the sale (the file the Buyer Portal imports). There is NO mock twin: the file is
 * built from the real sale-day rows on the server, so the page is available only when the `floor` module runs on the API.
 */
export const flowDiskOnApi = (): boolean => isErpApi("floor");

/** One line per buyer who bought on the day. Disabled until a date and selling point are chosen (`applied`). */
export function useFlowDiskList(applied: FlowDiskQuery | null) {
  return useQuery({
    queryKey: ["erp", "flow-disk", applied],
    queryFn: () => staffApi.get<ErpFlowDiskList>(`/erp/flow-disk?${new URLSearchParams({ saleDate: applied!.saleDate, sellingPointId: applied!.sellingPointId })}`),
    enabled: applied !== null && flowDiskOnApi(),
  });
}

/** Builds one buyer's file on the server (audited with its checksum) and returns its text. */
export function useGenerateFlowDisk(options: { success?: (file: ErpFlowDiskGenerated) => string; silent?: boolean } = {}) {
  return useApiAction<FlowDiskQuery & { buyerCode: string }, ErpFlowDiskGenerated>("floor", (input) => staffApi.post<ErpFlowDiskGenerated>("/erp/flow-disk/generate", input), options);
}
