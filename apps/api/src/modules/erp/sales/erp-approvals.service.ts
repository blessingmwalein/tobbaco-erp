import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Approval, ErpApprovalsSnapshot } from "@tobacco/shared";
import { APPROVAL_ACTION_LABEL, checkApprovalRequest, checkCancel, checkDecision, checkReversal, type DecideApprovalBody, type RequestApprovalBody } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { failText, notFoundText } from "../common/erp-error";
import { inSnapshotAudience } from "../common/snapshot-audience";
import { nextErpSequence } from "../common/erp-sequence";
import { assertSellingPoint } from "../common/selling-point";
import { toApproval } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";
import { ErpSalesService } from "./erp-sales.service";

/**
 * Reusable approvals (brief Module 8). A request names an entity and an action; an approver (never the requester) decides with a
 * reason. Approving an action the system knows how to execute (currently `sale.reverse`) performs it IN THE SAME TRANSACTION, so the
 * approval and its effect commit or roll back together. What creates approvals at Ethical, and who approves, is not documented
 * (UQ-06) — the trigger list is a setting. Server side of apps/web/src/mock/domain/approvals.ts.
 * Not ported: the mock's bell notification when a request is raised (the server has no notification store yet).
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;
const SNAPSHOT_ROWS = 5_000;
const pad = (n: number) => String(n).padStart(4, "0");
const DUPLICATE = "There is already a pending approval for this action.";

@Injectable()
export class ErpApprovalsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
    @Inject(ErpSalesService) private readonly sales: ErpSalesService,
  ) {}

  async snapshot(actor: StaffPrincipal): Promise<ErpApprovalsSnapshot> {
    // Never refuses a signed-in user (the web waits for this before it opens); staff outside this step of the chain get nothing.
    if (!inSnapshotAudience(actor, "approvals")) return { approvals: [] };
    const w = this.settings.workingWindow(); // recent days plus every request still pending (ERP_FLOOR_WINDOW_DAYS)
    const rows = await this.prisma.approval.findMany({ where: { OR: [{ requestedAt: { gte: w.fromInstant } }, { status: "PENDING" }] }, orderBy: { requestedAt: "desc" }, take: SNAPSHOT_ROWS });
    return { approvals: rows.map(toApproval) };
  }

  /** Creates the request inside the caller's transaction. */
  private async create(tx: Tx, actor: StaffPrincipal, input: RequestApprovalBody, meta: RequestMeta): Promise<Approval> {
    const reason = input.reason.trim();
    const duplicate = (await tx.approval.count({ where: { status: "PENDING", entityId: input.entityId, action: input.action } })) > 0;
    const refusal = checkApprovalRequest(reason, duplicate);
    if (refusal) throw failText(refusal);
    const n = await nextErpSequence(tx, "approval");
    const row = await tx.approval.create({ data: { id: `apr-${pad(n)}`, ref: `APR-${pad(n)}`, entityType: input.entityType, entityId: input.entityId, entityRef: input.entityRef, action: input.action, requestedBy: actor.id, requestReason: reason } });
    await this.audit.record(tx, actor, { action: "approvals.request", entityType: "Approval", entityId: row.id, entityRef: row.ref, next: { action: input.action, entityRef: input.entityRef }, reason }, meta);
    await this.notifications.emit(tx, actor, { level: "warning", title: `Approval requested — ${APPROVAL_ACTION_LABEL[input.action] ?? input.action}`, body: `${row.ref}: ${input.entityRef}. ${reason}`, href: "/approvals", audience: "approvals.decide" });
    return toApproval(row);
  }

  async request(actor: StaffPrincipal, input: RequestApprovalBody, meta: RequestMeta): Promise<Approval> {
    try {
      return await this.prisma.$transaction((tx) => this.create(tx, actor, input, meta), TX_OPTIONS);
    } catch (e) {
      // Two people asking for the same thing at once: the unique index lets one through.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(DUPLICATE);
      throw e;
    }
  }

  /**
   * Reverse a balanced sale. If `sale.reverse` is in the settings' approvalRequiredFor (default) this raises an approval; otherwise the
   * reversal is applied immediately. Processed sales are refused (financial reversal unspecified — UQ-06).
   */
  async requestSaleReversal(actor: StaffPrincipal, saleId: string, reason: string, meta: RequestMeta): Promise<{ mode: "REQUESTED" | "REVERSED"; approval?: Approval }> {
    const needsApproval = (await this.settings.values()).approvalRequiredFor.includes("sale.reverse");
    try {
      return await this.prisma.$transaction(async (tx) => {
        const sale = await tx.sale.findUnique({ where: { id: saleId } });
        if (!sale) throw notFoundText("Sale not found");
        assertSellingPoint(actor, sale.sellingPointId);
        const refusal = checkReversal(sale.status);
        if (refusal) throw failText(refusal);
        if (!needsApproval) {
          if (reason.trim().length < 3) throw failText("A reason is required (at least 3 characters).");
          await this.sales.reverseBalanced(tx, actor, saleId, reason.trim(), meta);
          return { mode: "REVERSED" as const };
        }
        const approval = await this.create(tx, actor, { entityType: "Sale", entityId: sale.id, entityRef: `Salesmaster ${sale.refNo}`, action: "sale.reverse", reason }, meta);
        return { mode: "REQUESTED" as const, approval };
      }, TX_OPTIONS);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(DUPLICATE);
      throw e;
    }
  }

  /** Approvers never decide their own requests. Approving `sale.reverse` performs the reversal in the same transaction. */
  async decide(actor: StaffPrincipal, id: string, input: DecideApprovalBody, meta: RequestMeta): Promise<Approval> {
    return this.prisma.$transaction(async (tx) => {
      const approval = await this.lockedApproval(tx, id);
      const reason = (input.reason ?? "").trim();
      const refusal = checkDecision(approval, actor.id, input.decision, reason);
      if (refusal) throw failText(refusal);
      if (input.decision === "APPROVED") await this.execute(tx, actor, approval, reason || "Approved", meta);
      const decided = await tx.approval.update({ where: { id }, data: { status: input.decision, decidedBy: actor.id, decisionReason: reason || null, decidedAt: new Date() } });
      await this.audit.record(tx, actor, { action: input.decision === "APPROVED" ? "approvals.approve" : "approvals.reject", entityType: "Approval", entityId: id, entityRef: approval.ref, previous: { status: "PENDING" }, next: { status: input.decision }, reason: reason || null }, meta);
      return toApproval(decided);
    }, TX_OPTIONS);
  }

  /** The requester may withdraw a pending request; so may an approver. */
  async cancel(actor: StaffPrincipal, id: string, meta: RequestMeta): Promise<Approval> {
    return this.prisma.$transaction(async (tx) => {
      const approval = await this.lockedApproval(tx, id);
      const refusal = checkCancel(approval, actor.id, actor.permissions.has("approvals.decide"));
      if (refusal) throw failText(refusal);
      const cancelled = await tx.approval.update({ where: { id }, data: { status: "CANCELLED", decidedBy: actor.id, decidedAt: new Date() } });
      await this.audit.record(tx, actor, { action: "approvals.cancel", entityType: "Approval", entityId: id, entityRef: approval.ref, previous: { status: "PENDING" }, next: { status: "CANCELLED" } }, meta);
      return toApproval(cancelled);
    }, TX_OPTIONS);
  }

  private async lockedApproval(tx: Tx, id: string) {
    const found = await tx.approval.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw notFoundText("Approval not found");
    await tx.$queryRaw`SELECT id FROM approvals WHERE id = ${id} FOR UPDATE`;
    return tx.approval.findUniqueOrThrow({ where: { id } });
  }

  private async execute(tx: Tx, actor: StaffPrincipal, approval: { ref: string; action: string; entityId: string }, reason: string, meta: RequestMeta): Promise<void> {
    switch (approval.action) {
      case "sale.reverse":
        await this.sales.reverseBalanced(tx, actor, approval.entityId, `Approved ${approval.ref}: ${reason}`, meta);
        return;
      default:
        // Other actions are recorded only; their owning modules execute them (not built yet).
        return;
    }
  }
}
