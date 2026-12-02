import { ALL_PERMISSIONS, type Permission } from "@tobacco/shared";
import { z } from "zod";

/**
 * Request schemas for the internal-ERP administration endpoints (users, roles, settings, reference data).
 * The messages are the ones the mock layer already shows (apps/web/src/mock/domain/admin.ts) so both modes read alike.
 * Schemas NORMALISE as well as validate (trim, upper-case codes, de-duplicate) — services receive clean values.
 */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const permissionKeySchema = z.string().refine((p): p is Permission => (ALL_PERMISSIONS as string[]).includes(p), { message: "Unknown permission" });
const permissionList = z.array(z.string()).superRefine((list, ctx) => {
  for (const p of list) if (!(ALL_PERMISSIONS as string[]).includes(p)) ctx.addIssue({ code: "custom", message: `Unknown permission: ${p}` });
});
const unique = <T>(list: T[]): T[] => [...new Set(list)];
const upperTrim = (s: string) => s.trim().toUpperCase();

// ── Users ───────────────────────────────────────────────────────
export const saveUserSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1, "Name is required").max(120),
    email: z.string().trim().toLowerCase().refine((e) => EMAIL.test(e), "Enter a valid email address").max(200),
    roleIds: z.array(z.string().min(1)).min(1, "Assign at least one role").transform(unique),
    /** Empty = all selling points. */
    sellingPointIds: z.array(z.string().min(1)).default([]).transform(unique),
    grant: permissionList.default([]).transform(unique),
    deny: permissionList.default([]).transform(unique),
    active: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    const overlap = v.grant.filter((p) => v.deny.includes(p));
    if (overlap.length > 0) ctx.addIssue({ code: "custom", path: ["grant"], message: `A permission cannot be both granted and denied: ${overlap.join(", ")}` });
  });
export type SaveUserInput = z.infer<typeof saveUserSchema>;

export const setUserActiveSchema = z.object({ active: z.boolean(), reason: z.string().trim().max(500).optional() });
export type SetUserActiveInput = z.infer<typeof setUserActiveSchema>;

// ── Roles ───────────────────────────────────────────────────────
export const saveRoleSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  name: z.string().trim().min(3, "Role name must be at least 3 characters").max(80),
  description: z.string().trim().max(500).default(""),
  permissions: permissionList,
  /** Required to change a system role (protected by default). */
  confirmSystemEdit: z.boolean().optional(),
});
export type SaveRoleInput = z.infer<typeof saveRoleSchema>;

// ── Settings ────────────────────────────────────────────────────
export const saveSettingsSchema = z.object({
  localCurrencyCode: z
    .string()
    .transform(upperTrim)
    .refine((c) => /^[A-Z]{3}$/.test(c), "Local currency code must be three letters (e.g. ZWL)"),
  rejectedSaleCodes: z
    .array(z.string())
    .transform((l) => unique(l.map(upperTrim).filter(Boolean)))
    .superRefine((l, ctx) => {
      if (l.length === 0) ctx.addIssue({ code: "custom", message: "Keep at least one rejected sale code (documented: RO, RH, CO)" });
      if (l.some((c) => !/^[A-Z0-9]{1,4}$/.test(c))) ctx.addIssue({ code: "custom", message: "Sale codes are 1–4 letters or digits" });
    }),
  unbookedPolicy: z.enum(["WARN", "BLOCK"], { message: "Unbooked policy must be WARN or BLOCK" }),
  requireDifferentBatchUser: z.boolean(),
  approvalRequiredFor: z.array(z.string()).transform((l) => unique(l.map((a) => a.trim()).filter(Boolean))),
  companyName: z.string().trim().min(1, "Company name is required (used in the bank CSV)").max(120),
  debitAccount: z.string().trim().min(1, "Debit account is required (used in the bank CSV)").max(60),
  bankCsvTransactionType: z.string().trim().min(1, "Bank CSV Transaction_Type is required").max(40),
});
export type SaveSettingsInput = z.infer<typeof saveSettingsSchema>;

// ── Reference data ──────────────────────────────────────────────
export const saveSeasonSchema = z.object({
  year: z.number().int("Season year must be between 2000 and 2100").min(2000, "Season year must be between 2000 and 2100").max(2100, "Season year must be between 2000 and 2100"),
});
export type SaveSeasonInput = z.infer<typeof saveSeasonSchema>;

export const saveSellingPointSchema = z.object({
  code: z.string().transform(upperTrim).refine((c) => /^[A-Z0-9]{2,4}$/.test(c), "Selling point code is 2–4 letters or digits (e.g. EL)"),
  name: z.string().trim().min(1, "Selling point name is required").max(120),
  saleRooms: z
    .array(z.string())
    .transform((l) => unique(l.map(upperTrim).filter(Boolean)))
    .refine((l) => l.length > 0, "Add at least one sale room (e.g. A)"),
  floorRows: z.number().int("Floor rows must be between 1 and 200").min(1, "Floor rows must be between 1 and 200").max(200, "Floor rows must be between 1 and 200"),
  active: z.boolean().default(true),
});
export type SaveSellingPointInput = z.infer<typeof saveSellingPointSchema>;

export const saveBaleLocationSchema = z.object({
  code: z.string().transform(upperTrim).refine((c) => /^[A-Z0-9]{1,3}$/.test(c), "Location code is 1–3 letters or digits (e.g. A)"),
  description: z.string().trim().min(1, "Description is required").max(200),
});
export type SaveBaleLocationInput = z.infer<typeof saveBaleLocationSchema>;

export const saveWarehouseSchema = z.object({
  code: z.string().transform(upperTrim).refine((c) => /^[A-Z0-9]{3,12}$/.test(c), "Warehouse code is 3–12 letters or digits (e.g. CURVERID)"),
  name: z.string().trim().min(1, "Warehouse name is required").max(120),
  buyerCodes: z.array(z.string().min(1)).default([]).transform(unique),
  active: z.boolean().default(true),
});
export type SaveWarehouseInput = z.infer<typeof saveWarehouseSchema>;

export const setWarehouseActiveSchema = z.object({ active: z.boolean() });

export const saveTimbGradeSchema = z.object({
  code: z.string().transform(upperTrim).refine((c) => /^[A-Z0-9]{2,6}$/.test(c), "Grade code is 2–6 letters or digits (e.g. A10)"),
  description: z.string().trim().max(200).optional().transform((d) => d || undefined),
  isReason: z.boolean(),
});
export type SaveTimbGradeInput = z.infer<typeof saveTimbGradeSchema>;

// ── Auth (staff) ────────────────────────────────────────────────
export const erpAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().trim().max(200).optional(),
  action: z.string().trim().max(120).optional(),
  entityType: z.string().trim().max(80).optional(),
  userId: z.string().uuid().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ErpAuditQuery = z.infer<typeof erpAuditQuerySchema>;
