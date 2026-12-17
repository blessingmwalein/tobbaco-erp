import { buildTicketBarcode } from "@tobacco/shared";
import { buildFlowDisk, selectFlowDiskBales, type FlowDiskBale, type FlowDiskCandidate } from "@tobacco/validation";
import { parseFlowDisk } from "../../flowdisk/flowdisk.parser";

/**
 * The ERP's Flow Disk is only useful if the Buyer Portal's importer reads it without a complaint. These read the generated file back
 * through that very importer, so a change to either side that breaks the hand-off fails here, not on a sale day.
 */
describe("ERP Flow Disk → Buyer Portal importer", () => {
  const bales: FlowDiskBale[] = [
    { barcode: buildTicketBarcode(100000101), growerNo: "V100060", group: 1, lot: "1", massKg: 52.4, priceCents: 212, buyerGrade: "11OF", timbGrade: "A10" },
    { barcode: buildTicketBarcode(100000102), growerNo: "V100060", group: 1, lot: "2", massKg: 61.15, priceCents: 235.5, buyerGrade: "11OF", timbGrade: "A10" },
    { barcode: buildTicketBarcode(100000103), growerNo: "A200001", group: 2, lot: "12/3", massKg: 100, priceCents: 250, buyerGrade: "L4OMA", timbGrade: "L4OK" },
  ];

  it("is read back with no issues, the same header, every bale and matching totals", () => {
    const file = buildFlowDisk({ floorName: "Ethical Sales Floor", buyerCode: "jm", buyerName: "J M Tobacco", saleDate: "2026-09-17", exchangeRate: "26.6845", bales });
    expect(file.filename).toBe("JM_20260917.csv");
    const parsed = parseFlowDisk(file.filename, file.content);
    expect(parsed.issues).toEqual([]);
    expect(parsed.header).toEqual({ floorName: "Ethical Sales Floor", buyerCode: "JM", buyerName: "J M Tobacco", saleDateFrom: "2026-09-17", saleDateTo: "2026-09-17", exchangeRate: "26.6845" });
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows.map((r) => r.barcode).sort()).toEqual(bales.map((b) => b.barcode).sort());
    expect(Number(parsed.totalMassKg)).toBeCloseTo(Number(file.totalMassKg), 1);
    expect(Number(parsed.totalUsdValue)).toBeCloseTo(Number(file.totalUsdValue), 2);
  });

  it("leaves the exchange rate out when the day has none, and still reads cleanly", () => {
    const file = buildFlowDisk({ floorName: "Ethical Sales Floor", buyerCode: "JM", buyerName: "J M Tobacco", saleDate: "2026-09-17", bales: [bales[0]!] });
    const parsed = parseFlowDisk(file.filename, file.content);
    expect(parsed.issues).toEqual([]);
    expect(parsed.header.exchangeRate).toBeNull();
  });

  it("a name with a comma or quote survives as a quoted cell", () => {
    const file = buildFlowDisk({ floorName: "Ethical Sales Floor", buyerCode: "JM", buyerName: "J M Tobacco", saleDate: "2026-09-17", bales: [{ ...bales[0]!, lot: '1,"A"' }] });
    const parsed = parseFlowDisk(file.filename, file.content);
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows[0]?.lotNo).toBe('1,"A"');
  });

  it("selection feeds the builder: rejected codes never reach the file", () => {
    const rows: FlowDiskCandidate[] = [
      ...bales.map((b) => ({ ...b, barcode: b.barcode as string | null, saleCode: null, saleRef: 4, saleStatus: "BALANCED" as const })),
      { ...bales[0]!, barcode: buildTicketBarcode(100000104), saleCode: "RO", saleRef: 4, saleStatus: "BALANCED" as const },
    ];
    const sel = selectFlowDiskBales(rows, ["RO", "RH", "CO"]);
    expect(sel.rejected).toBe(1);
    const file = buildFlowDisk({ floorName: "Ethical Sales Floor", buyerCode: "JM", buyerName: "J M Tobacco", saleDate: "2026-09-17", bales: sel.bales });
    expect(file.baleCount).toBe(3);
    expect(parseFlowDisk(file.filename, file.content).issues).toEqual([]);
  });
});
