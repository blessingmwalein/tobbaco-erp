"use client";

import { staffApi } from "@/lib/api/staff-session";
import {
  allocateNextBarcode,
  confirmTicketPrinting,
  printTickets,
  recordInterruptedTicket,
  reverseTicketPrinting,
  setStartBarcode,
  splitSaleNote,
} from "@/mock/domain/tickets";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Ticket printing (Manual 04) — facade hooks for the `floor` block. Reads need no facade: the bridge copies ticket events and the
 * caller's next barcode from the API into the store (erp/bridge.tsx). Same input and output types as the mock operations.
 */
const M = "floor" as const;
const P = "/erp/tickets/deliveries";

type StartIn = Parameters<typeof setStartBarcode>[1];
type StartOut = ReturnType<typeof setStartBarcode>;
const apiSetStart = (i: StartIn) => staffApi.post<StartOut>(`${P}/start-barcode`, { gdnId: i.gdnId, startBarcode: i.startBarcode });
export const useSetStartBarcode = (o?: ActionOptions<StartIn, StartOut>) => useErpAction(M, setStartBarcode, apiSetStart, o);

type NextIn = Parameters<typeof allocateNextBarcode>[1];
type NextOut = ReturnType<typeof allocateNextBarcode>;
const apiNext = (i: NextIn) => staffApi.post<NextOut>(`${P}/next-barcode`, { gdnId: i.gdnId });
export const useAllocateNextBarcode = (o?: ActionOptions<NextIn, NextOut>) => useErpAction(M, allocateNextBarcode, apiNext, o);

type PrintIn = Parameters<typeof printTickets>[1];
type PrintOut = ReturnType<typeof printTickets>;
const apiPrint = (i: PrintIn) => staffApi.post<PrintOut>(`${P}/print`, { gdnId: i.gdnId, reason: i.reason });
export const usePrintTickets = (o?: ActionOptions<PrintIn, PrintOut>) => useErpAction(M, printTickets, apiPrint, o);

type ConfirmIn = Parameters<typeof confirmTicketPrinting>[1];
type ConfirmOut = ReturnType<typeof confirmTicketPrinting>;
const apiConfirm = (i: ConfirmIn) => staffApi.post<ConfirmOut>(`${P}/confirm`, { gdnId: i.gdnId });
export const useConfirmTicketPrinting = (o?: ActionOptions<ConfirmIn, ConfirmOut>) => useErpAction(M, confirmTicketPrinting, apiConfirm, o);

type ReverseIn = Parameters<typeof reverseTicketPrinting>[1];
type ReverseOut = ReturnType<typeof reverseTicketPrinting>;
const apiReverse = (i: ReverseIn) => staffApi.post<ReverseOut>(`${P}/reverse`, { gdnId: i.gdnId, reason: i.reason });
export const useReverseTicketPrinting = (o?: ActionOptions<ReverseIn, ReverseOut>) => useErpAction(M, reverseTicketPrinting, apiReverse, o);

type InterruptedIn = Parameters<typeof recordInterruptedTicket>[1];
type InterruptedOut = ReturnType<typeof recordInterruptedTicket>;
const apiInterrupted = (i: InterruptedIn) =>
  staffApi.post<InterruptedOut>(`${P}/interrupted`, { gdnId: i.gdnId, lastPrintedBarcode: i.lastPrintedBarcode, newStartBarcode: i.newStartBarcode });
export const useRecordInterruptedTicket = (o?: ActionOptions<InterruptedIn, InterruptedOut>) => useErpAction(M, recordInterruptedTicket, apiInterrupted, o);

type SplitIn = Parameters<typeof splitSaleNote>[1];
type SplitOut = ReturnType<typeof splitSaleNote>;
const apiSplit = (i: SplitIn) => staffApi.post<SplitOut>(`${P}/split-note`, { gdnId: i.gdnId, note: i.note });
export const useSplitSaleNote = (o?: ActionOptions<SplitIn, SplitOut>) => useErpAction(M, splitSaleNote, apiSplit, o);
