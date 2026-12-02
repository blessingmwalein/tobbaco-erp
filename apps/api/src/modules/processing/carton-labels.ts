import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { code39Bars, code39Modules } from "@tobacco/shared";
import { pdfSafe } from "../../common/export";

/**
 * Carton labels: A4 sheets of self-adhesive labels (3 across by 7 down, 63.5 x 38.1 mm: the common L7160 size), each with the carton's own
 * Code 39 barcode, its grade and mass, and the receipt it came back on. Staff stick one on each carton and scan it to put the carton on a
 * deck. The layout is pure (`labelSlots`) so it can be checked without a PDF.
 */
const MM = 72 / 25.4;
export const LABEL_SHEET = { pageWidth: 210 * MM, pageHeight: 297 * MM, columns: 3, rows: 7, labelWidth: 63.5 * MM, labelHeight: 38.1 * MM, marginLeft: 7.2 * MM, marginTop: 15.1 * MM, gapX: 2.5 * MM, gapY: 0 } as const;

export interface LabelSlot {
  page: number;
  /** Bottom-left corner of the label, in points from the bottom-left of the page. */
  x: number;
  y: number;
}

export const LABELS_PER_PAGE = LABEL_SHEET.columns * LABEL_SHEET.rows;

/** Where label number `i` (0-based) goes: left to right, top to bottom, a new page every 21. */
export function labelSlot(i: number): LabelSlot {
  const { columns, rows, labelWidth, labelHeight, marginLeft, marginTop, gapX, gapY, pageHeight } = LABEL_SHEET;
  const onPage = i % (columns * rows);
  const col = onPage % columns;
  const row = Math.floor(onPage / columns);
  return { page: Math.floor(i / (columns * rows)), x: marginLeft + col * (labelWidth + gapX), y: pageHeight - marginTop - (row + 1) * labelHeight - row * gapY };
}

export interface CartonLabel {
  barcode: string;
  grade: string;
  massKg: string;
  /** The receipt it came back on, and its place in it ("12 of 40"). */
  reference: string;
  position: number;
  total: number;
}

/** The text a person reads under the barcode: a check character that is a space is spelled out, not left invisible. */
export const humanBarcode = (barcode: string): string => (barcode.endsWith(" ") ? `${barcode.slice(0, -1)} [space]` : barcode);

function drawBarcode(page: PDFPage, data: string, x: number, y: number, width: number, height: number) {
  const modules = code39Modules(data);
  const unit = width / modules;
  for (const bar of code39Bars(data)) page.drawRectangle({ x: x + bar.x * unit, y, width: bar.width * unit, height, color: rgb(0, 0, 0) });
}

/** One page of labels per 21 cartons. `company` is printed small on each label. */
export async function cartonLabelsPdf(input: { company: string; labels: CartonLabel[]; generatedAt: Date }): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Carton labels");
  pdf.setCreationDate(input.generatedAt);
  const font: PDFFont = await pdf.embedFont(StandardFonts.Helvetica);
  const bold: PDFFont = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages: PDFPage[] = [];
  const pageOf = (n: number) => {
    while (pages.length <= n) pages.push(pdf.addPage([LABEL_SHEET.pageWidth, LABEL_SHEET.pageHeight]));
    return pages[n]!;
  };
  pageOf(0);
  const { labelWidth: W, labelHeight: H } = LABEL_SHEET;
  const pad = 5;
  const clip = (text: string, size: number, f: PDFFont, max: number) => {
    let t = pdfSafe(text);
    while (t.length > 1 && f.widthOfTextAtSize(t, size) > max) t = t.slice(0, -1);
    return t;
  };

  input.labels.forEach((label, i) => {
    const slot = labelSlot(i);
    const page = pageOf(slot.page);
    const { x, y } = slot;
    page.drawRectangle({ x, y, width: W, height: H, borderColor: rgb(0.85, 0.85, 0.88), borderWidth: 0.3 });
    // top line: the company, and "12 of 40" on the receipt
    page.drawText(clip(input.company, 6.5, font, W * 0.62), { x: x + pad, y: y + H - 10, size: 6.5, font, color: rgb(0.3, 0.3, 0.33) });
    const place = `${label.position} of ${label.total}`;
    page.drawText(place, { x: x + W - pad - font.widthOfTextAtSize(place, 6.5), y: y + H - 10, size: 6.5, font, color: rgb(0.3, 0.3, 0.33) });
    // the barcode, with a quiet zone either side
    const barWidth = W - 2 * pad - 8;
    drawBarcode(page, label.barcode, x + pad + 4, y + H - 14 - 38, barWidth, 38);
    const readable = pdfSafe(humanBarcode(label.barcode));
    page.drawText(readable, { x: x + (W - font.widthOfTextAtSize(readable, 7)) / 2, y: y + H - 14 - 38 - 9, size: 7, font, color: rgb(0, 0, 0) });
    // grade and mass, big enough to read across a warehouse
    page.drawText(clip(label.grade, 11, bold, W * 0.58), { x: x + pad, y: y + 6, size: 11, font: bold, color: rgb(0, 0, 0) });
    const mass = `${label.massKg} kg`;
    page.drawText(mass, { x: x + W - pad - bold.widthOfTextAtSize(mass, 11), y: y + 6, size: 11, font: bold, color: rgb(0, 0, 0) });
    page.drawText(clip(label.reference, 5.5, font, W - 2 * pad), { x: x + pad, y: y + 19, size: 5.5, font, color: rgb(0.4, 0.4, 0.44) });
  });
  return Buffer.from(await pdf.save());
}
