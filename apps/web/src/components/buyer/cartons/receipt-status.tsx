import { Badge, Callout } from "@tobacco/ui";

export const receiptTone = (status: string): "success" | "warning" | "danger" => (status === "CONFIRMED" ? "success" : status === "CANCELLED" ? "danger" : "warning");
export const receiptLabel = (status: string) => (status === "OPEN" ? "Storing cartons" : status === "CONFIRMED" ? "All on decks" : "Cancelled");

/** The loss and the yield as text: "7.0%", or a dash when nothing was sent. */
export const pct = (v: string | null) => (v === null ? "—" : `${v}%`);

/** Shown instead of the action buttons to someone who can read the receipts but whose role does not record what comes back. */
export function ReceiveRoleNote() {
  return (
    <Callout tone="info" title="You can see this but not record it" data-testid="receive-role-note">
      Recording processed tobacco coming back from the factory, and storing the cartons, is done by the Warehouse Manager, the Operations Officer or a Buyer Administrator. Ask one of them, or ask your Buyer Administrator to change your role.
    </Callout>
  );
}

export function ReceiptStatusBadge({ status }: { status: string }) {
  return <Badge tone={receiptTone(status)} dot data-testid="receipt-status">{receiptLabel(status)}</Badge>;
}
