import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type {
  CartonArrangeAllResultDto,
  CartonDto,
  CartonScanResultDto,
  CartonStatus,
  CartonStockDto,
  ProcessingReconciliationDto,
  ReceiptDto,
  ReceiptListItemDto,
} from "@tobacco/shared";
import {
  buildCartonBarcode,
  checkCanCloseDispatch,
  checkCartonBarcode,
  checkCartonScan,
  distributeMass,
  gradeKey,
  groupByGrade,
  MAX_CARTON_SERIAL,
  reconcileMass,
  receiptProgress,
  sumKg,
  type ArrangeCartonsInput,
  type CancelReceiptInput,
  type CartonQuery,
  type CloseDispatchInput,
  type CreateReceiptInput,
  type ReceiptQuery,
  type ScanCartonInput,
} from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { RequestMeta } from "../../common/decorators";
import type { ExportFile } from "../../common/export";
import { orderBy, pageArgs, toPage } from "../../common/pagination";
import type { BuyerPrincipal } from "../../common/principal";
import { formatReference, nextSequence, nextSequenceBlock } from "../../common/reference";
import { PrismaService, type TenantTx } from "../../database/prisma.service";
import { AuditService } from "../audit/audit.service";
import { DeckArranger } from "../ledger/deck-arranger.service";
import { LedgerService, makeLedgerCtx } from "../ledger/ledger.service";
import { cartonLabelsPdf } from "./carton-labels";

/**
 * Processed tobacco in cartons. The factory returns processed tobacco against a dispatch: a RECEIPT is declared (per processed grade, how many
 * cartons and how many kg), the system gives every carton its own barcode and prints the label sheet, staff stick the labels on and SCAN each
 * carton, which puts it on a deck in a processed warehouse (grade stays together, overflow to the next deck: the same rules as the dry-stock
 * decks). A dispatch's mass reconciliation compares what was sent with what came back. The rules are pure (`@tobacco/validation` carton.ts).
 *
 * Concurrency: a carton is stored by ONE conditional update (EXPECTED → IN_STOCK), so it cannot be stored twice; the deck arranger locks the
 * decks before it reads their load, so two people scanning cannot overfill a deck or mix two grades on it.
 */
const TX = { timeoutMs: 60_000 } as const;
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
const kg = (d: Prisma.Decimal | null | undefined) => (d ?? new Prisma.Decimal(0)).toFixed(1);

const refuse = (v: { ok: false; code: string; message: string }) =>
  v.code === "INVALID_BARCODE" || v.code === "UNKNOWN_CARTON" ? AppError.unprocessable(v.code, v.message) : AppError.conflict(v.code, v.message);

type CartonRow = Prisma.CartonGetPayload<{ include: { receipt: { select: { id: true; reference: true } }; dispatch: { select: { id: true; reference: true } } } }>;

@Injectable()
export class CartonsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(DeckArranger) private readonly arranger: DeckArranger,
  ) {}

  // ── reads ─────────────────────────────────────────────────────────────
  private async names(tx: TenantTx, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
    if (!wanted.length) return new Map();
    return new Map((await tx.buyerUser.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  }

  private async cartonDtos(tx: TenantTx, rows: CartonRow[]): Promise<CartonDto[]> {
    const rowIds = [...new Set(rows.map((c) => c.currentRowId).filter((i): i is string => Boolean(i)))];
    const whIds = [...new Set(rows.map((c) => c.currentWarehouseId).filter((i): i is string => Boolean(i)))];
    const [decks, warehouses] = await Promise.all([
      rowIds.length ? tx.warehouseRow.findMany({ where: { id: { in: rowIds } }, select: { id: true, code: true, palletLabel: true, bay: { select: { code: true } } } }) : [],
      whIds.length ? tx.warehouse.findMany({ where: { id: { in: whIds } }, select: { id: true, name: true } }) : [],
    ]);
    const deckById = new Map(decks.map((d) => [d.id, d]));
    const whById = new Map(warehouses.map((w) => [w.id, w]));
    return rows.map((c) => {
      const deck = c.currentRowId ? deckById.get(c.currentRowId) : undefined;
      return {
        id: c.id,
        barcode: c.barcode,
        grade: c.grade,
        massKg: kg(c.massKg),
        status: c.status as CartonStatus,
        receipt: c.receipt,
        dispatch: c.dispatch,
        warehouse: c.currentWarehouseId ? (whById.get(c.currentWarehouseId) ?? null) : null,
        deckCode: deck?.code ?? null,
        bayCode: deck?.bay.code ?? null,
        palletLabel: deck?.palletLabel ?? null,
        storedAt: iso(c.storedAt),
        labelPrintedAt: iso(c.labelPrintedAt),
      };
    });
  }

  private readonly cartonInclude = { receipt: { select: { id: true, reference: true } }, dispatch: { select: { id: true, reference: true } } } as const;

  private async receiptRow(tx: TenantTx, id: string) {
    const r = await tx.processingReturn.findUnique({ where: { id }, include: { dispatch: { select: { id: true, reference: true, company: { select: { id: true, name: true } } } } } });
    if (!r || r.kind !== "CARTONS") throw AppError.notFound("Receipt");
    return r;
  }

  async getReceipt(actor: BuyerPrincipal, id: string): Promise<ReceiptDto> {
    return this.prisma.tenantTransaction(actor.organisationId, (tx) => this.viewReceipt(tx, id));
  }

  private async viewReceipt(tx: TenantTx, id: string): Promise<ReceiptDto> {
    const r = await this.receiptRow(tx, id);
    const cartons = await tx.carton.findMany({ where: { returnId: id }, include: this.cartonInclude, orderBy: { serial: "asc" } });
    const dtos = await this.cartonDtos(tx, cartons);
    const warehouse = r.warehouseId ? await tx.warehouse.findUnique({ where: { id: r.warehouseId }, select: { id: true, code: true, name: true } }) : null;
    const names = await this.names(tx, [r.startedById]);
    const lines = groupByGrade(dtos).map((g) => ({ grade: g.grade, cartons: g.cartons, massKg: g.massKg, stored: g.items.filter((c) => c.status === "IN_STOCK").length }));
    return {
      id: r.id,
      reference: r.reference,
      dispatch: { id: r.dispatch.id, reference: r.dispatch.reference },
      processingCompany: r.dispatch.company,
      status: r.status,
      cartons: dtos.length,
      stored: dtos.filter((c) => c.status === "IN_STOCK").length,
      massKg: sumKg(dtos.map((c) => c.massKg)),
      startedAt: r.startedAt.toISOString(),
      startedByName: names.get(r.startedById) ?? null,
      notes: r.notes,
      warehouse,
      lines,
      cartonList: dtos,
      progress: receiptProgress(dtos),
      confirmedAt: iso(r.confirmedAt),
      labelsPrintedAt: dtos.map((c) => c.labelPrintedAt).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null,
    };
  }

  async listReceipts(actor: BuyerPrincipal, q: ReceiptQuery) {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const where: Prisma.ProcessingReturnWhereInput = {
        kind: "CARTONS",
        status: q.status,
        dispatchId: q.dispatchId,
        ...(q.search ? { OR: [{ reference: { contains: q.search, mode: "insensitive" } }, { dispatch: { reference: { contains: q.search, mode: "insensitive" } } }, { dispatch: { company: { name: { contains: q.search, mode: "insensitive" } } } }] } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.processingReturn.findMany({ where, include: { dispatch: { select: { id: true, reference: true, company: { select: { id: true, name: true } } } } }, orderBy: orderBy(q, ["startedAt", "reference", "status"] as const, "startedAt"), ...pageArgs(q) }),
        tx.processingReturn.count({ where }),
      ]);
      const ids = rows.map((r) => r.id);
      const grouped = ids.length ? await tx.carton.groupBy({ by: ["returnId", "status"], where: { returnId: { in: ids } }, _count: { _all: true }, _sum: { massKg: true } }) : [];
      const names = await this.names(tx, rows.map((r) => r.startedById));
      const items: ReceiptListItemDto[] = rows.map((r) => {
        const mine = grouped.filter((g) => g.returnId === r.id);
        return {
          id: r.id,
          reference: r.reference,
          dispatch: { id: r.dispatch.id, reference: r.dispatch.reference },
          processingCompany: r.dispatch.company,
          status: r.status,
          cartons: mine.reduce((n, g) => n + g._count._all, 0),
          stored: mine.filter((g) => g.status === "IN_STOCK").reduce((n, g) => n + g._count._all, 0),
          massKg: kg(mine.reduce((s, g) => s.plus(g._sum.massKg ?? 0), new Prisma.Decimal(0))),
          startedAt: r.startedAt.toISOString(),
          startedByName: names.get(r.startedById) ?? null,
        };
      });
      return toPage(items, total, q);
    });
  }

  // ── receive ───────────────────────────────────────────────────────────
  /**
   * Declare what came back from the factory: the processed warehouse and, per processed grade, how many cartons and how many kg. Every carton
   * gets its own barcode now (one reserved block of numbers), so the label sheet can be printed straight away.
   */
  async createReceipt(actor: BuyerPrincipal, input: CreateReceiptInput, meta: RequestMeta): Promise<ReceiptDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const dispatch = await tx.dispatch.findUnique({ where: { id: input.dispatchId }, select: { id: true, reference: true, status: true } });
      if (!dispatch) throw AppError.notFound("Dispatch");
      if (dispatch.status === "CLOSED") throw AppError.conflict("DISPATCH_CLOSED", "This dispatch is closed: nothing more can be received against it");
      const warehouse = await tx.warehouse.findUnique({ where: { id: input.warehouseId } });
      if (!warehouse || !warehouse.active) throw AppError.unprocessable("INVALID_LOCATION", "Choose an active processed warehouse");
      if (warehouse.kind !== "PROCESSING") throw AppError.unprocessable("WRONG_WAREHOUSE_KIND", "Processed cartons are received into a processed warehouse");

      const total = input.lines.reduce((n, l) => n + l.cartons, 0);
      const first = await nextSequenceBlock(tx, actor.organisationId, "CARTON", total);
      if (first + total - 1 > MAX_CARTON_SERIAL) throw AppError.conflict("CARTON_SERIALS_EXHAUSTED", "This company has used every carton barcode number");
      const year = new Date().getUTCFullYear();
      const org = await tx.buyerOrganisation.findUniqueOrThrow({ where: { id: actor.organisationId } });
      const n = await nextSequence(tx, actor.organisationId, `RET-${year}`);
      const receipt = await tx.processingReturn.create({ data: { buyerOrganisationId: actor.organisationId, dispatchId: dispatch.id, reference: formatReference("RET", org.code, year, n), startedById: actor.id, notes: input.notes ?? null, kind: "CARTONS", warehouseId: warehouse.id } });

      let serial = first;
      const data: Prisma.CartonCreateManyInput[] = [];
      for (const line of input.lines) {
        for (const massKg of distributeMass(line.massKg, line.cartons)) {
          data.push({ buyerOrganisationId: actor.organisationId, barcode: buildCartonBarcode(serial), serial, returnId: receipt.id, dispatchId: dispatch.id, grade: line.grade, massKg, createdById: actor.id });
          serial += 1;
        }
      }
      await tx.carton.createMany({ data });
      await this.audit.record(tx, actor, { action: "processing.receipt.created", entityType: "ProcessingReturn", entityId: receipt.id, entityRef: receipt.reference, next: { dispatch: dispatch.reference, warehouse: warehouse.name, cartons: total, lines: input.lines }, organisationId: actor.organisationId }, meta);
      return this.viewReceipt(tx, receipt.id);
    }, { timeoutMs: 120_000 });
  }

  /** Withdraw a receipt before any carton is on a deck: its cartons (and their barcodes) are discarded. */
  async cancelReceipt(actor: BuyerPrincipal, id: string, input: CancelReceiptInput, meta: RequestMeta): Promise<ReceiptDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const r = await this.receiptRow(tx, id);
      if (r.status !== "OPEN") throw AppError.conflict("RECEIPT_CLOSED", "Only a receipt that is still open can be cancelled");
      if ((await tx.carton.count({ where: { returnId: id, status: { not: "EXPECTED" } } })) > 0) throw AppError.conflict("CARTONS_STORED", "Some cartons are already on a deck: a receipt with stored cartons cannot be cancelled");
      const claimed = await tx.processingReturn.updateMany({ where: { id, status: "OPEN" }, data: { status: "CANCELLED", notes: `${r.notes ? `${r.notes}\n` : ""}Cancelled: ${input.reason}` } });
      if (claimed.count !== 1) throw AppError.conflict("RECEIPT_CHANGED", "Someone else changed this receipt: reload and try again");
      const gone = await tx.carton.deleteMany({ where: { returnId: id, status: "EXPECTED" } });
      await this.audit.record(tx, actor, { action: "processing.receipt.cancelled", entityType: "ProcessingReturn", entityId: id, entityRef: r.reference, next: { discardedCartons: gone.count }, reason: input.reason, organisationId: actor.organisationId }, meta);
      return this.viewReceipt(tx, id);
    }, TX);
  }

  /** The label sheet: A4 pages of 21 labels, one per carton, each with its Code 39 barcode. Printing is recorded. */
  async labels(actor: BuyerPrincipal, id: string, meta: RequestMeta): Promise<ExportFile> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const r = await this.receiptRow(tx, id);
      if (r.status === "CANCELLED") throw AppError.conflict("RECEIPT_CLOSED", "This receipt was cancelled");
      const cartons = await tx.carton.findMany({ where: { returnId: id }, orderBy: { serial: "asc" } });
      await tx.carton.updateMany({ where: { returnId: id, labelPrintedAt: null }, data: { labelPrintedAt: new Date() } });
      await this.audit.record(tx, actor, { action: "processing.receipt.labels_printed", entityType: "ProcessingReturn", entityId: id, entityRef: r.reference, next: { cartons: cartons.length }, organisationId: actor.organisationId }, meta);
      const data = await cartonLabelsPdf({
        company: actor.organisationName,
        generatedAt: new Date(),
        labels: cartons.map((c, i) => ({ barcode: c.barcode, grade: c.grade, massKg: kg(c.massKg), reference: r.reference, position: i + 1, total: cartons.length })),
      });
      return { data, filename: `carton-labels_${r.reference}.pdf`, mimeType: "application/pdf" };
    }, TX);
  }

  // ── store on decks ────────────────────────────────────────────────────
  /** Once every carton of an open receipt is on a deck the receipt is complete; the dispatch has then been (partly) returned. */
  private async completeIfDone(tx: TenantTx, actor: BuyerPrincipal, receiptId: string, dispatchId: string): Promise<boolean> {
    const progress = receiptProgress(await tx.carton.findMany({ where: { returnId: receiptId }, select: { status: true } }));
    if (!progress.complete) return false;
    await tx.processingReturn.updateMany({ where: { id: receiptId, status: "OPEN" }, data: { status: "CONFIRMED", confirmedById: actor.id, confirmedAt: new Date() } });
    await tx.dispatch.updateMany({ where: { id: dispatchId, status: "DISPATCHED" }, data: { status: "PARTIALLY_RETURNED" } });
    return true;
  }

  /** Scan ONE carton: it goes on the deck its processed grade belongs on (or the deck the worker chose) and its weight may be corrected. */
  async scan(actor: BuyerPrincipal, id: string, input: ScanCartonInput, meta: RequestMeta): Promise<CartonScanResultDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const r = await this.receiptRow(tx, id);
      const checked = checkCartonBarcode(input.barcode);
      const carton = checked.valid ? await tx.carton.findFirst({ where: { barcode: checked.barcode }, include: { receipt: { select: { id: true, reference: true } } } }) : null;
      const verdict = checkCartonScan({
        receiptOpen: r.status === "OPEN",
        barcodeValid: checked.valid,
        known: carton !== null,
        belongsHere: carton?.returnId === id,
        otherReceipt: carton && carton.returnId !== id ? carton.receipt.reference : null,
        cartonStatus: (carton?.status ?? null) as CartonStatus | null,
      });
      if (!verdict.ok) throw refuse(verdict);
      const ctx = makeLedgerCtx(tx, actor);
      const ref = { type: "RETURN" as const, id: r.id, label: r.reference };
      const reason = "Processed carton stored on a deck";
      const item = { id: carton!.id, barcode: carton!.barcode, buyerGrade: carton!.grade };
      const scope = { warehouseId: r.warehouseId!, kind: "PROCESSING" as const, ref, reason, place: (c: { id: string; barcode: string }, location: Parameters<LedgerService["storeCarton"]>[2]) => this.ledger.storeCarton(ctx, c, location, { reason, ref, massKg: input.massKg }) };
      const placement = input.rowId ? await this.arranger.arrangeOnto(ctx, item, input.rowId, scope) : (await this.arranger.arrange(ctx, [item], scope))[0]!;
      await this.audit.record(tx, actor, { action: "processing.carton.stored", entityType: "Carton", entityId: carton!.id, entityRef: carton!.barcode, next: { deck: placement.deck.code, bay: placement.deck.bayCode, grade: placement.grade, overflow: placement.overflow, chosen: Boolean(input.rowId), massKg: input.massKg ?? null }, organisationId: actor.organisationId }, meta);
      const complete = await this.completeIfDone(tx, actor, id, r.dispatchId);
      const progress = receiptProgress(await tx.carton.findMany({ where: { returnId: id }, select: { status: true } }));
      return { placement: { barcode: carton!.barcode, grade: placement.grade, deck: placement.deck, kind: placement.kind, overflow: placement.overflow, count: placement.count, capacity: placement.capacity }, progress, complete };
    }, TX);
  }

  /** Arrange every carton still waiting, by grade (a grade fills one deck, then the next). All or nothing. */
  async arrangeAll(actor: BuyerPrincipal, id: string, input: ArrangeCartonsInput, meta: RequestMeta): Promise<CartonArrangeAllResultDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const r = await this.receiptRow(tx, id);
      if (r.status !== "OPEN") throw AppError.conflict("RECEIPT_CLOSED", "This receipt is complete or cancelled");
      const waiting = await tx.carton.findMany({ where: { returnId: id, status: "EXPECTED" }, select: { id: true, barcode: true, grade: true } });
      const ctx = makeLedgerCtx(tx, actor);
      const ref = { type: "RETURN" as const, id: r.id, label: r.reference };
      const reason = "Processed cartons arranged on decks by grade";
      const placements = await this.arranger.arrange(ctx, waiting.map((c) => ({ id: c.id, barcode: c.barcode, buyerGrade: c.grade })), {
        warehouseId: r.warehouseId!,
        kind: "PROCESSING",
        bayId: input.bayId,
        startingRowId: input.startingRowId,
        ref,
        reason,
        place: (c, location) => this.ledger.storeCarton(ctx, c, location, { reason, ref }),
      });
      const decksUsed = [...new Set(placements.map((p) => `${p.deck.bayCode}/${p.deck.code}`))];
      await this.audit.record(tx, actor, { action: "processing.receipt.arranged", entityType: "ProcessingReturn", entityId: id, entityRef: r.reference, next: { arranged: placements.length, decks: decksUsed.slice(0, 50) }, organisationId: actor.organisationId }, meta);
      const complete = await this.completeIfDone(tx, actor, id, r.dispatchId);
      return { arranged: placements.length, decksUsed, complete };
    }, { timeoutMs: 120_000 });
  }

  // ── what was sent against what came back ──────────────────────────────
  private async reconciliations(tx: TenantTx, dispatchIds: string[]): Promise<Map<string, ProcessingReconciliationDto>> {
    const dispatches = await tx.dispatch.findMany({ where: { id: { in: dispatchIds } }, include: { company: { select: { id: true, name: true } }, blend: { select: { reference: true } } } });
    const [byStatus, receipts] = await Promise.all([
      tx.carton.groupBy({ by: ["dispatchId", "status"], where: { dispatchId: { in: dispatchIds } }, _count: { _all: true }, _sum: { massKg: true } }),
      tx.processingReturn.groupBy({ by: ["dispatchId"], where: { dispatchId: { in: dispatchIds }, kind: "CARTONS", status: { not: "CANCELLED" } }, _count: { _all: true } }),
    ]);
    const out = new Map<string, ProcessingReconciliationDto>();
    for (const d of dispatches) {
      const mine = byStatus.filter((g) => g.dispatchId === d.id);
      const arrived = mine.filter((g) => g.status === "IN_STOCK" || g.status === "DISPATCHED");
      const returnedKg = kg(arrived.reduce((s, g) => s.plus(g._sum.massKg ?? 0), new Prisma.Decimal(0)));
      const sentKg = kg(d.totalMassKg);
      const mass = reconcileMass({ sentKg, returnedKg });
      out.set(d.id, {
        dispatch: { id: d.id, reference: d.reference, date: d.dispatchDate.toISOString().slice(0, 10), status: d.status },
        processingCompany: d.company,
        blendReference: d.blend?.reference ?? null,
        sentBales: d.totalBales,
        sentKg,
        receipts: receipts.find((g) => g.dispatchId === d.id)?._count._all ?? 0,
        cartons: mine.reduce((n, g) => n + g._count._all, 0),
        unstoredCartons: mine.filter((g) => g.status === "EXPECTED").reduce((n, g) => n + g._count._all, 0),
        returnedKg,
        lossKg: mass.lossKg,
        lossPct: mass.lossPct,
        yieldPct: mass.yieldPct,
        closedAt: iso(d.closedAt),
        closeExplanation: d.closeExplanation,
      });
    }
    return out;
  }

  async reconciliation(actor: BuyerPrincipal, dispatchId: string): Promise<ProcessingReconciliationDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const one = (await this.reconciliations(tx, [dispatchId])).get(dispatchId);
      if (!one) throw AppError.notFound("Dispatch");
      return one;
    });
  }

  async listReconciliations(actor: BuyerPrincipal, q: { page: number; pageSize: number; search?: string }) {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const where: Prisma.DispatchWhereInput = q.search ? { OR: [{ reference: { contains: q.search, mode: "insensitive" } }, { company: { name: { contains: q.search, mode: "insensitive" } } }] } : {};
      const [rows, total] = await Promise.all([tx.dispatch.findMany({ where, select: { id: true }, orderBy: [{ dispatchDate: "desc" }, { id: "asc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }), tx.dispatch.count({ where })]);
      const map = await this.reconciliations(tx, rows.map((r) => r.id));
      return toPage(rows.map((r) => map.get(r.id)!).filter(Boolean), total, q as Parameters<typeof toPage>[2]);
    });
  }

  /** Close a dispatch as fully processed: its bales are now accounted for by the cartons that came back. Needs a receipt and an explanation. */
  async closeDispatch(actor: BuyerPrincipal, dispatchId: string, input: CloseDispatchInput, meta: RequestMeta): Promise<ProcessingReconciliationDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const d = await tx.dispatch.findUnique({ where: { id: dispatchId } });
      if (!d) throw AppError.notFound("Dispatch");
      const [confirmed, open] = await Promise.all([
        tx.processingReturn.count({ where: { dispatchId, kind: "CARTONS", status: "CONFIRMED" } }),
        tx.processingReturn.count({ where: { dispatchId, kind: "CARTONS", status: "OPEN" } }),
      ]);
      const verdict = checkCanCloseDispatch({ dispatchStatus: d.status, confirmedReceipts: confirmed, openReceipts: open });
      if (!verdict.ok) throw refuse(verdict);
      const before = (await this.reconciliations(tx, [dispatchId])).get(dispatchId)!;
      const claimed = await tx.dispatch.updateMany({ where: { id: dispatchId, status: { not: "CLOSED" } }, data: { status: "CLOSED", closedAt: new Date(), closedById: actor.id, closeExplanation: input.explanation } });
      if (claimed.count !== 1) throw AppError.conflict("DISPATCH_CLOSED", "This dispatch is already closed");
      const replaced = await tx.dispatchBale.updateMany({ where: { dispatchId, status: "OUTSTANDING" }, data: { status: "REPLACED" } }); // the cartons replace the bales
      await this.audit.record(tx, actor, { action: "processing.dispatch.closed", entityType: "Dispatch", entityId: dispatchId, entityRef: d.reference, next: { sentKg: before.sentKg, returnedKg: before.returnedKg, lossKg: before.lossKg, lossPct: before.lossPct, balesAccountedFor: replaced.count }, reason: input.explanation, organisationId: actor.organisationId }, meta);
      return (await this.reconciliations(tx, [dispatchId])).get(dispatchId)!;
    }, TX);
  }

  // ── processed stock ───────────────────────────────────────────────────
  async listCartons(actor: BuyerPrincipal, q: CartonQuery) {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const where: Prisma.CartonWhereInput = {
        currentWarehouseId: q.warehouseId,
        status: q.status,
        returnId: q.receiptId,
        ...(q.grade ? { grade: { equals: q.grade, mode: "insensitive" } } : {}),
        ...(q.search ? { OR: [{ barcode: { contains: q.search } }, { grade: { contains: q.search, mode: "insensitive" } }, { receipt: { reference: { contains: q.search, mode: "insensitive" } } }] } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.carton.findMany({ where, include: this.cartonInclude, orderBy: orderBy(q, ["serial", "grade", "massKg", "storedAt"] as const, "serial"), ...pageArgs(q) }),
        tx.carton.count({ where }),
      ]);
      return toPage(await this.cartonDtos(tx, rows), total, q);
    });
  }

  /** Cartons in stock by processed grade (case-insensitive), optionally for one warehouse. */
  async stockByGrade(actor: BuyerPrincipal, warehouseId?: string): Promise<CartonStockDto[]> {
    const grouped = await this.prisma.forOrganisation(actor.organisationId).carton.groupBy({ by: ["grade"], where: { status: "IN_STOCK", currentWarehouseId: warehouseId }, _count: { _all: true }, _sum: { massKg: true } });
    const merged = new Map<string, { grade: string; cartons: number; kg: Prisma.Decimal }>();
    for (const g of grouped) {
      const have = merged.get(gradeKey(g.grade));
      if (have) { have.cartons += g._count._all; have.kg = have.kg.plus(g._sum.massKg ?? 0); }
      else merged.set(gradeKey(g.grade), { grade: g.grade, cartons: g._count._all, kg: new Prisma.Decimal(g._sum.massKg ?? 0) });
    }
    return [...merged.values()].sort((a, b) => gradeKey(a.grade).localeCompare(gradeKey(b.grade))).map((g) => ({ grade: g.grade, cartons: g.cartons, massKg: kg(g.kg) }));
  }
}
