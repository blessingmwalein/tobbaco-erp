import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { DEFAULT_TOBACCO_COMPONENTS, type ComponentAssignResultDto, type TobaccoComponentDto } from "@tobacco/shared";
import {
  checkComponentChange,
  checkComponentChoice,
  componentKey,
  type AssignComponentInput,
  type CreateComponentInput,
  type UpdateComponentInput,
} from "@tobacco/validation";
import { AppError } from "../../common/app-error";
import type { RequestMeta } from "../../common/decorators";
import type { BuyerPrincipal } from "../../common/principal";
import { PrismaService, type TenantTx } from "../../database/prisma.service";
import { AuditService } from "../audit/audit.service";

export interface ComponentRow {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  active: boolean;
}

/**
 * The company's tobacco components, defaults first (Lamina, Fines, Short Stems, Long Stems, Mixed Stem). A company that has none yet gets
 * the defaults the first time anything asks (existing companies got them from the migration). Safe to call twice: the unique key makes a
 * second insert a no-op. Used by receiving, blends and this module, inside THEIR transaction.
 */
export async function loadComponents(tx: TenantTx, organisationId: string): Promise<ComponentRow[]> {
  if ((await tx.tobaccoComponent.count()) === 0) {
    await tx.tobaccoComponent.createMany({
      data: DEFAULT_TOBACCO_COMPONENTS.map((c, i) => ({ buyerOrganisationId: organisationId, code: c.code, name: c.name, sortOrder: i + 1 })),
      skipDuplicates: true,
    });
  }
  return tx.tobaccoComponent.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, code: true, name: true, sortOrder: true, active: true } });
}

/** `{ CODE → name }` for showing a component by name (a code that was removed from the list shows as itself). */
export const componentNames = (rows: readonly ComponentRow[]): Map<string, string> => new Map(rows.map((r) => [componentKey(r.code), r.name]));

const TX = { timeoutMs: 60_000 } as const;
const ACTIVE = { releasedAt: null } as const;

/**
 * Tobacco components. A component classifies a bale next to its buyer grade and TIMB grade; it is set while receiving (see
 * `ReceivingService.scan`) or here, in bulk, by an authorised user, and every change is audited (`bale.component.changed`). The list itself is
 * configurable; no processing rule is attached to a component. The rules are pure (`@tobacco/validation` buyer/component.ts).
 */
@Injectable()
export class ComponentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(actor: BuyerPrincipal): Promise<TobaccoComponentDto[]> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const rows = await loadComponents(tx, actor.organisationId);
      const counts = await tx.bale.groupBy({ by: ["component"], where: { component: { not: null } }, _count: { _all: true } });
      const byCode = new Map(counts.map((c) => [componentKey(c.component), c._count._all]));
      return rows.map((r) => ({ ...r, bales: byCode.get(componentKey(r.code)) ?? 0 }));
    });
  }

  async create(actor: BuyerPrincipal, input: CreateComponentInput, meta: RequestMeta): Promise<TobaccoComponentDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const existing = await loadComponents(tx, actor.organisationId);
      const sortOrder = input.sortOrder ?? Math.max(0, ...existing.map((c) => c.sortOrder)) + 1;
      try {
        const row = await tx.tobaccoComponent.create({ data: { buyerOrganisationId: actor.organisationId, code: input.code, name: input.name, sortOrder } });
        await this.audit.record(tx, actor, { action: "buyer.component.created", entityType: "TobaccoComponent", entityId: row.id, entityRef: row.code, next: { code: row.code, name: row.name, sortOrder }, organisationId: actor.organisationId }, meta);
        return { id: row.id, code: row.code, name: row.name, sortOrder: row.sortOrder, active: row.active, bales: 0 };
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw AppError.conflict("COMPONENT_EXISTS", `There is already a component with the code ${input.code}`);
        throw e;
      }
    });
  }

  async update(actor: BuyerPrincipal, id: string, input: UpdateComponentInput, meta: RequestMeta): Promise<TobaccoComponentDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const before = await tx.tobaccoComponent.findUnique({ where: { id } });
      if (!before) throw AppError.notFound("Tobacco component");
      const data = { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}), ...(input.active !== undefined ? { active: input.active } : {}) };
      const row = Object.keys(data).length ? await tx.tobaccoComponent.update({ where: { id }, data }) : before;
      if (row !== before) {
        await this.audit.record(tx, actor, { action: "buyer.component.updated", entityType: "TobaccoComponent", entityId: id, entityRef: row.code, previous: { name: before.name, sortOrder: before.sortOrder, active: before.active }, next: { name: row.name, sortOrder: row.sortOrder, active: row.active }, organisationId: actor.organisationId }, meta);
      }
      const bales = await tx.bale.count({ where: { component: row.code } });
      return { id: row.id, code: row.code, name: row.name, sortOrder: row.sortOrder, active: row.active, bales };
    });
  }

  /**
   * Set (or clear) the component of up to 500 bales. A bale already carrying it is left alone; one a blend holds for a different component,
   * or one that was replaced, is refused with its reason; the rest change, each with an audit record of the old and the new value.
   */
  async assign(actor: BuyerPrincipal, input: AssignComponentInput, meta: RequestMeta): Promise<ComponentAssignResultDto> {
    return this.prisma.tenantTransaction(actor.organisationId, async (tx) => {
      const components = await loadComponents(tx, actor.organisationId);
      const choice = checkComponentChoice(input.component, components);
      if (!choice.ok) throw AppError.unprocessable(choice.code, choice.message);
      const next = input.component ? componentKey(input.component) : null;
      const names = componentNames(components);

      const ids = [...new Set(input.baleIds)];
      const bales = await tx.bale.findMany({ where: { id: { in: ids } }, select: { id: true, barcode: true, status: true, component: true } });
      const held = await tx.blendReservation.findMany({ where: { baleId: { in: ids }, ...ACTIVE }, select: { baleId: true, blend: { select: { reference: true } }, line: { select: { component: true } } } });
      const heldBy = new Map(held.map((h) => [h.baleId, { blendReference: h.blend.reference, lineComponent: h.line.component, lineComponentLabel: h.line.component ? (names.get(componentKey(h.line.component)) ?? h.line.component) : null }]));

      const skipped: ComponentAssignResultDto["skipped"] = ids.filter((id) => !bales.some((b) => b.id === id)).map((id) => ({ barcode: id, code: "NOT_FOUND", message: "That bale is not in this company's stock" }));
      let unchanged = 0;
      const toChange: typeof bales = [];
      for (const b of bales) {
        if (componentKey(b.component) === (next ?? "")) {
          unchanged += 1;
          continue;
        }
        const verdict = checkComponentChange({ status: b.status, next, reservation: heldBy.get(b.id) ?? null });
        if (verdict.ok) toChange.push(b);
        else skipped.push({ barcode: b.barcode, code: verdict.code, message: verdict.message });
      }

      // one conditional update per previous value: a bale someone else just changed is left for them and reported
      let changed = 0;
      const byPrevious = new Map<string | null, typeof bales>();
      for (const b of toChange) (byPrevious.get(b.component) ?? byPrevious.set(b.component, []).get(b.component)!).push(b);
      for (const [previous, group] of byPrevious) {
        const done = await tx.bale.updateMany({ where: { id: { in: group.map((b) => b.id) }, component: previous }, data: { component: next } });
        if (done.count !== group.length) throw AppError.conflict("BALE_CHANGED", "Someone else changed some of these bales while you were saving: reload and try again");
        changed += done.count;
      }
      for (const b of toChange) {
        await this.audit.record(tx, actor, { action: "bale.component.changed", entityType: "Bale", entityId: b.id, entityRef: b.barcode, previous: { component: b.component }, next: { component: next }, reason: input.reason ?? null, organisationId: actor.organisationId }, meta);
      }
      return { component: next, changed, unchanged, skipped };
    }, TX);
  }
}
