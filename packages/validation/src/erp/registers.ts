import { z } from "zod";

/**
 * Request schemas for the ERP registers (grower bank accounts, buyers) and daily setup (sale dates, Start of Day).
 * Messages are the ones the mock layer already shows (apps/web/src/mock/domain/timb.ts, daily-setup.ts).
 */
const upperTrim = (s: string) => s.trim().toUpperCase();
const unique = <T>(list: T[]): T[] => [...new Set(list)];

/** A real calendar date written yyyy-mm-dd. */
export const erpIsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date as yyyy-mm-dd")
  .refine((s) => {
    const [y, m, d] = s.split("-").map(Number) as [number, number, number];
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }, "That is not a real calendar date");

// ── Grower bank accounts ────────────────────────────────────────
/**
 * The bank name and the account name go into the bank payment file, which staff open in a spreadsheet. A value that STARTS with = + - @
 * (or a tab / carriage return) would be run as a formula there, so it is refused at the door instead of being altered in a bank file.
 */
const isPlainText = (v: string) => !/^[=+\-@\t\r]/.test(v);
const PLAIN_TEXT_MESSAGE = "This may not start with = + - or @.";

export const saveBankAccountSchema = z.object({
  growerNo: z.string().trim().min(1, "Grower is required"),
  currency: z.string().transform(upperTrim),
  bankName: z.string().trim().min(1, "Bank name is required.").refine(isPlainText, PLAIN_TEXT_MESSAGE),
  bankCode: z.string().trim().min(1, "Bank code is required."),
  branchCode: z.string().trim().min(1, "Branch code is required."),
  accountNo: z
    .string()
    .trim()
    .min(1, "Account number is required.")
    .refine((a) => /^[0-9A-Za-z-]{4,24}$/.test(a), "Account number must be 4–24 letters, digits or dashes."),
  accountName: z.string().trim().min(1, "Account name is required.").refine(isPlainText, PLAIN_TEXT_MESSAGE),
});
export type SaveBankAccountInput = z.infer<typeof saveBankAccountSchema>;

export const removeBankAccountSchema = z.object({
  reason: z.string().trim().refine((r) => r.length >= 3, "A reason is required (at least 3 characters)."),
});
export type RemoveBankAccountInput = z.infer<typeof removeBankAccountSchema>;

// ── Buyers ──────────────────────────────────────────────────────
export const saveBuyerSchema = z.object({
  code: z.string().transform(upperTrim).refine((c) => /^[A-Z0-9]{1,8}$/.test(c), "Buyer code must be 1–8 letters or digits."),
  name: z.string().trim().min(1, "Buyer name is required."),
  packingWarehouseCode: z
    .string()
    .optional()
    .transform((c) => (c && c.trim() ? upperTrim(c) : undefined)),
  grades: z
    .array(z.string())
    .default([])
    .transform((l) => unique(l.map(upperTrim).filter(Boolean)))
    .refine((l) => l.every((g) => /^[A-Z0-9]{2,8}$/.test(g)), "Buyer grades must be 2–8 letters or digits, separated by commas or spaces."),
  /** true = create a new buyer; the code must not exist. */
  isNew: z.boolean().optional(),
});
export type SaveBuyerInput = z.infer<typeof saveBuyerSchema>;

// ── Daily setup ─────────────────────────────────────────────────
export const createSaleDateSchema = z.object({
  date: erpIsoDateSchema,
  isActive: z.boolean(),
  canScanFloorSummary: z.boolean(),
  /** Defaults to the user's selling point. */
  sellingPointId: z.string().trim().min(1).optional(),
});
export type CreateSaleDateInput = z.infer<typeof createSaleDateSchema>;

export const setSaleDateActiveSchema = z.object({ isActive: z.boolean() });

export const setFloorScanningSchema = z.object({ enabled: z.boolean(), sellingPointId: z.string().trim().min(1).optional() });
export type SetFloorScanningInput = z.infer<typeof setFloorScanningSchema>;

export const postStartOfDaySchema = z.object({
  sellingDate: erpIsoDateSchema,
  /** Decimal text; validated by `validateExchangeRate` (> 0) so the failure is the manual's own message. */
  exchangeRate: z.string().trim().min(1, "Enter the exchange rate").max(30),
  sellingPointId: z.string().trim().min(1).optional(),
});
export type PostStartOfDayApiInput = z.infer<typeof postStartOfDaySchema>;
