"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AuthCard } from "@/components/buyer/auth-card";
import { SetPasswordForm } from "@/components/buyer/set-password-form";
import { ERP_PRODUCT } from "@/components/auth/erp-product";

function ResetForm() {
  const token = useSearchParams().get("token");
  return (
    <AuthCard product={ERP_PRODUCT} title="Choose a new password" description="This link works once and expires after an hour.">
      <SetPasswordForm
        token={token}
        endpoint="/auth/reset-password"
        submitLabel="Save new password"
        doneTitle="Password updated"
        doneText="Your other sessions were signed out. Sign in with your new password."
        signInHref="/login"
      />
    </AuthCard>
  );
}

export default function ErpResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetForm />
    </Suspense>
  );
}
