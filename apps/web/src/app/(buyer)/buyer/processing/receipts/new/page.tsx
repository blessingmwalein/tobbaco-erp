"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { ReceiptDto } from "@tobacco/shared";
import type { CreateReceiptInput } from "@tobacco/validation";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { ReceiptForm } from "@/components/buyer/cartons/receipt-form";
import { buyerApi, useBuyerMutation } from "@/lib/api";
import { PageIntro } from "../../../_components/buyer-data";

function NewReceipt() {
  const router = useRouter();
  const dispatchId = useSearchParams().get("dispatchId") ?? undefined;
  const create = useBuyerMutation((values: CreateReceiptInput) => buyerApi.post<ReceiptDto>("/buyer/processing/receipts", values), {
    invalidate: [["buyer/receipts"], ["buyer/dispatches"], ["buyer/processing-reconciliation"]],
    success: (r) => `${(r as ReceiptDto).cartons} cartons received: print the labels`,
    toastError: false,
    onSuccess: (r) => router.push(`/buyer/processing/receipts/${(r as ReceiptDto).id}`),
  });
  return (
    <RequireBuyerPermission permission="buyer.returns.receive">
      <PageIntro title="Receive processed tobacco" description="Record what came back from the factory. Every carton gets its own barcode, printed on a label sheet; you then scan each carton onto a deck in the processed warehouse." />
      <div className="max-w-3xl">
        <ReceiptForm dispatchId={dispatchId} submitting={create.isPending} error={create.error} onSubmit={(values) => create.mutateAsync(values).then(() => undefined, () => undefined)} onCancel={() => router.back()} />
      </div>
    </RequireBuyerPermission>
  );
}

export default function NewReceiptPage() {
  return (
    <Suspense fallback={null}>
      <NewReceipt />
    </Suspense>
  );
}
