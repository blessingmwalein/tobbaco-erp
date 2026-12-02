"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Truck } from "lucide-react";
import type { DispatchDto } from "@tobacco/shared";
import { Badge, Button, DataTable, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/** Dispatch history: everything sent to a processing factory, newest first. Open one for its bales and its dispatch note. */
export default function DispatchesPage() {
  const router = useRouter();
  const q = useBuyerQuery<{ items: DispatchDto[]; total: number }>("/buyer/processing/dispatches", { page: 1, pageSize: 100 }, { key: ["buyer/dispatches", "list"] });
  const columns: ColumnDef<DispatchDto, unknown>[] = [
    { accessorKey: "reference", header: "Reference", cell: ({ row }) => <Link href={`/buyer/processing/dispatches/${row.original.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary hover:underline">{row.original.reference}</Link> },
    { id: "company", header: "Factory", accessorFn: (r) => r.processingCompany.name },
    { id: "date", header: "Dispatched", accessorFn: (r) => r.dispatchDate, cell: ({ row }) => new Date(row.original.dispatchDate).toLocaleDateString() },
    { accessorKey: "reason", header: "Reason" },
    { accessorKey: "totalBales", header: "Bales" },
    { accessorKey: "totalMassKg", header: "Mass (kg)" },
    { id: "status", header: "Status", cell: ({ row }) => <Badge tone={row.original.status === "RETURNED" ? "success" : "neutral"}>{row.original.status.replaceAll("_", " ")}</Badge> },
  ];
  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <PageIntro title="Dispatch history" description="Everything sent to a processing factory. Open one for its bales and its dispatch note." actions={<Button asChild variant="secondary"><Link href="/buyer/processing/blends"><Truck /> Dispatch to Factory</Link></Button>} />
      <BuyerQueryState loading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        <DataTable columns={columns} data={q.data?.items ?? []} searchPlaceholder="Search dispatches" emptyIcon={Truck} emptyTitle="No dispatches yet" emptyDescription="Dispatches appear here once a blend is sent to the factory." getRowId={(r) => r.id} onRowClick={(r) => router.push(`/buyer/processing/dispatches/${r.id}`)} aria-label="Dispatches" hidePagerWhenSinglePage />
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
