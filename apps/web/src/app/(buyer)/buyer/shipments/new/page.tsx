"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { ShipmentLoadingDto } from "@tobacco/shared";
import { nextShipmentDefaults, type CreateBuyerShipmentInput } from "@tobacco/validation";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { ShipmentForm } from "@/components/buyer/shipments/shipment-form";
import { buyerApi, useBuyerMutation, useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/**
 * Start a shipment: the dispatch clerk enters the truck, the driver and how many bales the truck carries, then goes on to scan bales onto
 * it. `?purchaseId=` pre-selects the purchase; `?from=<shipment>` starts the NEXT shipment for the bales still left on that purchase
 * (same purchase, warehouse, location and transporter; the truck and driver are left blank).
 */
function NewShipment() {
  const router = useRouter();
  const params = useSearchParams();
  const from = params.get("from");
  const purchaseId = params.get("purchaseId");
  const previous = useBuyerQuery<ShipmentLoadingDto>(`/buyer/shipments/${from}/loading`, undefined, { key: ["buyer/shipments", from, "loading"], enabled: Boolean(from) });
  const create = useBuyerMutation((values: CreateBuyerShipmentInput) => buyerApi.post<ShipmentLoadingDto>("/buyer/shipments", values), {
    invalidate: [["buyer/shipments"], ["purchases"]],
    success: "Shipment created — scan the bales onto the truck",
    toastError: false,
    onSuccess: (shipment) => router.push(`/buyer/shipments/${shipment.id}`),
  });

  const defaults = previous.data
    ? nextShipmentDefaults({ purchaseId: previous.data.purchase.id, destinationWarehouseId: previous.data.destinationWarehouse.id, dispatchLocation: previous.data.dispatchLocation, transporter: previous.data.transporter })
    : purchaseId
      ? { purchaseId }
      : undefined;

  return (
    <RequireBuyerPermission permission="buyer.shipments.manage">
      <PageIntro title="New shipment" description="Enter the truck and driver, then scan the bales onto the truck." />
      <div className="max-w-4xl">
        <BuyerQueryState loading={Boolean(from) && previous.isLoading} error={previous.error} retry={() => void previous.refetch()}>
          <ShipmentForm
            key={previous.data?.id ?? purchaseId ?? "new"}
            mode="create"
            defaults={defaults}
            submitting={create.isPending}
            error={create.error}
            submitLabel="Create shipment and start loading"
            onSubmit={(values) => create.mutateAsync(values).then(() => undefined, () => undefined)}
            onCancel={() => router.push("/buyer/shipments")}
          />
        </BuyerQueryState>
      </div>
    </RequireBuyerPermission>
  );
}

export default function NewShipmentPage() {
  return (
    <Suspense fallback={null}>
      <NewShipment />
    </Suspense>
  );
}
