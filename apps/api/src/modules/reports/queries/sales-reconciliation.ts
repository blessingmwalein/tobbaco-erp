import { Prisma, type PurchaseReconciliationStatus } from "@prisma/client";
import { SHORTFALL_REASON_LABELS, SHORTFALL_STATUS_LABELS, type ReportRow, type ShortfallReason, type ShortfallStatus } from "@tobacco/shared";
import { dateColumnRange, timestampRange } from "../../../common/date-range";
import { formatDecimal } from "../../../common/export";
import { currentShortfalls } from "../../reconciliation/reconciliation.aggregate";
import { contains, dayOf, dbOrder, inChunks, instant, limits, mass, pageOf, sortRows, sumDec, tInt, ZERO } from "../reports.helpers";
import type { ReportRunner } from "../reports.types";

const RECEIVED_LINE = ["RECEIVED", "ALLOCATED"] as const;
const PURCHASE_CAP = 2_000;
const NOTES_SHOWN = 3;

export interface SalesResultFacts {
  bought: number;
  dispatched: number;
  received: number;
  writtenOff: number;
  awaitingApproval: number;
}

/** The one-line verdict on a sale. Received plus written-off equal to bought is balanced; anything unapproved says so first. */
export function salesResult(f: SalesResultFacts): string {
  if (f.awaitingApproval > 0) return `Awaiting approval: ${f.awaitingApproval} missing bale${f.awaitingApproval === 1 ? "" : "s"}`;
  if (f.received + f.writtenOff === f.bought) return f.writtenOff > 0 ? `Complete with a shortfall of ${f.writtenOff} bale${f.writtenOff === 1 ? "" : "s"} (approved)` : "Balanced";
  if (f.dispatched === 0) return "Not yet dispatched";
  return "In progress";
}

/** "BARCODE: note" for the first few missing bales that have a note, then how many more there are. */
export function missingNotes(items: ReadonlyArray<{ barcode: string; note: string | null }>): string | null {
  const withNote = items.filter((i) => i.note && i.note.trim());
  if (withNote.length === 0) return null;
  const shown = withNote.slice(0, NOTES_SHOWN).map((i) => `${i.barcode}: ${i.note!.trim().replace(/\s+/g, " ")}`);
  const more = withNote.length - shown.length;
  return `${shown.join(" · ")}${more > 0 ? ` (+${more} more)` : ""}`;
}

// ── Sales Reconciliation ─────────────────────────────────────────────────────
export const salesReconciliation: ReportRunner = async ({ db, filters: f, paging, sort }) => {
  const saleDate = dateColumnRange(f.from, f.to);
  const where: Prisma.PurchaseWhereInput = {
    ...(saleDate ? { saleDate } : {}),
    ...(f.floor ? { floorName: contains(f.floor) } : {}),
    ...(f.kind ? { reconciliation: { is: { status: f.kind as PurchaseReconciliationStatus } } } : {}),
    ...(f.search ? { OR: [{ reference: contains(f.search) }, { invoice: { is: { OR: [{ invoiceNumber: contains(f.search) }, { reference: contains(f.search) }] } } }] } : {}),
  };
  const found = await db.purchase.findMany({
    where,
    orderBy: [{ saleDate: "desc" }, { id: "asc" }],
    take: PURCHASE_CAP + 1,
    select: { id: true, reference: true, saleDate: true, floorName: true, totalBales: true, totalMassKg: true },
  });
  const truncated = found.length > PURCHASE_CAP;
  const purchases = truncated ? found.slice(0, PURCHASE_CAP) : found;
  const ids = purchases.map((p) => p.id);

  const shipments = await inChunks(ids, 2000, (chunk) => db.buyerShipment.findMany({ where: { purchaseId: { in: chunk }, status: { notIn: ["CANCELLED", "DRAFT"] } }, select: { id: true, purchaseId: true, expectedBales: true } }));
  const purchaseOfShipment = new Map(shipments.map((s) => [s.id, s.purchaseId]));
  const receivedLines = await inChunks(
    shipments.map((s) => s.id),
    2000,
    (chunk) => db.buyerShipmentBale.groupBy({ by: ["shipmentId"], where: { shipmentId: { in: chunk }, status: { in: [...RECEIVED_LINE] } }, _count: { _all: true } }),
  );
  const shortfallRows = await inChunks(ids, 2000, (chunk) =>
    db.baleShortfall.findMany({ where: { purchaseId: { in: chunk } }, select: { id: true, purchaseId: true, baleId: true, reason: true, status: true, outcome: true, note: true, raisedAt: true, bale: { select: { barcode: true } } } }),
  );

  const dispatched = new Map<string, number>();
  for (const s of shipments) dispatched.set(s.purchaseId, (dispatched.get(s.purchaseId) ?? 0) + s.expectedBales);
  const received = new Map<string, number>();
  for (const g of receivedLines) {
    const pid = purchaseOfShipment.get(g.shipmentId);
    if (pid) received.set(pid, (received.get(pid) ?? 0) + g._count._all);
  }
  const rowsByPurchase = new Map<string, typeof shortfallRows>();
  for (const r of shortfallRows) (rowsByPurchase.get(r.purchaseId) ?? rowsByPurchase.set(r.purchaseId, []).get(r.purchaseId)!).push(r);

  type Item = { row: ReportRow; bought: number; boughtKg: Prisma.Decimal; dispatched: number; received: number; notYet: number; outstanding: number; missing: number; writtenOff: number; awaiting: number; byReason: Record<ShortfallReason, number> };
  let items: Item[] = purchases.map((p) => {
    const current = [...currentShortfalls(rowsByPurchase.get(p.id) ?? []).values()].filter((r) => !(r.status === "APPROVED" && r.outcome === "FOUND"));
    const byBale = new Map((rowsByPurchase.get(p.id) ?? []).map((r) => [r.id, r]));
    const byReason: Record<ShortfallReason, number> = { LOST_IN_TRANSIT: 0, NOT_DISPATCHED: 0, NOT_RECEIVED: 0, OTHER: 0 };
    for (const r of current) byReason[r.reason as ShortfallReason] += 1;
    const writtenOff = current.filter((r) => r.status === "APPROVED" && r.outcome === "LOST").length;
    const awaiting = current.filter((r) => r.status !== "APPROVED").length;
    const dispatchedBales = dispatched.get(p.id) ?? 0;
    const receivedBales = received.get(p.id) ?? 0;
    const notYet = Math.max(0, p.totalBales - dispatchedBales);
    // written-off bales are accounted for: they are no longer waiting to be sent or received
    const writtenOffUndispatched = current.filter((r) => r.status === "APPROVED" && r.outcome === "LOST" && r.reason === "NOT_DISPATCHED").length;
    const outstanding = Math.max(0, dispatchedBales - receivedBales - (writtenOff - writtenOffUndispatched));
    const notYetAfter = Math.max(0, notYet - writtenOffUndispatched);
    const notes = missingNotes(current.map((r) => ({ barcode: byBale.get(r.id)!.bale.barcode, note: byBale.get(r.id)!.note })));
    return {
      bought: p.totalBales,
      boughtKg: p.totalMassKg,
      dispatched: dispatchedBales,
      received: receivedBales,
      notYet: notYetAfter,
      outstanding,
      missing: current.length,
      writtenOff,
      awaiting,
      byReason,
      row: {
        reference: p.reference,
        saleDate: dayOf(p.saleDate),
        floorName: p.floorName,
        boughtBales: p.totalBales,
        boughtKg: mass(p.totalMassKg),
        dispatchedBales,
        receivedBales,
        notYetDispatched: notYetAfter,
        outstanding,
        missing: current.length,
        lostInTransit: byReason.LOST_IN_TRANSIT,
        missingNotDispatched: byReason.NOT_DISPATCHED,
        missingNotReceived: byReason.NOT_RECEIVED,
        writtenOff,
        awaitingApproval: awaiting,
        result: salesResult({ bought: p.totalBales, dispatched: dispatchedBales, received: receivedBales, writtenOff, awaitingApproval: awaiting }),
        notes,
      },
    };
  });
  if (f.onlyVariances) items = items.filter((i) => i.missing > 0 || i.notYet > 0 || i.outstanding > 0);

  const sorted = sortRows(items.map((i) => i.row), sort ?? { key: "saleDate", dir: "desc" });
  const sum = (pick: (i: Item) => number) => items.reduce((s, i) => s + pick(i), 0);
  const totals = {
    boughtBales: sum((i) => i.bought),
    boughtKg: mass(sumDec(items.map((i) => i.boughtKg))),
    dispatchedBales: sum((i) => i.dispatched),
    receivedBales: sum((i) => i.received),
    notYetDispatched: sum((i) => i.notYet),
    outstanding: sum((i) => i.outstanding),
    missing: sum((i) => i.missing),
    lostInTransit: sum((i) => i.byReason.LOST_IN_TRANSIT),
    missingNotDispatched: sum((i) => i.byReason.NOT_DISPATCHED),
    missingNotReceived: sum((i) => i.byReason.NOT_RECEIVED),
    writtenOff: sum((i) => i.writtenOff),
    awaitingApproval: sum((i) => i.awaiting),
  };
  return {
    rows: pageOf(sorted, paging),
    total: items.length,
    totals,
    tiles: [
      { label: "Sales", value: tInt(items.length) },
      { label: "Bought", value: `${tInt(totals.boughtBales)} bales`, detail: `${formatDecimal(totals.boughtKg, 1)} kg` },
      { label: "Dispatched", value: tInt(totals.dispatchedBales), detail: `${tInt(totals.notYetDispatched)} not yet dispatched`, tone: totals.notYetDispatched ? "warn" : "neutral" },
      { label: "Received", value: tInt(totals.receivedBales), detail: `${tInt(totals.outstanding)} still to receive`, tone: "good" },
      { label: "Missing", value: tInt(totals.missing), detail: `${tInt(totals.awaitingApproval)} awaiting approval`, tone: totals.missing ? "bad" : "good" },
      { label: "Written off", value: tInt(totals.writtenOff), detail: "approved as lost", tone: totals.writtenOff ? "warn" : "neutral" },
    ],
    notes: truncated ? [`Only the ${tInt(PURCHASE_CAP)} most recent matching sales are compared. Narrow the date range to see the rest.`] : [],
  };
};

// ── Missing Bales ────────────────────────────────────────────────────────────
export const missingBales: ReportRunner = async ({ db, filters: f, paging, sort }) => {
  const raisedAt = timestampRange(f.from, f.to);
  const where: Prisma.BaleShortfallWhereInput = {
    ...(raisedAt ? { raisedAt } : {}),
    ...(f.kind ? { reason: f.kind as ShortfallReason } : {}),
    ...(f.status ? { status: f.status as ShortfallStatus } : {}),
    ...(f.purchaseId ? { purchaseId: f.purchaseId } : {}),
    ...(f.search ? { OR: [{ bale: { is: { barcode: { contains: f.search } } } }, { bale: { is: { growerNo: contains(f.search) } } }, { bale: { is: { lotNo: contains(f.search) } } }, { purchase: { is: { reference: contains(f.search) } } }] } : {}),
  };
  const [total, byStatus, lost] = await Promise.all([
    db.baleShortfall.count({ where }),
    db.baleShortfall.groupBy({ by: ["status"], where, _count: { _all: true } }),
    db.baleShortfall.count({ where: { ...where, status: "APPROVED", outcome: "LOST" } }),
  ]);
  const found = await db.baleShortfall.findMany({
    where,
    orderBy: dbOrder<Prisma.BaleShortfallOrderByWithRelationInput>(
      sort,
      { barcode: (d) => ({ bale: { barcode: d } }), reason: (d) => ({ reason: d }), investigation: (d) => ({ status: d }), raisedAt: (d) => ({ raisedAt: d }) },
      { key: "raisedAt", dir: "desc" },
    ),
    ...limits(paging, total),
    include: { bale: { select: { barcode: true, buyerGrade: true, growerNo: true, lotNo: true, massKg: true } }, purchase: { select: { reference: true } }, shipment: { select: { reference: true } } },
  });
  const userIds = [...new Set(found.flatMap((s) => [s.raisedById, s.approvedById]).filter((id): id is string => Boolean(id)))];
  const users = userIds.length ? await db.buyerUser.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const nameOf = new Map(users.map((u) => [u.id, u.name]));

  const rows: ReportRow[] = found.map((s) => ({
    barcode: s.bale.barcode,
    purchase: s.purchase.reference,
    shipment: s.shipment?.reference ?? "Never dispatched",
    grade: s.bale.buyerGrade,
    growerLot: `${s.bale.growerNo} / ${s.bale.lotNo}`,
    massKg: mass(s.bale.massKg ?? ZERO),
    reason: SHORTFALL_REASON_LABELS[s.reason as ShortfallReason],
    investigation: s.status === "APPROVED" ? `Approved: ${s.outcome === "LOST" ? "lost" : "found"}` : s.status === "RESOLVED" ? `${SHORTFALL_STATUS_LABELS.RESOLVED} (${s.outcome === "LOST" ? "lost" : "found"})` : SHORTFALL_STATUS_LABELS[s.status as ShortfallStatus],
    note: s.note,
    resolution: s.resolutionNote,
    raisedAt: instant(s.raisedAt),
    raisedBy: nameOf.get(s.raisedById) ?? null,
    approvedAt: instant(s.approvedAt),
    approvedBy: s.approvedById ? (nameOf.get(s.approvedById) ?? null) : null,
  }));
  const n = (status: ShortfallStatus) => byStatus.find((g) => g.status === status)?._count._all ?? 0;
  return {
    rows,
    total,
    totals: null,
    tiles: [
      { label: "Reported missing", value: tInt(total) },
      { label: "Not looked at yet", value: tInt(n("OPEN")), tone: n("OPEN") ? "bad" : "good" },
      { label: "Being investigated", value: tInt(n("INVESTIGATING")), tone: n("INVESTIGATING") ? "warn" : "neutral" },
      { label: "Awaiting approval", value: tInt(n("RESOLVED")), tone: n("RESOLVED") ? "warn" : "neutral" },
      { label: "Approved", value: tInt(n("APPROVED")), detail: `${tInt(lost)} written off as lost`, tone: "good" },
    ],
    notes: [],
  };
};
