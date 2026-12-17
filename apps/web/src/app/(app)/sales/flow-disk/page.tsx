"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { FileDown, Disc3 } from "lucide-react";
import { Badge, Button, Callout, Card, CardContent, CardDescription, CardHeader, CardTitle, DataTable, DateInput, Field, NativeSelect, PageHeader, UnverifiedBadge, toast, type ColumnDef } from "@tobacco/ui";
import { formatDateTime, formatInt, formatKg, formatUsd } from "@tobacco/shared";
import type { FlowDiskBuyerRow, FlowDiskQuery } from "@tobacco/validation";
import { RequirePermission } from "@/components/page-guard";
import { flowDiskOnApi, useFlowDiskList, useGenerateFlowDisk } from "@/erp/hooks/flow-disk";
import { downloadTextFile } from "@/lib/csv";
import { PermissionButton } from "@/lib/permissions";
import { useDb } from "@/mock/hooks";

export default function FlowDiskPage() {
  return (
    <RequirePermission permission="sales.flow-disk">
      <Inner />
    </RequirePermission>
  );
}

const schema = z.object({
  saleDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Sale date is required"),
  sellingPointId: z.string().min(1, "Selling point is required"),
});
type Values = z.infer<typeof schema>;

/** What stops a buyer's file, in the order the clerk can fix it: balance the sales, then the capture; or there is nothing to send. */
function readiness(r: FlowDiskBuyerRow): { ready: boolean; tone: "success" | "warning" | "danger" | "neutral"; label: string; hint?: string } {
  if (r.unbalancedSaleRefs.length > 0) return { ready: false, tone: "warning", label: "Sales not balanced", hint: `Salesmaster ${r.unbalancedSaleRefs.join(", ")}` };
  if (r.incomplete > 0) return { ready: false, tone: "danger", label: "Capture incomplete", hint: `${r.incomplete} bale${r.incomplete === 1 ? "" : "s"} without price, grade or ticket` };
  if (r.bales === 0) return { ready: false, tone: "neutral", label: "Nothing to send", hint: r.rejected > 0 ? `${r.rejected} rejected-code bale${r.rejected === 1 ? "" : "s"} left out` : undefined };
  return { ready: true, tone: "success", label: "Ready", hint: r.rejected > 0 ? `${r.rejected} rejected-code bale${r.rejected === 1 ? "" : "s"} left out` : undefined };
}

function Inner() {
  const today = useDb((db) => db.settings.demoToday);
  const sellingPoints = useDb((db) => db.sellingPoints);
  const [applied, setApplied] = useState<FlowDiskQuery | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { saleDate: today, sellingPointId: sellingPoints[0]?.id ?? "EL" } });
  const { errors } = form.formState;
  const list = useFlowDiskList(applied);
  const generate = useGenerateFlowDisk({ success: (f) => `${f.filename} generated — ${f.baleCount} bales` });

  async function download(row: FlowDiskBuyerRow) {
    if (!applied) return;
    setBusy(row.buyerCode);
    const res = await generate.run({ ...applied, buyerCode: row.buyerCode });
    if (res.ok) downloadTextFile(res.data.filename, res.data.content);
    setBusy(null);
  }

  async function downloadAll(rows: FlowDiskBuyerRow[]) {
    if (!applied) return;
    let made = 0;
    for (const row of rows.filter((r) => readiness(r).ready)) {
      setBusy(row.buyerCode);
      const res = await generate.run({ ...applied, buyerCode: row.buyerCode });
      if (!res.ok) break;
      downloadTextFile(res.data.filename, res.data.content);
      made += 1;
    }
    setBusy(null);
    if (made > 0) toast.success(`${made} Flow Disk file${made === 1 ? "" : "s"} generated`);
  }

  const columns: ColumnDef<FlowDiskBuyerRow, unknown>[] = [
    { id: "buyer", header: "Buyer", accessorFn: (r) => `${r.buyerCode} ${r.buyerName}`, cell: ({ row }) => (<div><span className="font-mono text-[13px] font-medium">{row.original.buyerCode}</span> <span className="text-muted-foreground">{row.original.buyerName}</span></div>) },
    { id: "bales", header: "Bales", accessorFn: (r) => r.bales, cell: ({ row }) => <span className="tabular">{formatInt(row.original.bales)}</span> },
    { id: "mass", header: "Mass (kg)", accessorFn: (r) => Number(r.massKg), cell: ({ row }) => <span className="tabular">{formatKg(Number(row.original.massKg))}</span> },
    { id: "value", header: "Value (USD)", accessorFn: (r) => Number(r.usdValue), cell: ({ row }) => <span className="tabular">{formatUsd(Math.round(Number(row.original.usdValue) * 100))}</span> },
    {
      id: "status",
      header: "Status",
      accessorFn: (r) => readiness(r).label,
      cell: ({ row }) => {
        const s = readiness(row.original);
        return (
          <div className="flex flex-col items-start gap-0.5">
            <Badge tone={s.tone} dot>{s.label}</Badge>
            {s.hint ? <span className="text-xs text-muted-foreground">{s.hint}</span> : null}
          </div>
        );
      },
    },
    { id: "last", header: "Last generated", accessorFn: (r) => r.lastGeneratedAt ?? "", cell: ({ row }) => <span className="tabular text-muted-foreground">{row.original.lastGeneratedAt ? formatDateTime(row.original.lastGeneratedAt) : "—"}</span> },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => (
        <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
          <PermissionButton permission="sales.flow-disk" size="sm" variant="secondary" disabled={!readiness(row.original).ready || busy !== null} loading={busy === row.original.buyerCode} onClick={() => void download(row.original)} aria-label={`Download Flow Disk for ${row.original.buyerCode}`} data-testid={`flow-disk-${row.original.buyerCode}`}>
            <FileDown /> {row.original.lastGeneratedAt ? "Download again" : "Generate & download"}
          </PermissionButton>
        </div>
      ),
    },
  ];

  const rows = list.data?.buyers ?? [];
  const readyRows = rows.filter((r) => readiness(r).ready);

  return (
    <>
      <PageHeader
        title="Flow Disk"
        description="After the sale, build the file each buyer imports into the Buyer Portal: every bale they bought that day, with grade, mass, price, value and ticket barcode."
        badges={<UnverifiedBadge uq="UQ-52" />}
        actions={
          readyRows.length > 1 ? (
            <Button onClick={() => void downloadAll(rows)} disabled={busy !== null} data-testid="flow-disk-all">
              <FileDown /> Generate all ready ({readyRows.length})
            </Button>
          ) : null
        }
      />
      <div className="flex flex-col gap-4">
        {!flowDiskOnApi() ? (
          <Callout tone="warning" title="Needs the live sale-day data">
            The Flow Disk is built from the real sales held on the server, so it is available once the floor module runs on the API (NEXT_PUBLIC_ERP_API_MODULES includes floor).
          </Callout>
        ) : null}
        <Callout tone="info" title="What is in the file (unverified, UQ-52)">
          One row per bale of a Balanced or Processed sale; bales with a rejected sale code are left out; the buyer's invoice lines (charges, grade summary, payable totals) are not part of the file yet.
          A buyer with a sale still in Draft is held back so the file is never handed over incomplete. Every file generated is recorded in the audit log with its checksum.
        </Callout>
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Choose the sale</CardTitle>
              <CardDescription>The sale date and selling point whose buyers you are preparing files for.</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <form noValidate className="grid gap-4 sm:grid-cols-3 sm:items-end" onSubmit={form.handleSubmit((v) => setApplied({ saleDate: v.saleDate, sellingPointId: v.sellingPointId }))}>
              <Field label="Sale Date" htmlFor="fd-date" required error={errors.saleDate?.message}>
                <DateInput id="fd-date" aria-invalid={!!errors.saleDate} {...form.register("saleDate")} />
              </Field>
              <Field label="Selling Point" htmlFor="fd-sp" required error={errors.sellingPointId?.message}>
                <NativeSelect id="fd-sp" {...form.register("sellingPointId")}>
                  {sellingPoints.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </NativeSelect>
              </Field>
              <PermissionButton permission="sales.flow-disk" type="submit" disabled={!flowDiskOnApi()} data-testid="flow-disk-show">
                Show buyers
              </PermissionButton>
            </form>
          </CardContent>
        </Card>
        {applied ? (
          <DataTable
            data-testid="flow-disk-table"
            aria-label="Flow Disk files by buyer"
            columns={columns}
            data={rows}
            loading={list.isLoading}
            searchPlaceholder="Search buyer…"
            emptyIcon={Disc3}
            emptyTitle="No buyer bought tobacco on this sale"
            emptyDescription="Check the sale date and selling point. Bales appear here once a buyer has been captured against them."
            hidePagerWhenSinglePage
          />
        ) : null}
      </div>
    </>
  );
}
