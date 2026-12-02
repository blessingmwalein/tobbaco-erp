"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Ban, Layers, Printer, Wand2 } from "lucide-react";
import type { CartonDto, CartonArrangeAllResultDto, CartonPlacementDto, CartonScanResultDto, DeckBoardDto, ReceiptDto } from "@tobacco/shared";
import { CARTON_STATUS_LABELS } from "@tobacco/shared";
import { describePlacement } from "@tobacco/validation";
import { Badge, BarcodeScannerInput, Button, Callout, Card, CardContent, CardHeader, CardTitle, ConfirmDialog, DataTable, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, KeyValue, ScanHistory, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, toast, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { DeckCard } from "@/components/buyer/decks/deck-card";
import { ReceiptStatusBadge } from "@/components/buyer/cartons/receipt-status";
import { TallyCard, useScanFeed } from "@/components/floor/workspace";
import { buyerApi, describeError, saveBlob, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";

/** One receipt of processed tobacco: print the carton labels, scan each carton onto a deck, and watch the receipt complete. */
export default function ReceiptWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const receipt = useBuyerQuery<ReceiptDto>(`/buyer/processing/receipts/${id}`, undefined, { key: ["buyer/receipts", id] });
  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <BuyerQueryState loading={receipt.isLoading} error={receipt.error} retry={() => void receipt.refetch()}>
        {receipt.data ? <Workspace receipt={receipt.data} onChanged={() => void receipt.refetch()} /> : null}
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}

function Workspace({ receipt, onChanged }: { receipt: ReceiptDto; onChanged: () => void }) {
  const canReceive = useBuyerCan()("buyer.returns.receive");
  const feed = useScanFeed(`carton-receipt-${receipt.id}`);
  const base = `/buyer/processing/receipts/${receipt.id}`;
  const open = receipt.status === "OPEN";
  const [weight, setWeight] = useState("");
  const [last, setLast] = useState<CartonPlacementDto | null>(null);
  const [autoOpen, setAutoOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const board = useBuyerQuery<DeckBoardDto>(`/warehouses/${receipt.warehouse?.id}/decks`, undefined, { key: ["buyer/decks", receipt.warehouse?.id], enabled: Boolean(receipt.warehouse?.id) });
  const invalidate = [["buyer/receipts"], ["buyer/decks"], ["buyer/cartons"], ["buyer/dispatches"], ["buyer/processing-reconciliation"]];

  const onScan = feed.track(async (value) => {
    try {
      const r = await buyerApi.post<CartonScanResultDto>(`${base}/scan`, { barcode: value, massKg: weight.trim() || undefined });
      setLast(r.placement);
      setWeight("");
      setError(null);
      onChanged();
      void board.refetch();
      return { ok: true, message: `${describePlacement(r.placement.deck, r.placement.overflow)} · ${r.progress.stored} of ${r.progress.total}${r.complete ? " · all cartons stored" : ""}` };
    } catch (e) {
      return { ok: false, message: describeError(e) };
    }
  });

  const arrangeAll = useBuyerMutation(() => buyerApi.post<CartonArrangeAllResultDto>(`${base}/arrange-all`, {}), {
    invalidate,
    success: (r) => `${(r as CartonArrangeAllResultDto).arranged} carton${(r as CartonArrangeAllResultDto).arranged === 1 ? "" : "s"} put on ${(r as CartonArrangeAllResultDto).decksUsed.length} deck${(r as CartonArrangeAllResultDto).decksUsed.length === 1 ? "" : "s"}`,
    toastError: false,
    onSuccess: () => { setAutoOpen(false); setError(null); setLast(null); onChanged(); void board.refetch(); },
  });
  const cancel = useBuyerMutation(() => buyerApi.post(`${base}/cancel`, { reason: reason.trim() }), { invalidate, success: "Receipt cancelled", toastError: false, onSuccess: () => { setCancelOpen(false); setReason(""); onChanged(); } });

  async function labels() {
    try {
      const file = await buyerApi.download(`${base}/labels`);
      saveBlob(file.blob, file.filename || `carton-labels_${receipt.reference}.pdf`);
      onChanged();
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  const columns: ColumnDef<CartonDto, unknown>[] = [
    { accessorKey: "barcode", header: "Barcode", cell: ({ row }) => <span className="font-mono text-xs">{row.original.barcode}</span> },
    { accessorKey: "grade", header: "Grade" },
    { accessorKey: "massKg", header: "Mass (kg)" },
    { id: "where", header: "Deck", accessorFn: (r) => r.deckCode ?? "", cell: ({ row }) => (row.original.deckCode ? `Deck ${row.original.deckCode} · bay ${row.original.bayCode}${row.original.palletLabel ? ` · pallet ${row.original.palletLabel}` : ""}` : "—") },
    { accessorKey: "status", header: "Status", cell: ({ row }) => <Badge tone={row.original.status === "IN_STOCK" ? "success" : "outline"} dot>{CARTON_STATUS_LABELS[row.original.status]}</Badge> },
  ];
  const waiting = receipt.progress.remaining;

  return (
    <div className="space-y-5" data-testid="receipt-workspace">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Button asChild variant="ghost" size="sm" className="-ml-3"><Link href="/buyer/processing/receipts"><ArrowLeft /> All receipts</Link></Button>
          <h1 className="text-xl font-semibold tracking-tight">{receipt.reference}</h1>
          <p className="text-sm text-muted-foreground">
            From <Link href={`/buyer/processing/dispatches/${receipt.dispatch.id}`} className="font-medium text-primary hover:underline">{receipt.dispatch.reference}</Link> · {receipt.processingCompany.name} · stored in {receipt.warehouse ? `${receipt.warehouse.code} · ${receipt.warehouse.name}` : "—"}
          </p>
        </div>
        <ReceiptStatusBadge status={receipt.status} />
      </div>

      {error ? <Callout tone="danger" title="That did not work">{error}</Callout> : null}
      {receipt.status === "CONFIRMED" ? <Callout tone="success" title="Every carton is on a deck">{receipt.confirmedAt ? new Date(receipt.confirmedAt).toLocaleString() : ""}</Callout> : null}
      {receipt.status === "CANCELLED" ? <Callout tone="danger" title="Cancelled">{receipt.notes}</Callout> : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <Card>
          <CardHeader><CardTitle>Labels and scanning</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {canReceive && receipt.status !== "CANCELLED" ? (
              <div className="flex flex-wrap gap-2">
                <Button variant={receipt.labelsPrintedAt ? "secondary" : "primary"} onClick={() => void labels()} data-testid="print-labels"><Printer /> {receipt.labelsPrintedAt ? "Print the labels again" : "Print carton labels"}</Button>
                {open && waiting > 0 ? <Button variant="secondary" onClick={() => setAutoOpen(true)} data-testid="arrange-all"><Wand2 /> Put the rest on decks automatically</Button> : null}
                {open && receipt.progress.stored === 0 ? <Button variant="ghost" onClick={() => setCancelOpen(true)} data-testid="cancel-receipt"><Ban /> Cancel receipt</Button> : null}
              </div>
            ) : null}
            {canReceive && open ? (
              <>
                <p className="text-sm text-muted-foreground">Stick a label on each carton, then scan it. The system names the deck its grade belongs on. Enter the weight first if the carton was weighed.</p>
                <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
                  <BarcodeScannerInput label="Carton barcode" placeholder="Scan the carton label…" onScan={onScan} sound={feed.sound} data-testid="scanner-input" />
                  <Field label="Weight (kg)"><Input inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} placeholder="optional" aria-label="Carton weight" /></Field>
                </div>
                {last ? (
                  <div className="rounded-xl border-2 border-primary bg-primary-soft p-4" data-testid="last-placement">
                    <p className="text-xs uppercase tracking-wide text-primary-soft-foreground">Put it on</p>
                    <p className="text-3xl font-semibold text-primary-soft-foreground">Deck {last.deck.code}</p>
                    <p className="text-sm text-primary-soft-foreground">Bay {last.deck.bayCode}{last.deck.palletLabel ? ` · pallet ${last.deck.palletLabel}` : ""} · grade {last.grade} · {last.count}{last.capacity ? ` of ${last.capacity}` : ""} on the deck</p>
                    {last.overflow ? <p className="mt-1 text-sm font-medium text-warning-text">The grade&apos;s earlier deck is full, so it carries on here.</p> : null}
                  </div>
                ) : null}
                <ScanHistory entries={feed.entries} emptyLabel="No cartons scanned yet" />
              </>
            ) : !canReceive ? <Callout tone="info" title="Read only">Your role can see this receipt but not print labels or scan cartons.</Callout> : null}
          </CardContent>
        </Card>
        <TallyCard label="Cartons on decks" value={receipt.progress.stored} total={Math.max(receipt.progress.total, 1)} doneLabel="All stored" />
      </div>

      <Card>
        <CardHeader><CardTitle>What came back</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <Table aria-label="Receipt lines">
            <TableHeader><TableRow><TableHead>Processed grade</TableHead><TableHead className="text-right">Cartons</TableHead><TableHead className="text-right">On decks</TableHead><TableHead className="text-right">Mass (kg)</TableHead></TableRow></TableHeader>
            <TableBody>
              {receipt.lines.map((l) => <TableRow key={l.grade}><TableCell className="font-medium">{l.grade}</TableCell><TableCell className="text-right">{l.cartons}</TableCell><TableCell className="text-right">{l.stored}</TableCell><TableCell className="text-right">{l.massKg}</TableCell></TableRow>)}
              <TableRow><TableCell className="font-semibold">Total</TableCell><TableCell className="text-right font-semibold">{receipt.cartons}</TableCell><TableCell className="text-right font-semibold">{receipt.stored}</TableCell><TableCell className="text-right font-semibold">{receipt.massKg}</TableCell></TableRow>
            </TableBody>
          </Table>
          <KeyValue columns={2} items={[{ label: "Received", value: `${new Date(receipt.startedAt).toLocaleString()} · ${receipt.startedByName ?? "—"}` }, { label: "Labels printed", value: receipt.labelsPrintedAt ? new Date(receipt.labelsPrintedAt).toLocaleString() : "Not yet" }]} />
        </CardContent>
      </Card>

      {board.data && board.data.decks.some((d) => d.active) ? (
        <div>
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><Layers className="size-4" aria-hidden /> Decks in {receipt.warehouse?.name}</h2>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{board.data.decks.filter((d) => d.active).map((d) => <DeckCard key={d.id} deck={d} highlight={last?.deck.id === d.id} />)}</div>
        </div>
      ) : board.data && open ? <Callout tone="warning" title="No decks set up">Add decks to this processed warehouse under Decks &amp; Pallets before scanning cartons.</Callout> : null}

      <Card>
        <CardHeader><CardTitle>Cartons</CardTitle></CardHeader>
        <CardContent>
          <DataTable columns={columns} data={receipt.cartonList} searchPlaceholder="Search cartons" emptyTitle="No cartons" getRowId={(r) => r.id} aria-label="Cartons" hidePagerWhenSinglePage />
        </CardContent>
      </Card>

      <ConfirmDialog
        open={autoOpen}
        onOpenChange={setAutoOpen}
        title="Put the rest on decks automatically?"
        description={`${waiting} carton${waiting === 1 ? "" : "s"} will be put on decks by grade: each grade fills one deck, then carries on to the next. If a grade runs out of decks nothing is moved and you are told which.`}
        confirmLabel="Put them on decks"
        loading={arrangeAll.isPending}
        onConfirm={() => { void arrangeAll.mutateAsync(undefined as never).catch((e) => { setAutoOpen(false); setError(describeError(e)); }); }}
      />
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cancel this receipt?</DialogTitle><DialogDescription>Its carton barcodes are discarded. This is only possible before any carton is on a deck.</DialogDescription></DialogHeader>
          <DialogBody><Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason for cancelling" /></Field></DialogBody>
          <DialogFooter><Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep it</Button><Button variant="danger" disabled={reason.trim().length < 3} loading={cancel.isPending} onClick={() => cancel.mutate(undefined as never, { onError: (e) => setError(describeError(e)) })} data-testid="confirm-cancel-receipt">Cancel receipt</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
