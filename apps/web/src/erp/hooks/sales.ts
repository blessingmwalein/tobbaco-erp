"use client";

import type { Approval, Sale } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import { requestSaleReversal } from "@/mock/domain/approvals";
import { balanceSale, releaseSale } from "@/mock/domain/sales";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Sales and balancing (Manual 06, Step 5) — facade hooks. The server decides whether a sale is balanced (the browser's preview is only
 * a preview). A reversal raises an approval, or reverses at once when the settings do not require one — the same two modes the mock has.
 */
const M = "floor" as const;

type SaleIdInput = { saleId: string };
type ReversalInput = { saleId: string; reason: string };
type ReversalOutput = { mode: "REQUESTED" | "REVERSED"; approval?: Approval };

const salePath = (id: string, action: string) => `/erp/sales/${encodeURIComponent(id)}/${action}`;
const apiBalanceSale = (i: SaleIdInput) => staffApi.post<Sale>(salePath(i.saleId, "balance"));
const apiReleaseSale = (i: SaleIdInput) => staffApi.post<Sale>(salePath(i.saleId, "release"));
const apiRequestSaleReversal = (i: ReversalInput) => staffApi.post<ReversalOutput>(salePath(i.saleId, "reverse"), { reason: i.reason });

export const useBalanceSale = (o?: ActionOptions<SaleIdInput, Sale>) => useErpAction(M, balanceSale, apiBalanceSale, o);
export const useReleaseSale = (o?: ActionOptions<SaleIdInput, Sale>) => useErpAction(M, releaseSale, apiReleaseSale, o);
export const useRequestSaleReversal = (o?: ActionOptions<ReversalInput, ReversalOutput>) => useErpAction(M, requestSaleReversal, apiRequestSaleReversal, o);
