"use client";

import { staffApi } from "@/lib/api/staff-session";
import { scanTicket, type ScanTicketInput, type ScanTicketResult } from "@/mock/domain/floor-summary";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Floor summary (Manual 05) — facade hook for the `floor` block. Reads need no facade: the bridge copies floor summaries and scans from
 * the API into the store. The API's scan result has the same fields as the mock's (outcome, message, row, scanned/total, saleId …).
 */
const M = "floor" as const;

const apiScanTicket = (i: ScanTicketInput) =>
  staffApi.post<ScanTicketResult>("/erp/floor-summary/scan", { row: i.row, barcode: i.barcode, sellingPointId: i.sellingPointId, saleRoom: i.saleRoom });

export const useScanTicket = (o?: ActionOptions<ScanTicketInput, ScanTicketResult>) => useErpAction(M, scanTicket, apiScanTicket, o);
