"use client";

import { useState } from "react";
import Link from "next/link";
import { Boxes, Layers } from "lucide-react";
import type { CartonDto, CartonStockDto, DeckBoardDto } from "@tobacco/shared";
import { Badge, Callout, DataTable, EmptyState, StatCard, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState, BuyerSelect } from "@/components/buyer/buyer-resource";
import { DeckCard } from "@/components/buyer/decks/deck-card";
import { useBuyerCan, useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

type Warehouse = { id: string; code: string; name: string; kind: string; active: boolean };

const kg = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * Processed Warehouses: where processed tobacco, back from the factory in cartons, is kept. Pick a processed warehouse to see what is in
 * stock by grade, the decks the cartons are arranged on, and each carton with its barcode and place.
 */
export default function ProcessedWarehousesPage() {
  const can = useBuyerCan();
  const canSetUp = can("buyer.warehouse.manage");
  const warehouses = useBuyerQuery<Warehouse[]>("/warehouses", undefined, { key: ["buyer/processed-warehouses"] });
  const processed = (warehouses.data ?? []).filter((w) => w.active && w.kind === "PROCESSING");
  const [picked, setPicked] = useState("");
  const warehouseId = picked || processed[0]?.id || "";
  const enabled = Boolean(warehouseId);
  const stock = useBuyerQuery<CartonStockDto[]>("/buyer/processing/cartons/stock", { warehouseId }, { key: ["buyer/carton-stock", warehouseId], enabled });
  const board = useBuyerQuery<DeckBoardDto>(`/warehouses/${warehouseId}/decks`, undefined, { key: ["buyer/decks", warehouseId], enabled });
  const cartons = useBuyerQuery<{ items: CartonDto[]; total: number }>("/buyer/processing/cartons", { page: 1, pageSize: 100, warehouseId, status: "IN_STOCK" }, { key: ["buyer/cartons", warehouseId], enabled });

  const rows = stock.data ?? [];
  const totalCartons = rows.reduce((n, r) => n + r.cartons, 0);
  const totalKg = rows.reduce((n, r) => n + Number(r.massKg), 0);
  const decks = (board.data?.decks ?? []).filter((d) => d.active);
  const full = decks.filter((d) => d.full).length;

  const columns: ColumnDef<CartonDto, unknown>[] = [
    { accessorKey: "barcode", header: "Barcode", cell: ({ row }) => <span className="font-mono text-xs whitespace-pre">{row.original.barcode}</span> },
    { accessorKey: "grade", header: "Grade" },
    { accessorKey: "massKg", header: "Mass (kg)" },
    { id: "place", header: "Deck", accessorFn: (r) => `${r.bayCode ?? ""} ${r.deckCode ?? ""}`, cell: ({ row }) => (row.original.deckCode ? <div><p>{row.original.bayCode} · {row.original.deckCode}</p>{row.original.palletLabel ? <p className="text-xs text-muted-foreground">Pallet {row.original.palletLabel}</p> : null}</div> : "—") },
    { id: "receipt", header: "Receipt", accessorFn: (r) => r.receipt.reference, cell: ({ row }) => <Link href={`/buyer/processing/receipts/${row.original.receipt.id}`} className="text-primary hover:underline">{row.original.receipt.reference}</Link> },
    { id: "dispatch", header: "From dispatch", accessorFn: (r) => r.dispatch.reference },
    { accessorKey: "status", header: "Status", cell: () => <Badge tone="success" dot>In stock</Badge> },
  ];

  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <PageIntro title="Processed Warehouses" description="Where processed tobacco (returned from the factory in cartons) is stored: the stock by grade, the decks, and every carton with its barcode." />
      <div className="mb-4 max-w-sm">
        <BuyerSelect label="Processed warehouse" value={warehouseId} onValueChange={setPicked} placeholder="Choose the warehouse" options={processed.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
      </div>
      <BuyerQueryState loading={warehouses.isLoading || (enabled && (stock.isLoading || board.isLoading))} error={warehouses.error ?? stock.error ?? board.error} retry={() => { void warehouses.refetch(); void stock.refetch(); void board.refetch(); }}>
        {!enabled ? (
          <EmptyState icon={Boxes} title="No processed warehouse yet" description={canSetUp ? "Add a warehouse of the processed kind, with its bays and decks, under Decks & Pallets. Cartons are stored there." : "A warehouse manager has to add a processed warehouse, with its bays and decks."} action={canSetUp ? <Link href="/buyer/warehouses/decks" className="text-sm font-medium text-primary hover:underline">Open Decks & Pallets</Link> : undefined} />
        ) : (
          <div className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="processed-summary">
              <StatCard icon={Boxes} tone="primary" label="Cartons in stock" value={totalCartons.toLocaleString()} data-testid="kpi-cartons" />
              <StatCard label="Processed tobacco" value={`${kg(totalKg)} kg`} data-testid="kpi-carton-kg" />
              <StatCard icon={Layers} label="Decks" value={decks.length.toLocaleString()} data-testid="kpi-carton-decks" />
              <StatCard tone={full ? "warning" : "success"} label="Full decks" value={full.toLocaleString()} />
            </div>

            <section aria-label="Stock by grade">
              <h2 className="mb-2 text-sm font-semibold">Stock by processed grade</h2>
              {rows.length ? (
                <Table aria-label="Stock by grade">
                  <TableHeader><TableRow><TableHead>Grade</TableHead><TableHead className="text-right">Cartons</TableHead><TableHead className="text-right">Mass (kg)</TableHead></TableRow></TableHeader>
                  <TableBody>{rows.map((r) => <TableRow key={r.grade}><TableCell className="font-medium">{r.grade}</TableCell><TableCell className="text-right">{r.cartons.toLocaleString()}</TableCell><TableCell className="text-right">{r.massKg}</TableCell></TableRow>)}</TableBody>
                </Table>
              ) : <p className="text-sm text-muted-foreground">No cartons are in stock in this warehouse yet.</p>}
            </section>

            <section aria-label="Decks">
              <h2 className="mb-2 text-sm font-semibold">Decks</h2>
              {board.data && board.data.bays.length ? (
                <div className="space-y-5">
                  {board.data.bays.map((bay) => {
                    const here = board.data!.decks.filter((d) => d.bayId === bay.id);
                    return (
                      <div key={bay.id}>
                        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bay {bay.code}{bay.name ? ` · ${bay.name}` : ""}</h3>
                        {here.length ? <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{here.map((d) => <div key={d.id} className={d.active ? undefined : "opacity-50"}><DeckCard deck={d} /></div>)}</div> : <p className="text-sm text-muted-foreground">No decks in this bay yet.</p>}
                      </div>
                    );
                  })}
                </div>
              ) : <Callout tone="info" title="No bays or decks yet">{canSetUp ? "Set them up under Decks & Pallets, then cartons can be arranged here." : "A warehouse manager has to set up the bays and decks."}</Callout>}
            </section>

            <section aria-label="Cartons in stock">
              <h2 className="mb-2 text-sm font-semibold">Cartons in stock</h2>
              <DataTable columns={columns} data={cartons.data?.items ?? []} searchPlaceholder="Search by barcode, grade or receipt" emptyTitle="No cartons in stock" emptyDescription="Cartons appear here once they are scanned onto a deck." getRowId={(r) => r.id} aria-label="Cartons in stock" hidePagerWhenSinglePage />
            </section>
          </div>
        )}
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
