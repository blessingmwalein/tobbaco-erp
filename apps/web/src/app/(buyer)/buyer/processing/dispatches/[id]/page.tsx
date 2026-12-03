"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Download, PackageOpen } from "lucide-react";
import type { DispatchDto, ProcessingReconciliationDto, ReceiptListItemDto } from "@tobacco/shared";
import { Badge, Button, Callout, Card, CardContent, CardHeader, CardTitle, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, KeyValue, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, toast } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { pct, ReceiptStatusBadge, ReceiveRoleNote } from "@/components/buyer/cartons/receipt-status";
import { buyerApi, describeError, saveBlob, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";

/** What was sent against what came back in cartons, the receipts, and closing the dispatch as fully processed. */
function ProcessedCard({ dispatchId, dispatchStatus }: { dispatchId: string; dispatchStatus: string }) {
  const can = useBuyerCan();
  const canReceive = can("buyer.returns.receive");
  const rec = useBuyerQuery<ProcessingReconciliationDto>(`/buyer/processing/reconciliation/${dispatchId}`, undefined, { key: ["buyer/processing-reconciliation", dispatchId] });
  const receipts = useBuyerQuery<{ items: ReceiptListItemDto[] }>("/buyer/processing/receipts", { page: 1, pageSize: 100, dispatchId }, { key: ["buyer/receipts", "dispatch", dispatchId] });
  const [closeOpen, setCloseOpen] = useState(false);
  const [explanation, setExplanation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const close = useBuyerMutation(() => buyerApi.post(`/buyer/processing/reconciliation/${dispatchId}/close`, { explanation: explanation.trim() }), {
    invalidate: [["buyer/dispatches"], ["buyer/processing-reconciliation"], ["buyer/receipts"]],
    success: "Dispatch closed",
    toastError: false,
    onSuccess: () => { setCloseOpen(false); setExplanation(""); setError(null); void rec.refetch(); },
  });

  const r = rec.data;
  const items = receipts.data?.items ?? [];
  const live = items.filter((x) => x.status !== "CANCELLED");
  const canClose = canReceive && dispatchStatus !== "CLOSED" && live.length > 0 && live.every((x) => x.status === "CONFIRMED");
  return (
    <Card data-testid="processed-card">
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle>Processed tobacco back from the factory</CardTitle>
        <div className="flex flex-wrap gap-2">
          {canReceive && dispatchStatus !== "CLOSED" ? <Button asChild size="sm"><Link href={`/buyer/processing/receipts/new?dispatchId=${dispatchId}`} data-testid="receive-processed"><PackageOpen /> Receive processed tobacco</Link></Button> : null}
          {canClose ? <Button size="sm" variant="secondary" onClick={() => setCloseOpen(true)} data-testid="close-dispatch">Close dispatch</Button> : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!canReceive ? <ReceiveRoleNote /> : null}
        {rec.error ? <Callout tone="danger" title="Could not load what came back">{describeError(rec.error)} If this keeps happening, the processed-cartons database update may not have been applied yet.</Callout> : null}
        {r ? (
          <KeyValue columns={3} items={[
            { label: "Sent", value: `${r.sentBales} bales · ${r.sentKg} kg` },
            { label: "Back in cartons", value: `${r.cartons} · ${r.returnedKg} kg` },
            { label: "Loss", value: `${r.lossKg} kg · ${pct(r.lossPct)}` },
            { label: "Yield", value: pct(r.yieldPct) },
            { label: "Cartons not on a deck yet", value: r.unstoredCartons },
            { label: "Receipts", value: r.receipts },
          ]} />
        ) : null}
        {r?.closedAt ? <Callout tone="success" title="Closed as fully processed">{r.closeExplanation}</Callout> : null}
        {items.length ? (
          <Table aria-label="Receipts for this dispatch">
            <TableHeader><TableRow><TableHead>Receipt</TableHead><TableHead className="text-right">Cartons</TableHead><TableHead className="text-right">Mass (kg)</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>{items.map((x) => <TableRow key={x.id}><TableCell><Link href={`/buyer/processing/receipts/${x.id}`} className="font-medium text-primary hover:underline">{x.reference}</Link></TableCell><TableCell className="text-right">{x.stored} of {x.cartons}</TableCell><TableCell className="text-right">{x.massKg}</TableCell><TableCell><ReceiptStatusBadge status={x.status} /></TableCell></TableRow>)}</TableBody>
          </Table>
        ) : <p className="text-sm text-muted-foreground">Nothing has come back for this dispatch yet.</p>}
      </CardContent>
      <Dialog open={closeOpen} onOpenChange={(o) => { setCloseOpen(o); if (!o) setError(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Close this dispatch?</DialogTitle><DialogDescription>The bales sent are then accounted for by the cartons that came back. Say why you are closing it, including any loss.</DialogDescription></DialogHeader>
          <DialogBody className="space-y-3">
            {error ? <Callout tone="danger" title="Could not close">{error}</Callout> : null}
            {r ? <p className="text-sm text-muted-foreground">Sent {r.sentKg} kg, back {r.returnedKg} kg: a loss of {r.lossKg} kg ({pct(r.lossPct)}).</p> : null}
            <Field label="Explanation" required><Textarea value={explanation} onChange={(e) => setExplanation(e.target.value)} rows={3} aria-label="Why it is being closed" /></Field>
          </DialogBody>
          <DialogFooter><Button variant="secondary" onClick={() => setCloseOpen(false)}>Cancel</Button><Button disabled={explanation.trim().length < 5} loading={close.isPending} onClick={() => close.mutate(undefined as never, { onError: (e) => setError(describeError(e)) })} data-testid="confirm-close-dispatch">Close dispatch</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** One dispatch to the factory: what was sent, to whom, the dispatch note, and what came back in cartons. */
export default function DispatchDetailPage() {
  const { id } = useParams<{ id: string }>();
  const query = useBuyerQuery<DispatchDto>(`/buyer/processing/dispatches/${id}`, undefined, { key: ["buyer/dispatches", id] });

  async function note() {
    try {
      const file = await buyerApi.download(`/buyer/processing/dispatches/${id}/note`);
      saveBlob(file.blob, file.filename || "dispatch-note.pdf");
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  const d = query.data;
  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <BuyerQueryState loading={query.isLoading} error={query.error} retry={() => void query.refetch()}>
        {d ? (
          <div className="space-y-5" data-testid="dispatch-detail">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <Button asChild variant="ghost" size="sm" className="-ml-3"><Link href="/buyer/processing/dispatches"><ArrowLeft /> Dispatch history</Link></Button>
                <h1 className="text-xl font-semibold tracking-tight">{d.reference}</h1>
                <p className="text-sm text-muted-foreground">Sent to {d.processingCompany.name} on {new Date(d.dispatchDate).toLocaleDateString()}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={d.status === "RETURNED" || d.status === "CLOSED" ? "success" : "warning"}>{d.status.replaceAll("_", " ")}</Badge>
                <Button variant="secondary" onClick={() => void note()} data-testid="dispatch-note"><Download /> Dispatch note (PDF)</Button>
              </div>
            </div>
            <Card>
              <CardContent className="pt-6">
                <KeyValue columns={2} items={[
                  { label: "Factory", value: d.processingCompany.name },
                  { label: "Bales", value: d.totalBales },
                  { label: "Mass", value: `${d.totalMassKg} kg` },
                  { label: "Reason", value: d.reason },
                  { label: "Notes", value: d.notes ?? "—" },
                ]} />
              </CardContent>
            </Card>
            <ProcessedCard dispatchId={d.id} dispatchStatus={d.status} />
            <Card>
              <CardHeader><CardTitle>Bales sent</CardTitle></CardHeader>
              <CardContent>
                <div className="max-h-[32rem] overflow-auto rounded-xl border border-border">
                  <Table aria-label="Bales sent">
                    <TableHeader><TableRow><TableHead>Barcode</TableHead><TableHead className="text-right">Mass (kg)</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {(d.bales ?? []).map((b) => (
                        <TableRow key={b.id}><TableCell className="font-mono text-xs">{b.barcode}</TableCell><TableCell className="text-right">{b.massKgAtDispatch}</TableCell><TableCell><Badge tone={b.status === "RETURNED" ? "success" : b.status === "MISSING" ? "danger" : "warning"}>{b.status}</Badge></TableCell></TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : null}
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
