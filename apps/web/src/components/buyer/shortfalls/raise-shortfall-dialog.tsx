"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { SHORTFALL_REASONS, SHORTFALL_REASON_LABELS, type ShortfallRaiseResultDto, type ShortfallReason } from "@tobacco/shared";
import { Button, Callout, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Textarea } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { buyerApi, describeError, useBuyerMutation } from "@/lib/api";

export interface RaiseShortfallTarget {
  purchaseId: string;
  purchaseReference: string;
  /** Set: the bales of this shipment that were not received. Unset: the bales that were never dispatched. */
  shipmentId?: string;
  shipmentReference?: string;
  count: number;
}

/**
 * Report missing bales: a shipment's unscanned bales, or a purchase's never-dispatched bales. They go to a supervisor to investigate and
 * approve; until then they still block confirming the shipment and closing the purchase.
 */
export function RaiseShortfallDialog({ target, onClose }: { target: RaiseShortfallTarget | null; onClose: () => void }) {
  const onShipment = Boolean(target?.shipmentId);
  const [reason, setReason] = useState<ShortfallReason | "">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const raise = useBuyerMutation(
    (t: RaiseShortfallTarget) => buyerApi.post<ShortfallRaiseResultDto>("/buyer/shortfalls/raise", { purchaseId: t.purchaseId, shipmentId: t.shipmentId, reason: reason || undefined, note: note.trim() || undefined }),
    {
      invalidate: [["buyer/shortfalls"], ["reconciliation"], ["reconciliations"], ["purchases"], ["receiving/sessions"]],
      success: (r) => `${r.raised} bale${r.raised === 1 ? "" : "s"} reported missing`,
      toastError: false,
      onSuccess: () => { setNote(""); setReason(""); setError(null); onClose(); },
    },
  );

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) { setError(null); onClose(); } }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Report missing bales</DialogTitle>
          <DialogDescription>
            {target ? (onShipment ? `${target.count} bale${target.count === 1 ? "" : "s"} of ${target.shipmentReference} were not received.` : `${target.count} bale${target.count === 1 ? "" : "s"} of ${target.purchaseReference} were never dispatched.`) : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {error ? <Callout tone="danger" title="Could not report">{error}</Callout> : null}
          <Callout tone="info" title="What happens next">
            A supervisor investigates where the bales went and why, resolves each as found or lost, and a second person approves. Until then the {onShipment ? "shipment cannot be confirmed" : "purchase cannot be closed"}.
          </Callout>
          <Field label="Reason" hint={`Leave it if you do not know yet: it starts as "${onShipment ? "Not received" : "Not dispatched"}" and the supervisor sets it.`}>
            <BuyerSelect label="Reason" value={reason} onValueChange={(v) => setReason(v as ShortfallReason)} placeholder={onShipment ? "Not received (default)" : "Not dispatched (default)"} options={SHORTFALL_REASONS.map((r) => ({ value: r, label: SHORTFALL_REASON_LABELS[r] }))} />
          </Field>
          <Field label="Note" hint="Anything the supervisor should know (optional).">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} aria-label="Note" />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={raise.isPending} onClick={() => target && void raise.mutateAsync(target).catch((e) => setError(describeError(e)))} data-testid="confirm-raise-shortfall">
            <AlertTriangle /> Report {target?.count ?? 0} missing
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
