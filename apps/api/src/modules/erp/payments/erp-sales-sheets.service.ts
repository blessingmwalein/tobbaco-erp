import { Inject, Injectable } from "@nestjs/common";
import { buildSalesSheet, MAX_SALES_SHEETS, type SalesSheet, type SalesSheetsQuery } from "@tobacco/validation";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { failText } from "../common/erp-error";
import { assertSellingPoint } from "../common/selling-point";
import { dateColumn, toDeduction, toFloorBale, toGrower, toPaymentLine, toSale } from "../erp-dto";

const IN_CHUNK = 5_000;
const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};
const byKeys = async <T>(keys: string[], query: (chunk: string[]) => Promise<T[]>): Promise<T[]> => (await Promise.all(chunks([...new Set(keys)], IN_CHUNK).map(query))).flat();

/**
 * The grower sales sheets (Manual 08): every PROCESSED sale of one sale day at one selling point, optionally one sale or one pay batch,
 * each laid out as tickets, deductions, net and payment status. Read-only. The layout itself is the pure `buildSalesSheet`; this reads
 * exactly the rows it needs, so it does not depend on how many bales a snapshot may carry.
 */
@Injectable()
export class ErpSalesSheetsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async list(actor: StaffPrincipal, q: SalesSheetsQuery): Promise<SalesSheet[]> {
    assertSellingPoint(actor, q.sellingPointId);
    const rows = await this.prisma.sale.findMany({
      where: { sellingPointId: q.sellingPointId, saleDate: dateColumn(q.saleDate), status: "PROCESSED", ...(q.refNo > 0 ? { refNo: q.refNo } : {}), ...(q.batchNo > 0 ? { payBatchNo: q.batchNo } : {}) },
      orderBy: { refNo: "asc" },
      take: MAX_SALES_SHEETS + 1,
    });
    if (rows.length > MAX_SALES_SHEETS) throw failText(`That is more than ${MAX_SALES_SHEETS} sales. Narrow it to one sale or one pay batch.`);
    if (rows.length === 0) return [];

    const saleIds = rows.map((s) => s.id);
    const growerNos = rows.map((s) => s.growerNo);
    const batchNos = [...new Set(rows.map((s) => s.payBatchNo).filter((n): n is number => n !== null))];
    const [bales, deductions, growers, notes, schedules] = await Promise.all([
      byKeys(saleIds, (c) => this.prisma.floorBale.findMany({ where: { saleId: { in: c }, ejected: false } })),
      byKeys(saleIds, (c) => this.prisma.deduction.findMany({ where: { saleId: { in: c } } })),
      byKeys(growerNos, (c) => this.prisma.grower.findMany({ where: { growerNo: { in: c } } })),
      byKeys(rows.map((s) => s.gdnId), (c) => this.prisma.deliveryNote.findMany({ where: { id: { in: c } }, select: { id: true, docNo: true } })),
      batchNos.length > 0 ? this.prisma.paymentSchedule.findMany({ where: { payBatchNo: { in: batchNos } }, select: { id: true, payBatchNo: true } }) : [],
    ]);
    const lines = await byKeys(schedules.map((s) => s.id), (c) => this.prisma.paymentScheduleLine.findMany({ where: { scheduleId: { in: c }, growerNo: { in: growerNos } } }));
    const batchOfSchedule = new Map(schedules.map((s) => [s.id, s.payBatchNo]));

    const balesBySale = group(bales.map(toFloorBale), (b) => b.saleId ?? "");
    const deductionsBySale = group(deductions.map(toDeduction), (d) => d.saleId);
    const growerOf = new Map(growers.map((g) => [g.growerNo, toGrower(g, { hidePhone: true })]));
    const docNoOf = new Map(notes.map((n) => [n.id, n.docNo]));
    // The grower's lines in the sale's own pay batch (a grower can be in several batches).
    const linesByKey = group(lines.map((l) => ({ line: toPaymentLine(l, { maskAccount: true }), batchNo: batchOfSchedule.get(l.scheduleId) })), (x) => `${x.line.growerNo}|${x.batchNo ?? ""}`);

    return rows.map((row) => {
      const sale = toSale(row);
      const grower = growerOf.get(sale.growerNo);
      return buildSalesSheet({
        sale,
        grower: grower ? { firstName: grower.firstName, surname: grower.surname, district: grower.district } : null,
        delivery: docNoOf.get(row.gdnId) ?? null,
        bales: balesBySale.get(sale.id) ?? [],
        deductions: deductionsBySale.get(sale.id) ?? [],
        paymentLines: (linesByKey.get(`${sale.growerNo}|${row.payBatchNo ?? ""}`) ?? []).map((x) => x.line),
      });
    });
  }
}

function group<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}
