"use client";

import { useState } from "react";
import { Tags } from "lucide-react";
import type { ComponentAssignResultDto, TobaccoComponentDto } from "@tobacco/shared";
import { Button, Callout, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Textarea } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { buyerApi, describeError, useBuyerMutation, useBuyerQuery } from "@/lib/api";
import { NO_CHOICE, componentChoices, componentNameOf, describeAssignResult } from "./component-options";

/** The company's tobacco components (Lamina, Fines, ...): one query shared by receiving, inventory, blends and the set-up page. */
export function useTobaccoComponents(enabled = true) {
  return useBuyerQuery<TobaccoComponentDto[]>("/components", undefined, { key: ["components"], enabled });
}

/**
 * Choose a tobacco component. `allowNone` adds an entry for "no component" (labelled by `noneLabel`: "Any component" in a recipe,
 * "Not set" when classifying). The value is the component's code, or "" for none.
 */
export function ComponentSelect({ value, onChange, components, label, noneLabel = "Not set", allowNone = true, placeholder }: { value: string; onChange: (code: string) => void; components: TobaccoComponentDto[] | undefined; label: string; noneLabel?: string; allowNone?: boolean; placeholder?: string }) {
  const options = [...(allowNone ? [{ value: NO_CHOICE, label: noneLabel }] : []), ...componentChoices(components, value)];
  return <BuyerSelect label={label} value={value === "" ? (allowNone ? NO_CHOICE : "") : value} onValueChange={(v) => onChange(v === NO_CHOICE ? "" : v)} placeholder={placeholder ?? noneLabel} options={options} />;
}

/**
 * Set (or clear) the tobacco component of the chosen bales. The server records who changed what and when, refuses a bale a blend is holding
 * for a different component, and says which bales it left alone and why.
 */
export function AssignComponentDialog({ open, onOpenChange, baleIds, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; baleIds: string[]; onDone?: () => void }) {
  const components = useTobaccoComponents(open);
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ComponentAssignResultDto | null>(null);

  const assign = useBuyerMutation(
    (v: { component: string; reason: string }) => buyerApi.post<ComponentAssignResultDto>("/components/assign", { baleIds, component: v.component === "" ? null : v.component, ...(v.reason.trim() ? { reason: v.reason.trim() } : {}) }),
    { invalidate: [["inventory"], ["components"], ["buyer/blend-stock"], ["receiving"]], toastError: false },
  );

  function close(next: boolean) {
    if (!next) {
      setCode("");
      setReason("");
      setError(null);
      setResult(null);
    }
    onOpenChange(next);
  }
  async function submit() {
    setError(null);
    try {
      setResult(await assign.mutateAsync({ component: code, reason }));
      onDone?.();
    } catch (e) {
      setError(describeError(e));
    }
  }

  const name = componentNameOf(components.data, code);
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent data-testid="assign-component-dialog">
        <DialogHeader>
          <DialogTitle>Set the tobacco component</DialogTitle>
          <DialogDescription>{baleIds.length} bale{baleIds.length === 1 ? "" : "s"} selected. The buyer grade and the TIMB grade stay as they are; every change is recorded.</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {error ? <Callout tone="danger" title="Could not set the component">{error}</Callout> : null}
          {result ? (
            <div className="space-y-3" data-testid="assign-component-result">
              <Callout tone={result.skipped.length ? "warning" : "success"} title={describeAssignResult(result, componentNameOf(components.data, result.component))} />
              {result.skipped.length ? (
                <ul className="max-h-48 space-y-1 overflow-y-auto text-sm" aria-label="Bales left as they were">
                  {result.skipped.map((s) => <li key={`${s.barcode}-${s.code}`}><span className="font-mono">{s.barcode}</span>: {s.message}</li>)}
                </ul>
              ) : null}
            </div>
          ) : (
            <>
              <Field label="Component" hint="Choose Not set to clear the component from these bales.">
                <ComponentSelect value={code} onChange={setCode} components={components.data} label="Tobacco component" noneLabel="Not set (clear it)" />
              </Field>
              <Field label="Why (optional)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="e.g. sorted at the table" aria-label="Reason for the change" /></Field>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          {result ? <Button onClick={() => close(false)}>Done</Button> : (
            <>
              <Button variant="secondary" onClick={() => close(false)}>Cancel</Button>
              <Button onClick={() => void submit()} loading={assign.isPending} disabled={assign.isPending || baleIds.length === 0} data-testid="confirm-assign-component"><Tags /> {name ? `Set to ${name}` : "Clear the component"}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
