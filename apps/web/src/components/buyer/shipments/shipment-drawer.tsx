"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Truck } from "lucide-react";
import { Badge, Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, EmptyState, Field, Input, KeyValue, Sheet, SheetContent, SheetDescription, SheetTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea, toast } from "@tobacco/ui";
import { buyerApi, describeError, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";
import { LoadingTable } from "@/app/(buyer)/buyer/_components/buyer-data";

// ── Types (the shape of GET /buyer/shipments/:id) ───────────────────────────────

export type ShipmentDetail = {
  id: string;
  reference: string;
  status: string;
  dispatchDate: string;
  dispatchLocation?: string | null;
  expectedBales: number;
  expectedMassKg: string;
  maxBales?: number | null;
  truckRegistration?: string | null;
  trailerRegistration?: string | null;
  driverName?: string | null;
  driverNationalId?: string | null;
  driverPhone?: string | null;
  transporter?: string | null;
  notes?: string | null;
  createdAt: string;
  dispatchedAt?: string | null;
  expectedArrivalAt?: string | null;
  arrivedAt?: string | null;
  arrivalNotes?: string | null;
  actualTruckRegistration?: string | null;
  purchase: { id: string; reference: string; totalBales: number; totalMassKg: string; receivingStatus: string };
  destinationWarehouse?: { id: string; code: string; name: string } | null;
  bales: Array<{
    id: string;
    massKgAtDispatch: string;
    bale: { id: string; barcode: string; massKg: string; buyerGrade: string; growerNo: string; lotNo: string; status: string };
  }>;
  sessions: Array<{ id: string; reference: string; status: string; startedAt: string; confirmedAt?: string | null }>;
};

type Warehouse = { id: string; code: string; name: string; kind: string; active: boolean };

export function shipmentStatusLabel(status: string): string {
  return status === "DRAFT" ? "Loading" : status.replaceAll("_", " ");
}

export function shipmentStatusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "ALLOCATED" || status === "CONFIRMED") return "success";
  if (status === "IN_TRANSIT" || status === "ARRIVED" || status === "RECEIVING") return "warning";
  if (status === "CANCELLED") return "danger";
  return "neutral";
}

const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : null);

/** The steps a shipment goes through, with the moment each happened (or what is still to come). */
export function shipmentTimeline(s: ShipmentDetail): Array<{ label: string; at: string | null; done: boolean; note?: string }> {
  const dispatched = Boolean(s.dispatchedAt) || (s.status !== "DRAFT" && s.status !== "CANCELLED");
  return [
    { label: "Shipment created", at: when(s.createdAt), done: true },
    { label: "Loaded and dispatched", at: when(s.dispatchedAt) ?? (dispatched ? new Date(s.dispatchDate).toLocaleDateString() : null), done: dispatched },
    { label: "Expected at the warehouse", at: s.expectedArrivalAt ? new Date(s.expectedArrivalAt).toLocaleDateString() : null, done: Boolean(s.arrivedAt), note: s.expectedArrivalAt ? undefined : "No arrival day given" },
    { label: "Arrived", at: when(s.arrivedAt), done: Boolean(s.arrivedAt) },
  ];
}

function Timeline({ shipment }: { shipment: ShipmentDetail }) {
  return (
    <ol className="space-y-3" aria-label="Shipment timeline" data-testid="shipment-timeline">
      {shipmentTimeline(shipment).map((step) => (
        <li key={step.label} className="flex items-start gap-3">
          <span aria-hidden className={`mt-1.5 size-2.5 shrink-0 rounded-full ${step.done ? "bg-success" : "border border-border bg-background"}`} />
          <div className="min-w-0 text-sm">
            <p className={step.done ? "font-medium" : "text-muted-foreground"}>{step.label}</p>
            <p className="text-xs text-muted-foreground">{step.at ?? step.note ?? "Not yet"}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── The drawer ──────────────────────────────────────────────────────────────────

/**
 * "View more info" for one shipment: truck and driver, the timeline, the bales on it, the receiving sessions, and — for a truck on the
 * road — Mark as arrived. Used by the shipments list and the In Transit screen.
 */
export function ShipmentDetailDrawer({ shipmentId, onClose, onChanged }: { shipmentId: string | null; onClose: () => void; onChanged?: () => void }) {
  const can = useBuyerCan();
  const [arrivalOpen, setArrivalOpen] = useState(false);
  const detail = useBuyerQuery<ShipmentDetail>(`/buyer/shipments/${shipmentId}`, undefined, { key: ["buyer/shipments", shipmentId], enabled: Boolean(shipmentId) });
  const warehouses = useBuyerQuery<Warehouse[]>("/warehouses", undefined, { key: ["buyer/shipment-warehouses"] });
  const activeWarehouses = (warehouses.data ?? []).filter((w) => w.active && w.kind === "STANDARD");
  const shipment = detail.data;

  const arrive = useBuyerMutation(
    (body: { id: string; receivingWarehouseId: string; actualTruckRegistration?: string; arrivalNotes?: string }) =>
      buyerApi.post(`/buyer/shipments/${body.id}/arrive`, { receivingWarehouseId: body.receivingWarehouseId, actualTruckRegistration: body.actualTruckRegistration, arrivalNotes: body.arrivalNotes }),
    { invalidate: [["buyer/shipments"], ["receiving-shipments"], ["purchases"]], success: "Shipment marked as arrived", toastError: false },
  );

  async function markArrived(form: HTMLFormElement) {
    if (!shipment) return;
    const data = new FormData(form);
    try {
      await arrive.mutateAsync({
        id: shipment.id,
        receivingWarehouseId: String(data.get("warehouseId") ?? ""),
        actualTruckRegistration: String(data.get("truck") ?? "") || undefined,
        arrivalNotes: String(data.get("notes") ?? "") || undefined,
      });
      setArrivalOpen(false);
      void detail.refetch();
      onChanged?.();
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  return (
    <>
      <Sheet open={Boolean(shipmentId)} onOpenChange={(open) => { if (!open) onClose(); }}>
        <SheetContent side="right" className="flex w-[min(44rem,100vw)] flex-col gap-0 overflow-hidden p-0" data-testid="shipment-drawer">
          {detail.isLoading ? (
            <div className="p-6"><LoadingTable columns={2} /></div>
          ) : detail.isError ? (
            <div className="p-6">
              <EmptyState title="Could not load shipment" description={describeError(detail.error)} action={<Button variant="secondary" onClick={() => void detail.refetch()}>Try again</Button>} />
            </div>
          ) : shipment ? (
            <div className="flex h-full flex-col overflow-hidden">
              <div className="flex items-start justify-between border-b border-border px-6 py-5">
                <div className="min-w-0 pr-4">
                  <SheetTitle className="text-base font-semibold">{shipment.reference}</SheetTitle>
                  <SheetDescription className="mt-0.5 text-sm text-muted-foreground">
                    {shipment.purchase.reference} · {new Date(shipment.dispatchDate).toLocaleDateString()}
                  </SheetDescription>
                </div>
                <Badge tone={shipmentStatusTone(shipment.status)} className="shrink-0">{shipmentStatusLabel(shipment.status)}</Badge>
              </div>

              <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
                <KeyValue
                  columns={2}
                  items={[
                    { label: shipment.status === "DRAFT" ? "Loaded bales" : "Dispatched bales", value: shipment.maxBales ? `${shipment.expectedBales} of ${shipment.maxBales}` : shipment.expectedBales },
                    { label: shipment.status === "DRAFT" ? "Loaded mass" : "Dispatched mass", value: `${shipment.expectedMassKg} kg` },
                    { label: "Truck", value: shipment.truckRegistration ?? "—" },
                    { label: "Trailer", value: shipment.trailerRegistration ?? "—" },
                    { label: "Driver", value: shipment.driverName ?? "—" },
                    { label: "Driver national ID", value: shipment.driverNationalId ?? "—" },
                    { label: "Driver phone", value: shipment.driverPhone ?? "—" },
                    { label: "Transporter", value: shipment.transporter ?? "—" },
                    { label: "Dispatch location", value: shipment.dispatchLocation ?? "—" },
                    { label: "Destination", value: shipment.destinationWarehouse?.name ?? "—" },
                  ]}
                />

                <div className="space-y-2">
                  <h3 className="text-sm font-semibold">Timeline</h3>
                  <Timeline shipment={shipment} />
                </div>

                {shipment.arrivedAt && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold">Arrival</h3>
                    <KeyValue
                      columns={2}
                      items={[
                        { label: "Arrived at", value: new Date(shipment.arrivedAt).toLocaleString() },
                        { label: "Actual truck", value: shipment.actualTruckRegistration ?? "—" },
                        { label: "Arrival notes", value: shipment.arrivalNotes ?? "—" },
                      ]}
                    />
                  </div>
                )}

                <div className="space-y-2">
                  <h3 className="text-sm font-semibold">Purchase</h3>
                  <KeyValue
                    columns={2}
                    items={[
                      { label: "Reference", value: shipment.purchase.reference },
                      { label: "Total bales", value: shipment.purchase.totalBales },
                      { label: "Total mass", value: `${shipment.purchase.totalMassKg} kg` },
                      { label: "Receiving status", value: shipment.purchase.receivingStatus.replaceAll("_", " ") },
                    ]}
                  />
                </div>

                {shipment.sessions.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-sm font-semibold">Receiving sessions ({shipment.sessions.length})</h3>
                    <div className="rounded-xl border border-border">
                      <Table aria-label="Receiving sessions">
                        <TableHeader>
                          <TableRow><TableHead>Reference</TableHead><TableHead>Status</TableHead><TableHead>Started</TableHead></TableRow>
                        </TableHeader>
                        <TableBody>
                          {shipment.sessions.map((s) => (
                            <TableRow key={s.id}>
                              <TableCell className="font-medium">{s.reference}</TableCell>
                              <TableCell><Badge tone={s.status === "CONFIRMED" ? "success" : s.status === "OPEN" ? "warning" : "neutral"}>{s.status}</Badge></TableCell>
                              <TableCell>{new Date(s.startedAt).toLocaleString()}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <h3 className="text-sm font-semibold">{shipment.status === "DRAFT" ? "Loaded" : "Dispatched"} bales ({shipment.bales.length})</h3>
                  <div className="max-h-72 overflow-auto rounded-xl border border-border">
                    <Table aria-label="Bales on this shipment">
                      <TableHeader>
                        <TableRow><TableHead>Barcode</TableHead><TableHead>Grade</TableHead><TableHead>Grower / lot</TableHead><TableHead>Mass (kg)</TableHead><TableHead>Status</TableHead></TableRow>
                      </TableHeader>
                      <TableBody>
                        {shipment.bales.map((sb) => (
                          <TableRow key={sb.id}>
                            <TableCell className="font-mono text-xs">{sb.bale.barcode}</TableCell>
                            <TableCell>{sb.bale.buyerGrade}</TableCell>
                            <TableCell>{sb.bale.growerNo} / {sb.bale.lotNo}</TableCell>
                            <TableCell>{sb.massKgAtDispatch}</TableCell>
                            <TableCell>
                              <Badge tone={sb.bale.status === "IN_STOCK" ? "success" : sb.bale.status === "DISPATCHED" ? "warning" : "neutral"} dot>{sb.bale.status.replaceAll("_", " ")}</Badge>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                {shipment.notes && (
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold">Notes</h3>
                    <p className="text-sm text-muted-foreground">{shipment.notes}</p>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 gap-3 border-t border-border px-6 py-4">
                <Button variant="secondary" asChild className="flex-1">
                  <Link href={`/buyer/shipments/${shipment.id}`}><ExternalLink /> Open shipment page</Link>
                </Button>
                {shipment.status === "IN_TRANSIT" && can("buyer.receiving.scan") ? (
                  <Button variant="primary" onClick={() => setArrivalOpen(true)} className="flex-1" data-testid="mark-arrived">
                    <Truck /> Mark as arrived
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <Dialog open={arrivalOpen} onOpenChange={setArrivalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm shipment arrival</DialogTitle>
            <DialogDescription>{shipment?.reference} · {shipment?.truckRegistration ?? "truck not recorded"}</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); void markArrived(e.currentTarget); }}>
            <DialogBody className="grid gap-3">
              <Field label="Receiving warehouse" required>
                <select name="warehouseId" required defaultValue={activeWarehouses.find((w) => w.id === shipment?.destinationWarehouse?.id)?.id ?? ""} className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm">
                  <option value="">Select warehouse</option>
                  {activeWarehouses.map((w) => (<option key={w.id} value={w.id}>{w.code} · {w.name}</option>))}
                </select>
              </Field>
              <Field label="Actual truck registration"><Input name="truck" defaultValue={shipment?.truckRegistration ?? ""} /></Field>
              <Field label="Arrival notes"><Textarea name="notes" rows={3} /></Field>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setArrivalOpen(false)}>Cancel</Button>
              <Button type="submit" loading={arrive.isPending}><Truck /> Confirm arrival</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
