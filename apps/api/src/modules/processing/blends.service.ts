import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  buyerRoleIdsWith,
  checkTicketBarcode,
  type BlendCollectResultDto,
  type BlendDto,
  type BlendLineDto,
  type BlendListItemDto,
  type BlendReservationDto,
  type BlendStatus,
  type EligibleBalesDto,
  type StockByGradeDto,
} from "@tobacco/shared";
import {
  checkBlendApproval,
  checkBlendTransition,
  checkCanDispatch,
  checkCollectScan,
  checkComponentChoice,
  checkSwap,
  collectionProgress,
  componentKey,
  gradeKey,
  oldestFirst,
  planReservations,
  sortForPicking,
  statusAfterCollection,
  type ApproveBlendInput,
  type BlendAction,
  type BlendQuery,
  type CancelBlendInput,
  type CollectBaleInput,
  type CreateBlendInput,
  type DispatchBlendInput,
  type RejectBlendInput,
  type StockCandidate,
  type SwapBaleInput,
  type UncollectBaleInput,
  type UpdateBlendInput,
} from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { RequestMeta } from "../../common/decorators";
import { buildExport, harareParts, type ExportFile } from "../../common/export";
import { orderBy, pageArgs, toPage } from "../../common/pagination";
import type { BuyerPrincipal } from "../../common/principal";
import { formatReference, nextSequence } from "../../common/reference";
import { PrismaService, type TenantTx } from "../../database/prisma.service";
import { LetterheadService } from "../../storage/letterhead.service";
import { AuditService } from "../audit/audit.service";
import { loadComponents } from "../components/components.service";
import { LedgerService } from "../ledger/ledger.service";
import { dispatchNoteDocument, pickingSheetDocument } from "./blend-documents";
import { ProcessingService } from "./processing.service";

/**
 * Factory blends. Staff prepare a recipe by grade; a SUPERVISOR approves it — which reserves the OLDEST bales of each grade, all or nothing
 * — and can swap a reserved bale; staff print the picking instructions (a location-sorted PDF), find each bale and scan it to confirm
 * collection; the blend is then dispatched to the processing factory through the existing dispatch (the bales leave stock through the
 * ledger) with a dispatch note. The rules are pure (`@tobacco/validation` buyer/blend.ts).
 *
 * Every status change is ONE conditional update (`WHERE status = <expected>`), so two people acting on one blend cannot both win. A bale is
 * held by at most one blend: the partial unique index on active reservations makes two blends reserving it at once fail instead of both
 * succeeding, and the ledger refuses to move or dispatch a reserved bale for anyone but its own blend.
 */
const TX = { timeoutMs: 60_000 } as const;
const ACTIVE = { releasedAt: null } as const;

const refuse = (verdict: { ok: false; code: string; message: string }) =>
  verdict.code === "INVALID_BARCODE" || verdict.code === "UNKNOWN_BALE" ? AppError.unprocessable(verdict.code, verdict.message) : AppError.conflict(verdict.code, verdict.message);

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

type Row = Prisma.BlendGetPayload<{ include: { company: { select: { id: true; name: true } }; lines: true; dispatch: { select: { id: true; reference: true } } } }>;

@Injectable()
export class BlendsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(ProcessingService) private readonly processing: ProcessingService,
    @Inject(LetterheadService) private readonly letterheads: LetterheadService,
  ) {}

  // ── reads ─────────────────────────────────────────────────────────────
  private async names(tx: TenantTx, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
    if (!wanted.length) return new Map();
    const users = await tx.buyerUser.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  /**
   * Bales a blend can draw on: in stock, in a warehouse, held by no blend. With lines: only bales of one of those grades, and of the line's
   * tobacco component when the line asks for one (a line with no component takes any bale of its grade).
   */
  private availableWhere(lines?: Array<{ grade: string; component?: string | null }>): Prisma.BaleWhereInput {
    return {
      status: "IN_STOCK",
      currentWarehouseId: { not: null },
      blendReservations: { none: ACTIVE },
      ...(lines ? { OR: lines.map((l) => ({ buyerGrade: { equals: l.grade, mode: "insensitive" as const }, ...(componentKey(l.component) ? { component: componentKey(l.component) } : {}) })) } : {}),
    };
  }

  /** `{ CODE → name }` of the company's components, to show a component by its name. */
  private async componentLabels(tx: TenantTx): Promise<Map<string, string>> {
    const rows = await tx.tobaccoComponent.findMany({ select: { code: true, name: true } });
    return new Map(rows.map((r) => [componentKey(r.code), r.name]));
  }

  /** Every line's component must be one the company has, switched on (a blend can only ask for a component that exists). */
  private async requireComponents(tx: TenantTx, organisationId: string, lines: ReadonlyArray<{ component?: string | null }>) {
    if (!lines.some((l) => l.component)) return;
    const components = await loadComponents(tx, organisationId);
    for (const l of lines) {
      const choice = checkComponentChoice(l.component, components);
      if (!choice.ok) throw AppError.unprocessable(choice.code, choice.message);
    }
  }

  /** Stock by grade AND tobacco component (null component = not classified yet): what each recipe line can be filled from. */
  async stockByGrade(actor: BuyerPrincipal): Promise<StockByGradeDto[]> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const grouped = await tx.bale.groupBy({ by: ["buyerGrade", "component"], where: this.availableWhere(), _count: { _all: true } });
      const labels = await this.componentLabels(tx);
      const merged = new Map<string, StockByGradeDto>();
      for (const g of grouped) {
        const key = `${gradeKey(g.buyerGrade)}|${componentKey(g.component)}`;
        const have = merged.get(key);
        if (have) have.available += g._count._all;
        else merged.set(key, { grade: g.buyerGrade, component: g.component ? componentKey(g.component) : null, componentName: g.component ? (labels.get(componentKey(g.component)) ?? g.component) : null, available: g._count._all });
      }
      return [...merged.values()].sort((a, b) => gradeKey(a.grade).localeCompare(gradeKey(b.grade)) || (a.component ?? "~").localeCompare(b.component ?? "~"));
    });
  }

  /** The bales a recipe line could draw on (its grade, and its component when it names one), oldest first: how many, and the first few. */
  async eligible(actor: BuyerPrincipal, grade: string, component: string | undefined): Promise<EligibleBalesDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const where = this.availableWhere([{ grade, component }]);
      const [total, rows] = await Promise.all([
        tx.bale.count({ where }),
        tx.bale.findMany({ where, orderBy: [{ receivedAt: { sort: "asc", nulls: "last" } }, { barcode: "asc" }], take: 20, select: { id: true, barcode: true, buyerGrade: true, timbGrade: true, component: true, massKg: true, receivedAt: true, currentRowId: true } }),
      ]);
      const labels = await this.componentLabels(tx);
      const rowIds = [...new Set(rows.map((r) => r.currentRowId).filter((i): i is string => Boolean(i)))];
      const decks = rowIds.length ? await tx.warehouseRow.findMany({ where: { id: { in: rowIds } }, select: { id: true, code: true, bay: { select: { code: true } } } }) : [];
      const deckById = new Map(decks.map((d) => [d.id, d]));
      return {
        total,
        bales: rows.map((r) => {
          const deck = r.currentRowId ? deckById.get(r.currentRowId) : undefined;
          return { id: r.id, barcode: r.barcode, grade: r.buyerGrade, timbGrade: r.timbGrade, componentName: r.component ? (labels.get(componentKey(r.component)) ?? r.component) : null, massKg: r.massKg.toString(), receivedAt: iso(r.receivedAt), deckCode: deck?.code ?? null, bayCode: deck?.bay.code ?? null };
        }),
      };
    });
  }

  async list(actor: BuyerPrincipal, q: BlendQuery) {
    const db = this.prisma.forOrganisation(actor.organisationId);
    const where: Prisma.BlendWhereInput = {
      status: q.status,
      ...(q.search ? { OR: [{ reference: { contains: q.search, mode: "insensitive" } }, { name: { contains: q.search, mode: "insensitive" } }, { company: { name: { contains: q.search, mode: "insensitive" } } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      db.blend.findMany({ where, include: { company: { select: { id: true, name: true } }, lines: { select: { bales: true } } }, orderBy: orderBy(q, ["createdAt", "reference", "status"] as const, "createdAt"), ...pageArgs(q) }),
      db.blend.count({ where }),
    ]);
    const names = await this.prisma.tenantTransaction(actor.organisationId, (tx) => this.names(tx, rows.map((r) => r.createdById)));
    const items: BlendListItemDto[] = rows.map((r) => ({
      id: r.id,
      reference: r.reference,
      name: r.name,
      processingCompany: r.company,
      status: r.status as BlendStatus,
      totalBales: r.lines.reduce((n, l) => n + l.bales, 0),
      createdAt: r.createdAt.toISOString(),
      createdByName: names.get(r.createdById) ?? null,
      approvedAt: iso(r.approvedAt),
    }));
    return toPage(items, total, q);
  }

  get(actor: BuyerPrincipal, id: string): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, (tx) => this.view(tx, id));
  }

  private async load(tx: TenantTx, id: string): Promise<Row> {
    const row = await tx.blend.findUnique({ where: { id }, include: { company: { select: { id: true, name: true } }, lines: { orderBy: [{ position: "asc" }, { grade: "asc" }] }, dispatch: { select: { id: true, reference: true } } } });
    if (!row) throw AppError.notFound("Blend");
    return row;
  }

  /** Active reservations with the bale and where it is, in picking order. */
  private async reservationsOf(tx: TenantTx, blendId: string): Promise<BlendReservationDto[]> {
    const held = await tx.blendReservation.findMany({ where: { blendId, ...ACTIVE }, include: { bale: { select: { id: true, barcode: true, buyerGrade: true, component: true, growerNo: true, lotNo: true, massKg: true, currentRowId: true } } } });
    const labels = await this.componentLabels(tx);
    const rowIds = [...new Set(held.map((r) => r.bale.currentRowId).filter((i): i is string => Boolean(i)))];
    const decks = rowIds.length ? await tx.warehouseRow.findMany({ where: { id: { in: rowIds } }, select: { id: true, code: true, palletLabel: true, bay: { select: { code: true } } } }) : [];
    const deckById = new Map(decks.map((d) => [d.id, d]));
    const names = await this.names(tx, held.map((r) => r.collectedById));
    const dtos = held.map((r): BlendReservationDto => {
      const deck = r.bale.currentRowId ? deckById.get(r.bale.currentRowId) : undefined;
      return {
        id: r.id,
        lineId: r.blendLineId,
        baleId: r.baleId,
        barcode: r.bale.barcode,
        grade: r.bale.buyerGrade,
        componentName: r.bale.component ? (labels.get(componentKey(r.bale.component)) ?? r.bale.component) : null,
        growerNo: r.bale.growerNo,
        lotNo: r.bale.lotNo,
        massKg: r.bale.massKg.toString(),
        deckCode: deck?.code ?? null,
        bayCode: deck?.bay.code ?? null,
        palletLabel: deck?.palletLabel ?? null,
        collected: r.collectedAt !== null,
        collectedAt: iso(r.collectedAt),
        collectedByName: r.collectedById ? (names.get(r.collectedById) ?? null) : null,
      };
    });
    return sortForPicking(dtos);
  }

  private async view(tx: TenantTx, id: string): Promise<BlendDto> {
    const b = await this.load(tx, id);
    const reservations = await this.reservationsOf(tx, id);
    const names = await this.names(tx, [b.createdById, b.approvedById]);
    const labels = await this.componentLabels(tx);
    const lines: BlendLineDto[] = b.lines.map((l) => {
      const mine = reservations.filter((r) => r.lineId === l.id);
      return { id: l.id, grade: l.grade, component: l.component, componentName: l.component ? (labels.get(componentKey(l.component)) ?? l.component) : null, bales: l.bales, reserved: mine.length, collected: mine.filter((r) => r.collected).length };
    });
    return {
      id: b.id,
      reference: b.reference,
      name: b.name,
      processingCompany: b.company,
      status: b.status as BlendStatus,
      totalBales: b.lines.reduce((n, l) => n + l.bales, 0),
      createdAt: b.createdAt.toISOString(),
      createdByName: names.get(b.createdById) ?? null,
      approvedAt: iso(b.approvedAt),
      notes: b.notes,
      lines,
      reservations,
      progress: collectionProgress(reservations),
      submittedAt: iso(b.submittedAt),
      approvedByName: b.approvedById ? (names.get(b.approvedById) ?? null) : null,
      approvalNote: b.approvalNote,
      selfApproved: b.selfApproved,
      sentBackNote: b.sentBackNote,
      pickingPrintedAt: iso(b.pickingPrintedAt),
      collectedAt: iso(b.collectedAt),
      dispatchedAt: iso(b.dispatchedAt),
      dispatch: b.dispatch,
      cancelledAt: iso(b.cancelledAt),
      cancelReason: b.cancelReason,
    };
  }

  private async record(tx: TenantTx, actor: BuyerPrincipal, action: string, b: { id: string; reference: string }, previous: unknown, next: unknown, meta: RequestMeta, reason?: string | null) {
    await this.audit.record(tx, actor, { action, entityType: "Blend", entityId: b.id, entityRef: b.reference, previous, next, reason: reason ?? null, organisationId: actor.organisationId }, meta);
  }

  /** The blend, after checking the action is allowed in its status. */
  private async guard(tx: TenantTx, id: string, action: BlendAction): Promise<Row> {
    const b = await this.load(tx, id);
    const verdict = checkBlendTransition(action, b.status as BlendStatus);
    if (!verdict.ok) throw refuse(verdict);
    return b;
  }

  /** ONE conditional update: the blend must still be in `from`. A second person acting at the same moment finds it changed. */
  private async claim(tx: TenantTx, id: string, from: BlendStatus[], data: Prisma.BlendUncheckedUpdateManyInput) {
    // `updatedAt` is always written: an update with nothing to change runs no SQL and would report count 0 ("someone else changed it").
    const claimed = await tx.blend.updateMany({ where: { id, status: { in: from } }, data: { ...data, updatedAt: new Date() } });
    if (claimed.count !== 1) throw AppError.conflict("BLEND_CHANGED", "Someone else changed this blend: reload and try again");
  }

  // ── the recipe ────────────────────────────────────────────────────────
  private async requireCompany(tx: TenantTx, id: string) {
    const company = await tx.processingCompany.findUnique({ where: { id } });
    if (!company) throw AppError.notFound("Processing company");
    if (!company.active) throw AppError.conflict("PROCESSING_COMPANY_INACTIVE", "That processing company is inactive");
    return company;
  }

  async create(actor: BuyerPrincipal, input: CreateBlendInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      await this.requireCompany(tx, input.processingCompanyId);
      await this.requireComponents(tx, actor.organisationId, input.lines);
      const year = new Date().getUTCFullYear();
      const n = await nextSequence(tx, actor.organisationId, `BLD-${year}`);
      const org = await tx.buyerOrganisation.findUniqueOrThrow({ where: { id: actor.organisationId } });
      const reference = formatReference("BLD", org.code, year, n);
      const blend = await tx.blend.create({ data: { buyerOrganisationId: actor.organisationId, reference, name: input.name, processingCompanyId: input.processingCompanyId, notes: input.notes ?? null, createdById: actor.id } });
      await tx.blendLine.createMany({ data: input.lines.map((l, i) => ({ buyerOrganisationId: actor.organisationId, blendId: blend.id, grade: l.grade, component: l.component ?? null, bales: l.bales, position: i })) });
      await this.record(tx, actor, "buyer.blend.created", blend, undefined, { name: input.name, lines: input.lines }, meta);
      return this.view(tx, blend.id);
    }, TX);
  }

  async update(actor: BuyerPrincipal, id: string, input: UpdateBlendInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "edit");
      if (input.processingCompanyId) await this.requireCompany(tx, input.processingCompanyId);
      if (input.lines) await this.requireComponents(tx, actor.organisationId, input.lines);
      await this.claim(tx, id, ["DRAFT"], { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.processingCompanyId ? { processingCompanyId: input.processingCompanyId } : {}), ...(input.notes !== undefined ? { notes: input.notes ?? null } : {}) });
      if (input.lines) {
        await tx.blendLine.deleteMany({ where: { blendId: id } });
        await tx.blendLine.createMany({ data: input.lines.map((l, i) => ({ buyerOrganisationId: actor.organisationId, blendId: id, grade: l.grade, component: l.component ?? null, bales: l.bales, position: i })) });
      }
      await this.record(tx, actor, "buyer.blend.updated", b, { name: b.name, lines: b.lines.map((l) => ({ grade: l.grade, component: l.component, bales: l.bales })) }, { name: input.name, lines: input.lines }, meta);
      return this.view(tx, id);
    }, TX);
  }

  async submit(actor: BuyerPrincipal, id: string, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "submit");
      if (b.lines.length === 0) throw AppError.unprocessable("EMPTY_RECIPE", "Add at least one grade before submitting");
      await this.claim(tx, id, ["DRAFT"], { status: "PENDING_APPROVAL", submittedAt: new Date(), sentBackNote: null });
      await this.record(tx, actor, "buyer.blend.submitted", b, { status: "DRAFT" }, { status: "PENDING_APPROVAL" }, meta);
      return this.view(tx, id);
    }, TX);
  }

  /** The supervisor sends the recipe back to be changed. */
  async reject(actor: BuyerPrincipal, id: string, input: RejectBlendInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "reject");
      await this.claim(tx, id, ["PENDING_APPROVAL"], { status: "DRAFT", sentBackNote: input.note });
      await this.record(tx, actor, "buyer.blend.sent_back", b, { status: "PENDING_APPROVAL" }, { status: "DRAFT", note: input.note }, meta, input.note);
      return this.view(tx, id);
    }, TX);
  }

  async cancel(actor: BuyerPrincipal, id: string, input: CancelBlendInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "cancel");
      await this.claim(tx, id, ["DRAFT", "PENDING_APPROVAL", "APPROVED", "PICKING", "COLLECTED"], { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actor.id, cancelReason: input.reason });
      const freed = await tx.blendReservation.updateMany({ where: { blendId: id, ...ACTIVE }, data: { releasedAt: new Date(), releaseReason: `Blend cancelled: ${input.reason}` } });
      await this.record(tx, actor, "buyer.blend.cancelled", b, { status: b.status }, { status: "CANCELLED", releasedBales: freed.count }, meta, input.reason);
      return this.view(tx, id);
    }, TX);
  }

  // ── approval reserves the oldest bales ────────────────────────────────
  /**
   * Approve the blend: the supervisor signs it off and the system RESERVES, for each grade, the oldest bales in stock. All or nothing: when
   * a grade is short nothing is reserved and every shortage is named. The preparer does not approve their own blend unless nobody else could.
   */
  async approve(actor: BuyerPrincipal, id: string, input: ApproveBlendInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "approve");
      const approvers = await tx.buyerUser.findMany({ where: { active: true, roles: { hasSome: buyerRoleIdsWith("buyer.blend.approve") } }, select: { id: true } });
      const approval = checkBlendApproval({ approverId: actor.id, createdById: b.createdById, eligibleApproverIds: approvers.map((u) => u.id) });
      if (!approval.ok) throw refuse(approval);
      await this.claim(tx, id, ["PENDING_APPROVAL"], { status: "APPROVED", approvedById: actor.id, approvedAt: new Date(), approvalNote: input.note ?? null, selfApproved: approval.selfApproved, sentBackNote: null });

      const candidates = await tx.bale.findMany({ where: this.availableWhere(b.lines.map((l) => ({ grade: l.grade, component: l.component }))), select: { id: true, barcode: true, buyerGrade: true, component: true, receivedAt: true } });
      const stock: StockCandidate[] = candidates.map((c) => ({ id: c.id, barcode: c.barcode, grade: c.buyerGrade, component: c.component, receivedAt: c.receivedAt }));
      const labels = await this.componentLabels(tx);
      const plan = planReservations(b.lines.map((l) => ({ id: l.id, grade: l.grade, component: l.component, componentLabel: l.component ? (labels.get(componentKey(l.component)) ?? l.component) : null, bales: l.bales })), stock);
      if (!plan.ok) throw AppError.conflict("INSUFFICIENT_STOCK", plan.message); // rolls the approval back too: nothing is reserved

      try {
        await tx.blendReservation.createMany({
          data: plan.picks.flatMap((p) => p.baleIds.map((baleId) => ({ buyerOrganisationId: actor.organisationId, blendId: id, blendLineId: p.lineId, baleId, reservedById: actor.id }))),
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw AppError.conflict("RESERVATION_CONFLICT", "Another blend reserved some of these bales at the same moment: approve again");
        throw e;
      }
      const reserved = plan.picks.reduce((n, p) => n + p.baleIds.length, 0);
      await this.record(tx, actor, "buyer.blend.approved", b, { status: "PENDING_APPROVAL" }, { status: "APPROVED", reservedBales: reserved, selfApproved: approval.selfApproved }, meta, input.note ?? null);
      return this.view(tx, id);
    }, TX);
  }

  /** Swap a reserved bale (one that cannot be found, say) for another of the same grade: the one named, or else the next oldest. */
  async swap(actor: BuyerPrincipal, id: string, input: SwapBaleInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "swap");
      const current = await tx.blendReservation.findFirst({ where: { blendId: id, baleId: input.baleId, ...ACTIVE }, include: { bale: { select: { id: true, barcode: true, buyerGrade: true } }, line: { select: { component: true } } } });
      if (!current) throw AppError.notFound("Reserved bale");
      const grade = current.bale.buyerGrade;
      const lineComponent = current.line.component; // the line's component: the replacement must have it too
      const labels = await this.componentLabels(tx);
      const lineComponentLabel = lineComponent ? (labels.get(componentKey(lineComponent)) ?? lineComponent) : null;

      let replacement: { id: string; barcode: string; buyerGrade: string; component: string | null; status: string; currentWarehouseId: string | null; receivedAt: Date | null } | null = null;
      if (input.toBaleId) {
        replacement = await tx.bale.findUnique({ where: { id: input.toBaleId }, select: { id: true, barcode: true, buyerGrade: true, component: true, status: true, currentWarehouseId: true, receivedAt: true } });
        if (!replacement) throw AppError.notFound("Replacement bale");
      } else {
        const pool = await tx.bale.findMany({ where: this.availableWhere([{ grade, component: lineComponent }]), select: { id: true, barcode: true, buyerGrade: true, component: true, status: true, currentWarehouseId: true, receivedAt: true } });
        replacement = oldestFirst(pool.map((p) => ({ ...p, barcode: p.barcode, receivedAt: p.receivedAt })))[0] ?? null;
        if (!replacement) throw AppError.conflict("NO_REPLACEMENT", `There is no other bale of grade ${lineComponentLabel ? `${grade} · ${lineComponentLabel}` : grade} in stock to swap in`);
      }
      const held = await this.ledger.reservationOf(tx, replacement.id);
      const verdict = checkSwap({
        blendStatus: b.status as BlendStatus,
        reservation: { collected: current.collectedAt !== null, released: current.releasedAt !== null, grade, component: lineComponent, componentLabel: lineComponentLabel },
        replacement: { grade: replacement.buyerGrade, component: replacement.component, inStock: replacement.status === "IN_STOCK", onDeck: replacement.currentWarehouseId !== null, reservedBy: held?.reference ?? null },
      });
      if (!verdict.ok) throw refuse(verdict);

      const released = await tx.blendReservation.updateMany({ where: { id: current.id, ...ACTIVE, collectedAt: null }, data: { releasedAt: new Date(), releaseReason: `Swapped for ${replacement.barcode}${input.reason ? `: ${input.reason}` : ""}` } });
      if (released.count !== 1) throw AppError.conflict("BLEND_CHANGED", "Someone else changed this bale: reload and try again");
      try {
        await tx.blendReservation.create({ data: { buyerOrganisationId: actor.organisationId, blendId: id, blendLineId: current.blendLineId, baleId: replacement.id, reservedById: actor.id } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw AppError.conflict("RESERVATION_CONFLICT", "Another blend reserved that bale at the same moment: choose another");
        throw e;
      }
      await this.record(tx, actor, "buyer.blend.bale_swapped", b, { barcode: current.bale.barcode }, { barcode: replacement.barcode }, meta, input.reason ?? null);
      return this.view(tx, id);
    }, TX);
  }

  // ── picking ───────────────────────────────────────────────────────────
  /** The picking instructions as a location-sorted PDF. Printing starts the picking (APPROVED → PICKING) and is recorded. */
  async pickingSheet(actor: BuyerPrincipal, id: string, meta: RequestMeta): Promise<ExportFile> {
    const letterhead = await this.letterheads.forBuyer(actor);
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "print");
      const reservations = await this.reservationsOf(tx, id);
      const names = await this.names(tx, [b.approvedById]);
      const first = b.pickingPrintedAt === null;
      if (first) await tx.blend.updateMany({ where: { id, status: { in: ["APPROVED", "PICKING", "COLLECTED"] } }, data: { pickingPrintedAt: new Date(), pickingPrintedById: actor.id } });
      if (b.status === "APPROVED") await tx.blend.updateMany({ where: { id, status: "APPROVED" }, data: { status: "PICKING" } });
      await this.record(tx, actor, "buyer.blend.picking_printed", b, undefined, { bales: reservations.length, first }, meta);
      const doc = pickingSheetDocument({
        company: actor.organisationName,
        letterhead,
        generatedAt: new Date(),
        generatedBy: actor.name,
        blend: { reference: b.reference, name: b.name, companyName: b.company.name, approvedByName: b.approvedById ? (names.get(b.approvedById) ?? null) : null, approvedAt: b.approvedAt, notes: b.notes },
        // the sheet is built from the reservations as they are NOW, so a reprint shows what is already collected and what is still outstanding
        bales: reservations.map((r) => ({ barcode: r.barcode, grade: r.grade, component: r.componentName, collected: r.collected, growerNo: r.growerNo, lotNo: r.lotNo, massKg: r.massKg, deckCode: r.deckCode, bayCode: r.bayCode, palletLabel: r.palletLabel })),
      });
      return buildExport(doc, "pdf", `picking-instructions_${b.reference}`);
    }, TX);
  }

  /** One scan at the barcode station confirms one bale collected. The refusal says what is wrong (see `checkCollectScan`). */
  async collect(actor: BuyerPrincipal, id: string, input: CollectBaleInput, meta: RequestMeta): Promise<BlendCollectResultDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "collect");
      const checked = checkTicketBarcode(input.barcode);
      const bale = checked.valid ? await tx.bale.findFirst({ where: { barcode: checked.barcode } }) : null;
      const held = bale ? await tx.blendReservation.findFirst({ where: { baleId: bale.id, ...ACTIVE }, include: { blend: { select: { id: true, reference: true } } } }) : null;
      const verdict = checkCollectScan({
        blendStatus: b.status as BlendStatus,
        barcodeValid: checked.valid,
        baleKnown: bale !== null,
        reservation: held ? { forThisBlend: held.blendId === id, otherBlend: held.blendId === id ? null : held.blend.reference, collected: held.collectedAt !== null } : null,
        baleInStock: bale?.status === "IN_STOCK",
      });
      if (!verdict.ok) throw refuse(verdict);
      const claimed = await tx.blendReservation.updateMany({ where: { id: held!.id, ...ACTIVE, collectedAt: null }, data: { collectedAt: new Date(), collectedById: actor.id } });
      if (claimed.count !== 1) throw AppError.conflict("ALREADY_COLLECTED", "That bale was already collected");

      const rows = await tx.blendReservation.findMany({ where: { blendId: id, ...ACTIVE }, select: { collectedAt: true } });
      const progress = collectionProgress(rows.map((r) => ({ collected: r.collectedAt !== null })));
      const status = statusAfterCollection(progress);
      await tx.blend.updateMany({ where: { id, status: { in: ["APPROVED", "PICKING"] } }, data: { status, ...(progress.complete ? { collectedAt: new Date() } : {}) } });
      await this.record(tx, actor, "buyer.blend.bale_collected", b, undefined, { barcode: bale!.barcode, collected: progress.collected, total: progress.total }, meta);
      const deck = bale!.currentRowId ? await tx.warehouseRow.findUnique({ where: { id: bale!.currentRowId }, select: { code: true, bay: { select: { code: true } } } }) : null;
      const labels = await this.componentLabels(tx);
      return { bale: { barcode: bale!.barcode, grade: bale!.buyerGrade, componentName: bale!.component ? (labels.get(componentKey(bale!.component)) ?? bale!.component) : null, deckCode: deck?.code ?? null, bayCode: deck?.bay.code ?? null }, progress, status };
    }, TX);
  }

  /** Take a collection back (the bale was put down, or scanned in error). */
  async uncollect(actor: BuyerPrincipal, id: string, input: UncollectBaleInput, meta: RequestMeta): Promise<BlendDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.guard(tx, id, "uncollect");
      const done = await tx.blendReservation.updateMany({ where: { blendId: id, baleId: input.baleId, ...ACTIVE, collectedAt: { not: null } }, data: { collectedAt: null, collectedById: null } });
      if (done.count !== 1) throw AppError.conflict("NOT_COLLECTED", "That bale has not been collected");
      await tx.blend.updateMany({ where: { id, status: "COLLECTED" }, data: { status: "PICKING", collectedAt: null } });
      await this.record(tx, actor, "buyer.blend.bale_uncollected", b, undefined, { baleId: input.baleId }, meta);
      return this.view(tx, id);
    }, TX);
  }

  // ── to the factory ────────────────────────────────────────────────────
  /**
   * Send the collected blend to the processing factory: one dispatch for all its bales, through the ledger (the bales leave stock), with
   * its dispatch note. The blend's reservations are released and it becomes DISPATCHED.
   */
  async dispatch(actor: BuyerPrincipal, id: string, input: DispatchBlendInput, meta: RequestMeta): Promise<{ blend: BlendDto; dispatch: { id: string; reference: string } }> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const b = await this.load(tx, id);
      const held = await tx.blendReservation.findMany({ where: { blendId: id, ...ACTIVE }, select: { collectedAt: true, baleId: true } });
      const verdict = checkCanDispatch({ status: b.status as BlendStatus, progress: collectionProgress(held.map((r) => ({ collected: r.collectedAt !== null }))) });
      if (!verdict.ok) throw refuse(verdict);
      const company = await this.requireCompany(tx, b.processingCompanyId);
      // take the row lock and refuse a second dispatch BEFORE any stock moves
      await this.claim(tx, id, ["COLLECTED"], { dispatchedAt: new Date(), dispatchedById: actor.id });
      const bales = await tx.bale.findMany({ where: { id: { in: held.map((r) => r.baleId) } } });
      const dispatch = await this.processing.sendBales(tx, actor, { company, dispatchDate: input.dispatchDate ?? harareParts(new Date()).day, reason: `Blend ${b.reference}: ${b.name}`, notes: input.notes ?? null, documentId: null, bales, blendId: id }, meta);
      await tx.blendReservation.updateMany({ where: { blendId: id, ...ACTIVE }, data: { releasedAt: new Date(), releaseReason: `Sent to the factory on ${dispatch.reference}` } });
      await tx.blend.update({ where: { id }, data: { status: "DISPATCHED", dispatchId: dispatch.id } });
      await this.record(tx, actor, "buyer.blend.dispatched", b, { status: "COLLECTED" }, { status: "DISPATCHED", dispatch: dispatch.reference, bales: bales.length }, meta);
      return { blend: await this.view(tx, id), dispatch: { id: dispatch.id, reference: dispatch.reference } };
    }, { timeoutMs: 120_000 });
  }

  /** The dispatch note PDF for a dispatch (a blend's, or a direct one). */
  async dispatchNote(actor: BuyerPrincipal, dispatchId: string): Promise<ExportFile> {
    const letterhead = await this.letterheads.forBuyer(actor);
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const d = await tx.dispatch.findUnique({ where: { id: dispatchId }, include: { company: { select: { name: true } }, bales: { include: { bale: { select: { barcode: true, buyerGrade: true, growerNo: true, lotNo: true } } } }, blend: { select: { reference: true } } } });
      if (!d) throw AppError.notFound("Dispatch");
      const labels = new Map<string, string | null>();
      const lines = [];
      for (const line of d.bales) {
        const key = `${line.sourceWarehouseId}/${line.sourceBayId}/${line.sourceRowId}`;
        if (!labels.has(key)) labels.set(key, await this.ledger.labelFor(tx, { warehouseId: line.sourceWarehouseId, bayId: line.sourceBayId, rowId: line.sourceRowId }));
        lines.push({ barcode: line.bale.barcode, grade: line.bale.buyerGrade, growerNo: line.bale.growerNo, lotNo: line.bale.lotNo, massKg: line.massKgAtDispatch.toString(), from: labels.get(key) ?? null });
      }
      const doc = dispatchNoteDocument({
        company: actor.organisationName,
        letterhead,
        generatedAt: new Date(),
        generatedBy: actor.name,
        dispatch: { reference: d.reference, date: d.dispatchDate.toISOString().slice(0, 10), reason: d.reason, companyName: d.company.name, blendReference: d.blend?.reference ?? null, notes: d.notes },
        bales: lines,
      });
      return buildExport(doc, "pdf", `dispatch-note_${d.reference}`);
    });
  }
}
