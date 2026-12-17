"use client";

import type { ErpImportOutcome } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import { importTimbFile, type ImportRunInput } from "@/mock/domain/timb";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * TIMB imports module — facade hook. Reads need no facade: the bridge copies import jobs, bookings and stop orders from the API into
 * the store (erp/bridge.tsx), and the preview step keeps running in the browser against that copy (the same pure analysis the server
 * runs again, inside its lock, when the file is imported).
 *
 * Mixed-mode limit (ADR-0011): Stop Order Processing runs on the mock until the `floor` block is switched on, and the mock writes the
 * paid amount into stop orders. While `timb` is on the API and `floor` is not, those writes are overwritten by the next refresh — do
 * not process stop orders on the mock in that mix. With `floor` on, processing runs on the API (hooks/deductions.ts).
 */
const M = "timb" as const;

/** The server reads the file's text; `sizeBytes` and `isSample` are the mock's bookkeeping (the server measures and labels the file itself). */
const apiImportTimbFile = (i: ImportRunInput) => staffApi.post<ErpImportOutcome>("/erp/timb/import", { type: i.type, filename: i.filename, content: i.content });

export const useImportTimbFile = (o?: ActionOptions<ImportRunInput, ErpImportOutcome>) => useErpAction(M, importTimbFile, apiImportTimbFile, o);
