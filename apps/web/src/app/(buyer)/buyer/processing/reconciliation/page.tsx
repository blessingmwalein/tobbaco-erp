"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Scale } from "lucide-react";
import type { ProcessingReconciliationDto } from "@tobacco/shared";
import { Badge, DataTable, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { pct } from "@/components/buyer/cartons/receipt-status";
import { useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/** Where a dispatch stands once cartons start to come back: still waiting, partly back, or closed as fully processed. */
function standing(r: ProcessingReconciliationDto): { label: string; tone: "success" | "warning" | "neutral" } {
  if (r.closedAt || r.dispatch.status === "CLOSED") return { label: "Closed", tone: "success" };
  if (r.cartons === 0) return { label: "Waiting for cartons", tone: "neutral" };
  return { label: r.unstoredCartons > 0 ? "Storing cartons" : "Partly back", tone: "warning" };
}

/** Processing Reconciliation: for each dispatch to a factory, the mass sent against the mass that came back in cartons, and the loss. */
export default function ProcessingReconciliationPage() {
  const router = useRouter();
  const q = useBuyerQuery<{ items: ProcessingReconciliationDto[]; total: number }>("/buyer/processing/reconciliation", { page: 1, pageSize: 100 }, { key: ["buyer/processing-reconciliation", "list"] });
  const columns: ColumnDef<ProcessingReconciliationDto, unknown>[] = [
    { id: "dispatch", header: "Dispatch", accessorFn: (r) => r.dispatch.reference, cell: ({ row }) => <div><Link href={`/buyer/processing/dispatches/${row.original.dispatch.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary hover:underline">{row.original.dispatch.reference}</Link><p className="text-xs text-muted-foreground">{new Date(row.original.dispatch.date).toLocaleDateString()}</p></div> },
    { id: "factory", header: "Factory", accessorFn: (r) => r.processingCompany.name, cell: ({ row }) => <div><p>{row.original.processingCompany.name}</p>{row.original.blendReference ? <p className="text-xs text-muted-foreground">Blend {row.original.blendReference}</p> : null}</div> },
    { id: "sent", header: "Sent", accessorFn: (r) => Number(r.sentKg), cell: ({ row }) => <div><p>{row.original.sentKg} kg</p><p className="text-xs text-muted-foreground">{row.original.sentBales} bales</p></div> },
    { id: "back", header: "Back in cartons", accessorFn: (r) => Number(r.returnedKg), cell: ({ row }) => <div><p>{row.original.returnedKg} kg</p><p className="text-xs text-muted-foreground">{row.original.cartons} cartons{row.original.unstoredCartons ? ` · ${row.original.unstoredCartons} not on a deck` : ""}</p></div> },
    { id: "loss", header: "Loss", accessorFn: (r) => Number(r.lossKg), cell: ({ row }) => <div><p>{row.original.lossKg} kg</p><p className="text-xs text-muted-foreground">{pct(row.original.lossPct)}</p></div> },
    { id: "yield", header: "Yield", accessorFn: (r) => Number(r.yieldPct ?? 0), cell: ({ row }) => pct(row.original.yieldPct) },
    { id: "status", header: "Status", accessorFn: (r) => standing(r).label, cell: ({ row }) => { const s = standing(row.original); return <Badge tone={s.tone} dot data-testid="reconciliation-status">{s.label}</Badge>; } },
  ];
  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <PageIntro title="Processing Reconciliation" description="What was sent to each factory against what came back in cartons, with the loss. Open a dispatch to receive processed tobacco or to close it as fully processed." />
      <BuyerQueryState loading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        <DataTable columns={columns} data={q.data?.items ?? []} searchPlaceholder="Search dispatches" emptyIcon={Scale} emptyTitle="Nothing to reconcile yet" emptyDescription="Dispatches to a factory show here, with the processed tobacco that came back against each." getRowId={(r) => r.dispatch.id} onRowClick={(r) => router.push(`/buyer/processing/dispatches/${r.dispatch.id}`)} aria-label="Processing reconciliation" hidePagerWhenSinglePage />
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
