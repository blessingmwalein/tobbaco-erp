"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, Truck } from "lucide-react";
import { Badge, Button, Card, CardContent, DataTable, Input, type ColumnDef, DateRangePicker } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState, BuyerSelect } from "@/components/buyer/buyer-resource";
import { useBuyerCan, useBuyerQuery } from "@/lib/api";
import { ShipmentDetailDrawer, shipmentStatusLabel as statusLabel, shipmentStatusTone as statusTone } from "@/components/buyer/shipments/shipment-drawer";
import { PageIntro } from "../_components/buyer-data";

// ── Types ──────────────────────────────────────────────────────────────────────

type Shipment = {
  id: string;
  reference: string;
  status: string;
  dispatchDate: string;
  dispatchLocation?: string | null;
  expectedBales: number;
  expectedMassKg: string;
  truckRegistration?: string | null;
  trailerRegistration?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  transporter?: string | null;
  notes?: string | null;
  arrivedAt?: string | null;
  arrivalNotes?: string | null;
  actualTruckRegistration?: string | null;
  purchase: { id: string; reference: string; totalBales: number; totalMassKg: string; receivingStatus: string };
  destinationWarehouse?: { id: string; code: string; name: string } | null;
  _count: { bales: number; sessions: number };
};

type Warehouse = { id: string; code: string; name: string; kind: string; active: boolean };
// ── Status config ──────────────────────────────────────────────────────────────

const STATUS_OPTIONS = [
  { value: "DRAFT",                   label: "Loading" },
  { value: "IN_TRANSIT",               label: "In transit" },
  { value: "ARRIVED",                  label: "Arrived" },
  { value: "RECEIVING",                label: "Receiving" },
  { value: "RECONCILIATION_REQUIRED",  label: "Reconciliation required" },
  { value: "CONFIRMED",                label: "Confirmed" },
  { value: "ALLOCATED",                label: "Allocated" },
  { value: "CANCELLED",                label: "Cancelled" },
];

// ── Page ───────────────────────────────────────────────────────────────────────

/** Dashboard tiles deep-link here with ?status=… — read from the router, which already has the new URL during the first render. */
function ShipmentsView() {
  const initialStatus = useSearchParams().get("status") ?? "";
  const router = useRouter();
  const can = useBuyerCan();
  // Filters
  const [search, setSearch]     = useState("");
  const [status, setStatus]     = useState(initialStatus);
  const [from, setFrom]         = useState("");
  const [to, setTo]             = useState("");
  const [warehouse, setWarehouse] = useState("");

  // Detail drawer
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Data
  const shipmentsQuery = useBuyerQuery<Shipment[]>(
    "/buyer/shipments",
    {
      search: search || undefined,
      status: status || undefined,
    },
    { key: ["buyer/shipments", search, status, from, to, warehouse] },
  );

  const warehousesQuery = useBuyerQuery<Warehouse[]>("/warehouses", undefined, { key: ["buyer/shipment-warehouses"] });

  // ── Client-side date filter (API doesn't support date params yet) ────────────
  const allShipments = shipmentsQuery.data ?? [];
  const filtered = allShipments.filter((s) => {
    const date = s.dispatchDate.slice(0, 10);
    if (from && date < from) return false;
    if (to   && date > to)   return false;
    if (warehouse && s.destinationWarehouse?.id !== warehouse) return false;
    return true;
  });

  // ── Table columns ────────────────────────────────────────────────────────────

  const columns: ColumnDef<Shipment, unknown>[] = [
    {
      accessorKey: "reference",
      header: "Reference",
      cell: ({ row }) => (
        <div>
          <Link href={`/buyer/shipments/${row.original.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary hover:underline">{row.original.reference}</Link>
          <p className="text-xs text-muted-foreground">{new Date(row.original.dispatchDate).toLocaleDateString()}</p>
        </div>
      ),
    },
    {
      id: "purchase",
      header: "Purchase",
      cell: ({ row }) => row.original.purchase.reference,
    },
    {
      accessorKey: "truckRegistration",
      header: "Truck / driver",
      cell: ({ row }) => (
        <div>
          <p>{row.original.truckRegistration ?? "—"}</p>
          <p className="text-xs text-muted-foreground">{row.original.driverName ?? "—"}</p>
        </div>
      ),
    },
    {
      id: "warehouse",
      header: "Warehouse",
      cell: ({ row }) => row.original.destinationWarehouse?.name ?? "—",
    },
    {
      accessorKey: "expectedBales",
      header: "Bales",
      cell: ({ row }) => (
        <div>
          <p>{row.original.expectedBales}</p>
          <p className="text-xs text-muted-foreground">{row.original.expectedMassKg} kg</p>
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <Badge tone={statusTone(row.original.status)}>
          {statusLabel(row.original.status)}
        </Badge>
      ),
    },
  ];

  // ── Render ───────────────────────────────────────────────────────────────────

  const activeWarehouses = (warehousesQuery.data ?? []).filter((w) => w.active && w.kind === "STANDARD");

  return (
    <RequireBuyerPermission permission="buyer.receiving.view">
      <PageIntro
        title="Dispatch To Warehouse"
        description="Create a shipment, scan the bales onto the truck and send it. Track every shipment through to warehouse receipt."
        actions={
          can("buyer.shipments.manage") ? (
            <Button onClick={() => router.push("/buyer/shipments/new")}>
              <Plus /> New shipment
            </Button>
          ) : undefined
        }
      />

      {/* ── Filter bar ──────────────────────────────────────────────────────── */}
      <Card className="mb-4">
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-2 lg:grid-cols-6">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search reference, truck, driver"
            aria-label="Search shipments"
            className="lg:col-span-2"
          />
          <BuyerSelect
            label="Status"
            value={status}
            onValueChange={setStatus}
            placeholder="All statuses"
            options={STATUS_OPTIONS}
          />
          <BuyerSelect
            label="Warehouse"
            value={warehouse}
            onValueChange={setWarehouse}
            placeholder="All warehouses"
            options={activeWarehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))}
          />
          <DateRangePicker aria-label="Dispatch dates" placeholder="Any dispatch date" value={{ from: from || undefined, to: to || undefined }} onChange={(range) => { setFrom(range.from ?? ""); setTo(range.to ?? ""); }} />
        </CardContent>
        {(search || status || warehouse || from || to) && (
          <CardContent className="pb-4 pt-0">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => { setSearch(""); setStatus(""); setWarehouse(""); setFrom(""); setTo(""); }}
            >
              Clear filters
            </Button>
          </CardContent>
        )}
      </Card>

      {/* ── Table ───────────────────────────────────────────────────────────── */}
      <BuyerQueryState
        loading={shipmentsQuery.isLoading}
        error={shipmentsQuery.error}
        retry={() => void shipmentsQuery.refetch()}
      >
        <DataTable
          columns={columns}
          data={filtered}
          searchPlaceholder="Search loaded shipments"
          emptyIcon={Truck}
          emptyTitle="No shipments"
          emptyDescription={search || status || warehouse || from || to ? "Try changing the filters." : "Create a shipment to get started."}
          getRowId={(row) => row.id}
          onRowClick={(row) => (row.status === "DRAFT" ? router.push(`/buyer/shipments/${row.id}`) : setSelectedId(row.id))}
          rowClassName={(row) => (row.id === selectedId ? "bg-surface-secondary" : undefined)}
          aria-label="Shipments"
          hidePagerWhenSinglePage
        />
      </BuyerQueryState>

      <ShipmentDetailDrawer shipmentId={selectedId} onClose={() => setSelectedId(null)} onChanged={() => void shipmentsQuery.refetch()} />
    </RequireBuyerPermission>
  );
}

export default function ShipmentsPage() {
  return (
    <Suspense fallback={null}>
      <ShipmentsView />
    </Suspense>
  );
}
