"use client";

import { useState } from "react";
import type { DeckBoardDto, DeckDto } from "@tobacco/shared";
import { baySchema, deckSchema, deckUpdateSchema, warehouseSchema } from "@tobacco/validation";
import { Button, Callout, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { buyerApi, describeError, useBuyerMutation } from "@/lib/api";

const INVALIDATE: string[][] = [["buyer/decks"], ["buyer/deck-warehouses"], ["receiving/arrangement"]];

/** Add a warehouse: a standard one (where purchased bales are stored) or a processed one (where processed cartons are stored). */
export function WarehouseDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated?: (id: string) => void }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState("STANDARD");
  const [error, setError] = useState<string | null>(null);
  const create = useBuyerMutation((body: unknown) => buyerApi.post<{ id: string }>("/warehouses", body), {
    invalidate: INVALIDATE,
    success: "Warehouse added",
    toastError: false,
    onSuccess: (w) => { setCode(""); setName(""); setKind("STANDARD"); setError(null); onOpenChange(false); onCreated?.((w as { id: string }).id); },
  });

  function submit() {
    const parsed = warehouseSchema.safeParse({ code, name, kind });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the warehouse");
    create.mutate(parsed.data, { onError: (e) => setError(describeError(e)) });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add a warehouse</DialogTitle><DialogDescription>A standard warehouse stores the purchased bales. A processed warehouse stores the processed tobacco that comes back from the factory in cartons.</DialogDescription></DialogHeader>
        <DialogBody className="space-y-3">
          {error ? <Callout tone="danger" title="Could not add the warehouse">{error}</Callout> : null}
          <Field label="Kind" required><BuyerSelect label="Warehouse kind" value={kind} onValueChange={setKind} placeholder="Choose the kind" options={[{ value: "STANDARD", label: "Standard (bales)" }, { value: "PROCESSING", label: "Processed (cartons)" }]} /></Field>
          <Field label="Code" required><Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. PW1" aria-label="Warehouse code" /></Field>
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Processed tobacco store" aria-label="Warehouse name" /></Field>
        </DialogBody>
        <DialogFooter><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={create.isPending} onClick={submit} data-testid="save-warehouse">Add warehouse</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Add a bay (a section of the warehouse floor) that decks are set up in. */
export function BayDialog({ open, onOpenChange, warehouseId }: { open: boolean; onOpenChange: (open: boolean) => void; warehouseId: string }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useBuyerMutation((body: { code: string; name?: string }) => buyerApi.post(`/warehouses/${warehouseId}/bays`, body), {
    invalidate: INVALIDATE,
    success: "Bay added",
    toastError: false,
    onSuccess: () => { setCode(""); setName(""); setError(null); onOpenChange(false); },
  });

  function submit() {
    const parsed = baySchema.safeParse({ code, name: name || undefined });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the bay");
    create.mutate(parsed.data, { onError: (e) => setError(describeError(e)) });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add a bay</DialogTitle><DialogDescription>A bay is a section of the warehouse floor. Decks are set up inside a bay.</DialogDescription></DialogHeader>
        <DialogBody className="space-y-3">
          {error ? <Callout tone="danger" title="Could not add the bay">{error}</Callout> : null}
          <Field label="Bay code" required><Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. B1" aria-label="Bay code" /></Field>
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="optional" aria-label="Bay name" /></Field>
        </DialogBody>
        <DialogFooter><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={create.isPending} onClick={submit} data-testid="save-bay">Add bay</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Add a deck, or change one: its code, how many bales it holds before the next deck takes over, the grade set aside for it (empty: it
 * takes the grade of the first bale put on it) and the label of the pallet at its bottom. A deck that holds bales cannot be switched off.
 */
export function DeckDialog({ open, onOpenChange, board, deck }: { open: boolean; onOpenChange: (open: boolean) => void; board: DeckBoardDto; deck: DeckDto | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        {/* mounted only while open, so the form starts from the deck being edited (or blank) every time */}
        <DeckForm board={board} deck={deck} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function DeckForm({ board, deck, onClose }: { board: DeckBoardDto; deck: DeckDto | null; onClose: () => void }) {
  const editing = Boolean(deck);
  const [bayId, setBayId] = useState(deck?.bayId ?? board.bays.find((b) => b.active)?.id ?? "");
  const [code, setCode] = useState(deck?.code ?? "");
  const [capacity, setCapacity] = useState(deck?.capacity != null ? String(deck.capacity) : "");
  const [grade, setGrade] = useState(deck?.grade ?? "");
  const [pallet, setPallet] = useState(deck?.palletLabel ?? "");
  const [error, setError] = useState<string | null>(null);

  const done = { invalidate: INVALIDATE, toastError: false, onSuccess: onClose };
  const create = useBuyerMutation((body: unknown) => buyerApi.post(`/warehouses/bays/${bayId}/rows`, body), { ...done, success: "Deck added" });
  const update = useBuyerMutation((body: unknown) => buyerApi.patch(`/warehouses/rows/${deck?.id}`, body), { ...done, success: "Deck saved" });
  const toggle = useBuyerMutation((active: boolean) => buyerApi.patch(`/warehouses/rows/${deck?.id}`, { active }), { ...done, success: deck?.active ? "Deck switched off" : "Deck switched on" });

  function submit() {
    const body = { code, capacityBales: capacity.trim() === "" ? null : Number(capacity), grade, palletLabel: pallet };
    const parsed = (editing ? deckUpdateSchema : deckSchema).safeParse(body);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the deck");
    if (!editing && !bayId) return setError("Choose the bay");
    (editing ? update : create).mutate(parsed.data, { onError: (e) => setError(describeError(e)) });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{editing ? `Deck ${deck!.code}` : "Add a deck"}</DialogTitle>
        <DialogDescription>A deck holds one grade at a time. When it is full, the next bales of that grade go on the next deck.</DialogDescription>
      </DialogHeader>
      <DialogBody className="grid gap-3 sm:grid-cols-2">
        {error ? <div className="sm:col-span-2"><Callout tone="danger" title="Could not save the deck">{error}</Callout></div> : null}
        {!editing ? (
          <Field label="Bay" required className="sm:col-span-2">
            <BuyerSelect label="Bay" value={bayId} onValueChange={setBayId} placeholder="Choose the bay" options={board.bays.filter((b) => b.active).map((b) => ({ value: b.id, label: b.name ? `${b.code} · ${b.name}` : b.code }))} />
          </Field>
        ) : null}
        <Field label="Deck code" required><Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. D12" aria-label="Deck code" /></Field>
        <Field label="Capacity (bales)" hint="How many bales before the next deck takes over. Empty: no limit."><Input type="number" inputMode="numeric" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} aria-label="Deck capacity" /></Field>
        <Field label="Grade set aside" hint="Empty: it takes the grade of the first bale put on it."><Input value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="e.g. L4OMA" aria-label="Deck grade" /></Field>
        <Field label="Pallet label" hint="The pallet at the bottom of the deck (a label only)."><Input value={pallet} onChange={(e) => setPallet(e.target.value)} placeholder="e.g. P3" aria-label="Pallet label" /></Field>
      </DialogBody>
      <DialogFooter className="sm:justify-between">
        {editing ? <Button variant="ghost" loading={toggle.isPending} onClick={() => toggle.mutate(!deck!.active, { onError: (e) => setError(describeError(e)) })}>{deck!.active ? "Switch off" : "Switch on"}</Button> : <span />}
        <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={create.isPending || update.isPending} onClick={submit} data-testid="save-deck">{editing ? "Save" : "Add deck"}</Button></div>
      </DialogFooter>
    </>
  );
}
