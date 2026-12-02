/**
 * ERP settings registry — the editable configuration the manuals do NOT fix.
 *
 * Owner decision (2026-11-25): a business rule nobody has confirmed is built as a CONFIGURABLE default that is visibly
 * "Unverified" and logged in docs/research/unresolved-business-questions.md, instead of blocking the build.
 * The registry is the single list of those settings: key, documented default and — where applicable — the open question
 * (`unverified.uq`) the default stands in for. The API stores values in `erp_settings`; the web shows the badge.
 */
export interface EditableSettings {
  /** Three-letter code of the local currency (UQ-04: the manuals say ZWL, the forms say ZWG/RTGS). */
  localCurrencyCode: string;
  /** Sale codes whose bales are never dispatched (documented: RO, RH, CO). */
  rejectedSaleCodes: string[];
  /** What receiving does with a delivery that is not in the bookings (UQ-09). */
  unbookedPolicy: "WARN" | "BLOCK";
  /** Whether the second batch-price clerk must differ from the buying clerk (UQ-21). */
  requireDifferentBatchUser: boolean;
  /** Actions that create a pending approval instead of executing (UQ-06). */
  approvalRequiredFor: string[];
  companyName: string;
  debitAccount: string;
  bankCsvTransactionType: string;
}

export type EditableSettingKey = keyof EditableSettings;

export interface UnverifiedInfo {
  /** The open question in docs/research/unresolved-business-questions.md. */
  uq: string;
  note: string;
}

export interface SettingDef {
  key: EditableSettingKey;
  label: string;
  unverified?: UnverifiedInfo;
}

export const SETTING_DEFS: readonly SettingDef[] = [
  { key: "localCurrencyCode", label: "Local currency code", unverified: { uq: "UQ-04", note: "Manual 08 says ZWL; the sale form says “ZWG Payment Ref” and lists show “RTGS Value”." } },
  { key: "rejectedSaleCodes", label: "Rejected sale codes", unverified: { uq: "UQ-08", note: "Only RO, RH and CO are documented; the full sale-code list is not." } },
  { key: "unbookedPolicy", label: "Unbooked bales at receiving", unverified: { uq: "UQ-09", note: "Manual 02 checks deliveries against bookings but does not say whether it blocks." } },
  { key: "requireDifferentBatchUser", label: "Batch price needs a different clerk", unverified: { uq: "UQ-21", note: "Manual 06 says a second clerk re-enters prices; enforcement is not documented." } },
  { key: "approvalRequiredFor", label: "Actions that need approval", unverified: { uq: "UQ-06", note: "Manual 07 mentions Pending Approvals but not what creates them." } },
  { key: "companyName", label: "Bank CSV Company_Name" },
  { key: "debitAccount", label: "Bank CSV Debit_Account" },
  { key: "bankCsvTransactionType", label: "Bank CSV Transaction_Type" },
];

export const SETTING_KEYS: readonly EditableSettingKey[] = SETTING_DEFS.map((d) => d.key);

/** Actions that may require an approval instead of executing directly (brief Module 8 examples; triggers are UQ-06). */
export const APPROVABLE_ACTIONS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "bale.correction", label: "Bale corrections (eject bale)" },
  { key: "sale.balance-exception", label: "Sale balancing exceptions" },
  { key: "sale.reverse", label: "Sale reversal" },
  { key: "financial.adjustment", label: "Financial adjustments" },
  { key: "payment.override", label: "Payment-related overrides" },
  { key: "dispatch.cancel", label: "Dispatch cancellation" },
];

/** The documented starting values ("Reset to documented defaults"). Identical to the mock's seed so both modes start alike. */
export function documentedSettingsDefaults(): EditableSettings {
  return {
    localCurrencyCode: "ZWL",
    rejectedSaleCodes: ["RO", "RH", "CO"],
    unbookedPolicy: "WARN",
    requireDifferentBatchUser: false,
    approvalRequiredFor: ["sale.reverse"],
    companyName: "Ethical Sales Floor (demo)",
    debitAccount: "DEMO-DEBIT-0001",
    bankCsvTransactionType: "CREDIT",
  };
}

/** A setting with its stored value and the "Unverified" badge data — what GET /erp/settings returns. */
export interface SettingWithMeta<K extends EditableSettingKey = EditableSettingKey> {
  key: K;
  label: string;
  value: EditableSettings[K];
  isDefault: boolean;
  unverified?: UnverifiedInfo;
}
