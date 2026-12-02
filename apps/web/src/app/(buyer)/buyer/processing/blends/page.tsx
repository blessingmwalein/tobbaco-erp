"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileText, Plus, Truck } from "lucide-react";
import { BLEND_STATUSES, BLEND_STATUS_LABELS, type BlendListItemDto } from "@tobacco/shared";
import { Button, Card, CardContent, DataTable, Input, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState, BuyerSelect } from "@/components/buyer/buyer-resource";
import { BlendStatusBadge } from "@/components/buyer/blends/blend-status";
import { useBuyerCan, useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/**
 * Dispatch to Factory: the blends being prepared, approved, picked and sent to the processing factory. A blend is a recipe by grade; a
 * supervisor approves it (which reserves the oldest bales), staff print the picking instructions and scan the bales to confirm collection,
 * and the blend is then dispatched.
 */
export default function BlendsPage() {
  const router = useRouter();
  const can = useBuyerCan();
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const query = useBuyerQuery<{ items: BlendListItemDto[]; total: number }>("/buyer/processing/blends", { page: 1, pageSize: 100, status: status || undefined, search: search || undefined }, { key: ["buyer/blends", "list", status, search] });

  const columns: ColumnDef<BlendListItemDto, unknown>[] = [
    {
      accessorKey: "reference",
      header: "Blend",
      cell: ({ row }) => (
        <div>
          <Link href={`/buyer/processing/blends/${row.original.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary hover:underline">{row.original.reference}</Link>
          <p className="text-xs text-muted-foreground">{row.original.name}</p>
        </div>
      ),
    },
    { id: "company", header: "Factory", accessorFn: (r) => r.processingCompany.name },
    { accessorKey: "totalBales", header: "Bales" },
    { accessorKey: "status", header: "Status", cell: ({ row }) => <BlendStatusBadge status={row.original.status} /> },
    { id: "created", header: "Prepared", accessorFn: (r) => r.createdAt, cell: ({ row }) => <div><p>{new Date(row.original.createdAt).toLocaleDateString()}</p><p className="text-xs text-muted-foreground">{row.original.createdByName ?? "—"}</p></div> },
  ];

  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <PageIntro
        title="Dispatch to Factory"
        description="Prepare a blend by grade, have a supervisor approve it, pick the reserved bales and send them to the processing factory."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="secondary"><Link href="/buyer/processing/dispatches"><FileText /> Dispatch history</Link></Button>
            {can("buyer.blend.manage") ? <Button onClick={() => router.push("/buyer/processing/blends/new")} data-testid="new-blend"><Plus /> New blend</Button> : null}
          </div>
        }
      />
      <Card className="mb-4">
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-3">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search blend or factory" aria-label="Search blends" className="sm:col-span-2" />
          <BuyerSelect label="Status" value={status} onValueChange={setStatus} placeholder="All statuses" options={BLEND_STATUSES.map((s) => ({ value: s, label: BLEND_STATUS_LABELS[s] }))} />
        </CardContent>
      </Card>
      <BuyerQueryState loading={query.isLoading} error={query.error} retry={() => void query.refetch()}>
        <DataTable
          columns={columns}
          data={query.data?.items ?? []}
          searchPlaceholder="Search the list"
          emptyIcon={Truck}
          emptyTitle="No blends yet"
          emptyDescription={can("buyer.blend.manage") ? "Start a blend to send bales to the factory." : "Blends appear here once the warehouse team prepares them."}
          getRowId={(r) => r.id}
          onRowClick={(r) => router.push(`/buyer/processing/blends/${r.id}`)}
          aria-label="Blends"
          hidePagerWhenSinglePage
        />
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
