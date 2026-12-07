import type { BuyerPermission } from "./permissions";
import type { ReportArea, ReportColumnDto, ReportFilterKey } from "./dto/reports";

/**
 * The Buyer Portal report catalogue — ONE definition per report, shared by the API (which builds the rows) and the web
 * workbench (which renders the filters, columns and tabs). Formulas and semantics are documented in
 * docs/buyer-portal/REPORTS.md.
 */
export const REPORT_IDS = [
  "purchase-register",
  "invoice-charges",
  "purchases-by-grade",
  "flow-disk-imports",
  "sales-reconciliation",
  "purchase-shipment-received",
  "shipment-register",
  "dispatched-shipments",
  "receiving-sessions",
  "bale-discrepancies",
  "missing-bales",
  "stock-by-location",
  "stock-by-grade",
  "inventory-position",
  "warehouse-movements",
  "processing-reconciliation",
  "processed-stock",
] as const;
export type ReportId = (typeof REPORT_IDS)[number];

export interface ReportOption {
  value: string;
  label: string;
}

export interface ReportDefinition {
  id: ReportId;
  area: ReportArea;
  title: string;
  description: string;
  filters: ReportFilterKey[];
  /** What the date range filters (shown on the picker and in the exports). */
  dateLabel?: string;
  statusLabel?: string;
  statusOptions?: ReportOption[];
  kindLabel?: string;
  kindOptions?: ReportOption[];
  columns: ReportColumnDto[];
  /** Permissions needed IN ADDITION to `buyer.reports.view`, so a role never sees data it cannot open elsewhere. */
  requires: BuyerPermission[];
  defaultSort: { key: string; dir: "asc" | "desc" };
  /** Order used instead of `defaultSort` while "only with differences" is on and the user picked no sort. */
  varianceSort?: { key: string; dir: "asc" | "desc" };
  /** Shown under the table and in the exports. */
  notes?: string[];
  /** Excel sheet name when the title is longer than Excel's 31-character limit. */
  sheetName?: string;
}

export const REPORT_AREAS: Array<{ id: ReportArea; title: string; description: string }> = [
  { id: "purchases", title: "Purchase Reports", description: "What was bought at the floor, what it cost, and the invoice charges." },
  { id: "receiving", title: "Receiving Reports", description: "Purchase vs shipment vs received: what the invoice says, what the floor sent, what was scanned." },
  { id: "inventory", title: "Inventory Reports", description: "Stock on hand by warehouse, location and grade, bale-level position, ageing and movements." },
  { id: "processing", title: "Processing Reports", description: "What was sent to the factory, what came back in cartons and what was lost, and the processed stock by grade and deck." },
];

const opt = (value: string, label: string): ReportOption => ({ value, label });

const RECEIVING_STATUSES = [
  opt("NOT_STARTED", "Not started"),
  opt("PARTIALLY_DISPATCHED", "Partially dispatched"),
  opt("IN_PROGRESS", "In progress"),
  opt("PARTIALLY_RECEIVED", "Partially received"),
  opt("COMPLETE", "Complete"),
];
const RECONCILIATION_STATUSES = [opt("AWAITING_SHIPMENTS", "Awaiting shipments"), opt("IN_PROGRESS", "In progress"), opt("CLOSED", "Closed")];
const SHIPMENT_STATUSES = [
  opt("IN_TRANSIT", "In transit"),
  opt("ARRIVED", "Arrived"),
  opt("RECEIVING", "Being received"),
  opt("CONFIRMED", "Confirmed (awaiting storage)"),
  opt("ALLOCATED", "Received and stored"),
  opt("CANCELLED", "Cancelled"),
];
const DISPATCHED_SHIPMENT_STATUSES = SHIPMENT_STATUSES.filter((o) => o.value !== "CANCELLED");
const SHORTFALL_REASON_OPTIONS = [opt("LOST_IN_TRANSIT", "Lost in transit"), opt("NOT_DISPATCHED", "Not dispatched"), opt("NOT_RECEIVED", "Not received"), opt("OTHER", "Other")];
const SHORTFALL_STATUS_OPTIONS = [opt("OPEN", "Reported"), opt("INVESTIGATING", "Investigating"), opt("RESOLVED", "Awaiting approval"), opt("APPROVED", "Approved")];
const DISPATCH_STATUSES = [opt("DISPATCHED", "Sent: nothing back yet"), opt("PARTIALLY_RETURNED", "Cartons received"), opt("RETURNED", "Returned"), opt("CLOSED", "Closed")];
const BALE_STATUSES = [
  opt("IN_STOCK", "In stock"),
  opt("RETURNED", "Returned from processing"),
  opt("EXCEPTION", "Exception"),
  opt("EXPECTED", "Expected (not received)"),
  opt("DISPATCHED", "Dispatched / in transit"),
  opt("SUPERSEDED", "Superseded"),
];

const col = (key: string, header: string, format: ReportColumnDto["format"], extra: Partial<ReportColumnDto> = {}): ReportColumnDto => ({ key, header, format, ...extra });

export const REPORT_CATALOGUE: ReportDefinition[] = [
  // ── Purchase reports ───────────────────────────────────────────────────────
  {
    id: "purchase-register",
    area: "purchases",
    title: "Purchase Register",
    description: "One row per purchase: sale date, floor, invoice, bales, mass, value, what is payable and how far receiving has got.",
    filters: ["dateRange", "floor", "search", "status", "kind"],
    dateLabel: "Sale date",
    statusLabel: "Receiving status",
    statusOptions: RECEIVING_STATUSES,
    kindLabel: "Reconciliation",
    kindOptions: RECONCILIATION_STATUSES,
    requires: ["buyer.purchases.view"],
    defaultSort: { key: "saleDate", dir: "desc" },
    columns: [
      col("reference", "Purchase", "mono", { sortable: true }),
      col("saleDate", "Sale date", "date", { sortable: true }),
      col("floorName", "Floor", "text", { sortable: true }),
      col("invoiceNo", "Invoice", "mono"),
      col("bales", "Bales", "int", { sortable: true }),
      col("massKg", "Mass (kg)", "mass", { sortable: true }),
      col("avgUsc", "Avg USc/kg", "money"),
      col("usd", "Value (US$)", "money", { sortable: true, currency: "USD" }),
      col("payableUsd", "Payable US$", "money", { currency: "USD" }),
      col("payableZig", "Payable ZiG", "money", { currency: "ZiG" }),
      col("shipments", "Shipments", "int"),
      col("receivingStatus", "Receiving", "status"),
      col("reconciliationStatus", "Reconciliation", "status"),
    ],
  },
  {
    id: "invoice-charges",
    area: "purchases",
    title: "Invoices & Charges",
    description: "Each buyer invoice with the tobacco value, the levies and floor charges (USD and ZiG) and the amount payable.",
    filters: ["dateRange", "floor", "search"],
    dateLabel: "Sale date",
    requires: ["buyer.purchases.view", "buyer.invoices.view"],
    defaultSort: { key: "saleDate", dir: "desc" },
    columns: [
      col("reference", "Invoice ref.", "mono", { sortable: true }),
      col("invoiceNo", "Invoice no.", "mono"),
      col("saleDate", "Sale date", "date", { sortable: true }),
      col("floorName", "Floor", "text", { sortable: true }),
      col("tobaccoUsd", "Tobacco US$", "money", { currency: "USD" }),
      col("tobaccoZig", "Tobacco ZiG", "money", { currency: "ZiG" }),
      col("govLevyUsd", "Gov. levy US$", "money", { currency: "USD" }),
      col("govLevyZig", "Gov. levy ZiG", "money", { currency: "ZiG" }),
      col("ttaUsd", "TTA levy US$", "money", { currency: "USD" }),
      col("ttaZig", "TTA levy ZiG", "money", { currency: "ZiG" }),
      col("clearingUsd", "Clearing US$", "money", { currency: "USD" }),
      col("clearingZig", "Clearing ZiG", "money", { currency: "ZiG" }),
      col("payableUsd", "Payable US$", "money", { sortable: true, currency: "USD" }),
      col("payableZig", "Payable ZiG", "money", { sortable: true, currency: "ZiG" }),
    ],
    notes: [
      "Amounts are shown as printed on the invoice; levy rates are not recomputed.",
      "Payable is the sum of section B (the USD/ZiG split plus levies and clearing). Section A, the tobacco value, is informational.",
    ],
  },
  {
    id: "purchases-by-grade",
    area: "purchases",
    title: "Purchases by Grade",
    description: "Bales, mass and value bought per buyer grade, with the average price and each grade's share.",
    filters: ["dateRange", "floor", "grade", "purchaseId"],
    dateLabel: "Sale date",
    requires: ["buyer.purchases.view"],
    defaultSort: { key: "bales", dir: "desc" },
    columns: [
      col("grade", "Buyer grade", "text", { sortable: true }),
      col("bales", "Bales", "int", { sortable: true }),
      col("massKg", "Mass (kg)", "mass", { sortable: true }),
      col("usd", "Value (US$)", "money", { sortable: true, currency: "USD" }),
      col("avgUsc", "Avg USc/kg", "money", { sortable: true }),
      col("share", "Share of bales", "percent", { sortable: true }),
    ],
  },
  {
    id: "flow-disk-imports",
    area: "purchases",
    title: "Flow Disk Import Register",
    description: "Every Flow Disk / invoice import: when, what file, how many rows were valid and where it ended up.",
    filters: ["dateRange", "search", "status"],
    dateLabel: "Imported on",
    statusLabel: "Import status",
    statusOptions: [opt("STAGED", "Staged"), opt("COMPLETED", "Completed"), opt("REJECTED_DUPLICATE", "Rejected (duplicate)"), opt("FAILED", "Failed"), opt("CANCELLED", "Cancelled")],
    requires: ["buyer.purchases.view"],
    defaultSort: { key: "createdAt", dir: "desc" },
    columns: [
      col("reference", "Import", "mono", { sortable: true }),
      col("filename", "File", "text"),
      col("createdAt", "Imported", "datetime", { sortable: true }),
      col("status", "Status", "status", { sortable: true }),
      col("records", "Rows", "int"),
      col("valid", "Valid", "int"),
      col("invalid", "Invalid", "int"),
      col("massKg", "Mass (kg)", "mass"),
      col("usd", "Value (US$)", "money", { currency: "USD" }),
      col("purchase", "Purchase", "mono"),
      col("format", "Format", "text"),
    ],
  },

  // ── Receiving reports ──────────────────────────────────────────────────────
  {
    id: "sales-reconciliation",
    area: "receiving",
    title: "Sales Reconciliation",
    sheetName: "Sales Reconciliation",
    varianceSort: { key: "missing", dir: "desc" }, // the sales with missing bales first
    description: "Per sale: what was bought, what was dispatched on shipments, what was received in the warehouse, and the bales that are missing: lost in transit, not dispatched or not received, with the notes on where they went.",
    filters: ["dateRange", "floor", "search", "kind", "onlyVariances"],
    dateLabel: "Sale date",
    kindLabel: "Reconciliation",
    kindOptions: RECONCILIATION_STATUSES,
    requires: ["buyer.purchases.view", "buyer.receiving.view"],
    defaultSort: { key: "saleDate", dir: "desc" },
    columns: [
      col("reference", "Sale / purchase", "mono", { sortable: true }),
      col("saleDate", "Sale date", "date", { sortable: true }),
      col("boughtBales", "Bales bought", "int", { sortable: true }),
      col("boughtKg", "Kg bought", "mass", { sortable: true }),
      col("dispatchedBales", "Dispatched", "int", { sortable: true }),
      col("receivedBales", "Received", "int", { sortable: true }),
      col("notYetDispatched", "Not yet dispatched", "int", { sortable: true }),
      col("outstanding", "Not yet received", "int", { sortable: true }),
      col("missing", "Missing", "int", { sortable: true }),
      col("lostInTransit", "Lost in transit", "int"),
      col("missingNotDispatched", "Not dispatched", "int"),
      col("missingNotReceived", "Not received", "int"),
      col("writtenOff", "Written off (approved)", "int"),
      col("awaitingApproval", "Awaiting approval", "int", { sortable: true }),
      col("result", "Result", "text", { width: 2 }),
      col("notes", "Notes on the missing bales", "text", { width: 4 }),
    ],
    notes: [
      "Bought = the invoice / Flow Disk. Dispatched = bales on shipments that have left (cancelled and still-loading shipments excluded). Received = bales scanned in at the warehouse.",
      "Not yet dispatched is not missing: those bales are simply still to be sent. A bale is missing only once someone has reported it, and it stays 'awaiting approval' until a supervisor has investigated and a second person approved.",
      "Not yet received = dispatched and still on the road or at the gate. Missing = lost in transit + not dispatched + not received (+ any other reason); written off = approved as lost. A sale is balanced when received plus written off equals bought.",
    ],
  },
  {
    id: "purchase-shipment-received",
    area: "receiving",
    title: "Purchase vs Shipment vs Received",
    sheetName: "Purchase-Shipment-Received",
    varianceSort: { key: "outstanding", dir: "desc" }, // the physical gap (dispatched, not received) first
    description: "Per purchase: what the invoice says was bought, what the floor's shipment sheets say was dispatched, and what was actually scanned in — with the differences.",
    filters: ["dateRange", "floor", "search", "kind", "onlyVariances"],
    dateLabel: "Sale date",
    kindLabel: "Reconciliation",
    kindOptions: RECONCILIATION_STATUSES,
    requires: ["buyer.purchases.view", "buyer.receiving.view"],
    defaultSort: { key: "saleDate", dir: "desc" },
    columns: [
      col("reference", "Purchase", "mono", { sortable: true }),
      col("saleDate", "Sale date", "date", { sortable: true }),
      col("floorName", "Floor", "text"),
      col("purchasedBales", "Purchased bales", "int", { sortable: true }),
      col("purchasedKg", "Purchased kg", "mass", { sortable: true }),
      col("dispatchedBales", "Dispatched bales", "int", { sortable: true }),
      col("dispatchedKg", "Dispatched kg", "mass"),
      col("receivedBales", "Received bales", "int", { sortable: true }),
      col("receivedKg", "Received kg (weighed)", "mass"),
      col("weighed", "Weighed", "text", { align: "right" }),
      col("notDispatched", "Not yet dispatched", "int", { sortable: true }),
      col("outstanding", "Outstanding", "int", { sortable: true }),
      col("massVarianceKg", "Mass variance (kg)", "mass", { sortable: true }),
      col("reconciliationStatus", "Reconciliation", "status"),
    ],
    notes: [
      "Purchased = the invoice / Flow Disk. Dispatched = the shipment manifests the floor sent (cancelled shipments excluded). Received = bales scanned in during receiving.",
      "Outstanding = dispatched but not yet received. Not yet dispatched = purchased but on no shipment.",
      "Mass variance = received weight minus dispatched weight, over bales that were weighed at receiving. Bales scanned without a weight are not part of the variance (see 'Weighed').",
      "'Only with differences' keeps purchases where any of not-yet-dispatched, outstanding or mass variance is not zero.",
    ],
  },
  {
    id: "shipment-register",
    area: "receiving",
    title: "Shipment Register",
    description: "Every shipment from the floor: truck and driver, destination, expected vs received, days in transit and where it stands.",
    filters: ["dateRange", "status", "warehouseId", "purchaseId", "search"],
    dateLabel: "Dispatch date",
    statusLabel: "Shipment status",
    statusOptions: SHIPMENT_STATUSES,
    requires: ["buyer.receiving.view"],
    defaultSort: { key: "dispatchDate", dir: "desc" },
    columns: [
      col("reference", "Shipment", "mono", { sortable: true }),
      col("purchase", "Purchase", "mono"),
      col("dispatchDate", "Dispatched", "date", { sortable: true }),
      col("truck", "Truck / trailer", "text"),
      col("driver", "Driver / transporter", "text"),
      col("destination", "Destination", "text"),
      col("expectedBales", "Expected bales", "int", { sortable: true }),
      col("receivedBales", "Received bales", "int"),
      col("expectedKg", "Expected kg", "mass"),
      col("receivedKg", "Received kg", "mass"),
      col("arrivedAt", "Arrived", "datetime", { sortable: true }),
      col("daysInTransit", "Days in transit", "int", { sortable: true }),
      col("status", "Status", "status", { sortable: true }),
    ],
    notes: ["Received kg is the manifest weight of the bales received so far. Days in transit counts from dispatch to arrival (or to today while still in transit)."],
  },
  {
    id: "dispatched-shipments",
    area: "receiving",
    title: "Dispatched Shipments",
    sheetName: "Dispatched Shipments",
    description: "Every truck that has left: when, the truck and driver, what it carried, how much of it has been received, and how long it has been on the road.",
    filters: ["dateRange", "status", "warehouseId", "purchaseId", "search"],
    dateLabel: "Dispatch date",
    statusLabel: "Shipment status",
    statusOptions: DISPATCHED_SHIPMENT_STATUSES,
    requires: ["buyer.receiving.view"],
    defaultSort: { key: "dispatchedAt", dir: "desc" },
    columns: [
      col("reference", "Shipment", "mono", { sortable: true }),
      col("dispatchedAt", "Dispatched", "datetime", { sortable: true }),
      col("purchase", "Purchase", "mono"),
      col("truck", "Truck / trailer", "text"),
      col("driver", "Driver", "text", { width: 2 }),
      col("transporter", "Transporter", "text"),
      col("destination", "Destination", "text"),
      col("bales", "Bales", "int", { sortable: true }),
      col("massKg", "Mass (kg)", "mass"),
      col("receivedBales", "Received", "int"),
      col("writtenOff", "Written off", "int"),
      col("outstanding", "Not yet received", "int", { sortable: true }),
      col("expectedArrivalAt", "Expected", "date"),
      col("daysOnTheRoad", "Days on the road", "int", { sortable: true }),
      col("timing", "Timing", "text"),
      col("status", "Status", "status", { sortable: true }),
    ],
    notes: [
      "Only shipments that have left are listed: a shipment still being loaded, or cancelled, is not a dispatch.",
      "Not yet received = bales on the truck that have not been scanned in and not been written off as missing. Days on the road counts to arrival, or to today while the truck is still on the road. A truck is overdue once its expected arrival day has ended.",
    ],
  },
  {
    id: "receiving-sessions",
    area: "receiving",
    title: "Receiving Sessions",
    description: "Scanning sessions: who ran them, when, how many bales were scanned against what was expected, and the exceptions raised.",
    filters: ["dateRange", "status", "purchaseId", "search"],
    dateLabel: "Started on",
    statusLabel: "Session status",
    statusOptions: [opt("OPEN", "Open"), opt("CONFIRMED", "Confirmed"), opt("ALLOCATED", "Stored"), opt("CANCELLED", "Cancelled")],
    requires: ["buyer.receiving.view"],
    defaultSort: { key: "startedAt", dir: "desc" },
    columns: [
      col("reference", "Session", "mono", { sortable: true }),
      col("shipment", "Shipment", "mono"),
      col("purchase", "Purchase", "mono"),
      col("startedAt", "Started", "datetime", { sortable: true }),
      col("startedBy", "Started by", "text"),
      col("confirmedAt", "Confirmed", "datetime", { sortable: true }),
      col("duration", "Duration", "text", { align: "right" }),
      col("expectedBales", "Expected", "int"),
      col("scannedBales", "Scanned", "int"),
      col("exceptions", "Exceptions (open / all)", "text", { align: "right" }),
      col("status", "Status", "status", { sortable: true }),
    ],
  },
  {
    id: "bale-discrepancies",
    area: "receiving",
    title: "Bale Discrepancies",
    description: "Bale by bale: dispatched but not received, missing, and the unexpected / wrong / invalid scans — each with its explanation.",
    filters: ["dateRange", "kind", "purchaseId", "search"],
    dateLabel: "Date raised / dispatched",
    kindLabel: "Discrepancy",
    kindOptions: [
      opt("OUTSTANDING", "Outstanding (dispatched, not yet received)"),
      opt("MISSING", "Missing (shipment finished without it)"),
      opt("UNEXPECTED", "Unexpected bale"),
      opt("WRONG_PURCHASE", "Wrong purchase"),
      opt("WRONG_BUYER", "Wrong buyer"),
      opt("INVALID_BARCODE", "Invalid barcode"),
      opt("DUPLICATE_SCAN", "Duplicate scan"),
      opt("EXCEPTION", "Other exception"),
    ],
    requires: ["buyer.receiving.view"],
    defaultSort: { key: "since", dir: "desc" },
    columns: [
      col("kind", "Discrepancy", "status", { sortable: true }),
      col("barcode", "Barcode", "mono", { sortable: true }),
      col("purchase", "Purchase", "mono"),
      col("shipment", "Shipment", "mono"),
      col("since", "Since", "datetime", { sortable: true }),
      col("detail", "Detail / explanation", "text", { width: 3 }),
      col("state", "State", "status"),
    ],
    notes: [
      "Outstanding / missing are derived from the shipment manifests: a dispatched bale that has not been received. It is 'missing' once its shipment has been confirmed or its purchase reconciliation closed without it.",
      "For wrong-buyer scans only the scanned barcode and your own explanation are shown — nothing about another company's stock.",
    ],
  },

  {
    id: "missing-bales",
    area: "receiving",
    title: "Missing Bales",
    description: "Every bale reported missing, with the reason (lost in transit, not dispatched, not received), where it went and why, and who investigated and approved.",
    filters: ["dateRange", "kind", "status", "purchaseId", "search"],
    dateLabel: "Reported on",
    kindLabel: "Reason",
    kindOptions: SHORTFALL_REASON_OPTIONS,
    statusLabel: "Investigation",
    statusOptions: SHORTFALL_STATUS_OPTIONS,
    requires: ["buyer.receiving.view"],
    defaultSort: { key: "raisedAt", dir: "desc" },
    columns: [
      col("barcode", "Barcode", "mono", { sortable: true }),
      col("purchase", "Purchase", "mono"),
      col("shipment", "Shipment", "mono"),
      col("grade", "Grade", "text"),
      col("growerLot", "Grower / lot", "text"),
      col("massKg", "Mass (kg)", "mass"),
      col("reason", "Reason", "text", { sortable: true }),
      col("investigation", "Status", "text", { sortable: true }),
      col("note", "Where it went / why", "text", { width: 3 }),
      col("resolution", "How it was resolved", "text", { width: 3 }),
      col("raisedAt", "Reported", "datetime", { sortable: true }),
      col("raisedBy", "Reported by", "text"),
      col("approvedAt", "Approved", "datetime"),
      col("approvedBy", "Approved by", "text"),
    ],
    notes: ["A bale found and approved as found is history and is listed here with its outcome. Bales approved as lost are written off and no longer expected anywhere."],
  },

  // ── Inventory reports ──────────────────────────────────────────────────────
  {
    id: "stock-by-location",
    area: "inventory",
    title: "Stock by Warehouse & Location",
    description: "Bales on hand per warehouse, bay and row with mass, value and how full each row is.",
    filters: ["warehouseId", "bayId", "kind", "includeEmpty"],
    kindLabel: "Warehouse type",
    kindOptions: [opt("STANDARD", "Buyer warehouses"), opt("PROCESSING", "Processing warehouses")],
    requires: ["buyer.warehouse.view"],
    defaultSort: { key: "warehouse", dir: "asc" },
    columns: [
      col("warehouse", "Warehouse", "text", { sortable: true }),
      col("kind", "Type", "text"),
      col("bay", "Bay", "text", { sortable: true }),
      col("row", "Row", "text", { sortable: true }),
      col("bales", "Bales", "int", { sortable: true }),
      col("massKg", "Mass (kg)", "mass", { sortable: true }),
      col("usd", "Value (US$)", "money", { sortable: true, currency: "USD" }),
      col("capacity", "Capacity (bales)", "int"),
      col("occupancy", "Occupancy", "percent", { sortable: true }),
    ],
    notes: ["On hand = bales in stock, returned from processing, or flagged as an exception that sit in a location. Row capacity is advisory."],
  },
  {
    id: "stock-by-grade",
    area: "inventory",
    title: "Stock by Grade",
    description: "Stock on hand per buyer grade and warehouse, with the average price.",
    filters: ["warehouseId", "grade", "purchaseId", "dateRange"],
    dateLabel: "Received on",
    requires: ["buyer.warehouse.view"],
    defaultSort: { key: "grade", dir: "asc" },
    columns: [
      col("grade", "Buyer grade", "text", { sortable: true }),
      col("warehouse", "Warehouse", "text", { sortable: true }),
      col("bales", "Bales", "int", { sortable: true }),
      col("massKg", "Mass (kg)", "mass", { sortable: true }),
      col("usd", "Value (US$)", "money", { sortable: true, currency: "USD" }),
      col("avgUsc", "Avg USc/kg", "money", { sortable: true }),
    ],
    notes: ["'Received, not yet stored' lists bales that were scanned in but have not been allocated to a warehouse location."],
  },
  {
    id: "inventory-position",
    area: "inventory",
    title: "Inventory Position",
    description: "One row per bale: grade, tobacco component, grower, lot, weight, value, status, exact location and how many days it has been in stock.",
    filters: ["search", "status", "warehouseId", "bayId", "grade", "purchaseId", "dateRange"],
    dateLabel: "Received on",
    statusLabel: "Bale status",
    statusOptions: BALE_STATUSES,
    requires: ["buyer.warehouse.view"],
    defaultSort: { key: "receivedAt", dir: "desc" },
    columns: [
      col("barcode", "Barcode", "mono", { sortable: true }),
      col("grade", "Grade", "text", { sortable: true }),
      col("component", "Component", "text"),
      col("grower", "Grower", "text"),
      col("lot", "Lot", "text"),
      col("massKg", "Mass (kg)", "mass", { sortable: true }),
      col("usd", "Value (US$)", "money", { sortable: true, currency: "USD" }),
      col("status", "Status", "status", { sortable: true }),
      col("location", "Location", "text"),
      col("purchase", "Purchase", "mono"),
      col("receivedAt", "Received", "datetime", { sortable: true }),
      col("ageDays", "Age (days)", "int", { sortable: true }),
    ],
    notes: ["With no status chosen the report lists stock on hand (in stock, returned, exception). Age counts business days since the bale was received."],
  },
  {
    id: "warehouse-movements",
    area: "inventory",
    title: "Warehouse Movements",
    description: "The movement ledger: every put-away, move and transfer with who did it, why, and from where to where.",
    filters: ["dateRange", "kind", "warehouseId", "search"],
    dateLabel: "Moved on",
    kindLabel: "Movement type",
    kindOptions: [opt("STORE", "Stored"), opt("MOVE", "Moved"), opt("TRANSFER", "Transferred"), opt("DISPATCH_OUT", "Dispatched out"), opt("RETURN_IN", "Returned in")],
    requires: ["buyer.warehouse.view"],
    defaultSort: { key: "performedAt", dir: "desc" },
    columns: [
      col("performedAt", "When", "datetime", { sortable: true }),
      col("barcode", "Barcode", "mono"),
      col("type", "Type", "status", { sortable: true }),
      col("from", "From", "text"),
      col("to", "To", "text"),
      col("reason", "Reason", "text", { width: 2 }),
      col("performedBy", "By", "text"),
      col("reference", "Reference", "text"),
    ],
  },

  // ── Processing reports ─────────────────────────────────────────────────────
  {
    id: "processing-reconciliation",
    area: "processing",
    title: "Processing Reconciliation",
    sheetName: "Processing Reconciliation",
    varianceSort: { key: "lossPct", dir: "desc" },
    description: "Per dispatch to the factory: the bales and kilograms sent, the cartons and kilograms that came back, the loss and the yield.",
    filters: ["dateRange", "search", "status", "onlyVariances"],
    dateLabel: "Dispatch date",
    statusLabel: "Dispatch status",
    statusOptions: DISPATCH_STATUSES,
    requires: ["buyer.processing.view"],
    defaultSort: { key: "dispatchDate", dir: "desc" },
    columns: [
      col("reference", "Dispatch", "mono", { sortable: true }),
      col("dispatchDate", "Sent on", "date", { sortable: true }),
      col("company", "Factory", "text"),
      col("blend", "Blend", "mono"),
      col("sentBales", "Bales sent", "int", { sortable: true }),
      col("sentKg", "Kg sent", "mass", { sortable: true }),
      col("cartons", "Cartons back", "int", { sortable: true }),
      col("returnedKg", "Kg back", "mass", { sortable: true }),
      col("lossKg", "Loss (kg)", "mass", { sortable: true }),
      col("lossPct", "Loss %", "percent", { sortable: true }),
      col("yieldPct", "Yield %", "percent"),
      col("unstored", "Not on a deck", "int"),
      col("status", "Status", "status", { sortable: true }),
    ],
    notes: [
      "Kg back counts the cartons that have been scanned onto a deck (their weight as weighed, or as declared by the factory until weighed). Cartons declared but not yet on a deck are shown in 'Not on a deck' and are not counted yet.",
      "Loss = kg sent minus kg back; Loss % is of what was sent. A negative loss means more came back than was sent (moisture, packing). 'Only with differences' keeps dispatches that still have cartons to store, or that have nothing back yet.",
    ],
  },
  {
    id: "processed-stock",
    area: "processing",
    title: "Processed Stock",
    sheetName: "Processed Stock",
    description: "Processed tobacco in cartons on hand, by processed warehouse, deck and grade, with the cartons and kilograms on each.",
    filters: ["warehouseId", "grade", "search"],
    requires: ["buyer.processing.view"],
    defaultSort: { key: "deck", dir: "asc" },
    columns: [
      col("warehouse", "Warehouse", "text", { sortable: true }),
      col("bay", "Bay", "text"),
      col("deck", "Deck", "text", { sortable: true }),
      col("pallet", "Pallet", "text"),
      col("grade", "Processed grade", "text", { sortable: true }),
      col("cartons", "Cartons", "int", { sortable: true }),
      col("massKg", "Mass (kg)", "mass", { sortable: true }),
    ],
    notes: ["Only cartons that are on a deck are counted: a carton whose label has been printed but that has not been scanned yet is not stock."],
  },
];

export const REPORTS_BY_ID: Record<ReportId, ReportDefinition> = Object.fromEntries(REPORT_CATALOGUE.map((r) => [r.id, r])) as Record<ReportId, ReportDefinition>;

export const reportsForArea = (area: ReportArea): ReportDefinition[] => REPORT_CATALOGUE.filter((r) => r.area === area);

/** The reports a user may run: `buyer.reports.view` plus each report's own domain permission. */
export function reportsFor(permissions: ReadonlySet<string> | readonly string[] | undefined, area?: ReportArea): ReportDefinition[] {
  const has = (p: string) => (permissions instanceof Set ? permissions.has(p) : (permissions as readonly string[] | undefined)?.includes(p) ?? false);
  if (!has("buyer.reports.view")) return [];
  return REPORT_CATALOGUE.filter((r) => (!area || r.area === area) && r.requires.every(has));
}
