"use client";

import type { Approval } from "@tobacco/shared";
import { staffApi } from "@/lib/api/staff-session";
import { cancelApproval, decideApproval, type DecideApprovalInput } from "@/mock/domain/approvals";
import type { ActionOptions } from "@/mock/hooks";
import { useErpAction } from "../use-erp-action";

/** Approvals (brief Module 8) — facade hooks. Nobody decides their own request; the server checks that, and who may cancel. */
const M = "floor" as const;

const apiDecideApproval = (i: DecideApprovalInput) => staffApi.post<Approval>(`/erp/approvals/${encodeURIComponent(i.id)}/decide`, { decision: i.decision, reason: i.reason });
const apiCancelApproval = (i: { id: string }) => staffApi.post<Approval>(`/erp/approvals/${encodeURIComponent(i.id)}/cancel`);

export const useDecideApproval = (o?: ActionOptions<DecideApprovalInput, Approval>) => useErpAction(M, decideApproval, apiDecideApproval, o);
export const useCancelApproval = (o?: ActionOptions<{ id: string }, Approval>) => useErpAction(M, cancelApproval, apiCancelApproval, o);
