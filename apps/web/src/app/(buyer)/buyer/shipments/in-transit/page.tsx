"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, Eye, FileText, Package, Route, Truck } from "lucide-react";
import type { ShipmentInTransitDto, ShipmentsInTransitDto } from "@tobacco/shared";
import { Badge, Button, DataTable, StatCard, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { ShipmentDetailDrawer } from "@/components/buyer/shipments/shipment-drawer";
import { useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

const int = (n: number) => n.toLocaleString();
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "—");

/**
 * In Transit: every truck that has left and not yet arrived, longest on the road first, with the trucks that are late called out.
 * "View more info" opens the full shipment (truck, driver, timeline, bales); Mark as arrived is there too.
 */
export default function InTransitPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const query = useBuyerQuery<ShipmentsInTransitDto>("/buyer/shipments/in-transit", undefined, { key: ["buyer/shipments", "in-transit"] });
  const summary = query.data?.summary;

  const columns: ColumnDef<ShipmentInTransitDto, unknown>[] = [
    {
      accessorKey: "reference",
      header: "Shipment",
      cell: ({ row }) => (
        <div>
          <p className="font-medium">{row.original.reference}</p>
          <p className="text-xs text-muted-foreground">{row.original.purchase.reference}</p>
        </div>
      ),
    },
    {
      id: "truck",
      header: "Truck / driver",
      accessorFn: (r) => `${r.truckRegistration} ${r.driverName}`,
      cell: ({ row }) => (
        <div>
          <p>{row.original.truckRegistration}</p>
          <p className="text-xs text-muted-foreground">{row.original.driverName}{row.original.driverPhone ? ` · ${row.original.driverPhone}` : ""}</p>
        </div>
      ),
    },
    {
      id: "to",
      header: "Going to",
      accessorFn: (r) => r.destinationWarehouse.name,
      cell: ({ row }) => (
        <div>
          <p>{row.original.destinationWarehouse.name}</p>
          <p className="text-xs text-muted-foreground">{row.original.transporter ?? "—"}</p>
        </div>
      ),
    },
    {
      accessorKey: "bales",
      header: "Load",
      cell: ({ row }) => (
        <div>
          <p>{int(row.original.bales)} bales</p>
          <p className="text-xs text-muted-foreground">{row.original.massKg} kg</p>
        </div>
      ),
    },
    {
      accessorKey: "daysOnTheRoad",
      header: "On the road",
      cell: ({ row }) => (
        <div>
          <p>{row.original.daysOnTheRoad === 0 ? "Left today" : `${row.original.daysOnTheRoad} day${row.original.daysOnTheRoad === 1 ? "" : "s"}`}</p>
          <p className="text-xs text-muted-foreground">Left {day(row.original.dispatchedAt)}</p>
        </div>
      ),
    },
    {
      accessorKey: "expectedArrivalAt",
      header: "Expected",
      cell: ({ row }) => (
        <div>
          <p>{day(row.original.expectedArrivalAt)}</p>
          {row.original.overdue ? <Badge tone="danger" dot>Overdue</Badge> : row.original.expectedArrivalAt ? <Badge tone="neutral">On schedule</Badge> : <span className="text-xs text-muted-foreground">No day given</span>}
        </div>
      ),
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => (
        <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); setSelectedId(row.original.id); }} data-testid={`view-more-${row.original.reference}`}>
          <Eye /> View more info
        </Button>
      ),
    },
  ];

  return (
    <RequireBuyerPermission permission="buyer.receiving.view">
      <PageIntro
        title="In Transit"
        description="Trucks that have left and not yet arrived at the warehouse. Open one to see the truck, the driver and every bale on board."
        actions={<Button asChild variant="secondary"><Link href="/buyer/reports/receiving?report=dispatched-shipments&status=IN_TRANSIT"><FileText /> Dispatched report</Link></Button>}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="in-transit-summary">
        <StatCard icon={Truck} tone="primary" label="Trucks on the road" value={summary ? int(summary.trucks) : "—"} data-testid="kpi-trucks" />
        <StatCard icon={Package} label="Bales on the road" value={summary ? int(summary.bales) : "—"} data-testid="kpi-bales" />
        <StatCard icon={Route} label="Tobacco on the road" value={summary ? `${summary.massKg} kg` : "—"} data-testid="kpi-mass" />
        <StatCard icon={AlertTriangle} tone={summary && summary.overdue > 0 ? "danger" : "success"} label="Overdue" value={summary ? int(summary.overdue) : "—"} hint="Past the expected arrival day" data-testid="kpi-overdue" />
      </div>

      <BuyerQueryState loading={query.isLoading} error={query.error} retry={() => void query.refetch()}>
        <DataTable
          columns={columns}
          data={query.data?.items ?? []}
          searchPlaceholder="Search truck, driver or shipment"
          emptyIcon={Truck}
          emptyTitle="Nothing on the road"
          emptyDescription="Shipments appear here once the dispatch clerk has dispatched the truck, and leave when it is marked as arrived."
          getRowId={(row) => row.id}
          onRowClick={(row) => setSelectedId(row.id)}
          aria-label="Shipments in transit"
          hidePagerWhenSinglePage
        />
      </BuyerQueryState>

      <ShipmentDetailDrawer shipmentId={selectedId} onClose={() => setSelectedId(null)} onChanged={() => void query.refetch()} />
    </RequireBuyerPermission>
  );
}
