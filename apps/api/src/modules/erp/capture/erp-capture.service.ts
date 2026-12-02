import { Inject, Injectable } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import {
  applyBuying,
  applyClassification,
  captureChanges,
  captureOutcome,
  ticketOrder,
  type AllDetailsBody,
  type BuyingBody,
  type CaptureFieldResult,
  type CaptureState,
  type ClassificationBody,
  type LookupBaleBody,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService, type Tx } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { fail } from "../common/erp-error";
import { assertSellingPoint } from "../common/selling-point";

/**
 * Data capture (Manual 06): classification (TIMB grade/reason + hessian owner) and e-Buying (buyer, buyer grade, price, sale code).
 * Server side of apps/web/src/mock/domain/data-capture.ts. Each field is validated SEPARATELY and saved or rejected on its own — "an
 * invalid buyer grade isn't saved, but a valid price on the same form is" — so a save returns per-field results instead of failing.
 * The per-field rules are the pure `applyClassification` / `applyBuying` (`@tobacco/validation`).
 *
 * What the mock could not do: the sale row is locked while a bale's details change, so a capture can never slip in after the sale was
 * balanced; selling-point scope is enforced. The audit row records only the fields this save changed (plus a price it saved), so
 * "who captured the price" (UQ-21) is answerable from the audit trail.
 */
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

type Db = Pick<PrismaClient, "floorBale" | "sale" | "grower">;

export interface BaleCaptureView {
  baleId: string;
  barcode: string;
  growerNo: string;
  growerName: string;
  mass: number;
  seq: number;
  group: number;
  lot: string;
  saleDate: string;
  balesInSale: number;
  saleId: string;
  saleRefNo: number;
  timbGrade?: string;
  hessianOwner?: string;
  buyerCode?: string;
  buyerGrade?: string;
  priceCents?: number;
  saleCode?: string;
}

export interface CaptureSaveResult {
  barcode: string;
  fields: CaptureFieldResult[];
  savedAny: boolean;
  rejectedAny: boolean;
  view: BaleCaptureView;
}

type BaleRow = Awaited<ReturnType<PrismaClient["floorBale"]["findFirstOrThrow"]>>;

const stateOf = (b: BaleRow): CaptureState => ({ timbGrade: b.timbGrade, hessianOwner: b.hessianOwner, buyerCode: b.buyerCode, buyerGrade: b.buyerGrade, priceCents: b.priceCents, saleCode: b.saleCode });

@Injectable()
export class ErpCaptureService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private lockSale = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM sales WHERE id = ${id} FOR UPDATE`;

  /** The bale must belong to a DRAFT sale (floor summary complete, not yet balanced). Locks that sale. */
  private async capturable(tx: Tx, actor: StaffPrincipal, rawBarcode: string) {
    const barcode = rawBarcode.trim();
    const found = await tx.floorBale.findFirst({ where: { ticketBarcode: barcode, ejected: false } });
    if (!found) throw fail("FLOOR_BALE_NOT_FOUND", { barcode });
    if (!found.saleId) throw fail("CAPTURE_STATE_NOT_ALLOWED", { barcode });
    await this.lockSale(tx, found.saleId);
    const sale = await tx.sale.findUniqueOrThrow({ where: { id: found.saleId } });
    assertSellingPoint(actor, sale.sellingPointId);
    const bale = await tx.floorBale.findFirst({ where: { id: found.id, ejected: false } });
    if (!bale) throw fail("FLOOR_BALE_NOT_FOUND", { barcode });
    if (sale.status !== "DRAFT") throw fail("BARCODE_ALREADY_PROCESSED", { sale: `#${sale.refNo}` });
    return { bale, sale };
  }

  private async view(db: Db, bale: BaleRow, sale: { id: string; refNo: number; saleDate: Date }): Promise<BaleCaptureView> {
    const [siblings, grower] = await Promise.all([db.floorBale.findMany({ where: { deliveryNoteId: bale.deliveryNoteId, ejected: false } }), db.grower.findUnique({ where: { growerNo: bale.growerNo } })]);
    const ordered = ticketOrder(siblings);
    return {
      baleId: bale.id,
      barcode: bale.ticketBarcode ?? bale.scaleBarcode,
      growerNo: bale.growerNo,
      growerName: grower ? `${grower.firstName} ${grower.surname}` : bale.growerNo,
      mass: bale.mass,
      seq: ordered.findIndex((b) => b.id === bale.id) + 1,
      group: bale.group,
      lot: bale.lot,
      saleDate: sale.saleDate.toISOString().slice(0, 10),
      balesInSale: ordered.length,
      saleId: sale.id,
      saleRefNo: sale.refNo,
      ...(bale.timbGrade ? { timbGrade: bale.timbGrade } : {}),
      ...(bale.hessianOwner ? { hessianOwner: bale.hessianOwner } : {}),
      ...(bale.buyerCode ? { buyerCode: bale.buyerCode } : {}),
      ...(bale.buyerGrade ? { buyerGrade: bale.buyerGrade } : {}),
      ...(bale.priceCents !== null ? { priceCents: bale.priceCents } : {}),
      ...(bale.saleCode ? { saleCode: bale.saleCode } : {}),
    };
  }

  /** Scan step: identify the bale and show sale date, bales, grower, mass, SEQ, group and lot. */
  async lookup(actor: StaffPrincipal, body: LookupBaleBody): Promise<BaleCaptureView> {
    return this.prisma.$transaction(async (tx) => {
      const { bale, sale } = await this.capturable(tx, actor, body.barcode);
      return this.view(tx, bale, sale);
    }, TX_OPTIONS);
  }

  async saveClassification(actor: StaffPrincipal, body: ClassificationBody, meta: RequestMeta): Promise<CaptureSaveResult> {
    return this.save(actor, body, "data-capture.classify", meta, { classification: true, buying: false });
  }

  async saveBuying(actor: StaffPrincipal, body: BuyingBody, meta: RequestMeta): Promise<CaptureSaveResult> {
    return this.save(actor, body, "data-capture.buyer", meta, { classification: false, buying: true });
  }

  /** "All Details" station: classification and buying on one form (the route requires both permissions). */
  async saveAllDetails(actor: StaffPrincipal, body: AllDetailsBody, meta: RequestMeta): Promise<CaptureSaveResult> {
    return this.save(actor, body, "data-capture.all-details", meta, { classification: true, buying: true });
  }

  private async save(actor: StaffPrincipal, body: AllDetailsBody | ClassificationBody | BuyingBody, action: string, meta: RequestMeta, parts: { classification: boolean; buying: boolean }): Promise<CaptureSaveResult> {
    return this.prisma.$transaction(async (tx) => {
      const { bale, sale } = await this.capturable(tx, actor, body.barcode);
      const before = stateOf(bale);

      let state = before;
      const fields: CaptureFieldResult[] = [];
      if (parts.classification) {
        const codes = new Set((await tx.timbGrade.findMany({ select: { code: true } })).map((g) => g.code));
        const r = applyClassification(state, body as ClassificationBody, codes);
        state = r.state;
        fields.push(...r.fields);
      }
      if (parts.buying) {
        const buyers = new Map((await tx.floorBuyer.findMany({ select: { code: true, grades: true } })).map((b) => [b.code, b.grades]));
        const r = applyBuying(state, body as BuyingBody, { buyers, canCapturePrice: actor.permissions.has("data-capture.capture-price") });
        state = r.state;
        fields.push(...r.fields);
      }
      if (fields.length === 0) throw fail("SALE_MISSING_FIELD", { barcode: bale.ticketBarcode ?? "", field: "any detail to save" });

      const { savedAny, rejectedAny } = captureOutcome(fields);
      const changes = captureChanges(before, state);
      const updated = Object.keys(changes).length > 0 ? await tx.floorBale.update({ where: { id: bale.id }, data: changes }) : bale;
      if (savedAny) {
        // Only what this save changed — plus a price it saved even if unchanged, so the audit trail can say who captured the price (UQ-21).
        const next: Record<string, unknown> = { ...changes };
        if (fields.some((f) => f.field === "price" && f.ok)) next.priceCents = state.priceCents;
        const previous = Object.fromEntries(Object.keys(next).map((k) => [k, (before as Record<string, unknown>)[k] ?? null]));
        await this.audit.record(tx, actor, { action, entityType: "Bale", entityId: bale.id, entityRef: bale.ticketBarcode, previous, next }, meta);
      }
      const view = await this.view(tx, updated, sale);
      return { barcode: view.barcode, fields, savedAny, rejectedAny, view };
    }, TX_OPTIONS);
  }
}
