import { PDFDocument } from "pdf-lib";
import { buildCartonBarcode } from "@tobacco/validation";
import { cartonLabelsPdf, humanBarcode, labelSlot, LABELS_PER_PAGE, LABEL_SHEET, type CartonLabel } from "./carton-labels";

const label = (serial: number, over: Partial<CartonLabel> = {}): CartonLabel => ({ barcode: buildCartonBarcode(serial), grade: "PL1", massKg: "24.5", reference: "RET-MZ-2026-0001", position: serial, total: 40, ...over });

describe("labelSlot", () => {
  it("fills left to right, then top to bottom, 21 to a page", () => {
    expect(LABELS_PER_PAGE).toBe(21);
    expect(labelSlot(0).page).toBe(0);
    expect(labelSlot(20).page).toBe(0);
    expect(labelSlot(21).page).toBe(1);
    expect(labelSlot(1).x).toBeGreaterThan(labelSlot(0).x);
    expect(labelSlot(1).y).toBe(labelSlot(0).y);
    expect(labelSlot(3).y).toBeLessThan(labelSlot(0).y);
    expect(labelSlot(3).x).toBe(labelSlot(0).x);
  });

  it("every label is inside the page and no two overlap", () => {
    const { labelWidth: w, labelHeight: h, pageWidth, pageHeight } = LABEL_SHEET;
    const slots = Array.from({ length: LABELS_PER_PAGE }, (_, i) => labelSlot(i));
    for (const s of slots) {
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.x + w).toBeLessThanOrEqual(pageWidth + 0.01);
      expect(s.y + h).toBeLessThanOrEqual(pageHeight + 0.01);
    }
    for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) {
      const a = slots[i]!, b = slots[j]!;
      const apart = a.x + w <= b.x + 0.01 || b.x + w <= a.x + 0.01 || a.y + h <= b.y + 0.01 || b.y + h <= a.y + 0.01;
      expect({ i, j, apart }).toEqual({ i, j, apart: true });
    }
  });

  it("a later page repeats the same positions", () => {
    expect({ ...labelSlot(21 + 5), page: 0 }).toEqual(labelSlot(5));
  });
});

describe("humanBarcode", () => {
  it("shows the barcode as it is, and spells out a check character that is a space", () => {
    expect(humanBarcode("C000000019")).toBe("C000000019");
    expect(humanBarcode("C00000001 ")).toBe("C00000001 [space]");
  });
});

describe("cartonLabelsPdf", () => {
  const generatedAt = new Date("2026-12-02T10:00:00Z");

  it("makes a page for every 21 labels", async () => {
    for (const [n, pages] of [[1, 1], [21, 1], [22, 2], [100, 5]] as const) {
      const bytes = await cartonLabelsPdf({ company: "MOROZ TOBACCO", labels: Array.from({ length: n }, (_, i) => label(i + 1)), generatedAt });
      expect({ n, pages: (await PDFDocument.load(bytes)).getPageCount() }).toEqual({ n, pages });
    }
  });

  it("is A4 portrait", async () => {
    const doc = await PDFDocument.load(await cartonLabelsPdf({ company: "MOROZ", labels: [label(1)], generatedAt }));
    const { width, height } = doc.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([595, 842]);
  });

  it("an empty sheet is still a valid one-page PDF", async () => {
    expect((await PDFDocument.load(await cartonLabelsPdf({ company: "MOROZ", labels: [], generatedAt }))).getPageCount()).toBe(1);
  });

  it("copes with a long grade, a long company name, a check character that is a space and characters Helvetica cannot print", async () => {
    const spaced = Array.from({ length: 2000 }, (_, i) => buildCartonBarcode(i + 1)).find((b) => b.endsWith(" "))!;
    const bytes = await cartonLabelsPdf({ company: "A VERY LONG COMPANY NAME (PRIVATE) LIMITED TRADING AS SOMETHING ELSE ★", labels: [label(1, { grade: "PROCESSED PREMIUM LAMINA GRADE ONE ✓", barcode: spaced })], generatedAt });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});
