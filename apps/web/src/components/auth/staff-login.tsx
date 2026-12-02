"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, Callout, Field, Input } from "@tobacco/ui";
import { loginSchema, type LoginInput } from "@tobacco/validation";
import { AuthCard } from "@/components/buyer/auth-card";
import { PasswordInput } from "@/components/buyer/password-field";
import { erpSignIn } from "@/erp/auth";
import { isApiError } from "@/lib/api/client";
import { useStaffSession } from "@/lib/api/staff-session";
import { landingFor } from "@/lib/landing";
import { ERP_PRODUCT } from "./erp-product";

/** Only same-site paths, and never back to the auth screens. */
const safeNext = (next: string | null): string | null => (next && next.startsWith("/") && !next.startsWith("//") && !/^\/(login|activate|reset-password)/.test(next) ? next : null);

function Form() {
  const router = useRouter();
  const params = useSearchParams();
  const status = useStaffSession((s) => s.status);
  const principal = useStaffSession((s) => s.principal);
  const [formError, setFormError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({ resolver: zodResolver(loginSchema), defaultValues: { email: "", password: "" } });

  // Already signed in (a restored session): go straight to the workspace.
  useEffect(() => {
    if (status === "authenticated" && principal) router.replace(safeNext(params.get("next")) ?? landingFor((principal.roles as string[] | undefined)?.[0]));
  }, [status, principal, router, params]);

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const { landing } = await erpSignIn(values.email, values.password);
      router.replace(safeNext(params.get("next")) ?? landing);
    } catch (e) {
      setFormError(isApiError(e) ? e.message : e instanceof Error ? e.message : "Could not sign in");
    }
  });

  return (
    <AuthCard
      product={ERP_PRODUCT}
      title="Sign in"
      description="Use the account your administrator created for you."
      footer={<span>Forgot your password? Ask your System Administrator for a reset link.</span>}
    >
      <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" noValidate aria-label="Sign in">
        {formError ? (
          <Callout tone="danger" title="Sign-in failed">
            {formError}
          </Callout>
        ) : null}
        <Field label="Email" htmlFor="email" required error={errors.email?.message}>
          <Input id="email" type="email" autoComplete="username" autoFocus inputMode="email" {...register("email")} aria-invalid={Boolean(errors.email)} data-testid="erp-email" />
        </Field>
        <Field label="Password" htmlFor="password" required error={errors.password?.message}>
          <PasswordInput id="password" autoComplete="current-password" {...register("password")} aria-invalid={Boolean(errors.password)} data-testid="erp-password" />
        </Field>
        <Button type="submit" disabled={isSubmitting} data-testid="erp-sign-in" className="w-full">
          {isSubmitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthCard>
  );
}

/** Real sign-in for the internal ERP (shown instead of the demo user picker whenever any module runs on the API). */
export function StaffLogin() {
  return (
    <Suspense fallback={null}>
      <Form />
    </Suspense>
  );
}
