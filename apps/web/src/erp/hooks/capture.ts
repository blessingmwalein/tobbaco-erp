"use client";

import { staffApi } from "@/lib/api/staff-session";
import {
  lookupBale,
  saveAllDetails,
  saveBuying,
  saveClassification,
  type BaleCaptureView,
  type BuyingInput,
  type CaptureSaveResult,
  type ClassificationInput,
} from "@/mock/domain/data-capture";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Data capture (Manual 06) — facade hooks. The server answers with the same shapes the mock does: a bale view for a lookup, and
 * per-field results for a save (a rejected field is a result, not an error). Each body names only what the schema accepts.
 */
const M = "floor" as const;

type AllDetailsInput = ClassificationInput & BuyingInput;

const classificationBody = (i: ClassificationInput) => ({ barcode: i.barcode, timbGrade: i.timbGrade, hessianOwner: i.hessianOwner });
const buyingBody = (i: BuyingInput) => ({ barcode: i.barcode, buyer: i.buyer, buyerGrade: i.buyerGrade, price: i.price, saleCode: i.saleCode, clearSaleCode: i.clearSaleCode });

const apiLookupBale = (i: { barcode: string }) => staffApi.post<BaleCaptureView>("/erp/data-capture/lookup", { barcode: i.barcode });
const apiSaveClassification = (i: ClassificationInput) => staffApi.post<CaptureSaveResult>("/erp/data-capture/classification", classificationBody(i));
const apiSaveBuying = (i: BuyingInput) => staffApi.post<CaptureSaveResult>("/erp/data-capture/buying", buyingBody(i));
const apiSaveAllDetails = (i: AllDetailsInput) => staffApi.post<CaptureSaveResult>("/erp/data-capture/all-details", { ...classificationBody(i), ...buyingBody(i) });

export const useLookupBale = (o?: ActionOptions<{ barcode: string }, BaleCaptureView>) => useErpAction(M, lookupBale, apiLookupBale, o);
export const useSaveClassification = (o?: ActionOptions<ClassificationInput, CaptureSaveResult>) => useErpAction(M, saveClassification, apiSaveClassification, o);
export const useSaveBuying = (o?: ActionOptions<BuyingInput, CaptureSaveResult>) => useErpAction(M, saveBuying, apiSaveBuying, o);
export const useSaveAllDetails = (o?: ActionOptions<AllDetailsInput, CaptureSaveResult>) => useErpAction(M, saveAllDetails, apiSaveAllDetails, o);
