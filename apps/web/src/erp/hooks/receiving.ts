"use client";

import { staffApi } from "@/lib/api/staff-session";
import { simulateScaleReading } from "@/mock/domain/admin";
import {
  addGrowerToNote,
  captureBale,
  completeGrowerDelivery,
  completeTransporterNote,
  createTransporterNote,
  ejectBale,
  removeGrowerFromNote,
  updateTransporterDetails,
  weighNextBale,
} from "@/mock/domain/receiving";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/**
 * Receiving (Manual 03) — facade hooks for the `floor` block. Reads need no facade: the bridge copies transporter notes, delivery notes,
 * bales and scale readings from the API into the store (erp/bridge.tsx). Each hook has the mock operation's input and output type, so
 * the pages' `success:` callbacks and results read the same fields in both modes.
 */
const M = "floor" as const;
const P = "/erp/receiving";
const enc = encodeURIComponent;

type NoteIn = Parameters<typeof createTransporterNote>[1];
type NoteOut = ReturnType<typeof createTransporterNote>;
const apiCreateNote = (i: NoteIn) =>
  staffApi.post<NoteOut>(`${P}/transporter-notes`, { transporterName: i.transporterName, idNumber: i.idNumber, vehicleReg: i.vehicleReg, phone: i.phone, permitNo: i.permitNo });
export const useCreateTransporterNote = (o?: ActionOptions<NoteIn, NoteOut>) => useErpAction(M, createTransporterNote, apiCreateNote, o);

type UpdateIn = Parameters<typeof updateTransporterDetails>[1];
type UpdateOut = ReturnType<typeof updateTransporterDetails>;
const apiUpdateNote = (i: UpdateIn) =>
  staffApi.put<UpdateOut>(`${P}/transporter-notes/${enc(i.noteId)}`, { transporterName: i.transporterName, idNumber: i.idNumber, vehicleReg: i.vehicleReg, phone: i.phone, permitNo: i.permitNo });
export const useUpdateTransporterDetails = (o?: ActionOptions<UpdateIn, UpdateOut>) => useErpAction(M, updateTransporterDetails, apiUpdateNote, o);

type AddGrowerIn = Parameters<typeof addGrowerToNote>[1];
type AddGrowerOut = ReturnType<typeof addGrowerToNote>;
const apiAddGrower = (i: AddGrowerIn) =>
  staffApi.post<AddGrowerOut>(`${P}/transporter-notes/${enc(i.noteId)}/growers`, { growerNo: i.growerNo, location: i.location, bales: i.bales, saleDay: i.saleDay, saleMonth: i.saleMonth });
export const useAddGrowerToNote = (o?: ActionOptions<AddGrowerIn, AddGrowerOut>) => useErpAction(M, addGrowerToNote, apiAddGrower, o);

type RemoveGrowerIn = Parameters<typeof removeGrowerFromNote>[1];
type RemoveGrowerOut = ReturnType<typeof removeGrowerFromNote>;
const apiRemoveGrower = (i: RemoveGrowerIn) => staffApi.post<RemoveGrowerOut>(`${P}/transporter-notes/${enc(i.noteId)}/growers/remove`, { index: i.index });
export const useRemoveGrowerFromNote = (o?: ActionOptions<RemoveGrowerIn, RemoveGrowerOut>) => useErpAction(M, removeGrowerFromNote, apiRemoveGrower, o);

type CompleteNoteIn = Parameters<typeof completeTransporterNote>[1];
type CompleteNoteOut = ReturnType<typeof completeTransporterNote>;
const apiCompleteNote = (i: CompleteNoteIn) => staffApi.post<CompleteNoteOut>(`${P}/transporter-notes/${enc(i.noteId)}/complete`);
export const useCompleteTransporterNote = (o?: ActionOptions<CompleteNoteIn, CompleteNoteOut>) => useErpAction(M, completeTransporterNote, apiCompleteNote, o);

type CaptureIn = Parameters<typeof captureBale>[1];
type CaptureOut = ReturnType<typeof captureBale>;
const apiCaptureBale = (i: CaptureIn) => staffApi.post<CaptureOut>(`${P}/bales`, { scaleBarcode: i.scaleBarcode, growerNo: i.growerNo, group: i.group, lot: i.lot });
export const useCaptureBale = (o?: ActionOptions<CaptureIn, CaptureOut>) => useErpAction(M, captureBale, apiCaptureBale, o);

type CompleteDeliveryIn = Parameters<typeof completeGrowerDelivery>[1];
type CompleteDeliveryOut = ReturnType<typeof completeGrowerDelivery>;
const apiCompleteDelivery = (i: CompleteDeliveryIn) => staffApi.post<CompleteDeliveryOut>(`${P}/deliveries/complete`, { growerNo: i.growerNo, gdnId: i.gdnId });
export const useCompleteGrowerDelivery = (o?: ActionOptions<CompleteDeliveryIn, CompleteDeliveryOut>) => useErpAction(M, completeGrowerDelivery, apiCompleteDelivery, o);

type EjectIn = Parameters<typeof ejectBale>[1];
type EjectOut = ReturnType<typeof ejectBale>;
const apiEjectBale = (i: EjectIn) => staffApi.post<EjectOut>(`${P}/bales/eject`, { scaleBarcode: i.scaleBarcode, reason: i.reason });
export const useEjectBale = (o?: ActionOptions<EjectIn, EjectOut>) => useErpAction(M, ejectBale, apiEjectBale, o);

/**
 * Scale simulator (development only — the server refuses it in production). One server route serves both the receiving screen's
 * "Weigh next bale" and the Administration → Devices simulator. The route needs `receiving.capture-bale` (the mock's admin simulator
 * needed `admin.settings`); the mass limit is 1–2000 kg on the server (1–400 kg in the admin mock) and the server does not round it.
 */
type WeighIn = Parameters<typeof weighNextBale>[1];
type WeighOut = ReturnType<typeof weighNextBale>;
const apiWeigh = (i: WeighIn) => staffApi.post<WeighOut>(`${P}/scale/weigh`, i?.mass !== undefined ? { mass: i.mass } : {});
export const useWeighNextBale = (o?: ActionOptions<WeighIn, WeighOut>) => useErpAction<WeighIn, WeighOut>(M, weighNextBale, apiWeigh, o);

type SimulateIn = Parameters<typeof simulateScaleReading>[1];
type SimulateOut = ReturnType<typeof simulateScaleReading>;
const apiSimulateScale = (i: SimulateIn) => staffApi.post<SimulateOut>(`${P}/scale/weigh`, i?.mass !== undefined ? { mass: Math.round(i.mass) } : {});
export const useSimulateScaleReading = (o?: ActionOptions<SimulateIn, SimulateOut>) => useErpAction<SimulateIn, SimulateOut>(M, simulateScaleReading, apiSimulateScale, o);
