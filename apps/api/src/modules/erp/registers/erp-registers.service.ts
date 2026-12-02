import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Buyer, Creditor, Grower, GrowerBankAccount, Page } from "@tobacco/shared";
import type { RemoveBankAccountInput, SaveBankAccountInput, SaveBuyerInput } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import { pageArgs, toPage } from "../../../common/pagination";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { maskAccountNo, toBankAccount, toCreditor, toGrower } from "../erp-dto";
import { ErpSettingsService } from "../settings/erp-settings.service";

/** Who may see full bank account numbers (payment data). Everyone else gets "••••6789". */
const BANK_VIEWERS = ["growers.edit-bank", "payments.generate-schedule", "payments.export", "payments.confirm-payment"] as const;
const mayViewBank = (p: StaffPrincipal) => BANK_VIEWERS.some((k) => p.permissions.has(k));

export interface RegistersSnapshot {
  growers: Grower[];
  growerBankAccounts: GrowerBankAccount[];
  creditors: Creditor[];
  buyers: Buyer[];
}

const bankAudit = (a: { growerNo: string; currency: string; bankName: string; bankCode: string; branchCode: string; accountNo: string; accountName: string }) => ({
  growerNo: a.growerNo,
  currency: a.currency,
  bankName: a.bankName,
  bankCode: a.bankCode,
  branchCode: a.branchCode,
  accountNo: maskAccountNo(a.accountNo), // the audit trail never holds a full account number
  accountName: a.accountName,
});

/**
 * Growers, grower bank accounts, creditors and buyers. Growers and creditors arrive by TIMB import (Increment 3); this service owns
 * reading them and the manual edits the mock offers (bank accounts, buyers). Port of apps/web/src/mock/domain/timb.ts.
 */
@Injectable()
export class ErpRegistersService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  // ── Reads ─────────────────────────────────────────────────────────────
  /**
   * Everything the mock bridge needs. Grower names and numbers are needed by every floor screen, so any staff user gets them;
   * phone numbers and bank accounts are only for staff who may open the grower register (`growers.view`).
   */
  async snapshot(principal: StaffPrincipal): Promise<RegistersSnapshot> {
    const canSeeRegister = principal.permissions.has("growers.view");
    const [growers, accounts, creditors, buyers] = await Promise.all([
      this.prisma.grower.findMany({ orderBy: { growerNo: "asc" } }),
      canSeeRegister ? this.prisma.growerBankAccount.findMany({ orderBy: [{ growerNo: "asc" }, { currency: "asc" }] }) : Promise.resolve([]),
      this.prisma.creditor.findMany({ orderBy: { code: "asc" } }),
      this.prisma.floorBuyer.findMany({ orderBy: { code: "asc" } }),
    ]);
    const maskAccount = !mayViewBank(principal);
    return {
      growers: growers.map((g) => toGrower(g, { hidePhone: !canSeeRegister })),
      growerBankAccounts: accounts.map((a) => toBankAccount(a, { maskAccount })),
      creditors: creditors.map(toCreditor),
      buyers: buyers.map((b) => ({ code: b.code, name: b.name, packingWarehouseCode: b.packingWarehouseCode ?? undefined, grades: b.grades, ...(b.isDemo ? { isDemo: true } : {}) })),
    };
  }

  async listGrowers(q: { q?: string; active?: boolean; page: number; pageSize: number }): Promise<Page<Grower>> {
    const where: Prisma.GrowerWhereInput = {
      ...(q.active === undefined ? {} : { active: q.active }),
      ...(q.q
        ? { OR: [{ growerNo: { contains: q.q, mode: "insensitive" } }, { firstName: { contains: q.q, mode: "insensitive" } }, { surname: { contains: q.q, mode: "insensitive" } }] }
        : {}),
    };
    const [rows, total] = await Promise.all([this.prisma.grower.findMany({ where, orderBy: { growerNo: "asc" }, ...pageArgs(q) }), this.prisma.grower.count({ where })]);
    return toPage(rows.map((g) => toGrower(g)), total, q);
  }

  async getGrower(principal: StaffPrincipal, growerNo: string): Promise<{ grower: Grower; bankAccounts: GrowerBankAccount[] }> {
    const g = await this.prisma.grower.findUnique({ where: { growerNo }, include: { bankAccounts: { orderBy: { currency: "asc" } } } });
    if (!g) throw fail("GROWER_INVALID", {}, "growerNo", 404);
    const maskAccount = !mayViewBank(principal);
    return { grower: toGrower(g), bankAccounts: g.bankAccounts.map((a) => toBankAccount(a, { maskAccount })) };
  }

  // ── Bank accounts ─────────────────────────────────────────────────────
  /**
   * Add or edit a grower's bank account (permission growers.edit-bank). One account per grower and currency.
   * Account-number format and bank/branch code rules are not documented (UQ-12/23) — only presence and a loose shape are enforced.
   */
  async saveBankAccount(actor: StaffPrincipal, input: SaveBankAccountInput, id: string | undefined, meta: RequestMeta): Promise<GrowerBankAccount> {
    const allowed = ["USD", (await this.settings.values()).localCurrencyCode];
    try {
      return await this.prisma.$transaction(async (tx) => {
        const grower = await tx.grower.findUnique({ where: { growerNo: input.growerNo }, select: { growerNo: true } });
        if (!grower) throw fail("GROWER_INVALID", {}, "growerNo");
        if (!allowed.includes(input.currency)) throw failText(`Currency must be one of ${allowed.join(", ")}.`, "currency");
        // Editing: the account must exist before anything else is said about it.
        const existing = id ? await tx.growerBankAccount.findUnique({ where: { id } }) : null;
        if (id && !existing) throw notFoundText("Bank account not found.");
        const duplicate = await tx.growerBankAccount.findFirst({ where: { growerNo: input.growerNo, currency: input.currency, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
        if (duplicate) throw failText(`${input.growerNo} already has a ${input.currency} bank account. Edit it instead.`, "currency");

        const fields = { currency: input.currency, bankName: input.bankName, bankCode: input.bankCode, branchCode: input.branchCode, accountNo: input.accountNo, accountName: input.accountName };
        if (id && existing) {
          if (existing.growerNo !== input.growerNo) throw failText("A bank account cannot be moved to another grower.", "growerNo");
          const updated = await tx.growerBankAccount.update({ where: { id }, data: fields });
          await this.audit.record(tx, actor, { action: "growers.edit-bank", entityType: "GrowerBankAccount", entityId: id, entityRef: `${input.growerNo} ${input.currency}`, previous: bankAudit(existing), next: bankAudit(updated) }, meta);
          return toBankAccount(updated);
        }
        const created = await tx.growerBankAccount.create({ data: { id: `bank-${input.growerNo}-${input.currency}`, growerNo: input.growerNo, ...fields } });
        await this.audit.record(tx, actor, { action: "growers.add-bank", entityType: "GrowerBankAccount", entityId: created.id, entityRef: `${input.growerNo} ${input.currency}`, next: bankAudit(created) }, meta);
        return toBankAccount(created);
      });
    } catch (e) {
      // Two people adding the same grower + currency at once: the unique constraint is the backstop.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw failText(`${input.growerNo} already has a ${input.currency} bank account. Edit it instead.`, "currency");
      throw e;
    }
  }

  async removeBankAccount(actor: StaffPrincipal, id: string, input: RemoveBankAccountInput, meta: RequestMeta): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.growerBankAccount.findUnique({ where: { id } });
      if (!existing) throw notFoundText("Bank account not found.");
      await tx.growerBankAccount.delete({ where: { id } });
      await this.audit.record(tx, actor, { action: "growers.remove-bank", entityType: "GrowerBankAccount", entityId: id, entityRef: `${existing.growerNo} ${existing.currency}`, previous: bankAudit(existing), reason: input.reason }, meta);
    });
  }

  // ── Buyers ────────────────────────────────────────────────────────────
  /**
   * Create/edit a buyer, its buyer grades and its packing warehouse. Reference data → admin.reference-data (the Buyers page is
   * READABLE with growers.view). Buyer grades are validated per buyer at data capture (Manual 06).
   */
  async saveBuyer(actor: StaffPrincipal, input: SaveBuyerInput, meta: RequestMeta): Promise<Buyer> {
    return this.prisma.$transaction(async (tx) => {
      if (input.packingWarehouseCode && !(await tx.floorWarehouse.findUnique({ where: { code: input.packingWarehouseCode }, select: { code: true } }))) {
        throw failText(`Warehouse ${input.packingWarehouseCode} is not set up.`, "packingWarehouseCode");
      }
      const existing = await tx.floorBuyer.findUnique({ where: { code: input.code } });
      if (input.isNew && existing) throw failText(`Buyer ${input.code} already exists.`, "code");
      if (!input.isNew && !existing) throw failText(`Buyer ${input.code} not found.`);
      const data = { name: input.name, packingWarehouseCode: input.packingWarehouseCode ?? null, grades: input.grades };
      const buyer = existing ? await tx.floorBuyer.update({ where: { code: input.code }, data }) : await tx.floorBuyer.create({ data: { code: input.code, ...data } });
      const view = (b: { name: string; packingWarehouseCode: string | null; grades: string[] }) => ({ name: b.name, packingWarehouseCode: b.packingWarehouseCode ?? undefined, grades: b.grades });
      await this.audit.record(
        tx,
        actor,
        existing
          ? { action: "buyers.edit", entityType: "Buyer", entityId: buyer.code, entityRef: buyer.code, previous: view(existing), next: view(buyer) }
          : { action: "buyers.create", entityType: "Buyer", entityId: buyer.code, entityRef: buyer.code, next: view(buyer) },
        meta,
      );
      return { code: buyer.code, name: buyer.name, packingWarehouseCode: buyer.packingWarehouseCode ?? undefined, grades: buyer.grades, ...(buyer.isDemo ? { isDemo: true } : {}) };
    });
  }
}
