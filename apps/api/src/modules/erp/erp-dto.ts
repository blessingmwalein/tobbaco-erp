import type { Role, StaffUser, StaffUserRole, StaffUserSellingPoint } from "@prisma/client";
import type { AppUser, Bale, BaleLocation, Creditor, Deduction, DispatchNote, ShipmentExport, PaymentSchedule, PaymentScheduleLine, PaymentTransaction, DeliveryNote, FloorScan, FloorSummary, Grower, GrowerBankAccount, GrowerBooking, GrowerCharge, ImportJob, InternalInvoice, MerchantLoan, PayBatch as PayBatchDto, ImportRowError, Permission, PriceBatch, Approval, Sale, TicketEvent, ReceivingSaleDate, RoleDef, ScaleReading, Season, SellingPoint, StartOfDay, StopOrder, TimbGrade, TransporterNote, TransporterNoteState, DeliveryNoteState, Warehouse } from "@tobacco/shared";

/**
 * Prisma rows → the ERP entity types of @tobacco/shared (`AppUser`, `RoleDef`, …) — the same shapes the mock layer holds, so the web
 * pages and the mock bridge need no reshaping. Timestamps are ISO strings.
 */
export type StaffRow = StaffUser & { roles: Pick<StaffUserRole, "roleId">[]; sellingPoints: Pick<StaffUserSellingPoint, "sellingPointId">[] };

export const STAFF_INCLUDE = { roles: { select: { roleId: true } }, sellingPoints: { select: { sellingPointId: true } } } as const;

export function toAppUser(u: StaffRow, opts: { directory?: boolean } = {}): AppUser {
  return {
    id: u.id,
    name: u.name,
    // A non-administrator sees colleagues' names (for "captured by …") but not their contact or per-user overrides.
    email: opts.directory ? "" : u.email,
    roleIds: u.roles.map((r) => r.roleId).sort(),
    active: u.active,
    sellingPointIds: u.sellingPoints.map((s) => s.sellingPointId).sort(),
    permissionOverrides: opts.directory ? { grant: [], deny: [] } : { grant: u.permissionGrants as Permission[], deny: u.permissionDenies as Permission[] },
    lastLoginAt: u.lastLoginAt?.toISOString(),
    // Pending invitation (no password yet) — the users page shows "Invited".
    ...(u.passwordHash ? {} : { pendingActivation: true }),
  };
}

export function toRoleDef(r: Role): RoleDef {
  return { id: r.id, name: r.name, description: r.description, permissions: r.permissions as Permission[], isSystem: r.isSystem, isDemoOnly: r.isDemoOnly || undefined, source: r.source };
}

export const toSeason = (s: { id: string; year: number; active: boolean }): Season => ({ id: s.id, year: s.year, active: s.active });

export const toSellingPoint = (s: { id: string; code: string; name: string; active: boolean; saleRooms: string[]; floorRows: number }): SellingPoint => ({
  id: s.id,
  code: s.code,
  name: s.name,
  active: s.active,
  saleRooms: s.saleRooms,
  floorRows: s.floorRows,
});

export const toBaleLocation = (l: { code: string; description: string }): BaleLocation => ({ code: l.code, description: l.description });

export const toTimbGrade = (g: { code: string; description: string | null; isReason: boolean; isDemo: boolean }): TimbGrade => ({
  code: g.code,
  description: g.description ?? undefined,
  isReason: g.isReason,
  ...(g.isDemo ? { isDemo: true } : {}),
});

export const toWarehouse = (w: { code: string; name: string; active: boolean; isDemo: boolean; buyers: Array<{ code: string }> }): Warehouse => ({
  code: w.code,
  name: w.name,
  buyerCodes: w.buyers.map((b) => b.code).sort(),
  active: w.active,
  ...(w.isDemo ? { isDemo: true } : {}),
});

// ── Registers and daily setup ────────────────────────────────────────────────
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** `@db.Date` columns come back as UTC-midnight dates: the yyyy-mm-dd the UI uses is their UTC date. */
export const dateColumn = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

export const toGrower = (g: { growerNo: string; firstName: string; surname: string; initial: string | null; district: number; cellphone: string | null; active: boolean; season: number; isDemo: boolean }, opts: { hidePhone?: boolean } = {}): Grower => ({
  growerNo: g.growerNo,
  firstName: g.firstName,
  surname: g.surname,
  ...(g.initial ? { initial: g.initial } : {}),
  district: g.district,
  ...(g.cellphone && !opts.hidePhone ? { cellphone: g.cellphone } : {}),
  active: g.active,
  season: g.season,
  ...(g.isDemo ? { isDemo: true } : {}),
});

/** "ZW-BANK-123456789" → "••••6789". Used for staff who do not handle payments and in audit rows. */
export const maskAccountNo = (v: string): string => (v.length <= 4 ? "••••" : `••••${v.slice(-4)}`);

export const toBankAccount = (
  a: { id: string; growerNo: string; currency: string; bankName: string; bankCode: string; branchCode: string; accountNo: string; accountName: string; isDemo: boolean },
  opts: { maskAccount?: boolean } = {},
): GrowerBankAccount => ({
  id: a.id,
  growerNo: a.growerNo,
  currency: a.currency,
  bankName: a.bankName,
  bankCode: a.bankCode,
  branchCode: a.branchCode,
  accountNo: opts.maskAccount ? maskAccountNo(a.accountNo) : a.accountNo,
  accountName: a.accountName,
  ...(a.isDemo ? { isDemo: true } : {}),
});

export const toCreditor = (c: { code: string; name: string; kind: "TIMB_CREDITOR" | "FLOOR_CHARGE"; cellphone: string | null; isDemo: boolean }): Creditor => ({
  code: c.code,
  name: c.name,
  kind: c.kind,
  ...(c.cellphone ? { cellphone: c.cellphone } : {}),
  ...(c.isDemo ? { isDemo: true } : {}),
});

export const toSaleDate = (d: { id: string; sellingPointId: string; date: Date; isActive: boolean; canScanFloorSummary: boolean; createdBy: string | null; createdAt: Date }): ReceivingSaleDate => ({
  id: d.id,
  sellingPointId: d.sellingPointId,
  date: isoDay(d.date),
  isActive: d.isActive,
  canScanFloorSummary: d.canScanFloorSummary,
  createdBy: d.createdBy ?? "",
  createdAt: d.createdAt.toISOString(),
});

export const toStartOfDay = (s: { id: string; sellingPointId: string; sellingDate: Date; exchangeRate: { toFixed(dp: number): string }; status: "DRAFT" | "POSTED"; createdBy: string | null; createdAt: Date; postedBy: string | null; postedAt: Date | null }): StartOfDay => ({
  id: s.id,
  sellingPointId: s.sellingPointId,
  sellingDate: isoDay(s.sellingDate),
  exchangeRate: s.exchangeRate.toFixed(8),
  status: s.status,
  createdBy: s.createdBy ?? "",
  createdAt: s.createdAt.toISOString(),
  ...(s.postedBy ? { postedBy: s.postedBy } : {}),
  ...(s.postedAt ? { postedAt: s.postedAt.toISOString() } : {}),
});

// ── TIMB imports ─────────────────────────────────────────────────────────────
export const toImportJob = (
  j: { id: string; ref: string; type: ImportJob["type"]; filename: string; sizeBytes: number; status: ImportJob["status"]; created: number; updated: number; errorCount: number; rowErrors: unknown; checksum: string; startedAt: Date; finishedAt: Date | null; userId: string | null; resultMessage: string | null; isSample: boolean },
  records: Array<Record<string, string>> = [],
): ImportJob => ({
  id: j.id,
  ref: j.ref,
  type: j.type,
  filename: j.filename,
  sizeBytes: j.sizeBytes,
  status: j.status,
  created: j.created,
  updated: j.updated,
  errorCount: j.errorCount,
  rowErrors: Array.isArray(j.rowErrors) ? (j.rowErrors as ImportRowError[]) : [],
  records,
  checksum: j.checksum,
  startedAt: j.startedAt.toISOString(),
  ...(j.finishedAt ? { finishedAt: j.finishedAt.toISOString() } : {}),
  userId: j.userId ?? "",
  ...(j.resultMessage ? { resultMessage: j.resultMessage } : {}),
  isSample: j.isSample,
});

export const toBooking = (b: { id: string; bookedId: string; sellDate: Date; season: number; growerNo: string; bookDate: Date; balesBooked: number; sourceBales: number; floor: string; bookedBy: string; updatedAt: Date; importJobId: string | null; grower: { firstName: string; surname: string } }): GrowerBooking => ({
  id: b.id,
  bookedId: b.bookedId,
  sellDate: isoDay(b.sellDate),
  season: b.season,
  growerNo: b.growerNo,
  firstName: b.grower.firstName,
  surname: b.grower.surname,
  bookDate: isoDay(b.bookDate),
  balesBooked: b.balesBooked,
  sourceBales: b.sourceBales,
  floor: b.floor,
  bookedBy: b.bookedBy,
  lastUpdated: b.updatedAt.toISOString(),
  ...(b.importJobId ? { importJobId: b.importJobId } : {}),
});

export const toStopOrder = (s: { id: string; timbFile: string; fileDate: Date; growerNo: string; creditorCode: string; stopOrderNo: number; amount1Cents: number; amount2Cents: number; amount3Cents: number; paidAmountCents: number; priority: number; recType: string; percent: number; season: number; createdAt: Date; importJobId: string | null }): StopOrder => ({
  id: s.id,
  timbFile: s.timbFile,
  fileDate: isoDay(s.fileDate),
  growerNo: s.growerNo,
  creditorCode: s.creditorCode,
  amount1Cents: s.amount1Cents,
  amount2Cents: s.amount2Cents,
  amount3Cents: s.amount3Cents,
  paidAmountCents: s.paidAmountCents,
  priority: s.priority,
  recType: s.recType,
  stopOrderNo: s.stopOrderNo,
  percent: s.percent,
  season: s.season,
  createdAt: s.createdAt.toISOString(),
  ...(s.importJobId ? { importJobId: s.importJobId } : {}),
});

// ── Receiving ────────────────────────────────────────────────────────────────
export const toTransporterNote = (n: {
  id: string; docNo: string; state: TransporterNoteState; sellingPointId: string; transporterName: string; idNumber: string; vehicleReg: string; phone: string; permitNo: string | null;
  createdBy: string | null; createdAt: Date; completedAt: Date | null; isDemo: boolean;
  lines: Array<{ position: number; growerNo: string; location: string; bales: number; saleDay: number; saleMonth: number; gdnId: string | null }>;
}): TransporterNote => ({
  id: n.id,
  docNo: n.docNo,
  state: n.state,
  sellingPointId: n.sellingPointId,
  transporterName: n.transporterName,
  idNumber: n.idNumber,
  vehicleReg: n.vehicleReg,
  phone: n.phone,
  ...(n.permitNo ? { permitNo: n.permitNo } : {}),
  growers: [...n.lines].sort((a, b) => a.position - b.position).map((l) => ({ growerNo: l.growerNo, location: l.location, bales: l.bales, saleDay: l.saleDay, saleMonth: l.saleMonth, ...(l.gdnId ? { gdnId: l.gdnId } : {}) })),
  createdBy: n.createdBy ?? "",
  createdAt: n.createdAt.toISOString(),
  ...(n.completedAt ? { completedAt: n.completedAt.toISOString() } : {}),
  ...(n.isDemo ? { isDemo: true } : {}),
});

export const toDeliveryNote = (d: {
  id: string; docNo: string; transporterNoteId: string | null; growerNo: string; location: string; row: number | null; balesDeclared: number; state: DeliveryNoteState; sellingPointId: string; sellingDate: Date;
  season: number; floorSale: number; startBarcode: string | null; lotHighest: number | null; lotLowest: number | null; deliveryClosedAt: Date | null; ticketsConfirmedAt: Date | null; isDemo: boolean; createdAt: Date; updatedAt: Date;
}): DeliveryNote => ({
  id: d.id,
  docNo: d.docNo,
  ...(d.transporterNoteId ? { transporterNoteId: d.transporterNoteId } : {}),
  growerNo: d.growerNo,
  location: d.location,
  ...(d.row !== null ? { row: d.row } : {}),
  balesDeclared: d.balesDeclared,
  state: d.state,
  sellingPointId: d.sellingPointId,
  sellingDate: isoDay(d.sellingDate),
  season: d.season,
  floorSale: d.floorSale,
  ...(d.startBarcode ? { startBarcode: d.startBarcode } : {}),
  ...(d.lotHighest !== null ? { lotHighest: d.lotHighest } : {}),
  ...(d.lotLowest !== null ? { lotLowest: d.lotLowest } : {}),
  ...(d.deliveryClosedAt ? { deliveryClosedAt: d.deliveryClosedAt.toISOString() } : {}),
  ...(d.ticketsConfirmedAt ? { ticketsConfirmedAt: d.ticketsConfirmedAt.toISOString() } : {}),
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
  ...(d.isDemo ? { isDemo: true } : {}),
});

export const toFloorBale = (b: {
  id: string; scaleBarcode: string; ticketBarcode: string | null; growerNo: string; deliveryNoteId: string; group: number; lot: string; mass: number; ejected: boolean; printed: boolean;
  capturedBy: string | null; capturedAt: Date; isDemo: boolean; ticketDate: Date | null; floorRow: number | null; scannedAt: Date | null; saleId: string | null;
  timbGrade: string | null; hessianOwner: string | null; buyerCode: string | null; buyerGrade: string | null; priceCents: number | null; saleCode: string | null; batchPriceCents: number | null;
  dispatchNoteId: string | null;
}): Bale => ({
  id: b.id,
  scaleBarcode: b.scaleBarcode,
  ...(b.ticketBarcode ? { ticketBarcode: b.ticketBarcode } : {}),
  growerNo: b.growerNo,
  gdnId: b.deliveryNoteId,
  group: b.group,
  lot: b.lot,
  mass: b.mass,
  ejected: b.ejected,
  printed: b.printed,
  ...(b.ticketDate ? { ticketDate: isoDay(b.ticketDate) } : {}),
  ...(b.floorRow !== null ? { floorRow: b.floorRow } : {}),
  ...(b.scannedAt ? { scannedAt: b.scannedAt.toISOString() } : {}),
  ...(b.saleId ? { saleId: b.saleId } : {}),
  ...(b.timbGrade ? { timbGrade: b.timbGrade } : {}),
  ...(b.hessianOwner ? { hessianOwner: b.hessianOwner } : {}),
  ...(b.buyerCode ? { buyerCode: b.buyerCode } : {}),
  ...(b.buyerGrade ? { buyerGrade: b.buyerGrade } : {}),
  ...(b.priceCents !== null ? { priceCents: b.priceCents } : {}),
  ...(b.saleCode ? { saleCode: b.saleCode } : {}),
  ...(b.batchPriceCents !== null ? { batchPriceCents: b.batchPriceCents } : {}),
  ...(b.dispatchNoteId ? { dispatchNoteId: b.dispatchNoteId } : {}),
  capturedBy: b.capturedBy ?? "",
  capturedAt: b.capturedAt.toISOString(),
  ...(b.isDemo ? { isDemo: true } : {}),
});

export const toScaleReading = (r: { scaleBarcode: string; mass: number; weighedAt: Date; scaleId: string; isDemo: boolean }): ScaleReading => ({
  scaleBarcode: r.scaleBarcode,
  mass: r.mass,
  weighedAt: r.weighedAt.toISOString(),
  scaleId: r.scaleId,
  ...(r.isDemo ? { isDemo: true } : {}),
});

// ── Tickets and floor summary ────────────────────────────────────────────────
export const toTicketEvent = (e: { id: string; gdnId: string; kind: TicketEvent["kind"]; at: Date; userId: string | null; detail: string }): TicketEvent => ({
  id: e.id,
  gdnId: e.gdnId,
  kind: e.kind,
  at: e.at.toISOString(),
  userId: e.userId ?? "",
  detail: e.detail,
});

export const toFloorSummary = (f: { id: string; gdnId: string; growerNo: string; sellingPointId: string; sellingDate: Date; season: number; district: number; row: number; groupFirst: number; groupLast: number; totalBales: number; unbooked: number; sellingTime: string | null; isDemo: boolean }): FloorSummary => ({
  id: f.id,
  gdnId: f.gdnId,
  growerNo: f.growerNo,
  sellingPointId: f.sellingPointId,
  sellingDate: isoDay(f.sellingDate),
  season: f.season,
  district: f.district,
  row: f.row,
  groupFirst: f.groupFirst,
  groupLast: f.groupLast,
  totalBales: f.totalBales,
  unbooked: f.unbooked,
  ...(f.sellingTime ? { sellingTime: f.sellingTime } : {}),
  ...(f.isDemo ? { isDemo: true } : {}),
});

export const toFloorScan = (s: { id: string; barcode: string; row: number | null; saleRoom: string; at: Date; userId: string | null; result: FloorScan["result"]; message: string }): FloorScan => ({
  id: s.id,
  barcode: s.barcode,
  ...(s.row !== null ? { row: s.row } : {}),
  saleRoom: s.saleRoom,
  at: s.at.toISOString(),
  userId: s.userId ?? "",
  result: s.result,
  message: s.message,
});

export const toSale = (s: {
  id: string; refNo: number; saleNo: number; growerNo: string; sellingPointId: string; floorCode: string; saleDate: Date; gdnId: string; priceBatchId: string | null; status: Sale["status"]; released: boolean;
  releasedAt: Date | null; releasedBy: string | null; payBatchNo: number | null; zwgPaymentRef: string | null; usdPaymentRef: string | null; balancedAt: Date | null; balancedBy: string | null;
  processedAt: Date | null; processedBy: string | null; createdAt: Date; updatedAt: Date; isDemo: boolean;
}): Sale => ({
  id: s.id,
  refNo: s.refNo,
  saleNo: s.saleNo,
  growerNo: s.growerNo,
  sellingPointId: s.sellingPointId,
  floorCode: s.floorCode,
  saleDate: isoDay(s.saleDate),
  gdnId: s.gdnId,
  priceBatchId: s.priceBatchId ?? "",
  status: s.status,
  released: s.released,
  ...(s.releasedAt ? { releasedAt: s.releasedAt.toISOString() } : {}),
  ...(s.releasedBy ? { releasedBy: s.releasedBy } : {}),
  ...(s.payBatchNo !== null ? { payBatchNo: s.payBatchNo } : {}),
  ...(s.zwgPaymentRef ? { zwgPaymentRef: s.zwgPaymentRef } : {}),
  ...(s.usdPaymentRef ? { usdPaymentRef: s.usdPaymentRef } : {}),
  ...(s.balancedAt ? { balancedAt: s.balancedAt.toISOString() } : {}),
  ...(s.balancedBy ? { balancedBy: s.balancedBy } : {}),
  ...(s.processedAt ? { processedAt: s.processedAt.toISOString() } : {}),
  ...(s.processedBy ? { processedBy: s.processedBy } : {}),
  createdAt: s.createdAt.toISOString(),
  updatedAt: s.updatedAt.toISOString(),
  ...(s.isDemo ? { isDemo: true } : {}),
});

export const toPriceBatch = (b: { id: string; refNo: number; saleId: string; growerNo: string; saleNo: number; sellingDate: Date; sellingPointId: string; status: PriceBatch["status"]; postedBy: string | null; postedAt: Date | null; lastUpdatedBy: string | null; createdAt: Date; isDemo: boolean }): PriceBatch => ({
  id: b.id,
  refNo: b.refNo,
  saleId: b.saleId,
  growerNo: b.growerNo,
  saleNo: b.saleNo,
  sellingDate: isoDay(b.sellingDate),
  sellingPointId: b.sellingPointId,
  status: b.status,
  ...(b.postedBy ? { postedBy: b.postedBy } : {}),
  ...(b.postedAt ? { postedAt: b.postedAt.toISOString() } : {}),
  lastUpdatedBy: b.lastUpdatedBy ?? "",
  createdAt: b.createdAt.toISOString(),
  ...(b.isDemo ? { isDemo: true } : {}),
});

// ── Approvals ────────────────────────────────────────────────────────────────
export const toApproval = (a: { id: string; ref: string; entityType: string; entityId: string; entityRef: string; action: string; requestedBy: string; requestReason: string; requestedAt: Date; status: Approval["status"]; decidedBy: string | null; decisionReason: string | null; decidedAt: Date | null }): Approval => ({
  id: a.id,
  ref: a.ref,
  entityType: a.entityType,
  entityId: a.entityId,
  entityRef: a.entityRef,
  action: a.action,
  requestedBy: a.requestedBy,
  requestReason: a.requestReason,
  requestedAt: a.requestedAt.toISOString(),
  status: a.status,
  ...(a.decidedBy ? { decidedBy: a.decidedBy } : {}),
  ...(a.decisionReason ? { decisionReason: a.decisionReason } : {}),
  ...(a.decidedAt ? { decidedAt: a.decidedAt.toISOString() } : {}),
});

// ── Deductions ───────────────────────────────────────────────────────────────
export const toDeduction = (d: { id: string; saleId: string; growerNo: string; source: Deduction["source"]; sequence: number; creditorCode: string; creditorName: string; description: string; currency: string; amountCents: number; paidCents: number; payBatchNo: number; sellingDate: Date; createdAt: Date; isDemoAmount: boolean }): Deduction => ({
  id: d.id,
  saleId: d.saleId,
  growerNo: d.growerNo,
  source: d.source,
  sequence: d.sequence,
  creditorCode: d.creditorCode,
  creditorName: d.creditorName,
  description: d.description,
  currency: d.currency,
  amountCents: d.amountCents,
  paidCents: d.paidCents,
  payBatchNo: d.payBatchNo,
  sellingDate: isoDay(d.sellingDate),
  createdAt: d.createdAt.toISOString(),
  ...(d.isDemoAmount ? { isDemoAmount: true } : {}),
});

export const toInternalInvoice = (i: { id: string; growerNo: string; creditorCode: string; description: string; amountCents: number; currency: string; status: InternalInvoice["status"]; isDemo: boolean }): InternalInvoice => ({
  id: i.id,
  growerNo: i.growerNo,
  creditorCode: i.creditorCode,
  description: i.description,
  amountCents: i.amountCents,
  currency: i.currency,
  status: i.status,
  ...(i.isDemo ? { isDemo: true } : {}),
});

export const toMerchantLoan = (l: { id: string; growerNo: string; creditorCode: string; balanceCents: number; currency: string; status: MerchantLoan["status"]; isDemo: boolean }): MerchantLoan => ({
  id: l.id,
  growerNo: l.growerNo,
  creditorCode: l.creditorCode,
  balanceCents: l.balanceCents,
  currency: l.currency,
  status: l.status,
  ...(l.isDemo ? { isDemo: true } : {}),
});

export const toGrowerCharge = (c: { code: string; name: string; creditorCode: string; order: number; currency: string; active: boolean; isDemo: boolean; amounts: Array<{ growerNo: string; amountCents: number }> }): GrowerCharge => ({
  code: c.code,
  name: c.name,
  creditorCode: c.creditorCode,
  order: c.order,
  currency: c.currency,
  basis: "UNVERIFIED",
  demoAmountCentsByGrower: Object.fromEntries(c.amounts.map((a) => [a.growerNo, a.amountCents])),
  active: c.active,
  ...(c.isDemo ? { isDemo: true } : {}),
});

export const toPayBatch = (b: { no: number; sellingPointId: string; saleDate: Date; createdAt: Date; createdBy: string | null; sales: Array<{ id: string }> }): PayBatchDto => ({
  no: b.no,
  sellingPointId: b.sellingPointId,
  saleDate: isoDay(b.saleDate),
  saleIds: b.sales.map((s) => s.id),
  createdAt: b.createdAt.toISOString(),
  createdBy: b.createdBy ?? "",
});

// ── Grower payments ──────────────────────────────────────────────────────────
/** Position of a line in its schedule: the number at the end of its id (`pline-1001-usd-10` → 10), so 10 sorts after 2. */
export const lineSequence = (id: string): number => Number(id.split("-").pop()) || 0;

export const toPaymentSchedule = (s: { id: string; ref: string; payBatchNo: number; currency: string; invoicesDate: Date; sellingPointId: string; status: PaymentSchedule["status"]; generatedAt: Date; generatedBy: string | null; excluded: unknown; csvFilename: string; csvDownloads: number; isDemo: boolean }): PaymentSchedule => ({
  id: s.id,
  ref: s.ref,
  payBatchNo: s.payBatchNo,
  currency: s.currency,
  invoicesDate: isoDay(s.invoicesDate),
  sellingPointId: s.sellingPointId,
  status: s.status,
  generatedAt: s.generatedAt.toISOString(),
  generatedBy: s.generatedBy ?? "",
  excluded: Array.isArray(s.excluded) ? (s.excluded as PaymentSchedule["excluded"]) : [],
  csvFilename: s.csvFilename,
  csvDownloads: s.csvDownloads,
  ...(s.isDemo ? { isDemo: true } : {}),
});

/** `maskAccount`: staff who do not handle payments see "••••6789" instead of the credit account. */
export const toPaymentLine = (
  l: { id: string; scheduleId: string; growerNo: string; beneficiary: string; currency: string; creditAccount: string; amountCents: bigint; debitAccount: string; companyName: string; batchReference: string; transactionId: string; bankCode: string; bank: string; branchCode: string; transactionType: string; transactionDate: Date; status: PaymentScheduleLine["status"]; confirmationRef: string | null; confirmedAt: Date | null; confirmedBy: string | null; failureReason: string | null },
  opts: { maskAccount?: boolean } = {},
): PaymentScheduleLine => ({
  id: l.id,
  scheduleId: l.scheduleId,
  growerNo: l.growerNo,
  beneficiary: l.beneficiary,
  currency: l.currency,
  creditAccount: opts.maskAccount ? maskAccountNo(l.creditAccount) : l.creditAccount,
  amountCents: Number(l.amountCents),
  debitAccount: l.debitAccount,
  companyName: l.companyName,
  batchReference: l.batchReference,
  transactionId: l.transactionId,
  bankCode: l.bankCode,
  bank: l.bank,
  branchCode: l.branchCode,
  transactionType: l.transactionType,
  transactionDate: isoDay(l.transactionDate),
  status: l.status,
  ...(l.confirmationRef ? { confirmationRef: l.confirmationRef } : {}),
  ...(l.confirmedAt ? { confirmedAt: l.confirmedAt.toISOString() } : {}),
  ...(l.confirmedBy ? { confirmedBy: l.confirmedBy } : {}),
  ...(l.failureReason ? { failureReason: l.failureReason } : {}),
});

export const toPaymentTransaction = (t: { id: string; scheduleId: string; lineId: string | null; kind: PaymentTransaction["kind"]; at: Date; userId: string | null; reference: string | null; amountCents: bigint | null; note: string }): PaymentTransaction => ({
  id: t.id,
  scheduleId: t.scheduleId,
  ...(t.lineId ? { lineId: t.lineId } : {}),
  kind: t.kind,
  at: t.at.toISOString(),
  userId: t.userId ?? "",
  ...(t.reference ? { reference: t.reference } : {}),
  ...(t.amountCents !== null ? { amountCents: Number(t.amountCents) } : {}),
  note: t.note,
});

// ── Floor dispatch ───────────────────────────────────────────────────────────
/** `baleIds`: the bales on the note (a cancelled note's are the ones it held when cancelled). */
export const toDispatchNote = (
  n: { id: string; ref: string; state: DispatchNote["state"]; warehouseCode: string; product: string; noTransportDetails: boolean; transportName: string | null; truckReg: string | null; driver: string | null; driverNationalId: string | null; driverCell: string | null; totalBales: number; totalMass: number; createdBy: string | null; createdAt: Date; loadingDoneAt: Date | null; dispatchDate: Date | null; postedBy: string | null; postedAt: Date | null; cancelReason: string | null; cancelledBy: string | null; cancelledAt: Date | null; cancelledBaleIds: string[]; mobileCreated: boolean; isDemo: boolean },
  baleIds: string[],
): DispatchNote => ({
  id: n.id,
  ref: n.ref,
  state: n.state,
  warehouseCode: n.warehouseCode,
  product: "GREEN",
  noTransportDetails: n.noTransportDetails,
  ...(n.transportName ? { transportName: n.transportName } : {}),
  ...(n.truckReg ? { truckReg: n.truckReg } : {}),
  ...(n.driver ? { driver: n.driver } : {}),
  ...(n.driverNationalId ? { driverNationalId: n.driverNationalId } : {}),
  ...(n.driverCell ? { driverCell: n.driverCell } : {}),
  baleIds: n.state === "CANCELLED" ? n.cancelledBaleIds : baleIds,
  totalBales: n.totalBales,
  totalMass: n.totalMass,
  createdBy: n.createdBy ?? "",
  createdAt: n.createdAt.toISOString(),
  ...(n.loadingDoneAt ? { loadingDoneAt: n.loadingDoneAt.toISOString() } : {}),
  ...(n.dispatchDate ? { dispatchDate: isoDay(n.dispatchDate) } : {}),
  ...(n.postedBy ? { postedBy: n.postedBy } : {}),
  ...(n.postedAt ? { postedAt: n.postedAt.toISOString() } : {}),
  ...(n.cancelReason ? { cancelReason: n.cancelReason } : {}),
  ...(n.cancelledBy ? { cancelledBy: n.cancelledBy } : {}),
  ...(n.cancelledAt ? { cancelledAt: n.cancelledAt.toISOString() } : {}),
  mobileCreated: n.mobileCreated,
  ...(n.isDemo ? { isDemo: true } : {}),
});

export const toShipmentExport = (e: { id: string; dispatchNoteId: string; filename: string; generatedAt: Date; generatedBy: string | null; rowCount: number; csv: string; isMockFormat: boolean }): ShipmentExport => ({
  id: e.id,
  dispatchNoteId: e.dispatchNoteId,
  filename: e.filename,
  generatedAt: e.generatedAt.toISOString(),
  generatedBy: e.generatedBy ?? "",
  rowCount: e.rowCount,
  csv: e.csv,
  isMockFormat: e.isMockFormat,
});
