"use client";

import { useState } from "react";
import { Plus, Tags } from "lucide-react";
import type { TobaccoComponentDto } from "@tobacco/shared";
import { Badge, Button, Callout, DataTable, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { useTobaccoComponents } from "@/components/buyer/components/tobacco-components";
import { buyerApi, describeError, useBuyerCan, useBuyerMutation } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/**
 * Tobacco components: the list a company classifies its bales by (Lamina, Fines, Short Stems, Long Stems, Mixed Stem to begin with). It is
 * the company's to change: add one, rename it, or switch it off. Nothing here says how a component is processed or in what ratio it is
 * blended; a component is a label on a bale that the blend recipe and the stock figures can use.
 */
export default function TobaccoComponentsPage() {
  const canManage = useBuyerCan()("buyer.warehouse.manage");
  const list = useTobaccoComponents();
  const [editing, setEditing] = useState<TobaccoComponentDto | "new" | null>(null);

  const toggle = useBuyerMutation(
    (c: TobaccoComponentDto) => buyerApi.patch(`/components/${c.id}`, { active: !c.active }),
    { invalidate: [["components"]], success: "Saved" },
  );

  const columns: ColumnDef<TobaccoComponentDto, unknown>[] = [
    { accessorKey: "name", header: "Component", cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
    { accessorKey: "code", header: "Code", cell: ({ row }) => <span className="font-mono text-xs">{row.original.code}</span> },
    { accessorKey: "bales", header: "Bales carrying it", cell: ({ row }) => row.original.bales.toLocaleString() },
    { id: "status", header: "Status", cell: ({ row }) => <Badge tone={row.original.active ? "success" : "neutral"}>{row.original.active ? "In use" : "Switched off"}</Badge> },
    ...(canManage
      ? [{
          id: "actions",
          header: "",
          cell: ({ row }) => (
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setEditing(row.original)} data-testid="rename-component">Rename</Button>
              <Button size="sm" variant="ghost" onClick={() => toggle.mutate(row.original)} loading={toggle.isPending && toggle.variables?.id === row.original.id} data-testid="toggle-component">{row.original.active ? "Switch off" : "Switch on"}</Button>
            </div>
          ),
        } satisfies ColumnDef<TobaccoComponentDto, unknown>]
      : []),
  ];

  return (
    <RequireBuyerPermission permission="buyer.warehouse.view">
      <PageIntro
        title="Tobacco components"
        description="A bale carries a component next to its buyer grade and TIMB grade. It is set when the bale is received or registered in the warehouse, and a blend recipe can ask for a grade in a given component."
        actions={canManage ? <Button onClick={() => setEditing("new")} data-testid="add-component"><Plus /> Add component</Button> : undefined}
      />
      <Callout tone="info" title="You decide what the components are" className="mb-4">
        The list below is yours to change. A component is only a label: nothing is assumed about how it is processed or in what proportion it is blended. A component you switch off cannot be given to more bales, but the bales that have it keep it.
      </Callout>
      <BuyerQueryState loading={list.isLoading} error={list.error} retry={() => void list.refetch()}>
        <DataTable data={list.data ?? []} columns={columns} getRowId={(r) => r.id} emptyIcon={Tags} emptyTitle="No components" emptyDescription="Add the components you classify bales by." aria-label="Tobacco components" />
      </BuyerQueryState>
      {editing ? <ComponentDialog target={editing} onClose={() => setEditing(null)} /> : null}
    </RequireBuyerPermission>
  );
}

function ComponentDialog({ target, onClose }: { target: TobaccoComponentDto | "new"; onClose: () => void }) {
  const isNew = target === "new";
  const [name, setName] = useState(isNew ? "" : target.name);
  const [error, setError] = useState<string | null>(null);
  const save = useBuyerMutation(
    (n: string) => (isNew ? buyerApi.post("/components", { name: n }) : buyerApi.patch(`/components/${target.id}`, { name: n })),
    { invalidate: [["components"]], success: isNew ? "Component added" : "Component renamed", toastError: false },
  );
  async function submit() {
    setError(null);
    try {
      await save.mutateAsync(name.trim());
      onClose();
    } catch (e) {
      setError(describeError(e));
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent data-testid="component-dialog">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add a component" : `Rename ${target.name}`}</DialogTitle>
          <DialogDescription>{isNew ? "Its code is made from the name and never changes." : "The code stays the same, so bales and blends that use it are not touched."}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {error ? <Callout tone="danger" title="Could not save">{error}</Callout> : null}
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) void submit(); }} placeholder="e.g. Scrap" aria-label="Component name" autoFocus /></Field>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void submit()} loading={save.isPending} disabled={!name.trim() || save.isPending} data-testid="save-component">{isNew ? "Add" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
