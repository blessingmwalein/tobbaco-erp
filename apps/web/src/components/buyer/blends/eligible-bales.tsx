"use client";

import type { EligibleBalesDto } from "@tobacco/shared";
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@tobacco/ui";
import { describeError, useBuyerQuery } from "@/lib/api";

/**
 * The bales a recipe line could draw on: its grade and, when it names one, its tobacco component, that are in stock on a deck and held by
 * no other blend. Oldest first, which is the order approval reserves them in. Only the first few are listed; the total is exact.
 */
export function EligibleBalesDialog({ open, onOpenChange, grade, component, componentName }: { open: boolean; onOpenChange: (open: boolean) => void; grade: string; component: string; componentName: string | null }) {
  const params = { grade, ...(component ? { component } : {}) };
  const q = useBuyerQuery<EligibleBalesDto>("/buyer/processing/blends/stock/eligible", params, { key: ["buyer/blend-eligible", grade, component], enabled: open && grade !== "" });
  const label = componentName ? `${grade} · ${componentName}` : `${grade} (any component)`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl" data-testid="eligible-bales-dialog">
        <DialogHeader>
          <DialogTitle>Eligible bales: {label}</DialogTitle>
          <DialogDescription>In stock on a deck, held by no other blend, oldest first. Approval reserves them in this order.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? <p className="text-sm text-danger-text">{describeError(q.error)}</p> : q.data ? (
            <div className="space-y-3">
              <p className="text-sm" data-testid="eligible-total"><span className="font-semibold">{q.data.total.toLocaleString()}</span> eligible bale{q.data.total === 1 ? "" : "s"}{q.data.total > q.data.bales.length ? `; the oldest ${q.data.bales.length} are shown` : ""}.</p>
              {q.data.bales.length ? (
                <div className="max-h-80 overflow-auto rounded-lg border border-border">
                  <Table aria-label="Eligible bales">
                    <TableHeader><TableRow><TableHead>Barcode</TableHead><TableHead>Buyer grade</TableHead><TableHead>TIMB grade</TableHead><TableHead>Component</TableHead><TableHead>Mass (kg)</TableHead><TableHead>Received</TableHead><TableHead>Location</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {q.data.bales.map((b) => (
                        <TableRow key={b.id}>
                          <TableCell className="whitespace-pre font-mono text-xs">{b.barcode}</TableCell>
                          <TableCell>{b.grade}</TableCell>
                          <TableCell>{b.timbGrade ?? "—"}</TableCell>
                          <TableCell>{b.componentName ?? <span className="text-muted-foreground">Not set</span>}</TableCell>
                          <TableCell>{b.massKg}</TableCell>
                          <TableCell className="text-xs">{b.receivedAt ? new Date(b.receivedAt).toLocaleDateString() : "—"}</TableCell>
                          <TableCell className="text-xs">{b.deckCode ? `${b.bayCode ?? ""} ${b.deckCode}`.trim() : "—"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter><Button variant="secondary" onClick={() => onOpenChange(false)}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
