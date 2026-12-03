/** A wrong, unexpected or rejected scan in a receiving session. Open ones must be closed before the session can be confirmed. */
export interface ReceivingExceptionRow {
  id: string;
  barcode: string;
  kind: string;
  explanation: string;
  status: string;
  raisedAt?: string;
  resolvedAt?: string | null;
  resolution?: string | null;
}

const KIND_LABELS: Record<string, string> = {
  WRONG_PURCHASE: "Not on this purchase",
  WRONG_BUYER: "Another buyer's bale",
  UNEXPECTED: "Not on this shipment",
  INVALID_BARCODE: "Barcode not valid",
  EXCEPTION: "Bale was approved as lost",
  DUPLICATE_SCAN: "Scanned twice",
};

/** What happened, in words ("WRONG_PURCHASE" → "Not on this purchase"). */
export function exceptionKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? (kind ? kind.replaceAll("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()) : "Rejected scan");
}

/** The note offered when closing exceptions: the usual reason, editable. */
export const DEFAULT_CLOSE_NOTE = "Scanned by mistake; the correct bales were scanned afterwards.";

export const openExceptionsOf = <T extends Pick<ReceivingExceptionRow, "status">>(rows: readonly T[] | undefined): T[] => (rows ?? []).filter((e) => e.status === "OPEN");

/**
 * May the session be confirmed from the screen? Only what is still unresolved blocks it: bales not yet received and exceptions still open.
 * A wrong scan that was already closed stays in the history but no longer counts (the server decides the same way).
 */
export function canConfirmSession(f: { status: string; missingBales: number; openExceptions: number }): boolean {
  return f.status === "OPEN" && f.missingBales === 0 && f.openExceptions === 0;
}

/** The sentence for the heading of the panel: "2 scans need closing …". */
export function exceptionsHeading(open: number): string {
  return `${open} ${open === 1 ? "scan needs" : "scans need"} closing before this session can be confirmed`;
}
