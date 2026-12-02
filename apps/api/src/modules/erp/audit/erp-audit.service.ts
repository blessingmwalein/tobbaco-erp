import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AuditEntry, Page } from "@tobacco/shared";
import type { ErpAuditQuery } from "@tobacco/validation";
import { timestampRange } from "../../../common/date-range";
import { pageArgs, toPage } from "../../../common/pagination";
import { PrismaService } from "../../../database/prisma.service";

/**
 * The ERP audit trail (`/admin/audit`): what floor staff did, plus sign-ins/sign-outs. Rows that belong to a buyer COMPANY
 * (`buyerOrganisationId` set — the Buyer Portal's own activity) are not shown here: that is the buyers' data.
 * The log is append-only (a database trigger refuses UPDATE/DELETE); this service only reads it.
 */
@Injectable()
export class ErpAuditService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(q: ErpAuditQuery): Promise<Page<AuditEntry>> {
    const range = timestampRange(q.from, q.to);
    const where: Prisma.AuditLogWhereInput = {
      buyerOrganisationId: null,
      ...(q.action ? { action: q.action } : {}),
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.userId ? { principalId: q.userId } : {}),
      ...(range ? { occurredAt: { ...(range.gte ? { gte: range.gte } : {}), ...(range.lt ? { lt: range.lt } : {}) } } : {}),
      ...(q.q
        ? {
            OR: [
              { action: { contains: q.q, mode: "insensitive" } },
              { entityRef: { contains: q.q, mode: "insensitive" } },
              { entityId: { contains: q.q, mode: "insensitive" } },
              { principalName: { contains: q.q, mode: "insensitive" } },
              { reason: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], ...pageArgs(q) }),
      this.prisma.auditLog.count({ where }),
    ]);
    const items: AuditEntry[] = rows.map((r) => ({
      id: r.id,
      at: r.occurredAt.toISOString(),
      userId: r.principalId ?? "",
      userName: r.principalName ?? "System",
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId ?? "",
      entityRef: r.entityRef ?? undefined,
      previous: (r.previous ?? undefined) as AuditEntry["previous"],
      next: (r.next ?? undefined) as AuditEntry["next"],
      reason: r.reason ?? undefined,
      meta: { ip: r.ip ?? undefined, requestId: r.requestId ?? undefined } as AuditEntry["meta"],
    }));
    return toPage(items, total, q);
  }

  /** The distinct actions and entity types, for the filter drop-downs. */
  async facets(): Promise<{ actions: string[]; entityTypes: string[] }> {
    const [actions, entityTypes] = await Promise.all([
      this.prisma.auditLog.findMany({ where: { buyerOrganisationId: null }, distinct: ["action"], select: { action: true }, orderBy: { action: "asc" } }),
      this.prisma.auditLog.findMany({ where: { buyerOrganisationId: null }, distinct: ["entityType"], select: { entityType: true }, orderBy: { entityType: "asc" } }),
    ]);
    return { actions: actions.map((a) => a.action), entityTypes: entityTypes.map((e) => e.entityType) };
  }
}
