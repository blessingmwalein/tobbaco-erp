"use client";

import { useRouter } from "next/navigation";
import type { BlendDto } from "@tobacco/shared";
import type { CreateBlendInput } from "@tobacco/validation";
import { RequireBuyerPermission } from "@/components/buyer/require-buyer-session";
import { BlendForm } from "@/components/buyer/blends/blend-form";
import { buyerApi, useBuyerMutation } from "@/lib/api";
import { PageIntro } from "../../../_components/buyer-data";

/** Prepare a blend: the factory and how many bales of each grade. It can be saved as a draft or sent straight for approval. */
export default function NewBlendPage() {
  const router = useRouter();
  const create = useBuyerMutation(
    async (v: { values: CreateBlendInput; submit: boolean }) => {
      const blend = await buyerApi.post<BlendDto>("/buyer/processing/blends", v.values);
      return v.submit ? buyerApi.post<BlendDto>(`/buyer/processing/blends/${blend.id}/submit`, {}) : blend;
    },
    { invalidate: [["buyer/blends"]], success: (b) => ((b as BlendDto).status === "PENDING_APPROVAL" ? "Blend sent for approval" : "Blend saved as a draft"), toastError: false, onSuccess: (b) => router.push(`/buyer/processing/blends/${(b as BlendDto).id}`) },
  );
  return (
    <RequireBuyerPermission permission="buyer.blend.manage">
      <PageIntro title="New blend" description="Choose the factory and how many bales of each grade it is to get. A supervisor approves the blend and the system reserves the oldest bales." />
      <div className="max-w-3xl">
        <BlendForm submitting={create.isPending} error={create.error} onSubmit={(values, submit) => create.mutateAsync({ values, submit }).then(() => undefined, () => undefined)} onCancel={() => router.push("/buyer/processing/blends")} />
      </div>
    </RequireBuyerPermission>
  );
}
