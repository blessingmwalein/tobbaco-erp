import type { MockDb } from "@tobacco/shared";
import {
  STAFF_INCLUDE,
  toAppUser,
  toBooking,
  toCreditor,
  toDeduction,
  toDeliveryNote,
  toDispatchNote,
  toFloorBale,
  toFloorSummary,
  toGrower,
  toPaymentLine,
  toPaymentSchedule,
  toPaymentTransaction,
  toPriceBatch,
  toRoleDef,
  toSale,
  toShipmentExport,
  toStopOrder,
  toTicketEvent,
  toTransporterNote,
  toWarehouse,
} from "../erp-dto";
import { dateColumnRange, timestampRange } from "../../../common/date-range";
import type { PrismaService } from "../../../database/prisma.service";
import { failText } from "../common/erp-error";

/**
 * What a report reads, loaded for ONE date window instead of the whole database: the report builders (`erpReports` in
 * @tobacco/validation, the same code the browser's mock layer runs) are pure functions over the `MockDb` collections, so this file's
 * only job is to fill the collections a given report touches — mapped by the same DTO mappers the module snapshots use, so a row looks
 * exactly as it does in the app. Everything else stays an empty array.
 *
 * Bounded on purpose: a collection that would hold more than `REPORT_MAX_ROWS` rows is refused with "narrow the range" rather than
 * truncated, because a report that silently drops rows no longer reconciles to the books.
 */
export const REPORT_MAX_ROWS = 100_000;
const IN_CHUNK = 5_000;

export interface ReportWindow {
  from: string;
  to: string;
  /** The staff user's selling-point restriction (empty = every selling point). */
  sellingPointIds: string[];
  /** Today on the business calendar (a few reports show it as "demo today"). */
  today: string;
}

const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};
const unique = <T>(list: T[]): T[] => [...new Set(list)];
const byKeys = async <T>(keys: string[], query: (chunk: string[]) => Promise<T[]>): Promise<T[]> => (await Promise.all(chunks(unique(keys), IN_CHUNK).map(query))).flat();

/** The slugs the loader can fill — one entry per report that reads data (the grower sales sheet is an external link). */
export const LOADABLE_REPORTS = [
  "daily-receiving",
  "grower-delivery",
  "bale-receiving",
  "ticket-printing",
  "floor-summary",
  "data-capture",
  "sales",
  "batch-processing",
  "deduction",
  "creditor",
  "payment-schedule",
  "payment-reconciliation",
  "dispatch",
  "shipment",
  "user-activity",
] as const;

export class ReportData {
  constructor(private readonly prisma: PrismaService) {}

  async load(slug: string, w: ReportWindow): Promise<MockDb> {
    const d = this.empty(w.today);
    const page = <T>(rows: T[], what: string): T[] => {
      if (rows.length > REPORT_MAX_ROWS) throw failText(`This report would hold more than ${REPORT_MAX_ROWS.toLocaleString("en-US")} ${what}. Choose a shorter date range or add a filter.`);
      return rows;
    };
    const dates = dateColumnRange(w.from, w.to)!;
    // Timestamp columns are widened by a day each side: the pure builders do the exact Harare-day cut, the query only has to not miss rows.
    const wide = timestampRange(shiftDay(w.from, -1), shiftDay(w.to, 1))!;
    const sp = w.sellingPointIds.length > 0 ? { sellingPointId: { in: w.sellingPointIds } } : {};
    const take = REPORT_MAX_ROWS + 1;

    const growersFor = async (nos: string[]) => {
      const rows = await byKeys(nos, (c) => this.prisma.grower.findMany({ where: { growerNo: { in: c } } }));
      d.growers = rows.map((g) => toGrower(g, { hidePhone: true }));
    };
    const staff = async () => {
      d.users = (await this.prisma.staffUser.findMany({ include: STAFF_INCLUDE })).map((u) => toAppUser(u, { directory: true }));
    };
    const notesById = async (ids: string[]) => {
      const rows = await byKeys(ids, (c) => this.prisma.deliveryNote.findMany({ where: { id: { in: c } } }));
      d.deliveryNotes = rows.map(toDeliveryNote);
    };
    const balesOfNotes = async (ids: string[]) => {
      d.bales = page(await byKeys(ids, (c) => this.prisma.floorBale.findMany({ where: { deliveryNoteId: { in: c } } })), "bales").map(toFloorBale);
    };
    const salesOfNotes = async (ids: string[]) => {
      d.sales = (await byKeys(ids, (c) => this.prisma.sale.findMany({ where: { gdnId: { in: c } } }))).map(toSale);
    };
    const balesOfSales = async (ids: string[]) => {
      d.bales = page(await byKeys(ids, (c) => this.prisma.floorBale.findMany({ where: { saleId: { in: c } } })), "bales").map(toFloorBale);
    };
    const dispatchNotes = (rows: Parameters<typeof toDispatchNote>[0][]) => rows.map((n) => toDispatchNote(n, []));
    const warehouses = async () => {
      d.warehouses = (await this.prisma.floorWarehouse.findMany({ include: { buyers: { select: { code: true } } } })).map(toWarehouse);
    };

    switch (slug) {
      case "daily-receiving":
      case "grower-delivery": {
        const notes = page(await this.prisma.deliveryNote.findMany({ where: { sellingDate: dates, ...sp }, take }), "delivery notes");
        const ids = notes.map((n) => n.id);
        const bookings = slug === "grower-delivery" ? page(await this.prisma.growerBooking.findMany({ where: { sellDate: dates, ...(w.sellingPointIds.length ? { floor: { in: await this.floorCodes(w.sellingPointIds) } } : {}) }, include: { grower: { select: { firstName: true, surname: true } } }, take }), "bookings") : [];
        d.deliveryNotes = notes.map(toDeliveryNote);
        d.bookings = bookings.map(toBooking);
        if (slug === "daily-receiving") {
          d.transporterNotes = (await byKeys(unique(notes.map((n) => n.transporterNoteId).filter((x): x is string => !!x)), (c) => this.prisma.transporterNote.findMany({ where: { id: { in: c } }, include: { lines: true } }))).map(toTransporterNote);
        }
        await Promise.all([balesOfNotes(ids), salesOfNotes(ids), growersFor([...notes.map((n) => n.growerNo), ...bookings.map((b) => b.growerNo)])]);
        break;
      }
      case "bale-receiving": {
        const bales = page(await this.prisma.floorBale.findMany({ where: { capturedAt: wide, ...(w.sellingPointIds.length ? { deliveryNote: sp } : {}) }, take }), "bales");
        d.bales = bales.map(toFloorBale);
        await Promise.all([notesById(bales.map((b) => b.deliveryNoteId)), growersFor(bales.map((b) => b.growerNo)), staff()]);
        break;
      }
      case "ticket-printing": {
        const bales = page(
          await this.prisma.floorBale.findMany({
            where: { OR: [{ ticketDate: dates }, { ticketDate: null, capturedAt: wide }], ...(w.sellingPointIds.length ? { deliveryNote: sp } : {}) },
            take,
          }),
          "bales",
        );
        d.bales = bales.map(toFloorBale);
        d.ticketEvents = page(await this.prisma.ticketEvent.findMany({ where: { at: wide, ...(w.sellingPointIds.length ? { deliveryNote: sp } : {}) }, take }), "ticket events").map(toTicketEvent);
        await Promise.all([notesById(bales.map((b) => b.deliveryNoteId)), growersFor(bales.map((b) => b.growerNo)), staff()]);
        break;
      }
      case "floor-summary": {
        const sums = page(await this.prisma.floorSummary.findMany({ where: { sellingDate: dates, ...sp }, take }), "floor summaries");
        d.floorSummaries = sums.map(toFloorSummary);
        await Promise.all([notesById(sums.map((s) => s.gdnId)), growersFor(sums.map((s) => s.growerNo))]);
        break;
      }
      case "data-capture":
      case "sales": {
        const sales = page(await this.prisma.sale.findMany({ where: { saleDate: dates, ...sp }, take }), "sales");
        d.sales = sales.map(toSale);
        await Promise.all([
          balesOfSales(sales.map((s) => s.id)),
          notesById(sales.map((s) => s.gdnId)),
          growersFor(sales.map((s) => s.growerNo)),
          staff(),
          slug === "sales"
            ? byKeys(sales.map((s) => s.id), (c) => this.prisma.deduction.findMany({ where: { saleId: { in: c } } })).then((rows) => void (d.deductions = rows.map(toDeduction)))
            : Promise.resolve(),
        ]);
        break;
      }
      case "batch-processing": {
        const batches = page(await this.prisma.priceBatch.findMany({ where: { sellingDate: dates, ...sp }, take }), "price batches");
        d.priceBatches = batches.map(toPriceBatch);
        const sales = await byKeys(batches.map((b) => b.saleId), (c) => this.prisma.sale.findMany({ where: { id: { in: c } } }));
        d.sales = sales.map(toSale);
        await Promise.all([balesOfSales(sales.map((s) => s.id)), growersFor(batches.map((b) => b.growerNo)), staff()]);
        break;
      }
      case "deduction": {
        const deductions = page(await this.prisma.deduction.findMany({ where: { sellingDate: dates, ...(w.sellingPointIds.length ? { sale: sp } : {}) }, take }), "deductions");
        d.deductions = deductions.map(toDeduction);
        const sales = await byKeys(deductions.map((x) => x.saleId), (c) => this.prisma.sale.findMany({ where: { id: { in: c } } }));
        d.sales = sales.map(toSale);
        await growersFor(deductions.map((x) => x.growerNo));
        break;
      }
      case "creditor": {
        const stop = page(await this.prisma.stopOrder.findMany({ where: { fileDate: dates }, take }), "stop orders");
        d.stopOrders = stop.map(toStopOrder);
        d.creditors = (await this.prisma.creditor.findMany({ orderBy: { code: "asc" } })).map(toCreditor);
        break;
      }
      case "payment-schedule":
      case "payment-reconciliation": {
        const schedules = page(await this.prisma.paymentSchedule.findMany({ where: { invoicesDate: dates, ...sp }, take }), "payment schedules");
        const ids = schedules.map((s) => s.id);
        const lines = page(await byKeys(ids, (c) => this.prisma.paymentScheduleLine.findMany({ where: { scheduleId: { in: c } } })), "payment lines");
        d.paymentSchedules = schedules.map(toPaymentSchedule);
        d.paymentLines = lines.map((l) => toPaymentLine(l, { maskAccount: true }));
        if (slug === "payment-reconciliation") {
          d.paymentTransactions = (await byKeys(ids, (c) => this.prisma.paymentTransaction.findMany({ where: { scheduleId: { in: c } } }))).map(toPaymentTransaction);
          await staff();
        }
        await growersFor(lines.map((l) => l.growerNo));
        break;
      }
      case "dispatch": {
        d.dispatchNotes = dispatchNotes(page(await this.prisma.floorDispatchNote.findMany({ where: { createdAt: wide }, take }), "dispatch notes"));
        await Promise.all([warehouses(), staff()]);
        break;
      }
      case "shipment": {
        const files = page(await this.prisma.shipmentExport.findMany({ where: { generatedAt: wide }, take }), "shipment files");
        d.shipmentExports = files.map(toShipmentExport);
        d.dispatchNotes = dispatchNotes(await byKeys(files.map((f) => f.dispatchNoteId), (c) => this.prisma.floorDispatchNote.findMany({ where: { id: { in: c } } })));
        await Promise.all([warehouses(), staff()]);
        break;
      }
      case "user-activity": {
        // The ERP's own trail only: rows that belong to a buyer company are that company's data.
        const rows = page(await this.prisma.auditLog.findMany({ where: { buyerOrganisationId: null, occurredAt: wide }, orderBy: { occurredAt: "desc" }, take }), "audit entries");
        d.audit = rows.map((r) => ({
          id: r.id,
          at: r.occurredAt.toISOString(),
          userId: r.principalId ?? "",
          userName: r.principalName ?? "System",
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId ?? "",
          ...(r.entityRef ? { entityRef: r.entityRef } : {}),
          ...(r.reason ? { reason: r.reason } : {}),
        })) as MockDb["audit"];
        d.roles = (await this.prisma.role.findMany()).map(toRoleDef);
        await staff();
        break;
      }
      default:
        throw failText(`There is no data loader for report "${slug}".`);
    }
    return d;
  }

  /** Booking rows name the floor by its code; a restricted user's selling-point ids are looked up to codes. */
  private async floorCodes(ids: string[]): Promise<string[]> {
    return (await this.prisma.sellingPoint.findMany({ where: { id: { in: ids } }, select: { code: true } })).map((s) => s.code);
  }

  private empty(today: string): MockDb {
    return {
      settings: { demoToday: today },
      users: [],
      roles: [],
      growers: [],
      creditors: [],
      warehouses: [],
      bookings: [],
      stopOrders: [],
      transporterNotes: [],
      deliveryNotes: [],
      bales: [],
      ticketEvents: [],
      floorSummaries: [],
      sales: [],
      priceBatches: [],
      deductions: [],
      paymentSchedules: [],
      paymentLines: [],
      paymentTransactions: [],
      dispatchNotes: [],
      shipmentExports: [],
      audit: [],
    } as unknown as MockDb;
  }
}

function shiftDay(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
