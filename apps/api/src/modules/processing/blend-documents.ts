import type { ReportColumnDto, ReportRow } from "@tobacco/shared";
import { collectionTotals, pickingSummary, sortForPicking, type PickingBale } from "@tobacco/validation";
import type { ExportDocument, Letterhead } from "../../common/export";

interface Common {
  company: string;
  letterhead: Letterhead;
  generatedAt: Date;
  generatedBy: string;
}

const col = (key: string, header: string, format: ReportColumnDto["format"], extra: Partial<ReportColumnDto> = {}): ReportColumnDto => ({ key, header, format, ...extra });

/**
 * The picking instructions: every reserved bale in the order a person walks the warehouse (bay, then deck, then barcode), with a box to
 * tick as each is found. Staff take the sheet in, locate each bale, then scan it at the barcode station to confirm collection. It is built from
 * the reservations as they are when it is printed, so a reprint shows which bales are already collected and which are outstanding.
 */
export function pickingSheetDocument(input: Common & { blend: { reference: string; name: string; companyName: string; approvedByName: string | null; approvedAt: Date | null; notes: string | null }; bales: PickingBale[] }): ExportDocument {
  const sorted = sortForPicking(input.bales);
  const summary = pickingSummary(sorted);
  const totals = collectionTotals(sorted);
  const columns: ReportColumnDto[] = [
    col("tick", "Status", "mono", { width: 0.9 }),
    col("seq", "#", "int", { width: 0.5 }),
    col("deck", "Deck", "text", { width: 0.9 }),
    col("bay", "Bay", "text", { width: 0.7 }),
    col("pallet", "Pallet", "text", { width: 0.8 }),
    col("barcode", "Barcode", "mono", { width: 1.4 }),
    col("grade", "Grade", "text", { width: 1 }),
    col("component", "Component", "text", { width: 1 }),
    col("growerLot", "Grower / lot", "text", { width: 1.3 }),
    col("massKg", "Mass (kg)", "mass"),
  ];
  const rows: ReportRow[] = sorted.map((b, i) => ({
    tick: b.collected ? "Collected" : "[   ]",
    seq: i + 1,
    deck: b.deckCode ?? "no deck",
    bay: b.bayCode ?? "—",
    pallet: b.palletLabel ?? "—",
    barcode: b.barcode,
    grade: b.grade,
    component: b.component ?? "Not set",
    growerLot: [b.growerNo, b.lotNo].filter(Boolean).join(" / ") || "—",
    massKg: b.massKg,
  }));
  return {
    title: "Picking Instructions",
    subtitle: `${input.blend.reference} · ${input.blend.name}`,
    company: input.company,
    letterhead: input.letterhead,
    generatedAt: input.generatedAt,
    generatedBy: input.generatedBy,
    filters: [
      { label: "Blend", value: `${input.blend.reference} · ${input.blend.name}` },
      { label: "For", value: input.blend.companyName },
      ...(input.blend.approvedByName ? [{ label: "Approved by", value: input.blend.approvedByName }] : []),
    ],
    tiles: [
      { label: "Reserved", value: `${totals.reserved.bales} bales`, detail: `${totals.reserved.massKg} kg` },
      { label: "Collected", value: `${totals.collected.bales} bales`, detail: `${totals.collected.massKg} kg` },
      { label: "Outstanding", value: `${totals.outstanding.bales} bales`, detail: `${totals.outstanding.massKg} kg` },
      { label: "Decks to visit", value: String(summary.decks) },
      ...summary.byGrade.map((g) => ({ label: g.grade, value: `${g.bales} bales`, detail: `${g.massKg} kg` })),
      ...(summary.byComponent.some((c) => c.component) ? summary.byComponent.map((c) => ({ label: c.component ?? "No component", value: `${c.bales} bales`, detail: `${c.massKg} kg` })) : []),
    ],
    sections: [{ sheetName: "Picking Instructions", columns, rows, totals: { seq: summary.bales, massKg: summary.massKg } }],
    notes: [
      "Walk the warehouse in this order. Find each bale at its deck, tick the box, then scan its ticket barcode at the barcode station to confirm collection. A bale marked Collected has already been scanned.",
      "A bale that is not on its deck, or whose barcode the station refuses, is reported to the supervisor: do not take another bale in its place. The supervisor swaps it.",
      ...(input.blend.notes ? [`Blend notes: ${input.blend.notes}`] : []),
    ],
  };
}

export interface DispatchNoteBale {
  barcode: string;
  grade: string;
  growerNo: string | null;
  lotNo: string | null;
  massKg: string;
  /** Where it was taken from, e.g. "Main warehouse › B1 › D2". */
  from: string | null;
}

/** The dispatch note that goes with the truck: what was sent to the factory, from where, with a place for the factory to sign. */
export function dispatchNoteDocument(input: Common & { dispatch: { reference: string; date: string; reason: string; companyName: string; blendReference: string | null; notes: string | null }; bales: DispatchNoteBale[] }): ExportDocument {
  const sorted = [...input.bales].sort((a, b) => a.grade.localeCompare(b.grade, "en", { sensitivity: "base" }) || a.barcode.localeCompare(b.barcode));
  const summary = pickingSummary(sorted.map((b) => ({ grade: b.grade, massKg: b.massKg, deckCode: null, bayCode: null })));
  const columns: ReportColumnDto[] = [
    col("seq", "#", "int", { width: 0.5 }),
    col("barcode", "Barcode", "mono", { width: 1.4 }),
    col("grade", "Grade", "text", { width: 1 }),
    col("growerLot", "Grower / lot", "text", { width: 1.3 }),
    col("from", "Taken from", "text", { width: 2 }),
    col("massKg", "Mass (kg)", "mass"),
  ];
  const rows: ReportRow[] = sorted.map((b, i) => ({ seq: i + 1, barcode: b.barcode, grade: b.grade, growerLot: [b.growerNo, b.lotNo].filter(Boolean).join(" / ") || "—", from: b.from ?? "—", massKg: b.massKg }));
  return {
    title: "Dispatch Note",
    subtitle: `${input.dispatch.reference} · sent to ${input.dispatch.companyName}`,
    company: input.company,
    letterhead: input.letterhead,
    generatedAt: input.generatedAt,
    generatedBy: input.generatedBy,
    filters: [
      { label: "Dispatch", value: input.dispatch.reference },
      { label: "Date", value: input.dispatch.date },
      { label: "To", value: input.dispatch.companyName },
      ...(input.dispatch.blendReference ? [{ label: "Blend", value: input.dispatch.blendReference }] : []),
      { label: "Reason", value: input.dispatch.reason },
    ],
    tiles: [
      { label: "Bales", value: String(summary.bales) },
      { label: "Mass (kg)", value: summary.massKg },
      ...summary.byGrade.map((g) => ({ label: g.grade, value: `${g.bales} bales`, detail: `${g.massKg} kg` })),
    ],
    sections: [{ sheetName: "Dispatch Note", columns, rows, totals: { seq: summary.bales, massKg: summary.massKg } }],
    notes: [
      ...(input.dispatch.notes ? [`Notes: ${input.dispatch.notes}`] : []),
      "Received at the factory by: ______________________    Date: ______________    Signature: ______________________",
    ],
  };
}
