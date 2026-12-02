"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, ClipboardCheck, FileText, Search, ShieldCheck } from "lucide-react";
import { SHORTFALL_REASONS, SHORTFALL_REASON_LABELS, SHORTFALL_STATUSES, SHORTFALL_STATUS_LABELS, type ShortfallDto, type ShortfallListDto } from "@tobacco/shared";
import { Badge, Button, Card, CardContent, DataTable, Input, StatCard, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState, BuyerSelect } from "@/components/buyer/buyer-resource";
import { ShortfallDrawer, shortfallTone } from "@/components/buyer/shortfalls/shortfall-drawer";
import { useBuyerQuery } from "@/lib/api";
import { LoadingTable, PageIntro } from "../../_components/buyer-data";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "—");

/**
 * Missing Bales: every bale that was bought but is not where the paperwork says. A supervisor investigates where it went and why,
 * resolves it as found or lost, and a second person approves; only then does it stop blocking the shipment and the purchase.
 * `?purchase=` lists one purchase's missing bales (the reconciliation screen links here).
 */
function MissingBales() {
  const params = useSearchParams();
  const purchaseId = params.get("purchase") ?? undefined;
  const [status, setStatus] = useState(params.get("status") ?? "");
  const [reason, setReason] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const query = useBuyerQuery<ShortfallListDto>(
    "/buyer/shortfalls",
    { status: status || undefined, reason: reason || undefined, purchaseId, search: search || undefined },
    { key: ["buyer/shortfalls", "list", status, reason, purchaseId, search] },
  );
  const summary = query.data?.summary;
  const n = (v: number | undefined) => (v === undefined ? "—" : v.toLocaleString());

  const columns: ColumnDef<ShortfallDto, unknown>[] = [
    {
      id: "bale",
      header: "Bale",
      accessorFn: (r) => r.bale.barcode,
      cell: ({ row }) => (
        <div>
          <p className="font-mono text-sm font-medium">{row.original.bale.barcode}</p>
          <p className="text-xs text-muted-foreground">{row.original.bale.buyerGrade ?? "—"} · {row.original.bale.massKg} kg</p>
        </div>
      ),
    },
    {
      id: "purchase",
      header: "Purchase",
      accessorFn: (r) => r.purchase.reference,
      cell: ({ row }) => (
        <div>
          <p>{row.original.purchase.reference}</p>
          <p className="text-xs text-muted-foreground">{row.original.shipment ? row.original.shipment.reference : "Never dispatched"}</p>
        </div>
      ),
    },
    { accessorKey: "reason", header: "Reason", cell: ({ row }) => <Badge tone="outline">{SHORTFALL_REASON_LABELS[row.original.reason]}</Badge> },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          <Badge tone={shortfallTone(row.original.status)} dot>{SHORTFALL_STATUS_LABELS[row.original.status]}</Badge>
          {row.original.outcome ? <Badge tone={row.original.outcome === "LOST" ? "danger" : "success"}>{row.original.outcome === "LOST" ? "Lost" : "Found"}</Badge> : null}
        </div>
      ),
    },
    {
      accessorKey: "raisedAt",
      header: "Reported",
      cell: ({ row }) => (
        <div>
          <p>{day(row.original.raisedAt)}</p>
          <p className="text-xs text-muted-foreground">{row.original.raisedByName ?? "—"}</p>
        </div>
      ),
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => (
        <Button size="sm" variant="secondary" onClick={(e) => { e.stopPropagation(); setSelectedId(row.original.id); }} data-testid={`open-shortfall-${row.original.bale.barcode}`}>
          Open
        </Button>
      ),
    },
  ];

  return (
    <RequireBuyerPermission permission="buyer.receiving.view">
      <PageIntro
        title="Missing Bales"
        description="Bales that were bought but cannot be found where they should be. A supervisor investigates where each went and why, and a second sign-off approves it."
        actions={<Button asChild variant="secondary"><Link href="/buyer/reports/receiving?report=missing-bales"><FileText /> Missing bales report</Link></Button>}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="shortfall-summary">
        <StatCard icon={AlertTriangle} tone={summary && summary.OPEN > 0 ? "danger" : "neutral"} label="Reported" value={n(summary?.OPEN)} hint="Nobody has looked yet" data-testid="kpi-open" />
        <StatCard icon={Search} tone="warning" label="Investigating" value={n(summary?.INVESTIGATING)} data-testid="kpi-investigating" />
        <StatCard icon={ClipboardCheck} tone="primary" label="Awaiting approval" value={n(summary?.RESOLVED)} hint="Resolved, needs a second sign-off" data-testid="kpi-resolved" />
        <StatCard icon={ShieldCheck} tone="success" label="Approved" value={n(summary?.APPROVED)} data-testid="kpi-approved" />
      </div>

      <Card className="mb-4">
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-2 lg:grid-cols-4">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search barcode, grower, lot or purchase" aria-label="Search missing bales" className="lg:col-span-2" />
          <BuyerSelect label="Status" value={status} onValueChange={setStatus} placeholder="All statuses" options={SHORTFALL_STATUSES.map((s) => ({ value: s, label: SHORTFALL_STATUS_LABELS[s] }))} />
          <BuyerSelect label="Reason" value={reason} onValueChange={setReason} placeholder="All reasons" options={SHORTFALL_REASONS.map((r) => ({ value: r, label: SHORTFALL_REASON_LABELS[r] }))} />
        </CardContent>
        {(status || reason || search) && (
          <CardContent className="pb-4 pt-0">
            <Button size="sm" variant="secondary" onClick={() => { setStatus(""); setReason(""); setSearch(""); }}>Clear filters</Button>
          </CardContent>
        )}
      </Card>

      <BuyerQueryState loading={query.isLoading} error={query.error} retry={() => void query.refetch()}>
        <DataTable
          columns={columns}
          data={query.data?.items ?? []}
          searchPlaceholder="Search the list"
          emptyIcon={CheckCircle2}
          emptyTitle="No missing bales"
          emptyDescription={status || reason || search ? "Try changing the filters." : "Nothing has been reported missing. Missing bales are reported from the reconciliation screen."}
          getRowId={(row) => row.id}
          onRowClick={(row) => setSelectedId(row.id)}
          aria-label="Missing bales"
          hidePagerWhenSinglePage
        />
      </BuyerQueryState>

      <ShortfallDrawer shortfallId={selectedId} onClose={() => setSelectedId(null)} />
    </RequireBuyerPermission>
  );
}

export default function MissingBalesPage() {
  return (
    <Suspense fallback={<LoadingTable />}>
      <MissingBales />
    </Suspense>
  );
}
