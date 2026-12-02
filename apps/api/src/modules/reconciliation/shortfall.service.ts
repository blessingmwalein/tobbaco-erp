import { Inject, Injectable } from "@nestjs/common";
import { buyerRoleIdsWith, type ShortfallDto, type ShortfallListDto, type ShortfallRaiseResultDto, type ShortfallStatus } from "@tobacco/shared";
import {
  checkRaiseShortfall,
  checkShortfallApproval,
  checkShortfallTransition,
  defaultShortfallReason,
  writesOffBale,
  type ApproveShortfallInput,
  type InvestigateShortfallInput,
  type RaiseFacts,
  type RaiseShortfallInput,
  type ReopenShortfallInput,
  type ResolveShortfallInput,
  type ShortfallAction,
  type ShortfallQuery,
} from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import { timestampRange } from "../../common/date-range";
import type { RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { PrismaService, type TenantTx } from "../../database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { LedgerService, makeLedgerCtx } from "../ledger/ledger.service";

/**
 * Missing bales: a bale that was bought but is not where the paperwork says. Staff REPORT them (a shipment's unscanned bales, or a
 * purchase's never-dispatched bales); a supervisor INVESTIGATES (reason, where it went, why), RESOLVES it as found or lost, and a second
 * sign-off APPROVES it. Approving a LOST bale writes it off through the ledger and marks its shipment line MISSING; only then does the
 * bale stop blocking receiving confirmation and purchase closing. The rules are pure (`@tobacco/validation` buyer/shortfall.ts).
 *
 * Every transition is ONE conditional update (`WHERE status = <expected>`), so two people acting on the same record cannot both win, and
 * the database CHECKs (status ↔ outcome, approval recorded) and the one-un-approved-per-bale unique index back the rules up.
 */
const TX_OPTIONS = { timeoutMs: 60_000 } as const;
const AUDIT_BALES_LISTED = 50;

const bale = { select: { id: true, barcode: true, growerNo: true, lotNo: true, buyerGrade: true, massKg: true } } as const;
const include = { purchase: { select: { id: true, reference: true } }, shipment: { select: { id: true, reference: true } }, bale } as const;

type Row = Awaited<ReturnType<TenantTx["baleShortfall"]["findFirstOrThrow"]>> & {
  purchase: { id: string; reference: string };
  shipment: { id: string; reference: string } | null;
  bale: { id: string; barcode: string; growerNo: string | null; lotNo: string | null; buyerGrade: string | null; massKg: { toString(): string } };
};

const iso = (d: Date | null) => d?.toISOString() ?? null;

function toDto(r: Row, names: Map<string, string>): ShortfallDto {
  const name = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  return {
    id: r.id,
    purchase: r.purchase,
    shipment: r.shipment,
    bale: { id: r.bale.id, barcode: r.bale.barcode, growerNo: r.bale.growerNo, lotNo: r.bale.lotNo, buyerGrade: r.bale.buyerGrade, massKg: r.bale.massKg.toString() },
    reason: r.reason,
    status: r.status,
    outcome: r.outcome,
    note: r.note,
    resolutionNote: r.resolutionNote,
    approvalNote: r.approvalNote,
    raisedAt: r.raisedAt.toISOString(),
    raisedByName: name(r.raisedById),
    investigatedAt: iso(r.investigatedAt),
    investigatedByName: name(r.investigatedById),
    resolvedAt: iso(r.resolvedAt),
    resolvedByName: name(r.resolvedById),
    approvedAt: iso(r.approvedAt),
    approvedByName: name(r.approvedById),
    selfApproved: r.selfApproved,
  };
}

const refuse = (verdict: { ok: false; code: string; message: string }) => AppError.conflict(verdict.code, verdict.message);

@Injectable()
export class ShortfallService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  // ── reads ─────────────────────────────────────────────────────────────
  private async namesFor(tx: TenantTx, rows: Row[]): Promise<Map<string, string>> {
    const ids = new Set<string>();
    for (const r of rows) for (const id of [r.raisedById, r.investigatedById, r.resolvedById, r.approvedById]) if (id) ids.add(id);
    if (ids.size === 0) return new Map();
    const users = await tx.buyerUser.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  async list(actor: BuyerPrincipal, q: ShortfallQuery): Promise<ShortfallListDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const raisedAt = timestampRange(q.from, q.to);
      const base = {
        reason: q.reason,
        purchaseId: q.purchaseId,
        shipmentId: q.shipmentId,
        raisedAt,
        OR: q.search
          ? [
              { bale: { barcode: { contains: q.search } } },
              { bale: { growerNo: { contains: q.search, mode: "insensitive" as const } } },
              { bale: { lotNo: { contains: q.search, mode: "insensitive" as const } } },
              { purchase: { reference: { contains: q.search, mode: "insensitive" as const } } },
            ]
          : undefined,
      };
      const [rows, grouped] = await Promise.all([
        tx.baleShortfall.findMany({ where: { ...base, status: q.status }, include, orderBy: [{ raisedAt: "desc" }, { id: "asc" }], take: 500 }),
        tx.baleShortfall.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
      ]);
      const summary = { OPEN: 0, INVESTIGATING: 0, RESOLVED: 0, APPROVED: 0, total: 0 } as ShortfallListDto["summary"];
      for (const g of grouped) {
        summary[g.status as ShortfallStatus] = g._count._all;
        summary.total += g._count._all;
      }
      const names = await this.namesFor(tx, rows as Row[]);
      return { summary, items: (rows as Row[]).map((r) => toDto(r, names)) };
    });
  }

  async get(actor: BuyerPrincipal, id: string): Promise<ShortfallDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => this.view(tx, id));
  }

  private async view(tx: TenantTx, id: string): Promise<ShortfallDto> {
    const row = (await tx.baleShortfall.findUnique({ where: { id }, include })) as Row | null;
    if (!row) throw AppError.notFound("Missing-bale record");
    return toDto(row, await this.namesFor(tx, [row]));
  }

  // ── report ────────────────────────────────────────────────────────────
  /**
   * Report missing bales: with `shipmentId`, those of that shipment that were not received (the truck must have arrived); without it,
   * the bales of the purchase that were never put on a shipment. `baleIds` narrows it to certain bales — then any that cannot be
   * reported is an error naming it; without it, bales that cannot be reported are skipped.
   */
  async raise(actor: BuyerPrincipal, input: RaiseShortfallInput, meta: RequestMeta): Promise<ShortfallRaiseResultDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const purchase = await tx.purchase.findUnique({ where: { id: input.purchaseId }, select: { id: true, reference: true } });
      if (!purchase) throw AppError.notFound("Purchase");
      const shipment = input.shipmentId ? await tx.buyerShipment.findUnique({ where: { id: input.shipmentId }, select: { id: true, reference: true, purchaseId: true, status: true } }) : null;
      if (input.shipmentId && (!shipment || shipment.purchaseId !== purchase.id)) throw AppError.notFound("Shipment");

      const loading = await tx.buyerShipment.count({ where: { purchaseId: purchase.id, status: "DRAFT" } });
      type Candidate = { bale: { id: string; barcode: string; status: string }; line: RaiseFacts["line"] };
      const candidates: Candidate[] = shipment
        ? (await tx.buyerShipmentBale.findMany({ where: { shipmentId: shipment.id, baleId: input.baleIds ? { in: input.baleIds } : undefined }, include: { bale: { select: { id: true, barcode: true, status: true } } } })).map((l) => ({ bale: l.bale, line: { shipmentStatus: shipment.status as string, lineStatus: l.status as string } }))
        : (await tx.bale.findMany({ where: { purchaseId: purchase.id, id: input.baleIds ? { in: input.baleIds } : undefined, status: "EXPECTED", shipmentBales: { none: {} } }, select: { id: true, barcode: true, status: true } })).map((b) => ({ bale: b, line: null }));
      if (input.baleIds) {
        const found = new Set(candidates.map((c) => c.bale.id));
        const stray = input.baleIds.filter((id) => !found.has(id));
        if (stray.length) throw AppError.unprocessable("BALE_NOT_IN_SCOPE", `${stray.length} of the selected bales ${shipment ? "are not on this shipment" : "were already put on a shipment or are not waiting to be dispatched"}`);
      }
      const inProgress = new Set((await tx.baleShortfall.findMany({ where: { baleId: { in: candidates.map((c) => c.bale.id) }, status: { not: "APPROVED" } }, select: { baleId: true } })).map((s) => s.baleId));

      const eligible: Candidate[] = [];
      let firstRefusal: { code: string; message: string } | null = null;
      let alreadyReported = 0;
      for (const c of candidates) {
        const facts: RaiseFacts = { baleStatus: c.bale.status, line: c.line, hasShortfallInProgress: inProgress.has(c.bale.id), purchaseFullyDispatched: loading === 0 };
        const verdict = checkRaiseShortfall(facts);
        if (verdict.ok) eligible.push(c);
        else if (verdict.code === "SHORTFALL_ALREADY_REPORTED") alreadyReported += 1;
        else if (input.baleIds) throw AppError.conflict(verdict.code, `${c.bale.barcode}: ${verdict.message}`);
        else firstRefusal ??= { code: verdict.code, message: verdict.message };
      }
      if (eligible.length === 0) {
        if (alreadyReported > 0) return { raised: 0, alreadyReported };
        throw firstRefusal ? AppError.conflict(firstRefusal.code, firstRefusal.message) : AppError.conflict("NOTHING_TO_REPORT", shipment ? "Every bale of this shipment has been received" : "Every bale of this purchase is on a shipment");
      }

      const reason = input.reason ?? defaultShortfallReason(Boolean(shipment));
      const created = await tx.baleShortfall.createMany({
        data: eligible.map((c) => ({ buyerOrganisationId: actor.organisationId, purchaseId: purchase.id, baleId: c.bale.id, shipmentId: shipment?.id ?? null, reason, note: input.note ?? null, raisedById: actor.id })),
        skipDuplicates: true, // a concurrent report of the same bale hits the one-un-approved-per-bale index and is skipped
      });
      alreadyReported += eligible.length - created.count;
      await this.audit.record(tx, actor, {
        action: "buyer.shortfall.raised",
        entityType: "Purchase",
        entityId: purchase.id,
        entityRef: purchase.reference,
        next: { shipment: shipment?.reference ?? null, reason, raised: created.count, barcodes: eligible.slice(0, AUDIT_BALES_LISTED).map((c) => c.bale.barcode), more: Math.max(0, eligible.length - AUDIT_BALES_LISTED) },
        organisationId: actor.organisationId,
      }, meta);
      return { raised: created.count, alreadyReported };
    }, TX_OPTIONS);
  }

  // ── the investigation ─────────────────────────────────────────────────
  private async load(tx: TenantTx, id: string, action: ShortfallAction) {
    const row = await tx.baleShortfall.findUnique({ where: { id }, include: { purchase: { select: { reference: true } }, bale: { select: { id: true, barcode: true } } } });
    if (!row) throw AppError.notFound("Missing-bale record");
    const verdict = checkShortfallTransition(action, row.status);
    if (!verdict.ok) throw refuse(verdict);
    return row;
  }

  private async record(tx: TenantTx, actor: BuyerPrincipal, action: string, row: { id: string; purchase: { reference: string }; bale: { barcode: string } }, previous: unknown, next: unknown, meta: RequestMeta, reason?: string | null) {
    await this.audit.record(tx, actor, { action, entityType: "BaleShortfall", entityId: row.id, entityRef: `${row.purchase.reference} · ${row.bale.barcode}`, previous, next, reason: reason ?? null, organisationId: actor.organisationId }, meta);
  }

  async investigate(actor: BuyerPrincipal, id: string, input: InvestigateShortfallInput, meta: RequestMeta): Promise<ShortfallDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const row = await this.load(tx, id, "investigate");
      const claimed = await tx.baleShortfall.updateMany({
        where: { id, status: { in: ["OPEN", "INVESTIGATING"] } },
        data: { status: "INVESTIGATING", reason: input.reason, note: input.note, investigatedById: actor.id, investigatedAt: new Date() },
      });
      if (claimed.count !== 1) throw AppError.conflict("SHORTFALL_CHANGED", "Someone else updated this record: reload and try again");
      await this.record(tx, actor, "buyer.shortfall.investigated", row, { status: row.status, reason: row.reason }, { status: "INVESTIGATING", reason: input.reason, note: input.note }, meta);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }

  async resolve(actor: BuyerPrincipal, id: string, input: ResolveShortfallInput, meta: RequestMeta): Promise<ShortfallDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const row = await this.load(tx, id, "resolve");
      const claimed = await tx.baleShortfall.updateMany({
        where: { id, status: "INVESTIGATING" },
        data: { status: "RESOLVED", outcome: input.outcome, resolutionNote: input.resolutionNote, resolvedById: actor.id, resolvedAt: new Date() },
      });
      if (claimed.count !== 1) throw AppError.conflict("SHORTFALL_CHANGED", "Someone else updated this record: reload and try again");
      await this.record(tx, actor, "buyer.shortfall.resolved", row, { status: row.status }, { status: "RESOLVED", outcome: input.outcome, resolutionNote: input.resolutionNote }, meta);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }

  /** The reviewer sends a resolution back to be looked at again (the outcome is cleared). */
  async reopen(actor: BuyerPrincipal, id: string, input: ReopenShortfallInput, meta: RequestMeta): Promise<ShortfallDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const row = await this.load(tx, id, "reopen");
      const claimed = await tx.baleShortfall.updateMany({
        where: { id, status: "RESOLVED" },
        data: { status: "INVESTIGATING", outcome: null, resolutionNote: null, resolvedById: null, resolvedAt: null, note: `${row.note ? `${row.note}\n` : ""}Sent back by ${actor.name}: ${input.note}` },
      });
      if (claimed.count !== 1) throw AppError.conflict("SHORTFALL_CHANGED", "Someone else updated this record: reload and try again");
      await this.record(tx, actor, "buyer.shortfall.reopened", row, { status: "RESOLVED", outcome: row.outcome }, { status: "INVESTIGATING" }, meta, input.note);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }

  /**
   * Approve a resolved investigation. The one who resolved it does not approve it too, unless nobody else could. A LOST bale is written
   * off through the ledger and its shipment line becomes MISSING, in the same transaction; if the bale was received meanwhile the whole
   * approval rolls back.
   */
  async approve(actor: BuyerPrincipal, id: string, input: ApproveShortfallInput, meta: RequestMeta): Promise<ShortfallDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const row = await this.load(tx, id, "approve");
      const approvers = await tx.buyerUser.findMany({ where: { active: true, roles: { hasSome: buyerRoleIdsWith("buyer.shortfall.approve") } }, select: { id: true } });
      const approval = checkShortfallApproval({ approverId: actor.id, resolvedById: row.resolvedById, eligibleApproverIds: approvers.map((u) => u.id) });
      if (!approval.ok) throw refuse(approval);
      const claimed = await tx.baleShortfall.updateMany({
        where: { id, status: "RESOLVED" },
        data: { status: "APPROVED", approvedById: actor.id, approvedAt: new Date(), approvalNote: input.approvalNote ?? null, selfApproved: approval.selfApproved },
      });
      if (claimed.count !== 1) throw AppError.conflict("SHORTFALL_CHANGED", "Someone else updated this record: reload and try again");
      if (row.outcome && writesOffBale(row.outcome)) {
        await this.ledger.writeOff(makeLedgerCtx(tx, actor), row.bale, { shortfallId: row.id, reference: row.purchase.reference, reason: `Approved as lost (${row.reason.toLowerCase().replaceAll("_", " ")}): ${row.resolutionNote ?? ""}`.trim() });
        if (row.shipmentId) await tx.buyerShipmentBale.updateMany({ where: { shipmentId: row.shipmentId, baleId: row.baleId, status: "EXPECTED" }, data: { status: "MISSING" } });
      }
      await this.record(tx, actor, "buyer.shortfall.approved", row, { status: "RESOLVED" }, { status: "APPROVED", outcome: row.outcome, selfApproved: approval.selfApproved, writtenOff: row.outcome ? writesOffBale(row.outcome) : false }, meta, input.approvalNote ?? null);
      return this.view(tx, id);
    }, TX_OPTIONS);
  }
}
