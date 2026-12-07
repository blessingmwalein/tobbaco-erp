"use client";

import { useState } from "react";
import { Layers, Wand2 } from "lucide-react";
import type { ArrangeAllResultDto, ArrangePlacementDto, ArrangeScanResultDto, DeckBoardDto, SessionArrangementDto } from "@tobacco/shared";
import { describePlacement } from "@tobacco/validation";
import { Badge, BarcodeScannerInput, Button, Callout, ConfirmDialog, ScanHistory } from "@tobacco/ui";
import { DeckCard } from "@/components/buyer/decks/deck-card";
import { TallyCard, useScanFeed } from "@/components/floor/workspace";
import { buyerApi, describeError, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";

/** What has to be refreshed once bales move onto decks. */
const INVALIDATE: string[][] = [["receiving/arrangement"], ["buyer/decks"], ["receiving/session"], ["receiving/reconciliation"], ["receiving/sessions"], ["purchases"], ["buyer/shipments"], ["reconciliation"], ["reconciliations"]];

/**
 * Stock Management: arrange the received bales on decks by grade. Scan a bale: the system names the deck its grade belongs on (the one that
 * already holds the grade and has room, else the next empty deck) and records it there. A grade that has filled a deck carries on to the
 * next. "Arrange the rest automatically" does the same for every bale still without a deck. The last bale of a confirmed session
 * completes it.
 */
export function ArrangeWorkspace({ sessionId, onChanged }: { sessionId: string; onChanged?: () => void }) {
  const canScan = useBuyerCan()("buyer.receiving.scan");
  const feed = useScanFeed(`dry-stock-arrange-${sessionId}`);
  const [last, setLast] = useState<ArrangePlacementDto | null>(null);
  const [autoOpen, setAutoOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const arrangement = useBuyerQuery<SessionArrangementDto>(`/receiving/sessions/${sessionId}/arrangement`, undefined, { key: ["receiving/arrangement", sessionId] });
  const warehouseId = arrangement.data?.warehouse?.id;
  const board = useBuyerQuery<DeckBoardDto>(`/warehouses/${warehouseId}/decks`, undefined, { key: ["buyer/decks", warehouseId], enabled: Boolean(warehouseId) });
  const a = arrangement.data;
  const open = a ? a.sessionStatus === "OPEN" || a.sessionStatus === "CONFIRMED" : false;
  const finished = a ? a.receivedBales > 0 && a.onDecks >= a.receivedBales : false;

  const onScan = feed.track(async (value) => {
    try {
      const r = await buyerApi.post<ArrangeScanResultDto>(`/receiving/sessions/${sessionId}/arrange`, { barcode: value });
      setLast(r.placement);
      setError(null);
      onChanged?.();
      void arrangement.refetch();
      void board.refetch();
      return { ok: true, message: `${describePlacement(r.placement.deck, r.placement.overflow)} · ${r.placement.count}${r.placement.capacity ? ` of ${r.placement.capacity}` : ""}${r.complete ? " · session complete" : ""}` };
    } catch (e) {
      return { ok: false, message: describeError(e) };
    }
  });

  const arrangeAll = useBuyerMutation(() => buyerApi.post<ArrangeAllResultDto>(`/receiving/sessions/${sessionId}/arrange-all`, {}), {
    invalidate: INVALIDATE,
    success: (r) => `${(r as ArrangeAllResultDto).arrangedBales} bale${(r as ArrangeAllResultDto).arrangedBales === 1 ? "" : "s"} arranged on ${(r as ArrangeAllResultDto).decksUsed.length} deck${(r as ArrangeAllResultDto).decksUsed.length === 1 ? "" : "s"}`,
    toastError: false,
    onSuccess: () => { setAutoOpen(false); setError(null); setLast(null); onChanged?.(); },
  });

  if (arrangement.isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (arrangement.isError || !a) return <Callout tone="danger" title="Could not load the arrangement">{describeError(arrangement.error)}</Callout>;

  return (
    <div className="space-y-4" data-testid="arrange-workspace">
      {error ? <Callout tone="danger" title="Could not arrange">{error}</Callout> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TallyCard label="Bales on decks" value={a.onDecks} total={Math.max(a.receivedBales, 1)} doneLabel="All arranged" />
        <div className="rounded-xl border border-border p-3 text-sm">
          <p className="font-medium">Still to arrange: {Math.max(0, a.receivedBales - a.onDecks)}</p>
          <div className="mt-2 flex flex-wrap gap-1.5" data-testid="waiting-by-grade">
            {a.waiting.length ? a.waiting.map((w) => <Badge key={w.grade} tone="outline">{w.grade || "no grade"} · {w.count}</Badge>) : <span className="text-xs text-muted-foreground">Nothing waiting</span>}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">Receiving at {a.warehouse ? `${a.warehouse.code} · ${a.warehouse.name}` : "the shipment's warehouse"}</p>
        </div>
      </div>

      {finished ? <Callout tone="success" title="Every received bale is on a deck">{a.sessionStatus === "ALLOCATED" ? "This session is complete." : "Confirm the reconciliation to complete the session."}</Callout> : null}

      {canScan && open && !finished ? (
        <div className="space-y-3">
          <BarcodeScannerInput label="Bale ticket barcode" placeholder="Scan the bale you are putting on a deck…" onScan={onScan} sound={feed.sound} data-testid="scanner-input" />
          {last ? (
            <div className="rounded-xl border-2 border-primary bg-primary-soft p-4" data-testid="last-placement">
              <p className="text-xs uppercase tracking-wide text-primary-soft-foreground">Put it on</p>
              <p className="text-3xl font-semibold text-primary-soft-foreground">Deck {last.deck.code}</p>
              <p className="text-sm text-primary-soft-foreground">Bay {last.deck.bayCode}{last.deck.palletLabel ? ` · pallet ${last.deck.palletLabel}` : ""} · grade {last.grade || "—"} · {last.count}{last.capacity ? ` of ${last.capacity}` : ""} on the deck</p>
              {last.overflow ? <p className="mt-1 text-sm font-medium text-warning-text">The grade&apos;s earlier deck is full, so it carries on here.</p> : null}
            </div>
          ) : null}
          <ScanHistory entries={feed.entries} emptyLabel="No bales arranged yet" />
          <div className="flex justify-end">
            <Button variant="secondary" onClick={() => setAutoOpen(true)} disabled={a.receivedBales - a.onDecks <= 0} data-testid="arrange-all"><Wand2 /> Arrange the rest automatically</Button>
          </div>
        </div>
      ) : !canScan ? <Callout tone="info" title="Read only">Your role can see the decks but not arrange bales.</Callout> : null}

      <div>
        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><Layers className="size-4" aria-hidden /> Decks</h3>
        {board.isLoading ? <p className="text-sm text-muted-foreground">Loading the decks…</p> : board.data && board.data.decks.filter((d) => d.active).length === 0 ? (
          <Callout tone="warning" title="No decks set up">Add decks under Decks &amp; Pallets before arranging bales.</Callout>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(board.data?.decks ?? []).filter((d) => d.active).map((d) => <DeckCard key={d.id} deck={d} highlight={last?.deck.id === d.id} />)}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={autoOpen}
        onOpenChange={setAutoOpen}
        title="Arrange the rest automatically?"
        description={`${Math.max(0, a.receivedBales - a.onDecks)} bale${a.receivedBales - a.onDecks === 1 ? "" : "s"} will be put on decks by grade: each grade fills one deck, then carries on to the next. If a grade runs out of decks nothing is moved and you are told which.`}
        confirmLabel="Arrange them"
        loading={arrangeAll.isPending}
        onConfirm={() => { void arrangeAll.mutateAsync(undefined as never).catch((e) => { setAutoOpen(false); setError(describeError(e)); }); }}
      />
    </div>
  );
}
