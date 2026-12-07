/**
 * Factory blends: wire shapes shared by the API and the buyer web app. A blend is a recipe by grade that a supervisor approves (which reserves
 * the oldest bales), staff pick from a location-sorted sheet and scan to confirm, and the blend is then dispatched to the processing factory.
 */
export const BLEND_STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PICKING", "COLLECTED", "DISPATCHED", "CANCELLED"] as const;
export type BlendStatus = (typeof BLEND_STATUSES)[number];

export const BLEND_STATUS_LABELS: Record<BlendStatus, string> = {
  DRAFT: "Draft",
  PENDING_APPROVAL: "Waiting for approval",
  APPROVED: "Approved: bales reserved",
  PICKING: "Being picked",
  COLLECTED: "Collected: ready to send",
  DISPATCHED: "Sent to the factory",
  CANCELLED: "Cancelled",
};

export interface BlendLineDto {
  id: string;
  grade: string;
  /** The tobacco component the line asks for (its code and name); null = any component. */
  component: string | null;
  componentName: string | null;
  /** Bales the recipe asks for. */
  bales: number;
  /** Bales reserved for it (0 until approved) and how many of them are collected. */
  reserved: number;
  collected: number;
}

export interface BlendReservationDto {
  id: string;
  lineId: string;
  baleId: string;
  barcode: string;
  grade: string;
  /** The bale's tobacco component (name); null when not classified. */
  componentName: string | null;
  growerNo: string | null;
  lotNo: string | null;
  massKg: string;
  /** Where to find it: the deck (row), its bay and the pallet label; null when the bale is not on a deck. */
  deckCode: string | null;
  bayCode: string | null;
  palletLabel: string | null;
  collected: boolean;
  collectedAt: string | null;
  collectedByName: string | null;
}

export interface BlendProgressDto {
  total: number;
  collected: number;
  remaining: number;
  complete: boolean;
}

export interface BlendListItemDto {
  id: string;
  reference: string;
  name: string;
  processingCompany: { id: string; name: string };
  status: BlendStatus;
  /** Bales asked for in total. */
  totalBales: number;
  createdAt: string;
  createdByName: string | null;
  approvedAt: string | null;
}

export interface BlendDto extends BlendListItemDto {
  notes: string | null;
  lines: BlendLineDto[];
  /** The reserved bales, in picking order (by location). Empty until the blend is approved. */
  reservations: BlendReservationDto[];
  progress: BlendProgressDto;
  submittedAt: string | null;
  approvedByName: string | null;
  approvalNote: string | null;
  selfApproved: boolean;
  /** Why the last approval was refused (the recipe went back to draft). */
  sentBackNote: string | null;
  pickingPrintedAt: string | null;
  collectedAt: string | null;
  dispatchedAt: string | null;
  dispatch: { id: string; reference: string } | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface BlendCollectResultDto {
  bale: { barcode: string; grade: string; componentName: string | null; deckCode: string | null; bayCode: string | null };
  progress: BlendProgressDto;
  status: BlendStatus;
}

/** Stock a blend can draw on: bales on a deck that no blend holds, by grade and tobacco component (component null = not classified yet). */
export interface StockByGradeDto {
  grade: string;
  component: string | null;
  componentName: string | null;
  available: number;
}

/** A bale a blend line could draw on, for the "eligible bales" preview (oldest first). */
export interface EligibleBaleDto {
  id: string;
  barcode: string;
  grade: string;
  timbGrade: string | null;
  componentName: string | null;
  massKg: string;
  receivedAt: string | null;
  deckCode: string | null;
  bayCode: string | null;
}

export interface EligibleBalesDto {
  /** Every eligible bale, and the first few (oldest) of them. */
  total: number;
  bales: EligibleBaleDto[];
}
