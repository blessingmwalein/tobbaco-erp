"use client";

import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, Callout, Card, CardContent, CardHeader, CardTitle, DatePicker, Field, Input, Textarea } from "@tobacco/ui";
import { createBuyerShipmentSchema, type CreateBuyerShipmentFormInput, type CreateBuyerShipmentInput } from "@tobacco/validation";
import { BuyerSelect } from "@/components/buyer/buyer-resource";
import { describeError, useBuyerQuery } from "@/lib/api";

type PurchaseRow = { id: string; reference: string; saleDate: string; totalBales: number; notYetDispatchedBales: number };
type WarehouseRow = { id: string; code: string; name: string; kind: string; active: boolean };

export interface ShipmentFormProps {
  /** `create`: pick the purchase. `edit`: the purchase is fixed (a loaded truck cannot change purchase). */
  mode: "create" | "edit";
  defaults?: Partial<CreateBuyerShipmentFormInput>;
  /** Day the truck is expected, yyyy-mm-dd. */
  defaultArrivalDate?: string;
  /** Edit: bales already on the truck — the capacity cannot go below this. */
  loadedBales?: number;
  /** Edit: shown instead of the purchase picker. */
  purchaseLabel?: string;
  submitting: boolean;
  error: unknown;
  submitLabel: string;
  onSubmit: (values: CreateBuyerShipmentInput) => void | Promise<void>;
  onCancel?: () => void;
}

/**
 * The dispatch clerk's shipment form: which purchase, where it goes, the truck, the driver and how many bales the truck carries.
 * Used to start a shipment and to edit one that is still being loaded. The rules are the shared schema the server enforces too.
 */
export function ShipmentForm({ mode, defaults, defaultArrivalDate, loadedBales = 0, purchaseLabel, submitting, error, submitLabel, onSubmit, onCancel }: ShipmentFormProps) {
  const form = useForm<CreateBuyerShipmentFormInput, unknown, CreateBuyerShipmentInput>({
    resolver: zodResolver(createBuyerShipmentSchema),
    defaultValues: { purchaseId: "", destinationWarehouseId: "", truckRegistration: "", trailerRegistration: "", driverName: "", driverNationalId: "", driverPhone: "", transporter: "", dispatchLocation: "", notes: "", ...defaults },
  });
  const [arrivalDate, setArrivalDate] = useState(defaultArrivalDate ?? "");
  const purchaseId = useWatch({ control: form.control, name: "purchaseId" });
  const warehouseId = useWatch({ control: form.control, name: "destinationWarehouseId" });
  const errors = form.formState.errors;
  const purchases = useBuyerQuery<{ items: PurchaseRow[] }>("/buyer/purchases", { page: 1, pageSize: 100 }, { key: ["purchases", "shipment-picker"], enabled: mode === "create" });
  const warehouses = useBuyerQuery<WarehouseRow[]>("/warehouses", undefined, { key: ["buyer/shipment-warehouses"] });
  const loadable = (purchases.data?.items ?? []).filter((p) => p.notYetDispatchedBales > 0);
  const standard = (warehouses.data ?? []).filter((w) => w.active && w.kind === "STANDARD");
  const text = (name: keyof CreateBuyerShipmentFormInput) => form.register(name as never);
  const err = (name: keyof CreateBuyerShipmentFormInput) => (errors[name]?.message as string | undefined);

  const submit = form.handleSubmit((values) => onSubmit({ ...values, expectedArrivalAt: arrivalDate ? new Date(`${arrivalDate}T12:00:00Z`).toISOString() : undefined }));

  return (
    <form onSubmit={submit} noValidate className="space-y-5" data-testid="shipment-form">
      {error ? <Callout tone="danger" title="Could not save the shipment">{describeError(error)}</Callout> : null}

      <Card>
        <CardHeader><CardTitle>Purchase and destination</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {mode === "create" ? (
            <Field label="Purchase" required error={err("purchaseId")} hint={purchases.isLoading ? "Loading purchases…" : loadable.length === 0 ? "Every bale of every purchase is already on a shipment." : "Only purchases with bales still to dispatch are listed."}>
              <BuyerSelect
                label="Purchase"
                value={purchaseId}
                onValueChange={(v) => form.setValue("purchaseId", v, { shouldValidate: true })}
                placeholder="Choose the purchase"
                options={loadable.map((p) => ({ value: p.id, label: `${p.reference} · ${p.notYetDispatchedBales} of ${p.totalBales} bales left` }))}
              />
            </Field>
          ) : (
            <Field label="Purchase"><p className="flex h-10 items-center text-sm font-medium">{purchaseLabel}</p></Field>
          )}
          <Field label="Destination warehouse" required error={err("destinationWarehouseId")} hint="Active standard warehouses only.">
            <BuyerSelect
              label="Destination warehouse"
              value={warehouseId}
              onValueChange={(v) => form.setValue("destinationWarehouseId", v, { shouldValidate: true })}
              placeholder="Choose the warehouse"
              options={standard.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
            />
          </Field>
          <Field label="Dispatch location" hint="Where the truck is loaded (optional).">
            <Input {...text("dispatchLocation")} placeholder="e.g. Floor gate 2" />
          </Field>
          <Field label="Expected arrival" hint="Optional.">
            <DatePicker aria-label="Expected arrival" placeholder="Pick a date" value={arrivalDate} onChange={setArrivalDate} />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Truck</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Truck registration" required error={err("truckRegistration")} hint="Spaces are removed.">
            <Input {...text("truckRegistration")} placeholder="e.g. ABC 1234" autoComplete="off" />
          </Field>
          <Field label="Trailer registration" error={err("trailerRegistration")}>
            <Input {...text("trailerRegistration")} autoComplete="off" />
          </Field>
          <Field label="Truck capacity (bales)" required error={err("maxBales")} hint={mode === "edit" && loadedBales > 0 ? `At least ${loadedBales}: that many bales are already loaded.` : "Scanning stops when the truck holds this many. The rest go on another shipment."}>
            <Input type="number" inputMode="numeric" min={mode === "edit" ? Math.max(1, loadedBales) : 1} {...form.register("maxBales", { valueAsNumber: true })} />
          </Field>
          <Field label="Transporter" error={err("transporter")}>
            <Input {...text("transporter")} />
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Driver</CardTitle></CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Driver name" required error={err("driverName")}>
            <Input {...text("driverName")} autoComplete="off" />
          </Field>
          <Field label="Driver national ID" required error={err("driverNationalId")}>
            <Input {...text("driverNationalId")} autoComplete="off" />
          </Field>
          <Field label="Driver phone" error={err("driverPhone")}>
            <Input {...text("driverPhone")} inputMode="tel" autoComplete="off" />
          </Field>
          <Field label="Notes" error={err("notes")} className="sm:col-span-2">
            <Textarea {...text("notes")} rows={3} />
          </Field>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-3">
        {onCancel ? <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button> : null}
        <Button type="submit" loading={submitting} disabled={submitting}>{submitLabel}</Button>
      </div>
    </form>
  );
}
