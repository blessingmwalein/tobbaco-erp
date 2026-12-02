"use client";

import { useState } from "react";
import { CheckCircle2, RotateCcw, Search } from "lucide-react";
import { SHORTFALL_OUTCOMES, SHORTFALL_OUTCOME_LABELS, SHORTFALL_REASONS, SHORTFALL_REASON_LABELS, SHORTFALL_STATUS_LABELS, type ShortfallDto, type ShortfallOutcome, type ShortfallReason, type ShortfallStatus } from "@tobacco/shared";
import { Badge, Button, Callout, EmptyState, Field, KeyValue, Sheet, SheetContent, SheetDescription, SheetTitle, Textarea } from "@tobacco/ui";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { buyerApi, describeError, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";
import { LoadingTable } from "@/app/(buyer)/buyer/_components/buyer-data";

/** Reported = red (needs someone), investigating = amber, awaiting approval = blue, approved = green. */
export function shortfallTone(status: ShortfallStatus): "danger" | "warning" | "primary" | "success" {
  return status === "OPEN" ? "danger" : status === "INVESTIGATING" ? "warning" : status === "RESOLVED" ? "primary" : "success";
}

const REASON_OPTIONS = SHORTFALL_REASONS.map((r) => ({ value: r, label: SHORTFALL_REASON_LABELS[r] }));
const OUTCOME_OPTIONS = SHORTFALL_OUTCOMES.map((o) => ({ value: o, label: o === "FOUND" ? "Found: the bale is there and will be received" : "Lost: write the bale off" }));

/** Everything that has to be refreshed when a missing-bale record moves on. */
const INVALIDATE: string[][] = [["buyer/shortfalls"], ["reconciliation"], ["reconciliations"], ["purchases"], ["buyer/shipments"], ["receiving/sessions"]];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);

function History({ s }: { s: ShortfallDto }) {
  const steps = [
    { label: "Reported", at: when(s.raisedAt), by: s.raisedByName },
    { label: "Investigated", at: when(s.investigatedAt), by: s.investigatedByName },
    { label: s.outcome ? `Resolved: ${SHORTFALL_OUTCOME_LABELS[s.outcome]}` : "Resolved", at: when(s.resolvedAt), by: s.resolvedByName },
    { label: "Approved", at: when(s.approvedAt), by: s.approvedByName },
  ];
  return (
    <ol className="space-y-3" aria-label="History" data-testid="shortfall-history">
      {steps.map((st) => (
        <li key={st.label} className="flex items-start gap-3">
          <span aria-hidden className={`mt-1.5 size-2.5 shrink-0 rounded-full ${st.at ? "bg-success" : "border border-border bg-background"}`} />
          <div className="min-w-0 text-sm">
            <p className={st.at ? "font-medium" : "text-muted-foreground"}>{st.label}</p>
            <p className="text-xs text-muted-foreground">{st.at ? `${st.at}${st.by ? ` · ${st.by}` : ""}` : "Not yet"}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * One missing bale: what is known, the investigation, and the next step for the signed-in user — investigate, resolve, approve or send
 * back — according to the record's status and their permissions. The server enforces both.
 */
export function ShortfallDrawer({ shortfallId, onClose }: { shortfallId: string | null; onClose: () => void }) {
  const can = useBuyerCan();
  const query = useBuyerQuery<ShortfallDto>(`/buyer/shortfalls/${shortfallId}`, undefined, { key: ["buyer/shortfalls", shortfallId], enabled: Boolean(shortfallId) });
  const s = query.data;

  const [reason, setReason] = useState<ShortfallReason | "">("");
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState<ShortfallOutcome | "">("");
  const [resolution, setResolution] = useState("");
  const [approvalNote, setApprovalNote] = useState("");
  const [sendBack, setSendBack] = useState("");
  const [error, setError] = useState<string | null>(null);

  const call = <T,>(path: string, body: T) => buyerApi.post<ShortfallDto>(`/buyer/shortfalls/${shortfallId}/${path}`, body);
  const done = (message: string) => ({ invalidate: INVALIDATE, success: message, toastError: false, onSuccess: () => setError(null) });
  const investigate = useBuyerMutation((b: { reason: ShortfallReason; note: string }) => call("investigate", b), done("Investigation saved"));
  const resolve = useBuyerMutation((b: { outcome: ShortfallOutcome; resolutionNote: string }) => call("resolve", b), done("Marked as resolved: waiting for approval"));
  const approve = useBuyerMutation((b: { approvalNote?: string }) => call("approve", b), done("Approved"));
  const reopen = useBuyerMutation((b: { note: string }) => call("reopen", b), { ...done("Sent back for another look"), onSuccess: () => { setError(null); setSendBack(""); } });
  const run = (m: { mutateAsync: (v: never) => Promise<unknown> }, body: unknown) => void m.mutateAsync(body as never).catch((e) => setError(describeError(e)));

  const canInvestigate = can("buyer.shortfall.investigate");
  const canApprove = can("buyer.shortfall.approve");
  const editing = s && (s.status === "OPEN" || s.status === "INVESTIGATING");
  const effectiveReason = reason || s?.reason || "";

  return (
    <Sheet open={Boolean(shortfallId)} onOpenChange={(open) => { if (!open) { setError(null); onClose(); } }}>
      <SheetContent side="right" className="flex w-[min(40rem,100vw)] flex-col gap-0 overflow-hidden p-0" data-testid="shortfall-drawer">
        {query.isLoading ? (
          <div className="p-6"><LoadingTable columns={2} /></div>
        ) : query.isError ? (
          <div className="p-6"><EmptyState title="Could not load the record" description={describeError(query.error)} action={<Button variant="secondary" onClick={() => void query.refetch()}>Try again</Button>} /></div>
        ) : s ? (
          <div className="flex h-full flex-col overflow-hidden">
            <div className="flex items-start justify-between border-b border-border px-6 py-5">
              <div className="min-w-0 pr-4">
                <SheetTitle className="font-mono text-base font-semibold">{s.bale.barcode}</SheetTitle>
                <SheetDescription className="mt-0.5 text-sm text-muted-foreground">{s.purchase.reference}{s.shipment ? ` · ${s.shipment.reference}` : " · never dispatched"}</SheetDescription>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={shortfallTone(s.status)} data-testid="shortfall-status">{SHORTFALL_STATUS_LABELS[s.status]}</Badge>
                {s.outcome ? <Badge tone={s.outcome === "LOST" ? "danger" : "success"}>{SHORTFALL_OUTCOME_LABELS[s.outcome]}</Badge> : null}
              </div>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {error ? <Callout tone="danger" title="Could not save">{error}</Callout> : null}
              <KeyValue
                columns={2}
                items={[
                  { label: "Reason", value: SHORTFALL_REASON_LABELS[s.reason] },
                  { label: "Grade", value: s.bale.buyerGrade ?? "—" },
                  { label: "Grower / lot", value: `${s.bale.growerNo ?? "—"} / ${s.bale.lotNo ?? "—"}` },
                  { label: "Mass", value: `${s.bale.massKg} kg` },
                ]}
              />

              {s.note ? <div className="space-y-1"><h3 className="text-sm font-semibold">Where it went / why</h3><p className="whitespace-pre-line text-sm text-muted-foreground">{s.note}</p></div> : null}
              {s.resolutionNote ? <div className="space-y-1"><h3 className="text-sm font-semibold">How it was resolved</h3><p className="whitespace-pre-line text-sm text-muted-foreground">{s.resolutionNote}</p></div> : null}
              {s.approvalNote ? <div className="space-y-1"><h3 className="text-sm font-semibold">Approval note</h3><p className="whitespace-pre-line text-sm text-muted-foreground">{s.approvalNote}</p></div> : null}
              {s.selfApproved ? <Callout tone="warning" title="Approved by the same person who resolved it">Nobody else in the company could approve it.</Callout> : null}

              <div className="space-y-2"><h3 className="text-sm font-semibold">History</h3><History s={s} /></div>

              {/* ── the next step ── */}
              {editing && canInvestigate ? (
                <div className="space-y-3 rounded-xl border border-border p-4" data-testid="investigate-form">
                  <h3 className="text-sm font-semibold">Investigation</h3>
                  <Field label="Reason" required hint="Lost in transit, never dispatched, not received at the warehouse, or something else.">
                    <BuyerSelect label="Reason" value={effectiveReason} onValueChange={(v) => setReason(v as ShortfallReason)} placeholder="Choose a reason" options={REASON_OPTIONS} />
                  </Field>
                  <Field label="Where did it go, and why?" required hint="At least a few words.">
                    <Textarea value={note || (s.note ?? "")} onChange={(e) => setNote(e.target.value)} rows={3} aria-label="Investigation note" />
                  </Field>
                  <Button variant="secondary" disabled={!effectiveReason || (note || s.note || "").trim().length < 5} loading={investigate.isPending} onClick={() => run(investigate, { reason: effectiveReason, note: (note || s.note || "").trim() })} data-testid="save-investigation">
                    <Search /> Save investigation
                  </Button>
                </div>
              ) : null}

              {s.status === "INVESTIGATING" && canInvestigate ? (
                <div className="space-y-3 rounded-xl border border-border p-4" data-testid="resolve-form">
                  <h3 className="text-sm font-semibold">Resolve</h3>
                  <Field label="Outcome" required>
                    <BuyerSelect label="Outcome" value={outcome} onValueChange={(v) => setOutcome(v as ShortfallOutcome)} placeholder="Found or lost?" options={OUTCOME_OPTIONS} />
                  </Field>
                  <Field label="How was it resolved?" required hint="At least a few words.">
                    <Textarea value={resolution} onChange={(e) => setResolution(e.target.value)} rows={3} aria-label="Resolution note" />
                  </Field>
                  <Button disabled={!outcome || resolution.trim().length < 5} loading={resolve.isPending} onClick={() => run(resolve, { outcome, resolutionNote: resolution.trim() })} data-testid="resolve-shortfall">
                    <CheckCircle2 /> Mark as resolved
                  </Button>
                </div>
              ) : null}

              {s.status === "RESOLVED" && canApprove ? (
                <div className="space-y-3 rounded-xl border border-border p-4" data-testid="approve-form">
                  <h3 className="text-sm font-semibold">Approval</h3>
                  <p className="text-sm text-muted-foreground">
                    {s.outcome === "LOST" ? "Approving writes the bale off as lost. It stops blocking the shipment and the purchase from closing." : "Approving records that the bale was found. It is then received like any other bale."}
                  </p>
                  <Field label="Approval note"><Textarea value={approvalNote} onChange={(e) => setApprovalNote(e.target.value)} rows={2} aria-label="Approval note" /></Field>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="success" loading={approve.isPending} onClick={() => run(approve, { approvalNote: approvalNote.trim() || undefined })} data-testid="approve-shortfall"><CheckCircle2 /> Approve</Button>
                  </div>
                  <Field label="Not satisfied? Send it back" hint="Say what still needs checking.">
                    <Textarea value={sendBack} onChange={(e) => setSendBack(e.target.value)} rows={2} aria-label="Send back note" />
                  </Field>
                  <Button variant="secondary" disabled={sendBack.trim().length < 5} loading={reopen.isPending} onClick={() => run(reopen, { note: sendBack.trim() })} data-testid="reopen-shortfall"><RotateCcw /> Send back</Button>
                </div>
              ) : null}

              {s.status === "RESOLVED" && !canApprove ? <Callout tone="info" title="Waiting for approval">A supervisor or warehouse manager has to approve this.</Callout> : null}
              {editing && !canInvestigate ? <Callout tone="info" title="Waiting for a supervisor">A supervisor will investigate where this bale went.</Callout> : null}
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
