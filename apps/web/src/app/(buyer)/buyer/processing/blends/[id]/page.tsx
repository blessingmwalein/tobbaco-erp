"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Ban, CheckCircle2, Download, FileText, PackageOpen, Pencil, Printer, Send, Undo2, Repeat2 } from "lucide-react";
import type { BlendCollectResultDto, BlendDto, BlendReservationDto } from "@tobacco/shared";
import type { CreateBlendInput } from "@tobacco/validation";
import { Badge, BarcodeScannerInput, Button, Callout, Card, CardContent, CardHeader, CardTitle, ConfirmDialog, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, KeyValue, ScanHistory, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, toast } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { BlendForm } from "@/components/buyer/blends/blend-form";
import { BlendStatusBadge } from "@/components/buyer/blends/blend-status";
import { TallyCard, useScanFeed } from "@/components/floor/workspace";
import { buyerApi, describeError, saveBlob, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);
const where = (r: Pick<BlendReservationDto, "deckCode" | "bayCode" | "palletLabel">) => (r.deckCode ? `Deck ${r.deckCode} · bay ${r.bayCode ?? "—"}${r.palletLabel ? ` · pallet ${r.palletLabel}` : ""}` : "No deck");

/** One blend, from recipe to the factory. What a person sees and can do depends on the blend's status and on their role. */
export default function BlendWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const blend = useBuyerQuery<BlendDto>(`/buyer/processing/blends/${id}`, undefined, { key: ["buyer/blends", id] });
  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <BuyerQueryState loading={blend.isLoading} error={blend.error} retry={() => void blend.refetch()}>
        {blend.data ? <Workspace blend={blend.data} onChanged={() => void blend.refetch()} /> : null}
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}

function Workspace({ blend, onChanged }: { blend: BlendDto; onChanged: () => void }) {
  const can = useBuyerCan();
  const canManage = can("buyer.blend.manage");
  const canApprove = can("buyer.blend.approve");
  const canCollect = can("buyer.blend.collect");
  const feed = useScanFeed(`blend-${blend.id}`);
  const s = blend.status;
  const base = `/buyer/processing/blends/${blend.id}`;

  const [editOpen, setEditOpen] = useState(false);
  const [approveOpen, setApproveOpen] = useState(false);
  const [backOpen, setBackOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [swapTarget, setSwapTarget] = useState<BlendReservationDto | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const invalidate = [["buyer/blends"], ["buyer/blend-stock"], ["buyer/decks"], ["buyer/dispatches"]];
  const close = (fn: (v: boolean) => void) => { fn(false); setText(""); setError(null); };
  const act = useBuyerMutation((v: { path: string; body?: object }) => buyerApi.post<BlendDto>(`${base}/${v.path}`, v.body ?? {}), { invalidate, toastError: false, onSuccess: () => { setError(null); onChanged(); } });
  const run = (path: string, body: object | undefined, message: string, after?: () => void) =>
    act.mutate({ path, body }, { onSuccess: () => { toast.success(message); after?.(); }, onError: (e) => setError(describeError(e)) });
  const update = useBuyerMutation(
    async (v: { values: CreateBlendInput; submit: boolean }) => {
      const saved = await buyerApi.patch<BlendDto>(base, v.values);
      return v.submit ? buyerApi.post<BlendDto>(`${base}/submit`, {}) : saved;
    },
    { invalidate, success: "Blend saved", toastError: false, onSuccess: () => { setEditOpen(false); onChanged(); } },
  );
  const dispatch = useBuyerMutation((notes: string) => buyerApi.post<{ blend: BlendDto; dispatch: { id: string; reference: string } }>(`${base}/dispatch`, { notes: notes.trim() || undefined }), {
    invalidate,
    success: (r) => `Sent to the factory on ${(r as { dispatch: { reference: string } }).dispatch.reference}`,
    toastError: false,
    onSuccess: () => { close(setDispatchOpen); onChanged(); },
  });

  /** Every scan goes to the server, which decides; its own sentence is shown and kept in the history. */
  const onScan = feed.track(async (value) => {
    try {
      const r = await buyerApi.post<BlendCollectResultDto>(`${base}/collect`, { barcode: value });
      onChanged();
      return { ok: true, message: `Collected · ${r.progress.collected} of ${r.progress.total}${r.progress.complete ? " · all collected: ready to send" : ""}` };
    } catch (e) {
      return { ok: false, message: describeError(e) };
    }
  });

  async function download(path: string, fallback: string) {
    try {
      const file = await buyerApi.download(path);
      saveBlob(file.blob, file.filename || fallback);
      onChanged();
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  const picking = s === "APPROVED" || s === "PICKING";
  const reserved = blend.reservations.length > 0;

  return (
    <div className="space-y-5" data-testid="blend-workspace">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Button asChild variant="ghost" size="sm" className="-ml-3"><Link href="/buyer/processing/blends"><ArrowLeft /> All blends</Link></Button>
          <h1 className="text-xl font-semibold tracking-tight">{blend.reference} · {blend.name}</h1>
          <p className="text-sm text-muted-foreground">For {blend.processingCompany.name} · prepared by {blend.createdByName ?? "—"} on {new Date(blend.createdAt).toLocaleDateString()}</p>
        </div>
        <BlendStatusBadge status={s} />
      </div>

      {error ? <Callout tone="danger" title="That did not work">{error}</Callout> : null}
      {s === "DRAFT" && blend.sentBackNote ? <Callout tone="warning" title="Sent back for changes">{blend.sentBackNote}</Callout> : null}
      {s === "CANCELLED" ? <Callout tone="danger" title="Cancelled">{blend.cancelReason}{blend.cancelledAt ? ` · ${when(blend.cancelledAt)}` : ""}</Callout> : null}
      {s === "DISPATCHED" ? (
        <Callout tone="success" title="Sent to the factory">
          {when(blend.dispatchedAt)}
          {blend.dispatch ? <> · <Link href={`/buyer/processing/dispatches/${blend.dispatch.id}`} className="font-medium underline">{blend.dispatch.reference}</Link></> : null}
        </Callout>
      ) : null}
      {blend.selfApproved ? <Callout tone="warning" title="Approved by the person who prepared it">Nobody else in the company could approve it.</Callout> : null}

      {/* ── the next step ── */}
      <Card>
        <CardHeader><CardTitle>What happens next</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {s === "DRAFT" && canManage ? <>
            <Button variant="secondary" onClick={() => setEditOpen(true)} data-testid="edit-blend"><Pencil /> Edit recipe</Button>
            <Button onClick={() => run("submit", undefined, "Blend sent for approval")} loading={act.isPending} data-testid="submit-blend"><Send /> Send for approval</Button>
          </> : null}
          {s === "PENDING_APPROVAL" ? (canApprove ? <>
            <Button variant="success" onClick={() => setApproveOpen(true)} data-testid="approve-blend"><CheckCircle2 /> Approve and reserve the bales</Button>
            <Button variant="secondary" onClick={() => setBackOpen(true)} data-testid="send-back-blend"><Undo2 /> Send back</Button>
          </> : <p className="text-sm text-muted-foreground">Waiting for a supervisor to approve it. Approving reserves the oldest bales of each grade.</p>) : null}
          {(picking || s === "COLLECTED") && canCollect ? <Button variant={picking ? "primary" : "secondary"} onClick={() => void download(`${base}/picking-sheet`, `picking-instructions_${blend.reference}.pdf`)} data-testid="print-picking"><Printer /> Print Picking Instructions</Button> : null}
          {s === "COLLECTED" && canCollect ? <Button variant="success" onClick={() => setDispatchOpen(true)} data-testid="dispatch-blend"><Send /> Dispatch to factory</Button> : null}
          {s === "DISPATCHED" && blend.dispatch && can("buyer.returns.receive") ? <Button asChild><Link href={`/buyer/processing/receipts/new?dispatchId=${blend.dispatch.id}`} data-testid="receive-processed"><PackageOpen /> Receive processed tobacco</Link></Button> : null}
          {s === "DISPATCHED" && blend.dispatch ? <Button variant="secondary" onClick={() => void download(`/buyer/processing/dispatches/${blend.dispatch!.id}/note`, "dispatch-note.pdf")} data-testid="dispatch-note"><Download /> Dispatch note (PDF)</Button> : null}
          {s === "DISPATCHED" && blend.dispatch && !can("buyer.returns.receive") ? <p className="text-sm text-muted-foreground">When the factory returns the cartons, the Warehouse Manager or Operations Officer records them from the dispatch.</p> : null}
          {["DRAFT", "PENDING_APPROVAL", "APPROVED", "PICKING", "COLLECTED"].includes(s) && canManage ? <Button variant="ghost" onClick={() => setCancelOpen(true)} data-testid="cancel-blend"><Ban /> Cancel blend</Button> : null}
          {s === "APPROVED" && !canCollect ? <p className="text-sm text-muted-foreground">The bales are reserved. Warehouse staff print the picking instructions and collect them.</p> : null}
        </CardContent>
      </Card>

      {/* ── the recipe ── */}
      <Card>
        <CardHeader><CardTitle>Recipe by grade and component</CardTitle></CardHeader>
        <CardContent>
          <Table aria-label="Recipe">
            <TableHeader><TableRow><TableHead>Grade</TableHead><TableHead>Component</TableHead><TableHead className="text-right">Asked</TableHead><TableHead className="text-right">Reserved</TableHead><TableHead className="text-right">Collected</TableHead></TableRow></TableHeader>
            <TableBody>
              {blend.lines.map((l) => (
                <TableRow key={l.id}><TableCell className="font-medium">{l.grade}</TableCell><TableCell data-testid="line-component">{l.componentName ?? <span className="text-muted-foreground">Any</span>}</TableCell><TableCell className="text-right">{l.bales}</TableCell><TableCell className="text-right">{l.reserved || "—"}</TableCell><TableCell className="text-right">{l.reserved ? l.collected : "—"}</TableCell></TableRow>
              ))}
              <TableRow><TableCell className="font-semibold">Total</TableCell><TableCell className="text-right font-semibold">{blend.totalBales}</TableCell><TableCell className="text-right font-semibold">{reserved ? blend.progress.total : "—"}</TableCell><TableCell className="text-right font-semibold">{reserved ? blend.progress.collected : "—"}</TableCell></TableRow>
            </TableBody>
          </Table>
          {blend.notes ? <p className="mt-3 text-sm text-muted-foreground">{blend.notes}</p> : null}
        </CardContent>
      </Card>

      {/* ── collecting ── */}
      {picking && reserved ? (
        <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
          <Card>
            <CardHeader><CardTitle>Confirm collection</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {canCollect ? <>
                <p className="text-sm text-muted-foreground">Find each bale on its deck, then scan its ticket barcode at the barcode station.</p>
                <BarcodeScannerInput label="Bale ticket barcode" placeholder="Scan the bale you collected…" onScan={onScan} sound={feed.sound} data-testid="scanner-input" />
                <ScanHistory entries={feed.entries} emptyLabel="No bales scanned yet" />
              </> : <Callout tone="info" title="Read only">Your role can see the blend but not confirm collection.</Callout>}
            </CardContent>
          </Card>
          <TallyCard label="Bales collected" value={blend.progress.collected} total={Math.max(blend.progress.total, 1)} doneLabel="All collected" />
        </div>
      ) : null}

      {/* ── the reserved bales, in picking order ── */}
      {reserved ? (
        <Card>
          <CardHeader><CardTitle>Reserved bales · in picking order</CardTitle></CardHeader>
          <CardContent>
            <div className="max-h-[32rem] overflow-auto rounded-xl border border-border">
              <Table aria-label="Reserved bales">
                <TableHeader><TableRow><TableHead>Where</TableHead><TableHead>Barcode</TableHead><TableHead>Grade</TableHead><TableHead>Component</TableHead><TableHead>Grower / lot</TableHead><TableHead className="text-right">Mass (kg)</TableHead><TableHead>Collected</TableHead><TableHead /></TableRow></TableHeader>
                <TableBody>
                  {blend.reservations.map((r) => (
                    <TableRow key={r.id} data-testid={`reserved-${r.barcode}`}>
                      <TableCell className="text-sm">{where(r)}</TableCell>
                      <TableCell className="font-mono text-xs">{r.barcode}</TableCell>
                      <TableCell>{r.grade}</TableCell>
                      <TableCell>{r.componentName ?? <span className="text-muted-foreground">Not set</span>}</TableCell>
                      <TableCell>{[r.growerNo, r.lotNo].filter(Boolean).join(" / ") || "—"}</TableCell>
                      <TableCell className="text-right">{r.massKg}</TableCell>
                      <TableCell>{r.collected ? <Badge tone="success" dot>{r.collectedByName ?? "Collected"}</Badge> : <Badge tone="outline">Not yet</Badge>}</TableCell>
                      <TableCell className="text-right">
                        {picking && canApprove && !r.collected ? <Button size="sm" variant="ghost" onClick={() => { setSwapTarget(r); setText(""); setError(null); }} data-testid={`swap-${r.barcode}`}><Repeat2 /> Swap</Button> : null}
                        {(picking || s === "COLLECTED") && canCollect && r.collected ? <Button size="sm" variant="ghost" onClick={() => run("uncollect", { baleId: r.baleId }, "Collection taken back")} aria-label={`Undo collection of ${r.barcode}`}><Undo2 /> Undo</Button> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader><CardTitle>History</CardTitle></CardHeader>
        <CardContent>
          <KeyValue columns={2} items={[
            { label: "Sent for approval", value: when(blend.submittedAt) ?? "—" },
            { label: "Approved", value: blend.approvedAt ? `${when(blend.approvedAt)} · ${blend.approvedByName ?? ""}` : "—" },
            { label: "Picking instructions printed", value: when(blend.pickingPrintedAt) ?? "—" },
            { label: "All collected", value: when(blend.collectedAt) ?? "—" },
            { label: "Sent to the factory", value: when(blend.dispatchedAt) ?? "—" },
            { label: "Approval note", value: blend.approvalNote ?? "—" },
          ]} />
        </CardContent>
      </Card>

      {/* ── dialogs ── */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent size="xl" className="max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit recipe</DialogTitle><DialogDescription>Change the factory or the bales asked for. A draft can be changed until it is sent for approval.</DialogDescription></DialogHeader>
          <DialogBody>
            <BlendForm blend={blend} submitting={update.isPending} error={update.error} onSubmit={(values, submit) => update.mutateAsync({ values, submit }).then(() => undefined, () => undefined)} onCancel={() => setEditOpen(false)} saveLabel="Save changes" />
          </DialogBody>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={approveOpen}
        onOpenChange={setApproveOpen}
        title="Approve this blend?"
        description={`The system reserves the oldest bales of each grade: ${blend.lines.map((l) => `${l.bales} × ${l.componentName ? `${l.grade} · ${l.componentName}` : l.grade}`).join(", ")}. If any line is short, nothing is reserved and you are told which.`}
        confirmLabel="Approve and reserve"
        tone="success"
        loading={act.isPending}
        onConfirm={() => run("approve", undefined, "Blend approved: the bales are reserved", () => setApproveOpen(false))}
      />

      <Dialog open={backOpen} onOpenChange={(o) => { if (!o) close(setBackOpen); else setBackOpen(true); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Send back for changes</DialogTitle><DialogDescription>The recipe returns to a draft with your note.</DialogDescription></DialogHeader>
          <DialogBody><Field label="What has to change?" required><Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} aria-label="What has to change" /></Field></DialogBody>
          <DialogFooter><Button variant="secondary" onClick={() => close(setBackOpen)}>Cancel</Button><Button disabled={text.trim().length < 5} loading={act.isPending} onClick={() => run("reject", { note: text.trim() }, "Sent back", () => close(setBackOpen))} data-testid="confirm-send-back">Send back</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={(o) => { if (!o) close(setCancelOpen); else setCancelOpen(true); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cancel this blend?</DialogTitle><DialogDescription>Any reserved bales are released for other blends. A blend that has been sent to the factory cannot be cancelled.</DialogDescription></DialogHeader>
          <DialogBody><Field label="Reason" required><Input value={text} onChange={(e) => setText(e.target.value)} aria-label="Reason for cancelling" /></Field></DialogBody>
          <DialogFooter><Button variant="secondary" onClick={() => close(setCancelOpen)}>Keep it</Button><Button variant="danger" disabled={text.trim().length < 3} loading={act.isPending} onClick={() => run("cancel", { reason: text.trim() }, "Blend cancelled", () => close(setCancelOpen))} data-testid="confirm-cancel-blend">Cancel blend</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(swapTarget)} onOpenChange={(o) => { if (!o) { setSwapTarget(null); setText(""); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Swap bale {swapTarget?.barcode}</DialogTitle><DialogDescription>The bale cannot be found or is unfit. It is replaced by the next oldest bale of grade {swapTarget?.grade}{swapTarget?.componentName ? ` · ${swapTarget.componentName}` : ""} that no blend holds.</DialogDescription></DialogHeader>
          <DialogBody><Field label="Reason (optional)"><Input value={text} onChange={(e) => setText(e.target.value)} aria-label="Reason for the swap" /></Field></DialogBody>
          <DialogFooter><Button variant="secondary" onClick={() => setSwapTarget(null)}>Cancel</Button><Button loading={act.isPending} onClick={() => run("swap", { baleId: swapTarget!.baleId, reason: text.trim() || undefined }, "Bale swapped", () => { setSwapTarget(null); setText(""); })} data-testid="confirm-swap">Swap it</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dispatchOpen} onOpenChange={(o) => { if (!o) close(setDispatchOpen); else setDispatchOpen(true); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Dispatch to {blend.processingCompany.name}?</DialogTitle><DialogDescription>{blend.progress.total} bales leave the warehouse. This records the dispatch and its dispatch note; it cannot be undone.</DialogDescription></DialogHeader>
          <DialogBody><Field label="Notes for the dispatch note (truck, driver …)"><Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} aria-label="Dispatch notes" /></Field>{dispatch.isError ? <Callout tone="danger" title="Could not dispatch">{describeError(dispatch.error)}</Callout> : null}</DialogBody>
          <DialogFooter><Button variant="secondary" onClick={() => close(setDispatchOpen)}>Cancel</Button><Button variant="success" loading={dispatch.isPending} onClick={() => dispatch.mutate(text)} data-testid="confirm-dispatch"><FileText /> Dispatch</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
