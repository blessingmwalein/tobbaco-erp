"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { BlendDto, StockByGradeDto } from "@tobacco/shared";
import { createBlendSchema, gradeKey, type CreateBlendInput } from "@tobacco/validation";
import { Badge, Button, Callout, Card, CardContent, CardHeader, CardTitle, Field, Input, Textarea } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { describeError, useBuyerQuery } from "@/lib/api";

type Company = { id: string; name: string; active: boolean };
type Line = { grade: string; bales: string };

export interface BlendFormProps {
  /** Editing a draft: start from it. */
  blend?: BlendDto;
  submitting: boolean;
  error: unknown;
  /** `submit`: also send it for approval. */
  onSubmit: (values: CreateBlendInput, submit: boolean) => void | Promise<void>;
  onCancel?: () => void;
  saveLabel?: string;
}

/**
 * The recipe: which factory, and how many bales of each grade. The grades offered are the ones in stock (on a deck, held by no other blend)
 * with how many bales are available; asking for more than is available is flagged here and refused when a supervisor approves.
 */
export function BlendForm({ blend, submitting, error, onSubmit, onCancel, saveLabel = "Save draft" }: BlendFormProps) {
  const companies = useBuyerQuery<{ items: Company[] }>("/buyer/processing/companies", { page: 1, pageSize: 100 }, { key: ["processing-companies", "blend-form"] });
  const stock = useBuyerQuery<StockByGradeDto[]>("/buyer/processing/blends/stock", undefined, { key: ["buyer/blend-stock"] });
  const [name, setName] = useState(blend?.name ?? "");
  const [companyId, setCompanyId] = useState(blend?.processingCompany.id ?? "");
  const [notes, setNotes] = useState(blend?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(blend ? blend.lines.map((l) => ({ grade: l.grade, bales: String(l.bales) })) : [{ grade: "", bales: "" }]);
  const [problem, setProblem] = useState<string | null>(null);

  const available = new Map((stock.data ?? []).map((s) => [gradeKey(s.grade), s.available]));
  const gradeOptions = [...(stock.data ?? []).map((s) => ({ value: s.grade, label: `${s.grade} · ${s.available} available` })), ...lines.filter((l) => l.grade && !available.has(gradeKey(l.grade))).map((l) => ({ value: l.grade, label: `${l.grade} · none in stock` }))];
  const companyOptions = (companies.data?.items ?? []).filter((c) => c.active || c.id === companyId).map((c) => ({ value: c.id, label: c.name }));
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

  function submit(andSubmit: boolean) {
    const parsed = createBlendSchema.safeParse({ name, processingCompanyId: companyId, notes, lines: lines.map((l) => ({ grade: l.grade, bales: l.bales === "" ? Number.NaN : Number(l.bales) })) });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the blend");
    setProblem(null);
    void onSubmit(parsed.data, andSubmit);
  }

  const total = lines.reduce((n, l) => n + (Number(l.bales) || 0), 0);

  return (
    <div className="space-y-5" data-testid="blend-form">
      {error || problem ? <Callout tone="danger" title="Could not save the blend">{problem ?? describeError(error)}</Callout> : null}
      <Card>
        <CardHeader><CardTitle>Blend</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. December blend A" aria-label="Blend name" /></Field>
          <Field label="Processing factory" required hint={companies.isLoading ? "Loading…" : companyOptions.length === 0 ? "Add a processing company first (Processing Companies)." : undefined}>
            <BuyerSelect label="Processing factory" value={companyId} onValueChange={setCompanyId} placeholder="Choose the factory" options={companyOptions} />
          </Field>
          <Field label="Notes" className="sm:col-span-2"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} aria-label="Blend notes" /></Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Recipe by grade</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {lines.map((line, i) => {
            const have = available.get(gradeKey(line.grade));
            const wanted = Number(line.bales) || 0;
            const short = line.grade !== "" && wanted > (have ?? 0);
            return (
              <div key={i} className="grid items-start gap-2 sm:grid-cols-[1fr_9rem_auto]" data-testid={`blend-line-${i}`}>
                <BuyerSelect label={`Grade ${i + 1}`} value={line.grade} onValueChange={(v) => set(i, { grade: v })} placeholder="Choose the grade" options={gradeOptions.filter((o) => o.value === line.grade || !lines.some((l, k) => k !== i && gradeKey(l.grade) === gradeKey(o.value)))} />
                <div>
                  <Input type="number" inputMode="numeric" min={1} value={line.bales} onChange={(e) => set(i, { bales: e.target.value })} placeholder="Bales" aria-label={`Bales of grade ${i + 1}`} />
                  {short ? <p className="mt-1 text-xs text-warning-text">{have ? `Only ${have} available` : "None in stock"}: approval will be refused.</p> : null}
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, k) => k !== i) : ls))} disabled={lines.length === 1} aria-label={`Remove grade ${i + 1}`}><Trash2 /></Button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((ls) => [...ls, { grade: "", bales: "" }])} data-testid="add-grade"><Plus /> Add grade</Button>
            <Badge tone="outline">{total} bale{total === 1 ? "" : "s"} in total</Badge>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap justify-end gap-3">
        {onCancel ? <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button> : null}
        <Button type="button" variant="secondary" loading={submitting} disabled={submitting} onClick={() => submit(false)} data-testid="save-draft">{saveLabel}</Button>
        <Button type="button" loading={submitting} disabled={submitting} onClick={() => submit(true)} data-testid="save-submit">Save and send for approval</Button>
      </div>
    </div>
  );
}
