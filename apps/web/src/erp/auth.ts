"use client";

import { useStaffSession } from "@/lib/api/staff-session";
import { landingFor } from "@/lib/landing";
import { useSession } from "@/lib/session";

/**
 * Real ERP sign-in (used whenever any module runs on the API).
 * The staff session holds the tokens; `useSession.userId` is set to the API user's id so everything that resolves "the current
 * user" from the (bridged) mock database — permission checks in the UI, `resolveActor` for mock-backed modules — keeps working.
 */
export async function erpSignIn(email: string, password: string): Promise<{ landing: string }> {
  const principal = await useStaffSession.getState().connect(email.trim().toLowerCase(), password);
  useSession.getState().signIn(principal.id);
  const firstRole = (principal.roles as string[] | undefined)?.[0];
  return { landing: landingFor(firstRole) };
}

export async function erpSignOut(): Promise<void> {
  await useStaffSession.getState().disconnect();
  useSession.getState().signOut();
}
