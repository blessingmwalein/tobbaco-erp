import { PDFDocument } from "pdf-lib";
import { buildExport } from "../../common/export";
import { dispatchNoteDocument, pickingSheetDocument } from "./blend-documents";

const common = { company: "MOROZ TOBACCO", letterhead: { name: "MOROZ TOBACCO", taxNo: "10012345" }, generatedAt: new Date("2026-12-02T10:00:00Z"), generatedBy: "Sipho Supervisor" };
const bale = (barcode: string, deckCode: string | null, over: Partial<{ bayCode: string | null; grade: string; massKg: string; palletLabel: string | null; component: string | null; collected: boolean }> = {}) => ({ barcode, deckCode, bayCode: "B1", palletLabel: null, grade: "L4OMA", growerNo: "V100", lotNo: "4", massKg: "100.0", ...over });
const blend = { reference: "BLD-MZ-2026-0001", name: "December blend", companyName: "Delta Processors", approvedByName: "Sipho Supervisor", approvedAt: new Date("2026-12-01T09:00:00Z"), notes: null };

describe("pickingSheetDocument", () => {
  it("lists the bales in the order of the warehouse floor, numbered, each with a box to tick", () => {
    const doc = pickingSheetDocument({ ...common, blend, bales: [bale("C", "D10"), bale("A", "D2"), bale("B", "D2"), bale("Z", null, { bayCode: null })] });
    const rows = doc.sections[0]!.rows;
    expect(rows.map((r) => r.barcode)).toEqual(["A", "B", "C", "Z"]);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    expect(rows.every((r) => r.tick === "[   ]")).toBe(true);
    expect(rows[3]).toMatchObject({ deck: "no deck", bay: "—", pallet: "—" });
  });

  it("carries the blend, the company, the approver, the totals and each grade", () => {
    const doc = pickingSheetDocument({ ...common, blend, bales: [bale("A", "D1", { massKg: "0.1" }), bale("B", "D1", { massKg: "0.2", grade: "L3OK" }), bale("C", "D2", { palletLabel: "P3" })] });
    expect(doc.title).toBe("Picking Instructions");
    expect(doc.filters).toEqual([{ label: "Blend", value: "BLD-MZ-2026-0001 · December blend" }, { label: "For", value: "Delta Processors" }, { label: "Approved by", value: "Sipho Supervisor" }]);
    expect(doc.sections[0]!.totals).toEqual({ seq: 3, massKg: "100.3" });
    expect(doc.tiles.map((t) => t.label)).toEqual(["Reserved", "Collected", "Outstanding", "Decks to visit", "L3OK", "L4OMA"]);
    expect(doc.tiles.find((t) => t.label === "Reserved")).toMatchObject({ value: "3 bales", detail: "100.3 kg" });
    expect(doc.tiles.find((t) => t.label === "Decks to visit")!.value).toBe("2");
    expect(doc.sections[0]!.rows[2]!.pallet).toBe("P3");
  });

  it("shows each bale's component, and totals each component when any bale has one", () => {
    const doc = pickingSheetDocument({ ...common, blend, bales: [bale("A", "D1", { component: "Lamina", massKg: "10.0" }), bale("B", "D1", { component: "Fines", massKg: "5.0" }), bale("C", "D2", { component: null, massKg: "1.0" })] });
    expect(doc.sections[0]!.columns.map((c) => c.header)).toContain("Component");
    expect(doc.sections[0]!.rows.map((r) => r.component)).toEqual(["Lamina", "Fines", "Not set"]);
    expect(doc.tiles.filter((t) => ["Lamina", "Fines", "No component"].includes(t.label)).map((t) => `${t.label}:${t.value}`)).toEqual(["Fines:1 bales", "Lamina:1 bales", "No component:1 bales"]);
    const plain = pickingSheetDocument({ ...common, blend, bales: [bale("A", "D1")] });
    expect(plain.tiles.some((t) => t.label === "No component")).toBe(false); // nothing classified: no component tiles
  });

  it("a reprint shows what is already collected and what is outstanding, in bales and kilograms", () => {
    const doc = pickingSheetDocument({ ...common, blend, bales: [bale("A", "D1", { collected: true, massKg: "10.0" }), bale("B", "D1", { massKg: "20.0" }), bale("C", "D2", { collected: false, massKg: "5.0" })] });
    expect(doc.sections[0]!.rows.map((r) => r.tick)).toEqual(["Collected", "[   ]", "[   ]"]);
    expect(doc.tiles.find((t) => t.label === "Collected")).toMatchObject({ value: "1 bales", detail: "10.0 kg" });
    expect(doc.tiles.find((t) => t.label === "Outstanding")).toMatchObject({ value: "2 bales", detail: "25.0 kg" });
    expect(doc.tiles.find((t) => t.label === "Reserved")).toMatchObject({ value: "3 bales", detail: "35.0 kg" });
  });

  it("leaves out an approver that is not there and adds the blend notes", () => {
    const doc = pickingSheetDocument({ ...common, blend: { ...blend, approvedByName: null, notes: "Rush order" }, bales: [bale("A", "D1")] });
    expect(doc.filters.map((f) => f.label)).toEqual(["Blend", "For"]);
    expect(doc.notes!.some((n) => n.includes("Rush order"))).toBe(true);
  });

  it("renders to a PDF with the letterhead, also when there is nothing to pick", async () => {
    const doc = pickingSheetDocument({ ...common, blend, bales: Array.from({ length: 60 }, (_, i) => bale(`111${String(i).padStart(6, "0")}A`, `D${(i % 7) + 1}`)) });
    const file = await buildExport(doc, "pdf", "picking-instructions");
    expect(file.mimeType).toBe("application/pdf");
    expect((await PDFDocument.load(file.data)).getPageCount()).toBeGreaterThanOrEqual(2);
    const empty = await buildExport(pickingSheetDocument({ ...common, blend, bales: [] }), "pdf", "x");
    expect((await PDFDocument.load(empty.data)).getPageCount()).toBe(1);
  });
});

describe("dispatchNoteDocument", () => {
  const dispatch = { reference: "DSP-MZ-2026-0001", date: "2 Dec 2026", reason: "Blend BLD-MZ-2026-0001: December blend", companyName: "Delta Processors", blendReference: "BLD-MZ-2026-0001", notes: null };
  const line = (barcode: string, grade: string, massKg = "100.0") => ({ barcode, grade, growerNo: "V1", lotNo: "2", massKg, from: "Main › B1 › D2" });

  it("lists the bales by grade then barcode with the place each came from", () => {
    const doc = dispatchNoteDocument({ ...common, dispatch, bales: [line("B", "L4OMA"), line("A", "L3OK"), line("C", "L4OMA")] });
    expect(doc.sections[0]!.rows.map((r) => `${r.grade}:${r.barcode}`)).toEqual(["L3OK:A", "L4OMA:B", "L4OMA:C"]);
    expect(doc.sections[0]!.rows[0]).toMatchObject({ seq: 1, from: "Main › B1 › D2", growerLot: "V1 / 2" });
    expect(doc.sections[0]!.totals).toEqual({ seq: 3, massKg: "300.0" });
  });

  it("names the dispatch, date, factory, blend and reason, and leaves room for the factory's signature", () => {
    const doc = dispatchNoteDocument({ ...common, dispatch: { ...dispatch, blendReference: null, notes: "Truck ABC 1234" }, bales: [line("A", "L3OK")] });
    expect(doc.filters.map((f) => f.label)).toEqual(["Dispatch", "Date", "To", "Reason"]);
    expect(doc.notes![0]).toBe("Notes: Truck ABC 1234");
    expect(doc.notes!.at(-1)).toContain("Received at the factory by");
  });

  it("renders to a PDF", async () => {
    const file = await buildExport(dispatchNoteDocument({ ...common, dispatch, bales: [line("A", "L3OK"), line("B", "L4OMA")] }), "pdf", "dispatch-note");
    expect((await PDFDocument.load(file.data)).getPageCount()).toBe(1);
  });
});
