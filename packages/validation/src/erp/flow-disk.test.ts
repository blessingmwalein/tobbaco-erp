import { describe, expect, it } from "vitest";
import { buildFlowDisk, flowDiskFilename, generateFlowDiskSchema, selectFlowDiskBales, sortForFlowDisk, type FlowDiskBale, type FlowDiskCandidate } from "./flow-disk";

const bale = (over: Partial<FlowDiskBale> = {}): FlowDiskBale => ({ barcode: "1000001013", growerNo: "V100060", group: 1, lot: "1", massKg: 52.4, priceCents: 212, buyerGrade: "11OF", timbGrade: "A10", ...over });
const input = { floorName: "Ethical Sales Floor", buyerCode: "jm", buyerName: "J M Tobacco", saleDate: "2026-09-17", exchangeRate: "26.68450000", bales: [bale()] };

describe("buildFlowDisk", () => {
  it("names the file after the buyer and the sale day", () => {
    expect(flowDiskFilename("jm", "2026-09-17")).toBe("JM_20260917.csv");
    expect(buildFlowDisk(input).filename).toBe("JM_20260917.csv");
  });

  it("writes the header lines, the column row, then one row per bale", () => {
    const f = buildFlowDisk(input);
    expect(f.content.split("\n")).toEqual([
      "# Floor: Ethical Sales Floor",
      "# Buyer: J M Tobacco - JM",
      "# From: 2026-09-17",
      "# To: 2026-09-17",
      "# Exchange Rate: 26.68450000",
      "BuyerGrade,GrowerNr,LotNr,Mass,UscKg,UsdValue,Barcode,TimbGrade",
      "11OF,V100060,1,52.4,212.00,111.09,1000001013,A10",
      "",
    ]);
  });

  it("values each bale the way the floor does (price × mass, rounded to the cent) and totals the file", () => {
    const f = buildFlowDisk({ ...input, bales: [bale({ barcode: "A", massKg: 52.4, priceCents: 212 }), bale({ barcode: "B", lot: "2", massKg: 48.25, priceCents: 198 })] });
    expect(f.baleCount).toBe(2);
    expect(f.totalMassKg).toBe("100.7"); // 52.4 + 48.25
    expect(f.totalUsdValue).toBe("206.63"); // 111.09 (52.4 × 2.12) + 95.54 (48.25 × 1.98 = 95.535 → 95.54)
    expect(f.content).toContain(",48.25,198.00,95.54,B,");
  });

  it("puts the rows in selling order: grower, then group, then the lot as a number", () => {
    const rows = sortForFlowDisk([bale({ growerNo: "V2", lot: "1" }), bale({ growerNo: "V1", lot: "10" }), bale({ growerNo: "V1", lot: "9" }), bale({ growerNo: "V1", group: 2, lot: "1" })]);
    expect(rows.map((r) => `${r.growerNo}/${r.group}/${r.lot}`)).toEqual(["V1/1/9", "V1/1/10", "V1/2/1", "V2/1/1"]);
  });

  it("leaves out the exchange rate line when none was posted, and keeps a stray line break out of a header", () => {
    const f = buildFlowDisk({ ...input, exchangeRate: null, floorName: "Ethical\nFloor" });
    expect(f.content).not.toContain("Exchange Rate");
    expect(f.content.split("\n")[0]).toBe("# Floor: Ethical Floor");
  });

  it("quotes a grade that contains a comma", () => {
    expect(buildFlowDisk({ ...input, bales: [bale({ buyerGrade: "11,OF" })] }).content).toContain('"11,OF",V100060');
  });
});

describe("generateFlowDiskSchema", () => {
  it("wants a day, a selling point and a buyer, and nothing else", () => {
    expect(generateFlowDiskSchema.safeParse({ saleDate: "2026-09-17", sellingPointId: "sp-el", buyerCode: "JM" }).success).toBe(true);
    expect(generateFlowDiskSchema.safeParse({ saleDate: "17/09/2026", sellingPointId: "sp-el", buyerCode: "JM" }).success).toBe(false);
    expect(generateFlowDiskSchema.safeParse({ saleDate: "2026-09-17", sellingPointId: "sp-el", buyerCode: "JM", extra: 1 }).success).toBe(false);
  });
});

describe("selectFlowDiskBales", () => {
  const row = (over: Partial<FlowDiskCandidate> = {}) => ({
    barcode: "1000001013" as string | null,
    growerNo: "349376",
    group: 1,
    lot: "1",
    massKg: 100,
    priceCents: 250 as number | null,
    buyerGrade: "L4OMA" as string | null,
    timbGrade: "L4OK" as string | null,
    saleCode: null as string | null,
    saleRef: 4,
    saleStatus: "BALANCED" as "DRAFT" | "BALANCED" | "PROCESSED",
    ...over,
  });

  it("takes balanced and processed bales, leaves out rejected codes, and names draft sales", () => {
    const sel = selectFlowDiskBales(
      [row(), row({ saleStatus: "PROCESSED", barcode: "1000001021" }), row({ saleCode: "ro" }), row({ saleStatus: "DRAFT", saleRef: 9 }), row({ saleStatus: "DRAFT", saleRef: 7 })],
      ["RO", "RH", "CO"],
    );
    expect(sel.bales).toHaveLength(2);
    expect(sel.rejected).toBe(1);
    expect(sel.unbalancedSaleRefs).toEqual([7, 9]);
    expect(sel.incomplete).toBe(0);
  });

  it("counts a balanced bale with no price, grade or barcode as incomplete rather than dropping it silently", () => {
    const sel = selectFlowDiskBales([row({ priceCents: null }), row({ buyerGrade: null }), row({ barcode: null }), row({ priceCents: 0 })], []);
    expect(sel.bales).toHaveLength(0);
    expect(sel.incomplete).toBe(4);
  });

  it("a rejected code is not a draft problem even if its sale is still a draft", () => {
    const sel = selectFlowDiskBales([row({ saleCode: "CO", saleStatus: "DRAFT" })], ["CO"]);
    expect(sel.rejected).toBe(1);
    expect(sel.unbalancedSaleRefs).toEqual([]);
  });
});
