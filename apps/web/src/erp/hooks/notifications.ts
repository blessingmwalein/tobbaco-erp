"use client";

import { staffApi } from "@/lib/api/staff-session";
import type { Ctx } from "@/mock/ctx";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/** The bell's "Mark all read" — facade hook. Reading is per person on the server; the mock marks its single shared list. */
const M = "floor" as const;

/** The mock behaviour (was inline in notification-center.tsx): every bell item read. */
export function markAllNotificationsRead(ctx: Ctx): void {
  for (const n of ctx.db.notifications) n.read = true;
}

const apiMarkAllNotificationsRead = async (): Promise<void> => {
  await staffApi.post("/erp/notifications/read", { all: true });
};

export const useMarkAllNotificationsRead = (o?: ActionOptions<void, void>) => useErpAction<void, void>(M, markAllNotificationsRead, apiMarkAllNotificationsRead, o);
