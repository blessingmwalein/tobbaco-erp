import type { AuditEntry, Bale, DispatchNote, ShipmentExport, Warehouse } from "@tobacco/shared";

/**
 * Read models of the floor-dispatch screens that must not depend on how much a snapshot carries (a snapshot is capped; a note's bales,
 * a warehouse's ready bales and the audit of one note are not). Served by apps/api `erp/dispatch` (`/erp/dispatch/hub`,
 * `/erp/dispatch/notes/:id/detail`). Ports of `selectWarehouseOverview`, `selectDispatchHub` and `selectDispatchDetail`
 * (apps/web/src/mock/domain/dispatch.ts). "Ready" means exactly what `checkBaleForDispatch` lets onto a note: a live ticketed bale on no
 * note, its sale released, no rejected sale code, and its buyer packs at that warehouse.
 */
export interface DispatchWarehouseOverview {
  warehouse: Warehouse;
  /** The buyers who pack at this warehouse. */
  buyerCodes: string[];
  readyBales: number;
  readyMassKg: number;
  /** Bales on POSTED notes to this warehouse. */
  dispatchedBales: number;
}

export interface DispatchHubFacts {
  overview: DispatchWarehouseOverview[];
  /** Bales of a sale that is not released yet and on no note (dispatch will refuse them). */
  unreleasedBales: number;
}

export interface DispatchBaleRow {
  bale: Bale;
  growerName: string;
  saleId?: string;
  saleRef?: number;
  buyerName?: string;
}

export interface ErpDispatchDetail {
  note: DispatchNote;
  warehouse?: Warehouse;
  buyerCodes: string[];
  /** A cancelled note shows the bales it held when it was cancelled. */
  bales: DispatchBaleRow[];
  audit: AuditEntry[];
  exports: ShipmentExport[];
  createdByName: string;
  postedByName?: string;
  cancelledByName?: string;
  /** Loadable bales for this destination not yet on any note (the target for the tally). */
  readyForDestination: number;
}

/** Sales' worth of rows one detail call returns at most (a truck holds a few hundred bales). */
export const MAX_DETAIL_BALES = 2_000;
