"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { PackageOpen, Plus } from "lucide-react";
import type { ReceiptListItemDto } from "@tobacco/shared";
import { Button, DataTable, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { ReceiptStatusBadge, ReceiveRoleNote } from "@/components/buyer/cartons/receipt-status";
import { useBuyerCan, useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/** Processed Tobacco Received: each time the factory returned cartons against a dispatch. Open one to print the labels and scan the cartons onto decks. */
export default function ReceiptsPage() {
  const router = useRouter();
  const canReceive = useBuyerCan()("buyer.returns.receive");
  const q = useBuyerQuery<{ items: ReceiptListItemDto[]; total: number }>("/buyer/processing/receipts", { page: 1, pageSize: 100 }, { key: ["buyer/receipts", "list"] });
  const columns: ColumnDef<ReceiptListItemDto, unknown>[] = [
    { accessorKey: "reference", header: "Receipt", cell: ({ row }) => <Link href={`/buyer/processing/receipts/${row.original.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-primary hover:underline">{row.original.reference}</Link> },
    { id: "dispatch", header: "Dispatch", accessorFn: (r) => r.dispatch.reference, cell: ({ row }) => <div><p>{row.original.dispatch.reference}</p><p className="text-xs text-muted-foreground">{row.original.processingCompany.name}</p></div> },
    { id: "cartons", header: "Cartons", accessorFn: (r) => r.cartons, cell: ({ row }) => `${row.original.stored} of ${row.original.cartons} on decks` },
    { accessorKey: "massKg", header: "Mass (kg)" },
    { id: "started", header: "Received", accessorFn: (r) => r.startedAt, cell: ({ row }) => <div><p>{new Date(row.original.startedAt).toLocaleDateString()}</p><p className="text-xs text-muted-foreground">{row.original.startedByName ?? "—"}</p></div> },
    { accessorKey: "status", header: "Status", cell: ({ row }) => <ReceiptStatusBadge status={row.original.status} /> },
  ];
  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <PageIntro title="Processed Tobacco Received" description="Processed tobacco coming back from the factory in cartons. Each carton gets its own barcode label and is scanned onto a deck in the processed warehouse." actions={canReceive ? <Button onClick={() => router.push("/buyer/processing/receipts/new")} data-testid="new-receipt"><Plus /> Receive processed tobacco</Button> : undefined} />
      {!canReceive ? <div className="mb-4"><ReceiveRoleNote /></div> : null}
      <BuyerQueryState loading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        <DataTable columns={columns} data={q.data?.items ?? []} searchPlaceholder="Search receipts" emptyIcon={PackageOpen} emptyTitle="Nothing received yet" emptyDescription="When the factory returns processed tobacco, record it here." getRowId={(r) => r.id} onRowClick={(r) => router.push(`/buyer/processing/receipts/${r.id}`)} aria-label="Receipts" hidePagerWhenSinglePage />
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
