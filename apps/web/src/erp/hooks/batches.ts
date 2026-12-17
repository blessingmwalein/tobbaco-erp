"use client";

import type { PriceBatch } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import { postBatch, setBatchPrice } from "@/mock/domain/batches";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/** Batch processing (Manual 06, Step 4) — facade hooks. The batch id is in the path; the second clerk's price (or null/"" to clear it) in the body. */
const M = "floor" as const;

type SetBatchPriceInput = { batchId: string; barcode: string; price: string | number | null };
type SetBatchPriceOutput = ReturnType<typeof setBatchPrice>;

const apiSetBatchPrice = async (i: SetBatchPriceInput): Promise<SetBatchPriceOutput> => {
  const r = await staffApi.post<{ barcode: string; batchPriceCents?: number }>(`/erp/batches/${encodeURIComponent(i.batchId)}/price`, { barcode: i.barcode, price: i.price });
  return { barcode: r.barcode, batchPriceCents: r.batchPriceCents };
};
const apiPostBatch = (i: { batchId: string }) => staffApi.post<PriceBatch>(`/erp/batches/${encodeURIComponent(i.batchId)}/post`);

export const useSetBatchPrice = (o?: ActionOptions<SetBatchPriceInput, SetBatchPriceOutput>) => useErpAction(M, setBatchPrice, apiSetBatchPrice, o);
export const usePostBatch = (o?: ActionOptions<{ batchId: string }, PriceBatch>) => useErpAction(M, postBatch, apiPostBatch, o);
