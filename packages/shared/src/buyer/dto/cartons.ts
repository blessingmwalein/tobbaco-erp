/**
 * Processed tobacco in cartons: wire shapes shared by the API and the buyer web app. The factory returns processed tobacco in CARTONS against
 * a dispatch; each carton has its own barcode (printed by the system as a label), a processed grade and a net mass; scanning a carton puts it
 * on a deck in a processed warehouse. A dispatch's mass reconciliation compares what was sent (bales) with what came back (cartons).
 */
export const CARTON_STATUSES = ["EXPECTED", "IN_STOCK", "DISPATCHED", "EXCEPTION"] as const;
export type CartonStatus = (typeof CARTON_STATUSES)[number];

export const CARTON_STATUS_LABELS: Record<CartonStatus, string> = {
  EXPECTED: "Label printed: not scanned yet",
  IN_STOCK: "In stock",
  DISPATCHED: "Sent on",
  EXCEPTION: "Exception",
};

export interface CartonDto {
  id: string;
  barcode: string;
  grade: string;
  massKg: string;
  status: CartonStatus;
  receipt: { id: string; reference: string };
  dispatch: { id: string; reference: string };
  warehouse: { id: string; name: string } | null;
  deckCode: string | null;
  bayCode: string | null;
  palletLabel: string | null;
  storedAt: string | null;
  labelPrintedAt: string | null;
}

export interface ReceiptLineDto {
  grade: string;
  cartons: number;
  massKg: string;
  stored: number;
}

export interface ReceiptProgressDto {
  total: number;
  stored: number;
  remaining: number;
  complete: boolean;
}

export interface ReceiptListItemDto {
  id: string;
  reference: string;
  dispatch: { id: string; reference: string };
  processingCompany: { id: string; name: string };
  /** OPEN until every carton is stored, then CONFIRMED; CANCELLED when withdrawn. */
  status: string;
  cartons: number;
  stored: number;
  massKg: string;
  startedAt: string;
  startedByName: string | null;
}

export interface ReceiptDto extends ReceiptListItemDto {
  notes: string | null;
  warehouse: { id: string; code: string; name: string } | null;
  lines: ReceiptLineDto[];
  cartonList: CartonDto[];
  progress: ReceiptProgressDto;
  confirmedAt: string | null;
  labelsPrintedAt: string | null;
}

export interface CartonPlacementDto {
  barcode: string;
  grade: string;
  deck: { id: string; code: string; bayId: string; bayCode: string; palletLabel: string | null };
  kind: "SAME_GRADE" | "ASSIGNED" | "EMPTY" | "CHOSEN";
  overflow: boolean;
  count: number;
  capacity: number | null;
}

export interface CartonScanResultDto {
  placement: CartonPlacementDto;
  progress: ReceiptProgressDto;
  /** That was the last carton: the receipt is now complete. */
  complete: boolean;
}

export interface CartonArrangeAllResultDto {
  arranged: number;
  decksUsed: string[];
  complete: boolean;
}

/** A dispatch's mass reconciliation: what was sent to the factory (bales) against what came back (cartons). */
export interface ProcessingReconciliationDto {
  dispatch: { id: string; reference: string; date: string; status: string };
  processingCompany: { id: string; name: string };
  blendReference: string | null;
  sentBales: number;
  sentKg: string;
  receipts: number;
  cartons: number;
  /** Cartons declared but not yet scanned onto a deck. */
  unstoredCartons: number;
  returnedKg: string;
  /** Sent minus returned, and as a percentage of what was sent (negative: more came back than went). Null when nothing was sent. */
  lossKg: string;
  lossPct: string | null;
  yieldPct: string | null;
  closedAt: string | null;
  closeExplanation: string | null;
}

export interface CartonStockDto {
  grade: string;
  cartons: number;
  massKg: string;
}
