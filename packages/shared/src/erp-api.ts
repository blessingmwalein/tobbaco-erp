import type { EditableSettings, SettingWithMeta } from "./settings-registry";
import type { Permission } from "./permissions";
import type { RoleDef } from "./roles";
import type { Approval, AppUser, Bale, BaleLocation, Buyer, Creditor, Deduction, DispatchNote, ShipmentExport, DeliveryNote, FloorScan, FloorSummary, Grower, GrowerBankAccount, GrowerBooking, GrowerCharge, ImportJob, InternalInvoice, MerchantLoan, PayBatch, PaymentSchedule, PaymentScheduleLine, PaymentTransaction, PriceBatch, ReceivingSaleDate, Sale, ScaleReading, Season, SellingPoint, StartOfDay, StopOrder, TicketEvent, TimbGrade, TransporterNote, Warehouse } from "./types";

/**
 * Wire types of the internal-ERP API (`/api/v1/erp/**`). The payloads reuse the ERP entity types (`AppUser`, `RoleDef`, …) the
 * mock layer already holds, so the same pages render both modes. Money is integer cents; dates are `yyyy-mm-dd`; instants are ISO.
 */

/** The operating context every screen needs. `businessDate` is the REAL Africa/Harare day (the mock pins `demoToday`). */
export interface ErpContextDto {
  businessDate: string;
  seasonYear: number;
  /** The signed-in user's default selling point (first one they may work at). */
  sellingPointId: string;
}

/** `GET /erp/me` — who is signed in and what they may do (recomputed from the database on every request). */
export interface ErpMeDto {
  user: AppUser;
  permissions: Permission[];
  context: ErpContextDto;
}

/** One-time link an administrator hands to an invited user (SMTP is not implemented, so the link is always shown). */
export interface ActivationLinkDto {
  /** "activation": invited user without a password (7 days). "reset": activated user who forgot it (1 hour). */
  kind: "activation" | "reset";
  url: string;
  expiresAt: string;
  emailed: boolean;
}

export interface SaveUserResultDto {
  user: AppUser;
  activation?: ActivationLinkDto;
}

/** `GET /erp/admin/snapshot` — everything the Administration module (and the mock bridge) needs in one call. */
export interface ErpAdminSnapshot {
  me: ErpMeDto;
  /** Full list for user administrators; names only (no email / overrides) for everyone else. */
  users: AppUser[];
  roles: RoleDef[];
  settings: EditableSettings;
  settingsMeta: SettingWithMeta[];
  seasons: Season[];
  sellingPoints: SellingPoint[];
  baleLocations: BaleLocation[];
  timbGrades: TimbGrade[];
  buyers: Buyer[];
  warehouses: Warehouse[];
}

/** `GET /erp/registers/snapshot` — growers, bank accounts (masked unless the caller handles payments), creditors, buyers. */
export interface ErpRegistersSnapshot {
  growers: Grower[];
  growerBankAccounts: GrowerBankAccount[];
  creditors: Creditor[];
  buyers: Buyer[];
}

/** `GET /erp/setup/snapshot` — receiving sale dates and Start of Day records for the selling points the caller may work at. */
export interface ErpSetupSnapshot {
  receivingSaleDates: ReceivingSaleDate[];
  startOfDays: StartOfDay[];
}

/** `GET /erp/timb/snapshot` — import history (newest 200, without file contents), bookings and stop orders (newest 20 000 each). */
export interface ErpTimbSnapshot {
  importJobs: ImportJob[];
  bookings: GrowerBooking[];
  stopOrders: StopOrder[];
}

/** `POST /erp/timb/import` — a blocked or failed file is RECORDED (`ok: false`, job FAILED), not thrown. */
export interface ErpImportOutcome {
  ok: boolean;
  job: ImportJob;
  message: string;
}

/** `GET /erp/receiving/snapshot` — the current season's transporter notes, delivery notes and bales, and the latest scale readings. */
export interface ErpReceivingSnapshot {
  transporterNotes: TransporterNote[];
  deliveryNotes: DeliveryNote[];
  bales: Bale[];
  scaleReadings: ScaleReading[];
}

/** `GET /erp/tickets/snapshot` — the ticket event log (newest 5 000) and the caller's saved next barcode. */
export interface ErpTicketsSnapshot {
  ticketEvents: TicketEvent[];
  /** The signed-in user's own roll position (`db.userNextBarcode[me]`), if one is saved. */
  nextBarcode: string | null;
}

/** `GET /erp/floor-summary/snapshot` — floor summaries, the latest scans, and the sales and price batches the summaries created. */
export interface ErpFloorSummarySnapshot {
  floorSummaries: FloorSummary[];
  floorScans: FloorScan[];
  sales: Sale[];
  priceBatches: PriceBatch[];
}

/** `GET /erp/approvals/snapshot` — every approval request, newest first (newest 5 000). */
export interface ErpApprovalsSnapshot {
  approvals: Approval[];
}

/** `GET /erp/deductions/snapshot` — posted deductions (newest 20 000), pay batches, open and settled debts, and the floor charges. */
export interface ErpDeductionsSnapshot {
  deductions: Deduction[];
  payBatches: PayBatch[];
  internalInvoices: InternalInvoice[];
  merchantLoans: MerchantLoan[];
  growerCharges: GrowerCharge[];
}

/** `GET /erp/payments/snapshot` — payment schedules, their lines (credit accounts masked unless the caller handles payments) and history. */
export interface ErpPaymentsSnapshot {
  schedules: PaymentSchedule[];
  lines: PaymentScheduleLine[];
  transactions: PaymentTransaction[];
}

/** `GET /erp/dispatch/snapshot` — dispatch notes (newest 5 000) and the shipment files generated for them. */
export interface ErpDispatchSnapshot {
  dispatchNotes: DispatchNote[];
  shipmentExports: ShipmentExport[];
}
