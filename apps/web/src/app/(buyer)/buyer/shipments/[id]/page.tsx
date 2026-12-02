"use client";

import { useParams } from "next/navigation";
import type { ShipmentLoadingDto } from "@tobacco/shared";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { useBuyerQuery } from "@/lib/api";
import { LoadingWorkspace } from "./workspace";

export default function ShipmentWorkspacePage() {
  const { id } = useParams<{ id: string }>();
  const shipment = useBuyerQuery<ShipmentLoadingDto>(`/buyer/shipments/${id}/loading`, undefined, { key: ["buyer/shipments", id, "loading"] });
  return (
    <RequireBuyerPermission permission="buyer.receiving.view">
      <BuyerQueryState loading={shipment.isLoading} error={shipment.error} retry={() => void shipment.refetch()}>
        {shipment.data ? <LoadingWorkspace shipment={shipment.data} onChanged={() => void shipment.refetch()} /> : null}
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
