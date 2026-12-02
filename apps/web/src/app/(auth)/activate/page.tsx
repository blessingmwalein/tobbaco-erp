"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AuthCard } from "@/components/buyer/auth-card";
import { SetPasswordForm } from "@/components/buyer/set-password-form";
import { ERP_PRODUCT } from "@/components/auth/erp-product";

function ActivateForm() {
  const token = useSearchParams().get("token");
  return (
    <AuthCard product={ERP_PRODUCT} title="Activate your account" description="Choose a password to finish setting up your ERP account. This link works once.">
      <SetPasswordForm
        token={token}
        endpoint="/auth/activate"
        submitLabel="Activate account"
        doneTitle="Account activated"
        doneText="Your account is ready. Sign in with the password you just chose."
        signInHref="/login"
      />
    </AuthCard>
  );
}

export default function ErpActivatePage() {
  return (
    <Suspense fallback={null}>
      <ActivateForm />
    </Suspense>
  );
}
