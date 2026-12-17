import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
  SETTING_DEFS,
  SETTING_KEYS,
  documentedSettingsDefaults,
  type EditableSettingKey,
  type EditableSettings,
  type Permission,
  type SettingWithMeta,
} from "@tobacco/shared";
import type { SaveSettingsInput } from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { ENV, type Env } from "../../../config/env";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { businessDate } from "../common/erp-clock";
import { workingWindow, type WorkingWindow } from "../common/working-window";

/** Who may see the bank-file values (they name a real company bank account in production). */
const BANK_VIEWERS: Permission[] = ["admin.settings", "payments.generate-schedule", "payments.export", "payments.confirm-payment"];
const MASK = "••••••••";

/** The operating context every screen needs: today (Harare), the active season, the user's current selling point. */
export interface ErpContext {
  businessDate: string;
  seasonYear: number;
  sellingPointId: string;
}

@Injectable()
export class ErpSettingsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Stored values merged over the documented defaults. A missing row means "documented default". */
  async values(): Promise<EditableSettings> {
    const rows = await this.prisma.erpSetting.findMany({ where: { key: { in: [...SETTING_KEYS] } } });
    const out: Record<string, unknown> = { ...documentedSettingsDefaults() };
    for (const r of rows) out[r.key] = r.value;
    return out as unknown as EditableSettings;
  }

  /** Values + "Unverified" metadata for the settings page; bank-file values are masked for users who cannot use them. */
  async listWithMeta(principal: StaffPrincipal): Promise<SettingWithMeta[]> {
    const [values, rows] = await Promise.all([this.values(), this.prisma.erpSetting.findMany({ select: { key: true } })]);
    const stored = new Set(rows.map((r) => r.key));
    const mayViewBank = BANK_VIEWERS.some((p) => principal.permissions.has(p));
    return SETTING_DEFS.map((d) => {
      const secret = (d.key === "debitAccount" || d.key === "bankCsvTransactionType") && !mayViewBank;
      return { key: d.key, label: d.label, value: (secret ? MASK : values[d.key]) as never, isDefault: !stored.has(d.key), unverified: d.unverified };
    });
  }

  /** The editable values as the web needs them; bank-file values are masked for users who cannot use them. */
  async forPrincipal(principal: StaffPrincipal): Promise<EditableSettings> {
    const v = await this.values();
    if (BANK_VIEWERS.some((p) => principal.permissions.has(p))) return v;
    return { ...v, debitAccount: MASK, bankCsvTransactionType: MASK };
  }

  /** The business days the floor snapshots carry (see `working-window.ts`). */
  workingWindow(): WorkingWindow {
    return workingWindow(businessDate(this.env.ERP_BUSINESS_DATE), this.env.ERP_FLOOR_WINDOW_DAYS);
  }

  async context(principal: StaffPrincipal): Promise<ErpContext> {
    const [season, points] = await Promise.all([
      this.prisma.season.findFirst({ where: { active: true } }),
      this.prisma.sellingPoint.findMany({ where: { active: true }, orderBy: { code: "asc" }, select: { id: true } }),
    ]);
    const allowed = principal.sellingPointIds.length > 0 ? points.filter((p) => principal.sellingPointIds.includes(p.id)) : points;
    return {
      businessDate: businessDate(this.env.ERP_BUSINESS_DATE),
      seasonYear: season?.year ?? Number(businessDate(this.env.ERP_BUSINESS_DATE).slice(0, 4)),
      sellingPointId: allowed[0]?.id ?? points[0]?.id ?? "",
    };
  }

  /** Port of `saveSettings` (mock/domain/admin.ts). Only changed keys are written and audited. */
  async save(actor: StaffPrincipal, input: SaveSettingsInput, meta: RequestMeta): Promise<EditableSettings> {
    const previous = await this.values();
    const next: EditableSettings = { ...input };
    const changed = SETTING_KEYS.filter((k) => JSON.stringify(previous[k]) !== JSON.stringify(next[k]));
    await this.prisma.$transaction(async (tx) => {
      for (const k of changed) {
        await tx.erpSetting.upsert({
          where: { key: k },
          create: { key: k, value: next[k] as Prisma.InputJsonValue, updatedBy: actor.id },
          update: { value: next[k] as Prisma.InputJsonValue, updatedBy: actor.id },
        });
      }
      if (changed.length > 0) {
        await this.audit.record(
          tx,
          actor,
          {
            action: "settings.update",
            entityType: "Settings",
            entityId: "settings",
            entityRef: changed.join(", "),
            previous: this.redact(changed, previous),
            next: this.redact(changed, next),
            reason: previous.localCurrencyCode !== next.localCurrencyCode ? `Local currency changed ${previous.localCurrencyCode} → ${next.localCurrencyCode}` : undefined,
          },
          meta,
        );
      }
    });
    return this.values();
  }

  /** "Reset to documented defaults": drop every stored value so the documented default applies again. */
  async reset(actor: StaffPrincipal, meta: RequestMeta): Promise<EditableSettings> {
    const previous = await this.values();
    await this.prisma.$transaction(async (tx) => {
      await tx.erpSetting.deleteMany({ where: { key: { in: [...SETTING_KEYS] } } });
      await this.audit.record(tx, actor, { action: "settings.reset", entityType: "Settings", entityId: "settings", previous, next: documentedSettingsDefaults(), reason: "Reset to documented defaults" }, meta);
    });
    return this.values();
  }

  /** Audit rows are readable by auditors, who may not be allowed to see the bank debit account: store it masked. */
  private redact(keys: EditableSettingKey[], values: EditableSettings): Record<string, unknown> {
    return Object.fromEntries(keys.map((k) => [k, k === "debitAccount" ? maskAccount(String(values[k])) : values[k]]));
  }
}

function maskAccount(v: string): string {
  return v.length <= 4 ? "••••" : `••••${v.slice(-4)}`;
}
