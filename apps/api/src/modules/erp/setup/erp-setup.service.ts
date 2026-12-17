import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { Decimal, type ReceivingSaleDate, type StartOfDay } from "@tobacco/shared";
import { validateExchangeRate, type CreateSaleDateInput, type PostStartOfDayApiInput, type SetFloorScanningInput } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { assertSellingPoint, lockSellingPoint, mayWorkAt } from "../common/selling-point";
import { dateColumn, toSaleDate, toStartOfDay } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

export interface SetupSnapshot {
  receivingSaleDates: ReceivingSaleDate[];
  startOfDays: StartOfDay[];
}

/**
 * Daily setup (Manual 01): the two records that must exist every sale day.
 *  1. Sale Date - Receiving (active, today) — Receiving Supervisor.
 *  2. Start of Day (posted, with exchange rate) — Data Processing Supervisor.
 * Port of apps/web/src/mock/domain/daily-setup.ts — same rules, same messages — plus what the mock could not do: selling-point scope,
 * and "one active sale date per selling point" / "one Start of Day per day" held by the database, not just by a loop.
 *
 * Mixed-mode note (ADR-0011): Start of Day refuses while an EARLIER sale is still Draft or Balanced (`SOD_PREVIOUS_UNFINISHED`).
 * Sales are not on the API yet (Phase 7), so the server cannot run that check; while sales live in the mock the web app runs it against
 * the mock sales before calling this endpoint. When sales move to the API the check moves here.
 */
@Injectable()
export class ErpSetupService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  async snapshot(principal: StaffPrincipal): Promise<SetupSnapshot> {
    const [dates, sods] = await Promise.all([
      this.prisma.receivingSaleDate.findMany({ orderBy: [{ date: "desc" }] }),
      this.prisma.startOfDay.findMany({ orderBy: [{ sellingDate: "desc" }] }),
    ]);
    return {
      receivingSaleDates: dates.filter((d) => mayWorkAt(principal, d.sellingPointId)).map(toSaleDate),
      startOfDays: sods.filter((s) => mayWorkAt(principal, s.sellingPointId)).map(toStartOfDay),
    };
  }

  /** The selling point an action applies to: the one named, else the user's default — and the user must be allowed to work there. */
  private async sellingPointFor(principal: StaffPrincipal, requested?: string): Promise<string> {
    const id = requested ?? (await this.settings.context(principal)).sellingPointId;
    if (!id) throw failText("No selling point is set up. Add one under Administration → Reference data.");
    const sp = await this.prisma.sellingPoint.findUnique({ where: { id }, select: { id: true, active: true } });
    if (!sp) throw failText(`Unknown selling point: ${id}`, "sellingPointId");
    assertSellingPoint(principal, id);
    return id;
  }

  async createSaleDate(actor: StaffPrincipal, input: CreateSaleDateInput, meta: RequestMeta): Promise<ReceivingSaleDate> {
    // sale-day.create is required by the route; activating at creation also needs sale-day.activate (Manual 01: different supervisors).
    if (input.isActive && !actor.permissions.has("sale-day.activate")) throw fail("PERMISSION_DENIED", { permission: "sale-day.activate" }, undefined, 403);
    const sp = await this.sellingPointFor(actor, input.sellingPointId);
    const duplicateMessage = `A receiving sale date for ${input.date} already exists. Activate the existing one instead.`;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockSellingPoint(tx, sp);
        if (await tx.receivingSaleDate.findUnique({ where: { sellingPointId_date: { sellingPointId: sp, date: dateColumn(input.date) } }, select: { id: true } })) throw failText(duplicateMessage, "date");
        // "Is Active — Ticked. This unticks the previous date" (Manual 01, Step 1)
        if (input.isActive) await tx.receivingSaleDate.updateMany({ where: { sellingPointId: sp, isActive: true }, data: { isActive: false } });
        const row = await tx.receivingSaleDate.create({
          data: { id: `rsd-${input.date}`, sellingPointId: sp, date: dateColumn(input.date), isActive: input.isActive, canScanFloorSummary: input.canScanFloorSummary, createdBy: actor.id },
        });
        const dto = toSaleDate(row);
        await this.audit.record(tx, actor, { action: "sale-date.create", entityType: "ReceivingSaleDate", entityId: dto.id, entityRef: input.date, next: dto }, meta);
        return dto;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(duplicateMessage, "date");
      throw e;
    }
  }

  async setSaleDateActive(actor: StaffPrincipal, id: string, isActive: boolean, meta: RequestMeta): Promise<ReceivingSaleDate> {
    return this.prisma.$transaction(async (tx) => {
      const rec = await tx.receivingSaleDate.findUnique({ where: { id } });
      if (!rec) throw notFoundText("Sale date not found");
      assertSellingPoint(actor, rec.sellingPointId);
      await lockSellingPoint(tx, rec.sellingPointId);
      if (isActive) await tx.receivingSaleDate.updateMany({ where: { sellingPointId: rec.sellingPointId, isActive: true, id: { not: id } }, data: { isActive: false } });
      const updated = await tx.receivingSaleDate.update({ where: { id }, data: { isActive } });
      await this.audit.record(
        tx,
        actor,
        { action: isActive ? "sale-date.activate" : "sale-date.deactivate", entityType: "ReceivingSaleDate", entityId: id, entityRef: toSaleDate(updated).date, previous: { isActive: rec.isActive }, next: { isActive: updated.isActive } },
        meta,
      );
      return toSaleDate(updated);
    });
  }

  /** "Turn Off/Turn On Floor Summary Scanning" — stops or restarts scanning for the whole floor (Manual 05). */
  async setFloorScanning(actor: StaffPrincipal, input: SetFloorScanningInput, meta: RequestMeta): Promise<ReceivingSaleDate> {
    const sp = await this.sellingPointFor(actor, input.sellingPointId);
    return this.prisma.$transaction(async (tx) => {
      await lockSellingPoint(tx, sp);
      const rec = await tx.receivingSaleDate.findFirst({ where: { sellingPointId: sp, isActive: true } });
      if (!rec) throw fail("FLOOR_ADD_SALE_DATE");
      const updated = await tx.receivingSaleDate.update({ where: { id: rec.id }, data: { canScanFloorSummary: input.enabled } });
      await this.audit.record(
        tx,
        actor,
        { action: "floor-summary.toggle-scanning", entityType: "ReceivingSaleDate", entityId: rec.id, entityRef: toSaleDate(rec).date, previous: { canScanFloorSummary: rec.canScanFloorSummary }, next: { canScanFloorSummary: input.enabled } },
        meta,
      );
      return toSaleDate(updated);
    });
  }

  async postStartOfDay(actor: StaffPrincipal, input: PostStartOfDayApiInput, meta: RequestMeta): Promise<StartOfDay> {
    const rate = validateExchangeRate(input.exchangeRate);
    if (!rate.ok && rate.key) throw fail(rate.key, {}, "exchangeRate");
    let exchangeRate: Decimal;
    try {
      exchangeRate = new Decimal(input.exchangeRate);
    } catch {
      throw fail("SOD_RATE_NOT_POSITIVE", {}, "exchangeRate"); // not a number at all
    }
    if (!exchangeRate.isFinite() || exchangeRate.lte(0)) throw fail("SOD_RATE_NOT_POSITIVE", {}, "exchangeRate");
    if (exchangeRate.gte("1000000000")) throw failText("The exchange rate is too large.", "exchangeRate");
    const sp = await this.sellingPointFor(actor, input.sellingPointId);
    const duplicateMessage = `Start of Day for ${input.sellingDate} is already posted. Whether a posted rate can be changed is not documented (UQ-16).`;
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockSellingPoint(tx, sp);
        if (await tx.startOfDay.findUnique({ where: { sellingPointId_sellingDate: { sellingPointId: sp, sellingDate: dateColumn(input.sellingDate) } }, select: { id: true } })) throw failText(duplicateMessage, "sellingDate");
        const now = new Date();
        const row = await tx.startOfDay.create({
          data: { id: `sod-${input.sellingDate}`, sellingPointId: sp, sellingDate: dateColumn(input.sellingDate), exchangeRate: new Prisma.Decimal(exchangeRate.toFixed(8)), status: "POSTED", createdBy: actor.id, postedBy: actor.id, postedAt: now },
        });
        const dto = toStartOfDay(row);
        await this.audit.record(tx, actor, { action: "start-of-day.post", entityType: "StartOfDay", entityId: dto.id, entityRef: dto.sellingDate, next: dto, reason: `Exchange rate ${dto.exchangeRate}` }, meta);
        await this.notifications.emit(tx, actor, { level: "success", title: "Start of Day posted", body: `${dto.sellingDate} at ${dto.exchangeRate}`, href: "/setup/start-of-day", sellingPointId: sp });
        return dto;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(duplicateMessage, "sellingDate");
      throw e;
    }
  }
}
