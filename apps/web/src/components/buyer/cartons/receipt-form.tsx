"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { DispatchDto } from "@tobacco/shared";
import { createReceiptSchema, type CreateReceiptInput } from "@tobacco/validation";
import { Badge, Button, Callout, Card, CardContent, CardHeader, CardTitle, Field, Input, Textarea } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { describeError, useBuyerQuery } from "@/lib/api";

type Warehouse = { id: string; code: string; name: string; kind: string; active: boolean };
type Line = { grade: string; cartons: string; massKg: string };

/**
 * Receive processed tobacco from the factory against a dispatch: the processed warehouse and, per processed grade, how many cartons and how
 * many kilograms. The system gives every carton its own barcode, ready for the label sheet.
 */
export function ReceiptForm({ dispatchId: initialDispatch, submitting, error, onSubmit, onCancel }: { dispatchId?: string; submitting: boolean; error: unknown; onSubmit: (values: CreateReceiptInput) => void | Promise<void>; onCancel?: () => void }) {
  const dispatches = useBuyerQuery<{ items: DispatchDto[] }>("/buyer/processing/dispatches", { page: 1, pageSize: 100 }, { key: ["buyer/dispatches", "receipt-form"] });
  const warehouses = useBuyerQuery<Warehouse[]>("/warehouses", undefined, { key: ["buyer/receipt-warehouses"] });
  const [dispatchId, setDispatchId] = useState(initialDispatch ?? "");
  const [warehouseId, setWarehouseId] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([{ grade: "", cartons: "", massKg: "" }]);
  const [problem, setProblem] = useState<string | null>(null);

  const open = (dispatches.data?.items ?? []).filter((d) => d.status !== "CLOSED");
  const processed = (warehouses.data ?? []).filter((w) => w.active && w.kind === "PROCESSING");
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const totalCartons = lines.reduce((n, l) => n + (Number(l.cartons) || 0), 0);
  const totalKg = lines.reduce((n, l) => n + (Number(l.massKg) || 0), 0);

  function submit() {
    const parsed = createReceiptSchema.safeParse({ dispatchId, warehouseId, notes, lines: lines.map((l) => ({ grade: l.grade, cartons: l.cartons === "" ? Number.NaN : Number(l.cartons), massKg: l.massKg })) });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the receipt");
    setProblem(null);
    void onSubmit(parsed.data);
  }

  return (
    <div className="space-y-5" data-testid="receipt-form">
      {error || problem ? <Callout tone="danger" title="Could not receive the cartons">{problem ?? describeError(error)}</Callout> : null}
      <Card>
        <CardHeader><CardTitle>Where it came from and where it goes</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Dispatch to the factory" required hint={dispatches.isLoading ? "Loading…" : open.length === 0 ? "There is no open dispatch to receive against." : undefined}>
            <BuyerSelect label="Dispatch" value={dispatchId} onValueChange={setDispatchId} placeholder="Choose the dispatch" options={open.map((d) => ({ value: d.id, label: `${d.reference} · ${d.processingCompany.name} · ${d.totalBales} bales` }))} />
          </Field>
          <Field label="Processed warehouse" required hint={warehouses.isLoading ? "Loading…" : processed.length === 0 ? "Add a processed warehouse under Decks & Pallets first." : "Where the cartons will be stored."}>
            <BuyerSelect label="Processed warehouse" value={warehouseId} onValueChange={setWarehouseId} placeholder="Choose the warehouse" options={processed.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
          </Field>
          <Field label="Notes" className="sm:col-span-2"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} aria-label="Receipt notes" /></Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>What came back, by processed grade</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {lines.map((line, i) => (
            <div key={i} className="grid items-start gap-2 sm:grid-cols-[1fr_8rem_10rem_auto]" data-testid={`receipt-line-${i}`}>
              <Input value={line.grade} onChange={(e) => set(i, { grade: e.target.value })} placeholder="Processed grade, e.g. PL1" aria-label={`Processed grade ${i + 1}`} />
              <Input type="number" inputMode="numeric" min={1} value={line.cartons} onChange={(e) => set(i, { cartons: e.target.value })} placeholder="Cartons" aria-label={`Cartons of grade ${i + 1}`} />
              <Input inputMode="decimal" value={line.massKg} onChange={(e) => set(i, { massKg: e.target.value })} placeholder="Total kg" aria-label={`Total kg of grade ${i + 1}`} />
              <Button type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, k) => k !== i) : ls))} disabled={lines.length === 1} aria-label={`Remove grade ${i + 1}`}><Trash2 /></Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((ls) => [...ls, { grade: "", cartons: "", massKg: "" }])} data-testid="add-receipt-grade"><Plus /> Add grade</Button>
            <Badge tone="outline">{totalCartons} carton{totalCartons === 1 ? "" : "s"} · {totalKg.toFixed(1)} kg</Badge>
          </div>
          <p className="text-xs text-muted-foreground">The kilograms are the net mass of ALL the cartons of the grade; each carton is weighed again when it is scanned onto a deck.</p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap justify-end gap-3">
        {onCancel ? <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button> : null}
        <Button type="button" loading={submitting} disabled={submitting} onClick={submit} data-testid="create-receipt">Receive and make the labels</Button>
      </div>
    </div>
  );
}
