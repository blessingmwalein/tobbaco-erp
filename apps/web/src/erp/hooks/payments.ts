"use client";

import type { PaymentScheduleLine } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import {
  generatePaymentSchedule,
  payWithCloudPayMock,
  recordCsvDownload,
  recordPaymentConfirmation,
  recordPaymentFailure,
  type ConfirmationInput,
  type GenerateScheduleInput,
  type GenerateScheduleResult,
} from "@/mock/domain/payments";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Grower payments (Manual 08) — facade hooks. Nothing here sends money to a bank: downloading the CSV never marks anyone paid, the
 * CloudPay route is the server's MOCK (it records "submitted — nothing sent" and the server refuses it in production), and a line becomes
 * Paid only through a recorded, verified confirmation.
 *
 * `recordCsvDownload`: the server records the download (audited) and returns the file's rows plus the finished CSV text; the pages build
 * the file in the browser from `filename` / `headers` / `rows`, exactly as with the mock, so the extra `csv` field is simply not read.
 */
const M = "floor" as const;

type CsvOut = ReturnType<typeof recordCsvDownload>;
type CloudPayOut = ReturnType<typeof payWithCloudPayMock>;
type ScheduleRef = { scheduleId: string };

const apiGeneratePaymentSchedule = (i: GenerateScheduleInput) =>
  staffApi.post<GenerateScheduleResult>("/erp/payments/schedules", { invoicesDate: i.invoicesDate, sellingPointId: i.sellingPointId, batchNo: i.batchNo, currency: i.currency });
const apiRecordCsvDownload = (i: ScheduleRef) => staffApi.post<CsvOut>(`/erp/payments/schedules/${encodeURIComponent(i.scheduleId)}/csv`);
const apiPayWithCloudPayMock = (i: ScheduleRef) => staffApi.post<CloudPayOut>(`/erp/payments/schedules/${encodeURIComponent(i.scheduleId)}/cloudpay-mock`);
const apiRecordPaymentConfirmation = (i: ConfirmationInput) =>
  staffApi.post<PaymentScheduleLine>(`/erp/payments/lines/${encodeURIComponent(i.lineId)}/confirm`, { reference: i.reference, amount: i.amount });
const apiRecordPaymentFailure = (i: { lineId: string; reason: string }) =>
  staffApi.post<PaymentScheduleLine>(`/erp/payments/lines/${encodeURIComponent(i.lineId)}/failure`, { reason: i.reason });

export const useGeneratePaymentSchedule = (o?: ActionOptions<GenerateScheduleInput, GenerateScheduleResult>) => useErpAction(M, generatePaymentSchedule, apiGeneratePaymentSchedule, o);
export const useRecordCsvDownload = (o?: ActionOptions<ScheduleRef, CsvOut>) => useErpAction(M, recordCsvDownload, apiRecordCsvDownload, o);
export const usePayWithCloudPayMock = (o?: ActionOptions<ScheduleRef, CloudPayOut>) => useErpAction(M, payWithCloudPayMock, apiPayWithCloudPayMock, o);
export const useRecordPaymentConfirmation = (o?: ActionOptions<ConfirmationInput, PaymentScheduleLine>) => useErpAction(M, recordPaymentConfirmation, apiRecordPaymentConfirmation, o);
export const useRecordPaymentFailure = (o?: ActionOptions<{ lineId: string; reason: string }, PaymentScheduleLine>) => useErpAction(M, recordPaymentFailure, apiRecordPaymentFailure, o);
