import { Badge } from "@tobacco/ui";

export const receiptTone = (status: string): "success" | "warning" | "danger" => (status === "CONFIRMED" ? "success" : status === "CANCELLED" ? "danger" : "warning");
export const receiptLabel = (status: string) => (status === "OPEN" ? "Storing cartons" : status === "CONFIRMED" ? "All on decks" : "Cancelled");

/** The loss and the yield as text: "7.0%", or a dash when nothing was sent. */
export const pct = (v: string | null) => (v === null ? "—" : `${v}%`);

export function ReceiptStatusBadge({ status }: { status: string }) {
  return <Badge tone={receiptTone(status)} dot data-testid="receipt-status">{receiptLabel(status)}</Badge>;
}
