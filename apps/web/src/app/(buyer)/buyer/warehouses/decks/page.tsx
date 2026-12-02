"use client";

import { useState } from "react";
import { Layers, Plus } from "lucide-react";
import type { DeckBoardDto, DeckDto } from "@tobacco/shared";
import { Button, Callout, EmptyState, StatCard } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState, BuyerSelect } from "@/components/buyer/buyer-resource";
import { DeckCard } from "@/components/buyer/decks/deck-card";
import { BayDialog, DeckDialog, WarehouseDialog } from "@/components/buyer/decks/deck-dialogs";
import { useBuyerCan, useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

type Warehouse = { id: string; code: string; name: string; kind: string; active: boolean };

/**
 * Decks & Pallets: the warehouse floor as the receiving team sees it. Every deck holds one grade at a time and a number of bales; when
 * it is full the next bales of that grade go on the next deck. The pallet at the bottom is a label. Warehouse managers add bays and decks
 * and change a deck's capacity, the grade set aside for it and its pallet label.
 */
export default function DecksPage() {
  const canManage = useBuyerCan()("buyer.warehouse.manage");
  const warehouses = useBuyerQuery<Warehouse[]>("/warehouses", undefined, { key: ["buyer/deck-warehouses"] });
  // both kinds: standard warehouses (bales) and processed warehouses (cartons) are set up with the same decks
  const standard = (warehouses.data ?? []).filter((w) => w.active);
  const [picked, setPicked] = useState("");
  const warehouseId = picked || standard[0]?.id || "";
  const board = useBuyerQuery<DeckBoardDto>(`/warehouses/${warehouseId}/decks`, undefined, { key: ["buyer/decks", warehouseId], enabled: Boolean(warehouseId) });
  const [bayOpen, setBayOpen] = useState(false);
  const [whOpen, setWhOpen] = useState(false);
  const [deckOpen, setDeckOpen] = useState(false);
  const [editing, setEditing] = useState<DeckDto | null>(null);

  const data = board.data;
  const active = (data?.decks ?? []).filter((d) => d.active);
  const places = active.reduce((n, d) => n + (d.capacity ?? 0), 0);
  const onDecks = active.reduce((n, d) => n + d.count, 0);
  const full = active.filter((d) => d.full).length;
  const open = (deck: DeckDto | null) => { setEditing(deck); setDeckOpen(true); };

  return (
    <RequireBuyerPermission permission="buyer.warehouse.view">
      <PageIntro
        title="Decks & Pallets"
        description="Received bales, and processed cartons, are arranged on decks by grade. A deck holds one grade at a time; when it is full the next ones of that grade go on the next deck."
        actions={canManage ? <div className="flex flex-wrap gap-2"><Button variant="secondary" onClick={() => setWhOpen(true)} data-testid="add-warehouse"><Plus /> Add warehouse</Button>{data ? <><Button variant="secondary" onClick={() => setBayOpen(true)} data-testid="add-bay"><Plus /> Add bay</Button><Button onClick={() => open(null)} disabled={!data.bays.some((b) => b.active)} data-testid="add-deck"><Plus /> Add deck</Button></> : null}</div> : undefined}
      />

      <div className="mb-4 max-w-sm">
        <BuyerSelect label="Warehouse" value={warehouseId} onValueChange={setPicked} placeholder="Choose the warehouse" options={standard.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}${w.kind === "PROCESSING" ? " (processed)" : ""}` }))} />
      </div>

      <WarehouseDialog open={whOpen} onOpenChange={setWhOpen} onCreated={setPicked} />

      <BuyerQueryState loading={warehouses.isLoading || (Boolean(warehouseId) && board.isLoading)} error={warehouses.error ?? board.error} retry={() => { void warehouses.refetch(); void board.refetch(); }}>
        {!warehouseId ? <EmptyState icon={Layers} title="No warehouse" description="There is no active standard warehouse yet." /> : data ? (
          <>
            <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="deck-summary">
              <StatCard icon={Layers} tone="primary" label="Decks" value={active.length.toLocaleString()} data-testid="kpi-decks" />
              <StatCard label="Bales on decks" value={onDecks.toLocaleString()} data-testid="kpi-on-decks" />
              <StatCard label="Places" value={places ? places.toLocaleString() : "No limit"} hint={places ? `${Math.max(0, places - onDecks).toLocaleString()} free` : undefined} data-testid="kpi-places" />
              <StatCard tone={full ? "warning" : "success"} label="Full decks" value={full.toLocaleString()} data-testid="kpi-full" />
            </div>

            {data.bays.length === 0 ? (
              <Callout tone="info" title="No bays yet">{canManage ? "Add a bay, then add the decks in it." : "A warehouse manager has to set up the bays and decks."}</Callout>
            ) : (
              <div className="space-y-6">
                {data.bays.map((bay) => {
                  const decks = data.decks.filter((d) => d.bayId === bay.id);
                  return (
                    <section key={bay.id} aria-label={`Bay ${bay.code}`}>
                      <h2 className="mb-2 text-sm font-semibold">Bay {bay.code}{bay.name ? ` · ${bay.name}` : ""}{bay.active ? "" : " (switched off)"}</h2>
                      {decks.length === 0 ? <p className="text-sm text-muted-foreground">No decks in this bay yet.</p> : (
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          {decks.map((d) => (
                            <div key={d.id} className={d.active ? undefined : "opacity-50"}>
                              <DeckCard deck={d} onClick={canManage ? () => open(d) : undefined} />
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
            <BayDialog open={bayOpen} onOpenChange={setBayOpen} warehouseId={warehouseId} />
            <DeckDialog open={deckOpen} onOpenChange={setDeckOpen} board={data} deck={editing} />
          </>
        ) : null}
      </BuyerQueryState>
    </RequireBuyerPermission>
  );
}
