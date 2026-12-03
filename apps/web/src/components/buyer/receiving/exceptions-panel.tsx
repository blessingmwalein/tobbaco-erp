"use client";

import { useState } from "react";
import { CheckCheck } from "lucide-react";
import { Button, Callout, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea } from "@tobacco/ui";
import { buyerApi, describeError, useBuyerMutation, useBuyerQuery } from "@/lib/api";
import { DEFAULT_CLOSE_NOTE, exceptionKindLabel, exceptionsHeading, openExceptionsOf, type ReceivingExceptionRow } from "./exceptions";

/** The exceptions of a receiving session (newest first). Kept in one place so the scanning page and the reconciliation sheet agree. */
export function useReceivingExceptions(sessionId: string | undefined) {
  return useBuyerQuery<ReceivingExceptionRow[]>(`/receiving/sessions/${sessionId}/exceptions`, undefined, { key: ["receiving/exceptions", sessionId], enabled: Boolean(sessionId) });
}

/**
 * The wrong or rejected scans of an open session that still have to be closed before it can be confirmed. Scanned a wrong bale by mistake
 * and later scanned the right ones? Close the exception here (one, or all) with a short note; who closed it, when and why is recorded.
 * Shows nothing when there is nothing open.
 */
export function ReceivingExceptionsPanel({ sessionId, exceptions, canClose, onChanged }: { sessionId: string; exceptions: ReceivingExceptionRow[] | undefined; canClose: boolean; onChanged?: () => void }) {
  const open = openExceptionsOf(exceptions);
  const [target, setTarget] = useState<{ id: string | "all" } | null>(null);
  const [note, setNote] = useState(DEFAULT_CLOSE_NOTE);
  const [error, setError] = useState<string | null>(null);

  const close = useBuyerMutation(
    (t: { id: string | "all"; note: string }) =>
      t.id === "all"
        ? buyerApi.post<{ resolved: number }>(`/receiving/sessions/${sessionId}/exceptions/resolve-all`, { resolution: t.note })
        : buyerApi.post(`/receiving/sessions/${sessionId}/exceptions/${t.id}/resolve`, { resolution: t.note }),
    { invalidate: [["receiving/exceptions"], ["receiving/session"], ["receiving/reconciliation"], ["receiving/sessions"]], success: "Closed: you can confirm the session once nothing else is open", toastError: false },
  );

  if (!open.length) return null;

  function begin(id: string | "all") {
    setNote(DEFAULT_CLOSE_NOTE);
    setError(null);
    setTarget({ id });
  }
  async function submit() {
    if (!target) return;
    setError(null);
    try {
      await close.mutateAsync({ id: target.id, note: note.trim() });
      setTarget(null);
      onChanged?.();
    } catch (e) {
      setError(describeError(e));
    }
  }

  const closingAll = target?.id === "all";
  return (
    <div className="space-y-3" data-testid="receiving-exceptions">
      <Callout tone="warning" title={exceptionsHeading(open.length)}>
        These were wrong or rejected scans. If you have since scanned the right bales, close them here with a short note; a record of who closed each one, when and why is kept.
      </Callout>
      <div className="overflow-hidden rounded-xl border border-border">
        <Table aria-label="Open receiving exceptions">
          <TableHeader>
            <TableRow><TableHead>Barcode</TableHead><TableHead>What happened</TableHead><TableHead>Scanned</TableHead><TableHead className="w-24" /></TableRow>
          </TableHeader>
          <TableBody>
            {open.map((e) => (
              <TableRow key={e.id} data-testid="receiving-exception-row">
                <TableCell className="whitespace-pre font-mono text-xs">{e.barcode}</TableCell>
                <TableCell><p className="text-sm">{exceptionKindLabel(e.kind)}</p>{e.explanation && e.explanation !== `Scan rejected: ${e.kind}` ? <p className="text-xs text-muted-foreground">{e.explanation}</p> : null}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{e.raisedAt ? new Date(e.raisedAt).toLocaleTimeString() : "—"}</TableCell>
                <TableCell className="text-right">{canClose ? <Button size="sm" variant="secondary" onClick={() => begin(e.id)} data-testid="close-exception">Close</Button> : null}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {canClose ? (
        <div className="flex justify-end">
          <Button variant="success" onClick={() => begin("all")} data-testid="close-all-exceptions"><CheckCheck /> Close {open.length === 1 ? "this exception" : `all ${open.length} exceptions`}</Button>
        </div>
      ) : <p className="text-sm text-muted-foreground">Closing them needs a role that can scan: ask the Warehouse Manager or a Buyer Administrator.</p>}

      <Dialog open={Boolean(target)} onOpenChange={(o) => { if (!o) { setTarget(null); setError(null); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{closingAll ? `Close ${open.length === 1 ? "the exception" : `all ${open.length} exceptions`}?` : "Close this exception?"}</DialogTitle>
            <DialogDescription>Say why. This stays on record with your name and the time.</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            {error ? <Callout tone="danger" title="Could not close">{error}</Callout> : null}
            <Field label="Note" required><Textarea value={note} onChange={(ev) => setNote(ev.target.value)} rows={3} maxLength={500} aria-label="Why it is being closed" /></Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setTarget(null)}>Cancel</Button>
            <Button variant="success" disabled={!note.trim()} loading={close.isPending} onClick={() => void submit()} data-testid="confirm-close-exceptions">Close and continue</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
