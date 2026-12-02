"use client";

import { useState } from "react";
import { Factory, Plus } from "lucide-react";
import type { ProcessingCompanyDto } from "@tobacco/shared";
import { createProcessingCompanySchema } from "@tobacco/validation";
import { Badge, Button, Callout, DataTable, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, Textarea, type ColumnDef } from "@tobacco/ui";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BuyerQueryState } from "@/components/buyer/buyer-resource";
import { buyerApi, describeError, useBuyerCan, useBuyerMutation, useBuyerQuery } from "@/lib/api";
import { PageIntro } from "../../_components/buyer-data";

/** The factories that process the company's tobacco. A blend is sent to one of these. */
export default function ProcessingCompaniesPage() {
  const can = useBuyerCan();
  const canManage = can("buyer.processing.companies");
  const q = useBuyerQuery<{ items: ProcessingCompanyDto[]; total: number }>("/buyer/processing/companies", { page: 1, pageSize: 100 }, { key: ["processing-companies", "list"] });
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ProcessingCompanyDto | null>(null);
  const show = (c: ProcessingCompanyDto | null) => { setEditing(c); setOpen(true); };

  const columns: ColumnDef<ProcessingCompanyDto, unknown>[] = [
    { accessorKey: "name", header: "Company", cell: ({ row }) => <span className="font-medium">{row.original.name}</span> },
    { accessorKey: "registrationNo", header: "Registration" },
    { accessorKey: "contactPerson", header: "Contact" },
    { accessorKey: "phone", header: "Phone" },
    { accessorKey: "email", header: "Email" },
    { id: "status", header: "Status", cell: ({ row }) => <Badge tone={row.original.active ? "success" : "neutral"}>{row.original.active ? "Active" : "Inactive"}</Badge> },
  ];

  return (
    <RequireBuyerPermission permission="buyer.processing.view">
      <PageIntro title="Processing Companies" description="The factories that process your tobacco. A blend is sent to one of them." actions={canManage ? <Button onClick={() => show(null)} data-testid="add-company"><Plus /> Add company</Button> : undefined} />
      <BuyerQueryState loading={q.isLoading} error={q.error} retry={() => void q.refetch()}>
        <DataTable columns={columns} data={q.data?.items ?? []} searchPlaceholder="Search companies" emptyIcon={Factory} emptyTitle="No processing companies" emptyDescription={canManage ? "Add the factory you send tobacco to." : "A manager has to add the processing companies."} getRowId={(r) => r.id} onRowClick={canManage ? (r) => show(r) : undefined} aria-label="Processing companies" hidePagerWhenSinglePage />
      </BuyerQueryState>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="lg">
          {/* mounted only while open: the form starts from the company being edited (or blank) every time */}
          <CompanyForm company={editing} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </RequireBuyerPermission>
  );
}

function CompanyForm({ company, onClose }: { company: ProcessingCompanyDto | null; onClose: () => void }) {
  const [v, setV] = useState({ name: company?.name ?? "", registrationNo: company?.registrationNo ?? "", contactPerson: company?.contactPerson ?? "", phone: company?.phone ?? "", email: company?.email ?? "", address: company?.address ?? "" });
  const [error, setError] = useState<string | null>(null);
  const done = { invalidate: [["processing-companies"]], toastError: false, onSuccess: onClose };
  const create = useBuyerMutation((body: unknown) => buyerApi.post("/buyer/processing/companies", body), { ...done, success: "Company added" });
  const update = useBuyerMutation((body: unknown) => buyerApi.patch(`/buyer/processing/companies/${company?.id}`, body), { ...done, success: "Company saved" });
  const toggle = useBuyerMutation((active: boolean) => buyerApi.post(`/buyer/processing/companies/${company?.id}/status`, { active }), { ...done, success: company?.active ? "Company switched off" : "Company switched on" });
  const field = (key: keyof typeof v) => ({ value: v[key], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV((s) => ({ ...s, [key]: e.target.value })) });

  function submit() {
    const parsed = createProcessingCompanySchema.safeParse(v);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Check the company");
    (company ? update : create).mutate(parsed.data, { onError: (e) => setError(describeError(e)) });
  }

  return (
    <>
      <DialogHeader><DialogTitle>{company ? company.name : "Add a processing company"}</DialogTitle><DialogDescription>The factory a blend is sent to.</DialogDescription></DialogHeader>
      <DialogBody className="grid gap-3 sm:grid-cols-2">
        {error ? <div className="sm:col-span-2"><Callout tone="danger" title="Could not save">{error}</Callout></div> : null}
        <Field label="Company name" required className="sm:col-span-2"><Input {...field("name")} aria-label="Company name" /></Field>
        <Field label="Registration number"><Input {...field("registrationNo")} aria-label="Registration number" /></Field>
        <Field label="Contact person"><Input {...field("contactPerson")} aria-label="Contact person" /></Field>
        <Field label="Phone"><Input {...field("phone")} inputMode="tel" aria-label="Phone" /></Field>
        <Field label="Email"><Input {...field("email")} type="email" aria-label="Email" /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea {...field("address")} rows={2} aria-label="Address" /></Field>
      </DialogBody>
      <DialogFooter className="sm:justify-between">
        {company ? <Button variant="ghost" loading={toggle.isPending} onClick={() => toggle.mutate(!company.active, { onError: (e) => setError(describeError(e)) })}>{company.active ? "Switch off" : "Switch on"}</Button> : <span />}
        <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={create.isPending || update.isPending} onClick={submit} data-testid="save-company">{company ? "Save" : "Add company"}</Button></div>
      </DialogFooter>
    </>
  );
}
