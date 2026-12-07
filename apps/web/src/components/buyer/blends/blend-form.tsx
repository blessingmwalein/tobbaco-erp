"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { BlendDto, StockByGradeDto } from "@tobacco/shared";
import { createBlendSchema, gradeKey, type CreateBlendInput } from "@tobacco/validation";
import { Badge, Button, Callout, Card, CardContent, CardHeader, CardTitle, Field, Input, Textarea } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { componentNameOf, stockFor } from "@/components/buyer/components/component-options";
import { ComponentSelect, useTobaccoComponents } from "@/components/buyer/components/tobacco-components";
import { describeError, useBuyerQuery } from "@/lib/api";
import { EligibleBalesDialog } from "./eligible-bales";

type Company = { id: string; name: string; active: boolean };
type Line = { grade: string; /** a tobacco component code; "" = any component */ component: string; bales: string };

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
 * The recipe: which factory, and how many bales of each grade, optionally of one tobacco component (Lamina, Fines, ...). The grades offered
 * are the ones in stock (on a deck, held by no other blend); each line shows how many bales it can be filled from (its grade and component,
 * available stock) and can list them. Asking for more than is available is flagged here and refused when a supervisor approves.
 */
export function BlendForm({ blend, submitting, error, onSubmit, onCancel, saveLabel = "Save draft" }: BlendFormProps) {
  const companies = useBuyerQuery<{ items: Company[] }>("/buyer/processing/companies", { page: 1, pageSize: 100 }, { key: ["processing-companies", "blend-form"] });
  const stock = useBuyerQuery<StockByGradeDto[]>("/buyer/processing/blends/stock", undefined, { key: ["buyer/blend-stock"] });
  const components = useTobaccoComponents();
  const [peek, setPeek] = useState<number | null>(null);
  const [name, setName] = useState(blend?.name ?? "");
  const [companyId, setCompanyId] = useState(blend?.processingCompany.id ?? "");
  const [notes, setNotes] = useState(blend?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(blend ? blend.lines.map((l) => ({ grade: l.grade, component: l.component ?? "", bales: String(l.bales) })) : [{ grade: "", component: "", bales: "" }]);
  const [problem, setProblem] = useState<string | null>(null);

  // a grade's stock across all its components (the component is chosen per line)
  const available = new Map<string, { grade: string; n: number }>();
  for (const s of stock.data ?? []) available.set(gradeKey(s.grade), { grade: available.get(gradeKey(s.grade))?.grade ?? s.grade, n: (available.get(gradeKey(s.grade))?.n ?? 0) + s.available });
  const gradeOptions = [...[...available.values()].map((a) => ({ value: a.grade, label: `${a.grade} · ${a.n} available` })), ...lines.filter((l) => l.grade && !available.has(gradeKey(l.grade))).map((l) => ({ value: l.grade, label: `${l.grade} · none in stock` }))];
  const companyOptions = (companies.data?.items ?? []).filter((c) => c.active || c.id === companyId).map((c) => ({ value: c.id, label: c.name }));
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

  function submit(andSubmit: boolean) {
    const parsed = createBlendSchema.safeParse({ name, processingCompanyId: companyId, notes, lines: lines.map((l) => ({ grade: l.grade, component: l.component || undefined, bales: l.bales === "" ? Number.NaN : Number(l.bales) })) });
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
        <CardHeader><CardTitle>Recipe by grade and component</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {lines.map((line, i) => {
            const have = stockFor(stock.data, line.grade, line.component || null);
            const wanted = Number(line.bales) || 0;
            const short = line.grade !== "" && wanted > have;
            return (
              <div key={i} className="grid items-start gap-2 sm:grid-cols-[1fr_1fr_9rem_auto]" data-testid={`blend-line-${i}`}>
                <BuyerSelect label={`Grade ${i + 1}`} value={line.grade} onValueChange={(v) => set(i, { grade: v })} placeholder="Choose the grade" options={gradeOptions} />
                <ComponentSelect value={line.component} onChange={(c) => set(i, { component: c })} components={components.data} label={`Component ${i + 1}`} noneLabel="Any component" />
                <div>
                  <Input type="number" inputMode="numeric" min={1} value={line.bales} onChange={(e) => set(i, { bales: e.target.value })} placeholder="Bales" aria-label={`Bales of grade ${i + 1}`} />
                  {short ? <p className="mt-1 text-xs text-warning-text">{have ? `Only ${have} available` : "None in stock"}: approval will be refused.</p> : null}
                  {line.grade && !short ? <p className="mt-1 text-xs text-muted-foreground" data-testid={`blend-line-${i}-available`}>{have} eligible</p> : null}
                  {line.grade ? <button type="button" className="mt-0.5 text-xs text-primary underline-offset-2 hover:underline" onClick={() => setPeek(i)} data-testid={`blend-line-${i}-eligible`}>Show eligible bales</button> : null}
                </div>
                <Button type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, k) => k !== i) : ls))} disabled={lines.length === 1} aria-label={`Remove grade ${i + 1}`}><Trash2 /></Button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setLines((ls) => [...ls, { grade: "", component: "", bales: "" }])} data-testid="add-grade"><Plus /> Add line</Button>
            <Badge tone="outline">{total} bale{total === 1 ? "" : "s"} in total</Badge>
          </div>
        </CardContent>
      </Card>

      {peek !== null && lines[peek] ? <EligibleBalesDialog open onOpenChange={(open) => { if (!open) setPeek(null); }} grade={lines[peek]!.grade} component={lines[peek]!.component} componentName={componentNameOf(components.data, lines[peek]!.component)} /> : null}

      <div className="flex flex-wrap justify-end gap-3">
        {onCancel ? <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button> : null}
        <Button type="button" variant="secondary" loading={submitting} disabled={submitting} onClick={() => submit(false)} data-testid="save-draft">{saveLabel}</Button>
        <Button type="button" loading={submitting} disabled={submitting} onClick={() => submit(true)} data-testid="save-submit">Save and send for approval</Button>
      </div>
    </div>
  );
}
