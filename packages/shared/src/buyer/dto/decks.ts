/**
 * Stock Management decks: wire shapes shared by the API and the buyer web app. A deck is a warehouse row in the client's words; it holds ONE grade
 * at a time and a number of bales (its capacity); the pallet at its bottom is a label. Received bales are arranged on decks by grade.
 */
export interface DeckDto {
  id: string;
  code: string;
  bayId: string;
  bayCode: string;
  palletLabel: string | null;
  /** The grade set aside for the deck in setup; null: it takes the grade of the first bale put on it. */
  grade: string | null;
  /** Bales it holds before it is full; null: no limit. */
  capacity: number | null;
  /** Bales on it now. */
  count: number;
  /** The distinct grades of the bales on it (empty when it is empty). */
  contents: string[];
  /** Switched off: not used for arranging, not shown on the arrange screen. */
  active: boolean;
  /** Places left (null: no limit). */
  free: number | null;
  full: boolean;
}

export interface DeckBoardDto {
  warehouse: { id: string; name: string; kind: string };
  bays: Array<{ id: string; code: string; name: string | null; active: boolean }>;
  /** In fill order: bay, then deck. Includes decks that are switched off. */
  decks: DeckDto[];
}

export type DeckPlacementKind = "SAME_GRADE" | "ASSIGNED" | "EMPTY" | "CHOSEN";

export interface ArrangePlacementDto {
  baleId: string;
  barcode: string;
  grade: string;
  deck: { id: string; code: string; bayId: string; bayCode: string; palletLabel: string | null };
  kind: DeckPlacementKind;
  /** The grade's earlier deck was full and it carried on to this one. */
  overflow: boolean;
  /** Bales on the deck after this one, and its capacity (null: no limit). */
  count: number;
  capacity: number | null;
}

export interface ArrangeScanResultDto {
  placement: ArrangePlacementDto;
  /** Received bales of the session still without a deck. */
  waiting: number;
  /** That was the last one and the confirmed session is now complete. */
  complete: boolean;
}

export interface ArrangeAllResultDto {
  arrangedBales: number;
  decksUsed: string[];
  complete: boolean;
}

export interface SessionArrangementDto {
  sessionStatus: string;
  warehouse: { id: string; code: string; name: string } | null;
  receivedBales: number;
  onDecks: number;
  waiting: Array<{ grade: string; count: number }>;
}
