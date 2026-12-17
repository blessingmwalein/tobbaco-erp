"use client";

import { useQuery } from "@tanstack/react-query";
import { staffApi } from "@/lib/api/staff-session";
import { selectSalesSheets, type SalesSheet } from "@/mock/domain/payments";
import { useDbQuery } from "@/mock/hooks";
import { isErpApi } from "../config";

export interface SalesSheetFilter {
  saleDate: string;
  sellingPointId: string;
  /** 0 = every grower. */
  refNo: number;
  /** 0 = every batch. */
  batchNo: number;
}

/**
 * The grower sales sheets of one sale day. On the API (`floor`) the server builds them from the database (sales, tickets,
 * deductions, payment status) — the same pure builder the mock uses, over the rows of that one day — so they are not limited to the
 * rows in the store. Otherwise they are built here from the store.
 */
export function useSalesSheets(applied: SalesSheetFilter | null) {
  const onApi = isErpApi("floor");
  const local = useDbQuery(["finance", "sales-sheets", applied], (db) => selectSalesSheets(db, applied!), { enabled: applied !== null && !onApi });
  const remote = useQuery({
    queryKey: ["erp", "sales-sheets", applied],
    queryFn: () => staffApi.get<SalesSheet[]>(`/erp/payments/sales-sheets?${new URLSearchParams({ saleDate: applied!.saleDate, sellingPointId: applied!.sellingPointId, refNo: String(applied!.refNo), batchNo: String(applied!.batchNo) })}`),
    enabled: applied !== null && onApi,
  });
  return onApi ? remote : local;
}
