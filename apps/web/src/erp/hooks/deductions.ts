"use client";

import type { GrowerCharge } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import {
  addInternalInvoice,
  addMerchantLoan,
  runStopOrderProcessing,
  saveGrowerCharge,
  type AddInternalInvoiceInput,
  type AddMerchantLoanInput,
  type StopOrderProcessingResult,
} from "@/mock/domain/stop-orders";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Stop orders, deductions and grower charges (Manual 07) — facade hooks. Reads need no facade: the bridge copies deductions, pay
 * batches, invoices, loans and charges into the store. Stop Order Processing moves money (it deducts and sets every balanced sale to
 * Processed): the server runs it under one lock, and it needs `deductions.process`, as the supporting records do.
 */
const M = "floor" as const;

type InvoiceOut = ReturnType<typeof addInternalInvoice>;
type LoanOut = ReturnType<typeof addMerchantLoan>;
type SaveChargeInput = { code: string; name: string; order: number; active: boolean };

const apiRunStopOrderProcessing = (i: { sellingPointId: string }) => staffApi.post<StopOrderProcessingResult>("/erp/deductions/process", { sellingPointId: i.sellingPointId });
const apiAddInternalInvoice = (i: AddInternalInvoiceInput) =>
  staffApi.post<InvoiceOut>("/erp/deductions/internal-invoices", { growerNo: i.growerNo, creditorCode: i.creditorCode, description: i.description, amount: i.amount });
const apiAddMerchantLoan = (i: AddMerchantLoanInput) => staffApi.post<LoanOut>("/erp/deductions/merchant-loans", { growerNo: i.growerNo, creditorCode: i.creditorCode, balance: i.balance });
/** The code names the charge (path); the server takes only the three editable fields. */
const apiSaveGrowerCharge = (i: SaveChargeInput) =>
  staffApi.put<GrowerCharge>(`/erp/deductions/grower-charges/${encodeURIComponent(i.code)}`, { name: i.name, order: i.order, active: i.active });

export const useRunStopOrderProcessing = (o?: ActionOptions<{ sellingPointId: string }, StopOrderProcessingResult>) => useErpAction(M, runStopOrderProcessing, apiRunStopOrderProcessing, o);
export const useAddInternalInvoice = (o?: ActionOptions<AddInternalInvoiceInput, InvoiceOut>) => useErpAction(M, addInternalInvoice, apiAddInternalInvoice, o);
export const useAddMerchantLoan = (o?: ActionOptions<AddMerchantLoanInput, LoanOut>) => useErpAction(M, addMerchantLoan, apiAddMerchantLoan, o);
export const useSaveGrowerCharge = (o?: ActionOptions<SaveChargeInput, GrowerCharge>) => useErpAction(M, saveGrowerCharge, apiSaveGrowerCharge, o);
