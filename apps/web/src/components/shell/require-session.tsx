"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Leaf } from "lucide-react";
import { anyErpApi } from "@/erp/config";
import { useErpBridge } from "@/erp/bridge";
import { useStaffSession } from "@/lib/api/staff-session";
import { useSession } from "@/lib/session";
import { useDb } from "@/mock/hooks";

/** Session guard for the internal ERP: the real staff session when any module runs on the API, the demo picker otherwise. */
export function RequireSession({ children }: { children: ReactNode }) {
  return anyErpApi ? <ApiSessionGuard>{children}</ApiSessionGuard> : <MockSessionGuard>{children}</MockSessionGuard>;
}

/** Demo-session guard (mock mode — unchanged). */
function MockSessionGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const userId = useSession((s) => s.userId);
  const signOut = useSession((s) => s.signOut);
  const userOk = useDb((db) => {
    const u = db.users.find((x) => x.id === userId);
    return Boolean(u?.active);
  });

  useEffect(() => {
    if (!userId) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    } else if (!userOk) {
      signOut();
    }
  }, [userId, userOk, pathname, router, signOut]);

  if (!userId || !userOk) return null;
  return <>{children}</>;
}

/**
 * Real-session guard (API mode). Renders the app only when (1) the staff session is authenticated, (2) the bridge has copied the
 * API-owned data (users, roles, settings, reference data) into the store, and (3) the session's user id points at the API user.
 */
function ApiSessionGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const status = useStaffSession((s) => s.status);
  const principalId = useStaffSession((s) => s.principal?.id);
  const ready = useErpBridge((s) => s.ready);
  const userId = useSession((s) => s.userId);

  useEffect(() => {
    if (status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [status, pathname, router]);

  useEffect(() => {
    if (status === "authenticated" && principalId && userId !== principalId) useSession.getState().signIn(principalId);
  }, [status, principalId, userId]);

  if (status !== "authenticated" || !ready || !principalId || userId !== principalId) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" role="status" aria-label="Signing in">
        <div className="flex flex-col items-center gap-3 text-muted-foreground">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground">
            <Leaf className="size-6" aria-hidden />
          </div>
          <p className="text-sm">{status === "anonymous" ? "Redirecting to sign in…" : "Loading your workspace…"}</p>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
