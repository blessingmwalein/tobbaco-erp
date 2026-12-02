"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Ban, Download, Pencil, Plus, Send, Trash2, Truck } from "lucide-react";
import type { ShipmentLoadedBaleDto, ShipmentLoadingDto, ShipmentScanResultDto } from "@tobacco/shared";
import { statusTone } from "@tobacco/shared";
import type { CreateBuyerShipmentInput } from "@tobacco/validation";
import { Badge, BarcodeScannerInput, Button, Callout, Card, CardContent, CardHeader, CardTitle, ConfirmDialog, DataTable, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, KeyValue, ScanHistory, Textarea, toast, type ColumnDef } from "@tobacco/ui";
import { ShipmentForm } from "@/components/buyer/shipments/shipment-form";
import { TallyCard, useScanFeed } from "@/components/floor/workspace";
import { buyerApi, describeError, saveBlob, useBuyerCan, useBuyerMutation } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

const statusLabel = (s: string) => (s === "DRAFT" ? "Loading" : s.replaceAll("_", " "));

/**
 * One shipment: while it is being loaded this is the dispatch clerk's workspace (scan bales onto the truck, watch the capacity, see what is
 * left on the purchase, dispatch). Once dispatched it is a read-only record with the export and a shortcut to load the remaining bales.
 */
export function LoadingWorkspace({ shipment, onChanged }: { shipment: ShipmentLoadingDto; onChanged: () => void }) {
  const router = useRouter();
  const can = useBuyerCan();
  const canManage = can("buyer.shipments.manage");
  const canScan = can("buyer.shipments.scan");
  const loading = shipment.status === "DRAFT";
  const full = shipment.maxBales !== null && shipment.loadedBales >= shipment.maxBales;
  const feed = useScanFeed(`buyer-shipment-${shipment.id}`);

  const [editOpen, setEditOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [dispatchOpen, setDispatchOpen] = useState(false);

  const invalidate = [["buyer/shipments"], ["purchases"]];
  const update = useBuyerMutation((values: CreateBuyerShipmentInput) => buyerApi.patch<ShipmentLoadingDto>(`/buyer/shipments/${shipment.id}`, values), { invalidate, success: "Shipment details saved", toastError: false, onSuccess: () => { setEditOpen(false); onChanged(); } });
  const remove = useBuyerMutation((baleId: string) => buyerApi.post<ShipmentLoadingDto>(`/buyer/shipments/${shipment.id}/remove-bale`, { baleId }), { invalidate, success: "Bale taken off the truck", onSuccess: onChanged });
  const dispatch = useBuyerMutation(() => buyerApi.post(`/buyer/shipments/${shipment.id}/dispatch`, {}), { invalidate, success: "Truck dispatched", toastError: false, onSuccess: () => { setDispatchOpen(false); onChanged(); } });
  const cancel = useBuyerMutation((text: string) => buyerApi.post(`/buyer/shipments/${shipment.id}/cancel`, { reason: text }), { invalidate, success: "Shipment cancelled — its bales are free again", toastError: false, onSuccess: () => { setCancelOpen(false); router.push("/buyer/shipments"); } });

  /** Every scan goes to the server, which decides; the answer (or the refusal's own sentence) is shown and kept in the history. */
  const onScan = feed.track(async (value) => {
    try {
      const r = await buyerApi.post<ShipmentScanResultDto>(`/buyer/shipments/${shipment.id}/scan`, { barcode: value });
      onChanged();
      return { ok: true, message: r.full ? `Loaded — the truck is now full (${r.loadedBales} bales)` : `Loaded · ${r.loadedBales}${r.maxBales ? ` of ${r.maxBales}` : ""}` };
    } catch (e) {
      return { ok: false, message: describeError(e) };
    }
  });

  async function download(format: "csv" | "json") {
    try {
      const file = await buyerApi.download(`/buyer/shipments/${shipment.id}/export?format=${format}`);
      saveBlob(file.blob, file.filename);
    } catch (e) {
      toast.error(describeError(e));
    }
  }

  const columns: ColumnDef<ShipmentLoadedBaleDto, unknown>[] = [
    { accessorKey: "barcode", header: "Barcode", cell: ({ row }) => <span className="font-mono text-[13px]">{row.original.barcode}</span> },
    { accessorKey: "growerNo", header: "Grower", cell: ({ row }) => row.original.growerNo ?? "—" },
    { accessorKey: "lotNo", header: "Lot", cell: ({ row }) => row.original.lotNo ?? "—" },
    { accessorKey: "buyerGrade", header: "Grade", cell: ({ row }) => row.original.buyerGrade ?? "—" },
    { accessorKey: "massKg", header: "Mass (kg)", cell: ({ row }) => <span className="tabular">{row.original.massKg}</span> },
    ...(loading && canScan
      ? [{ id: "remove", header: "", cell: ({ row }: { row: { original: ShipmentLoadedBaleDto } }) => (
          <Button size="sm" variant="ghost" aria-label={`Take bale ${row.original.barcode} off the truck`} onClick={() => remove.mutate(row.original.id)} disabled={remove.isPending}><Trash2 /></Button>
        ) } as ColumnDef<ShipmentLoadedBaleDto, unknown>]
      : []),
  ];

  const details = [
    { label: "Purchase", value: shipment.purchase.reference },
    { label: "Destination", value: `${shipment.destinationWarehouse.code} · ${shipment.destinationWarehouse.name}` },
    { label: "Truck", value: shipment.truckRegistration + (shipment.trailerRegistration ? ` + ${shipment.trailerRegistration}` : "") },
    { label: "Driver", value: shipment.driverName },
    { label: "Driver national ID", value: shipment.driverNationalId ?? "—" },
    { label: "Driver phone", value: shipment.driverPhone ?? "—" },
    { label: "Transporter", value: shipment.transporter ?? "—" },
    { label: "Dispatch location", value: shipment.dispatchLocation ?? "—" },
    { label: loading ? "Date" : "Dispatched", value: shipment.dispatchedAt ? new Date(shipment.dispatchedAt).toLocaleString() : shipment.dispatchDate },
  ];

  return (
    <>
      <Link href="/buyer/shipments" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> All shipments</Link>
      <PageIntro
        title={`Shipment ${shipment.reference}`}
        description={loading ? "Scan each bale onto the truck. When it is full, dispatch it and load the rest on another shipment." : "This shipment has been dispatched."}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(shipment.status)} data-testid="shipment-status">{statusLabel(shipment.status)}</Badge>
            {loading && canManage ? (
              <>
                <Button variant="secondary" onClick={() => setEditOpen(true)}><Pencil /> Edit details</Button>
                <Button variant="secondary" onClick={() => setCancelOpen(true)}><Ban /> Cancel</Button>
                <Button onClick={() => setDispatchOpen(true)} disabled={shipment.loadedBales < 1} data-testid="dispatch-truck"><Send /> Dispatch truck</Button>
              </>
            ) : null}
            {!loading && shipment.status !== "CANCELLED" && canManage ? (
              <>
                <Button variant="secondary" onClick={() => void download("csv")} data-testid="export-csv"><Download /> Export CSV</Button>
                <Button variant="secondary" onClick={() => void download("json")} data-testid="export-json"><Download /> Export JSON</Button>
              </>
            ) : null}
          </div>
        }
      />

      {loading && full ? (
        <Callout tone="success" title="The truck is full" className="mb-4">
          {shipment.remainingOnPurchase > 0
            ? `Dispatch it. The other ${shipment.remainingOnPurchase} bale${shipment.remainingOnPurchase === 1 ? "" : "s"} of this purchase go on another shipment.`
            : "Dispatch it: every bale of this purchase is on this truck."}
        </Callout>
      ) : null}
      {!loading && canManage && shipment.remainingOnPurchase > 0 && shipment.status !== "CANCELLED" ? (
        <Callout tone="info" title={`${shipment.remainingOnPurchase} bale${shipment.remainingOnPurchase === 1 ? "" : "s"} of ${shipment.purchase.reference} still to dispatch`} className="mb-4">
          <Button size="sm" className="mt-2" onClick={() => router.push(`/buyer/shipments/new?from=${shipment.id}`)} data-testid="next-shipment"><Plus /> New shipment for the remaining bales</Button>
        </Callout>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {loading && canScan ? (
            <Card>
              <CardHeader><CardTitle>Scan bales onto the truck</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <BarcodeScannerInput label="Bale ticket barcode" placeholder={full ? "The truck is full" : "Scan the bale's ticket barcode…"} onScan={onScan} disabled={full} sound={feed.sound} data-testid="scanner-input" />
                <ScanHistory entries={feed.entries} emptyLabel="No bales scanned yet" />
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Bales on this truck ({shipment.loadedBales})</CardTitle></CardHeader>
            <CardContent>
              <DataTable
                columns={columns}
                data={shipment.bales}
                emptyIcon={Truck}
                emptyTitle="No bales loaded yet"
                emptyDescription={loading ? "Scan a bale's ticket to load it." : "This shipment carries no bales."}
                getRowId={(row) => row.id}
                aria-label="Bales on this truck"
                hidePagerWhenSinglePage
              />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <TallyCard label="Loaded on the truck" value={shipment.loadedBales} total={shipment.maxBales ?? Math.max(shipment.loadedBales, 1)} doneLabel="Full" />
          <Card>
            <CardContent className="pt-6">
              <p className="text-sm font-medium text-muted-foreground">Remaining on this purchase</p>
              <p className="tabular mt-1 text-3xl font-semibold" data-testid="remaining-on-purchase">{shipment.remainingOnPurchase} <span className="text-base font-medium text-muted-foreground">of {shipment.purchase.totalBales} bales</span></p>
              <p className="mt-1 text-xs text-muted-foreground">Bales of {shipment.purchase.reference} that are on no shipment yet. {loading ? "They stay available for the next truck." : ""}</p>
              <p className="mt-3 text-xs text-muted-foreground">Mass on this truck: <span className="tabular font-medium text-foreground">{shipment.loadedMassKg} kg</span></p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Shipment details</CardTitle></CardHeader>
            <CardContent><KeyValue columns={1} items={details} /></CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit shipment details</DialogTitle><DialogDescription>Change the truck, driver or capacity while the shipment is still being loaded.</DialogDescription></DialogHeader>
          <DialogBody>
            <ShipmentForm
              mode="edit"
              purchaseLabel={shipment.purchase.reference}
              loadedBales={shipment.loadedBales}
              defaults={{ purchaseId: shipment.purchase.id, destinationWarehouseId: shipment.destinationWarehouse.id, truckRegistration: shipment.truckRegistration, trailerRegistration: shipment.trailerRegistration ?? "", driverName: shipment.driverName, driverNationalId: shipment.driverNationalId ?? "", driverPhone: shipment.driverPhone ?? "", transporter: shipment.transporter ?? "", dispatchLocation: shipment.dispatchLocation ?? "", notes: shipment.notes ?? "", maxBales: shipment.maxBales ?? undefined }}
              defaultArrivalDate={shipment.expectedArrivalAt?.slice(0, 10)}
              submitting={update.isPending}
              error={update.error}
              submitLabel="Save changes"
              onSubmit={(values) => update.mutateAsync(values).then(() => undefined, () => undefined)}
              onCancel={() => setEditOpen(false)}
            />
          </DialogBody>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={dispatchOpen}
        onOpenChange={setDispatchOpen}
        title="Dispatch this truck?"
        description="The bales on it become Dispatched and the shipment goes In transit. You cannot add or remove bales after this."
        confirmLabel="Dispatch truck"
        loading={dispatch.isPending}
        onConfirm={() => dispatch.mutate(undefined)}
      >
        <div className="space-y-2 text-sm">
          <p><span className="font-medium">{shipment.loadedBales}</span>{shipment.maxBales ? <> of {shipment.maxBales}</> : null} bales · {shipment.loadedMassKg} kg on {shipment.truckRegistration}.</p>
          <p>{shipment.remainingOnPurchase} bale{shipment.remainingOnPurchase === 1 ? "" : "s"} of {shipment.purchase.reference} will still need another shipment.</p>
          {dispatch.error ? <Callout tone="danger">{describeError(dispatch.error)}</Callout> : null}
        </div>
      </ConfirmDialog>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cancel this shipment?</DialogTitle><DialogDescription>Its {shipment.loadedBales} loaded bale{shipment.loadedBales === 1 ? "" : "s"} become available for another shipment.</DialogDescription></DialogHeader>
          <DialogBody className="space-y-3">
            <Field label="Reason" required hint="At least 3 characters."><Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} /></Field>
            {cancel.error ? <Callout tone="danger">{describeError(cancel.error)}</Callout> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCancelOpen(false)}>Keep shipment</Button>
            <Button variant="danger" loading={cancel.isPending} disabled={reason.trim().length < 3} onClick={() => cancel.mutate(reason.trim())}>Cancel shipment</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
