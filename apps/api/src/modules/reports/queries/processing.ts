import { Prisma, type DispatchStatus } from "@prisma/client";
import type { ReportRow } from "@tobacco/shared";
import { compareDecks, gradeKey, reconcileMass, sumKg } from "@tobacco/validation";
import { AppError } from "../../../common/app-error";
import { dateColumnRange } from "../../../common/date-range";
import { contains, dayOf, pageOf, sortRows, tInt } from "../reports.helpers";
import type { ReportRunner } from "../reports.types";

const DISPATCH_CAP = 2_000;
const kg = (d: Prisma.Decimal | null | undefined) => (d ?? new Prisma.Decimal(0)).toFixed(1);

// ── Processing Reconciliation ────────────────────────────────────────────────
/** Per dispatch to the factory: what was sent against what came back in cartons, the loss and the yield. */
export const processingReconciliation: ReportRunner = async ({ db, filters: f, paging, sort }) => {
  const dispatchDate = dateColumnRange(f.from, f.to);
  const where: Prisma.DispatchWhereInput = {
    ...(dispatchDate ? { dispatchDate } : {}),
    ...(f.status ? { status: f.status as DispatchStatus } : {}),
    ...(f.search ? { OR: [{ reference: contains(f.search) }, { company: { is: { name: contains(f.search) } } }, { blend: { is: { reference: contains(f.search) } } }] } : {}),
  };
  const found = await db.dispatch.findMany({
    where,
    orderBy: [{ dispatchDate: "desc" }, { id: "asc" }],
    take: DISPATCH_CAP + 1,
    select: { id: true, reference: true, dispatchDate: true, status: true, totalBales: true, totalMassKg: true, company: { select: { name: true } }, blend: { select: { reference: true } } },
  });
  if (found.length > DISPATCH_CAP + 1) throw AppError.unprocessable("REPORT_TOO_LARGE", "Too many dispatches to build this report. Narrow the date range or filters and try again.");
  const truncated = found.length > DISPATCH_CAP;
  const dispatches = truncated ? found.slice(0, DISPATCH_CAP) : found;
  const ids = dispatches.map((d) => d.id);
  const grouped = ids.length ? await db.carton.groupBy({ by: ["dispatchId", "status"], where: { dispatchId: { in: ids } }, _count: { _all: true }, _sum: { massKg: true } }) : [];

  type Item = { row: ReportRow; sent: number; sentKg: string; cartons: number; backKg: string; unstored: number; variance: boolean };
  let items: Item[] = dispatches.map((d) => {
    const mine = grouped.filter((g) => g.dispatchId === d.id);
    const arrived = mine.filter((g) => g.status === "IN_STOCK" || g.status === "DISPATCHED");
    const cartons = arrived.reduce((n, g) => n + g._count._all, 0);
    const backKg = kg(arrived.reduce((s, g) => s.plus(g._sum.massKg ?? 0), new Prisma.Decimal(0)));
    const unstored = mine.filter((g) => g.status === "EXPECTED").reduce((n, g) => n + g._count._all, 0);
    const sentKg = kg(d.totalMassKg);
    const mass = reconcileMass({ sentKg, returnedKg: backKg });
    return {
      sent: d.totalBales,
      sentKg,
      cartons,
      backKg,
      unstored,
      variance: unstored > 0 || (cartons === 0 && d.status !== "CLOSED"),
      row: {
        reference: d.reference,
        dispatchDate: dayOf(d.dispatchDate),
        company: d.company.name,
        blend: d.blend?.reference ?? null,
        sentBales: d.totalBales,
        sentKg,
        cartons,
        returnedKg: backKg,
        lossKg: mass.lossKg,
        lossPct: mass.lossPct,
        yieldPct: mass.yieldPct,
        unstored,
        status: d.status,
      },
    };
  });
  if (f.onlyVariances) items = items.filter((i) => i.variance);

  const sorted = sortRows(items.map((i) => i.row), sort ?? { key: "dispatchDate", dir: "desc" });
  const sentKgTotal = sumKg(items.map((i) => i.sentKg));
  const backKgTotal = sumKg(items.map((i) => i.backKg));
  const all = reconcileMass({ sentKg: sentKgTotal, returnedKg: backKgTotal });
  const unstoredTotal = items.reduce((n, i) => n + i.unstored, 0);
  return {
    rows: pageOf(sorted, paging),
    total: items.length,
    totals: { sentBales: items.reduce((n, i) => n + i.sent, 0), sentKg: sentKgTotal, cartons: items.reduce((n, i) => n + i.cartons, 0), returnedKg: backKgTotal, lossKg: all.lossKg, lossPct: all.lossPct, yieldPct: all.yieldPct, unstored: unstoredTotal },
    tiles: [
      { label: "Dispatches", value: tInt(items.length) },
      { label: "Kg sent", value: sentKgTotal },
      { label: "Kg back in cartons", value: backKgTotal, tone: "good" },
      { label: "Loss", value: all.lossPct === null ? "—" : `${all.lossPct}%`, detail: `${all.lossKg} kg`, tone: "neutral" },
      { label: "Cartons not on a deck", value: tInt(unstoredTotal), tone: unstoredTotal ? "warn" : "good" },
    ],
    notes: truncated ? [`Only the ${tInt(DISPATCH_CAP)} most recent matching dispatches are compared. Narrow the date range to see the rest.`] : [],
  };
};

// ── Processed Stock ──────────────────────────────────────────────────────────
/** Processed cartons on hand, by processed warehouse, deck and grade. */
export const processedStock: ReportRunner = async ({ db, filters: f, paging, sort }) => {
  const where: Prisma.CartonWhereInput = {
    status: "IN_STOCK",
    ...(f.warehouseId ? { currentWarehouseId: f.warehouseId } : {}),
    ...(f.grade ? { grade: { equals: f.grade, mode: "insensitive" } } : {}),
    ...(f.search ? { OR: [{ grade: contains(f.search) }, { barcode: { contains: f.search } }] } : {}),
  };
  const grouped = await db.carton.groupBy({ by: ["currentRowId", "grade"], where, _count: { _all: true }, _sum: { massKg: true } });
  const rowIds = [...new Set(grouped.map((g) => g.currentRowId).filter((i): i is string => Boolean(i)))];
  const decks = rowIds.length ? await db.warehouseRow.findMany({ where: { id: { in: rowIds } }, select: { id: true, code: true, palletLabel: true, bay: { select: { code: true, warehouse: { select: { name: true } } } } } }) : [];
  const deckById = new Map(decks.map((d) => [d.id, d]));

  const lines = grouped.map((g) => {
    const deck = g.currentRowId ? deckById.get(g.currentRowId) : undefined;
    return { deck, bayCode: deck?.bay.code ?? "", deckCode: deck?.code ?? "", warehouse: deck?.bay.warehouse.name ?? "—", pallet: deck?.palletLabel ?? null, grade: g.grade, cartons: g._count._all, kg: g._sum.massKg ?? new Prisma.Decimal(0) };
  });
  // fill order by default: warehouse, bay, deck (D2 before D10), then grade
  lines.sort((a, b) => a.warehouse.localeCompare(b.warehouse, "en") || compareDecks({ bayCode: a.bayCode, code: a.deckCode }, { bayCode: b.bayCode, code: b.deckCode }) || gradeKey(a.grade).localeCompare(gradeKey(b.grade)));
  const rows: ReportRow[] = lines.map((l) => ({ warehouse: l.warehouse, bay: l.bayCode || "—", deck: l.deckCode || "—", pallet: l.pallet ?? "—", grade: l.grade, cartons: l.cartons, massKg: kg(l.kg) }));
  const ordered = sort && sort.key !== "deck" ? sortRows(rows, sort) : sort?.dir === "desc" ? [...rows].reverse() : rows;
  const totalKg = sumKg(lines.map((l) => kg(l.kg)));
  const cartons = lines.reduce((n, l) => n + l.cartons, 0);
  return {
    rows: pageOf(ordered, paging),
    total: rows.length,
    totals: { cartons, massKg: totalKg },
    tiles: [
      { label: "Cartons in stock", value: tInt(cartons) },
      { label: "Mass (kg)", value: totalKg },
      { label: "Decks in use", value: tInt(new Set(lines.map((l) => l.deck?.id).filter(Boolean)).size) },
      { label: "Grades", value: tInt(new Set(lines.map((l) => gradeKey(l.grade))).size) },
    ],
    notes: [],
  };
};
