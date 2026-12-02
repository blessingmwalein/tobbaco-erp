import { buildTicketBarcode } from "@tobacco/shared";
import { parseShipmentJson } from "./shipments.parser";
import { SHIPMENT_CSV_COLUMNS, shipmentCsv, shipmentFilename, shipmentJson, type ShipmentExportData } from "./shipments.export";

/** A barcode whose check character is a blank (it is real, and must survive every format). */
const blankCheck = (() => {
  let n = 1;
  while (!buildTicketBarcode(n).endsWith(" ")) n++;
  return buildTicketBarcode(n);
})();

const data = (over: Partial<ShipmentExportData> = {}): ShipmentExportData => ({
  reference: "SHP-MZ-2026-0001",
  dispatchDate: "2026-09-17",
  purchaseReference: "PUR-MZ-2026-0007",
  destination: { code: "MAIN", name: "Buyer Main Warehouse" },
  dispatchLocation: "Floor gate 2",
  truckRegistration: "ABC1234",
  trailerRegistration: "XY99",
  driverName: "T. Moyo",
  driverNationalId: "63-123456 A 12",
  driverPhone: "0771000000",
  transporter: "Fast Haulage",
  bales: [
    { barcode: buildTicketBarcode(1000001), growerNo: "V100060", lotNo: "12", buyerGrade: "11OF", massKg: "84.5" },
    { barcode: blankCheck, growerNo: null, lotNo: null, buyerGrade: null, massKg: "90.0" },
  ],
  ...over,
});

const text = (b: Buffer) => b.toString("utf8");

describe("the exported shipment JSON", () => {
  it("round-trips through the importer's own parser: same bales, truck and driver, no issues", () => {
    const parsed = parseShipmentJson(shipmentJson(data()));
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows.map((r) => r.barcode)).toEqual(data().bales.map((b) => b.barcode));
    expect(parsed.rows.map((r) => r.massKg)).toEqual(["84.5", "90.0"]);
    expect(parsed.metadata.shipment).toMatchObject({ vehicle: "ABC1234", driver: "T. Moyo", carrier: "Fast Haulage", departure_date: "2026-09-17", destination: "Buyer Main Warehouse", bale_count: 2, mass: "174.5" });
    expect(parsed.metadata.source_shipment_id).toBe("SHP-MZ-2026-0001");
  });

  it("keeps a blank check character on a barcode (never trimmed)", () => {
    const parsed = parseShipmentJson(shipmentJson(data()));
    expect(parsed.rows[1]!.barcode).toBe(blankCheck);
    expect(parsed.rows[1]!.barcode.endsWith(" ")).toBe(true);
  });

  it("omits what is not known instead of writing nulls", () => {
    const doc = JSON.parse(shipmentJson(data({ transporter: null })));
    expect("carrier" in doc.shipment).toBe(false);
    expect("grower" in doc.bales[1]).toBe(false);
    expect(doc.format).toBe("leaflogix-shipment");
  });
});

describe("the exported shipment CSV", () => {
  const rows = (csv: string) => csv.replace(/^﻿/, "").split("\r\n").filter(Boolean);

  it("has a header and one row per bale, with the shipment, truck and driver on every row", () => {
    const lines = rows(text(shipmentCsv(data(), "Dumisani Dispatch", "MOROZ TOBACCO")));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(SHIPMENT_CSV_COLUMNS.map((c) => c.header).join(","));
    for (const line of lines.slice(1)) {
      expect(line).toContain("SHP-MZ-2026-0001");
      expect(line).toContain("ABC1234");
      expect(line).toContain("T. Moyo");
      expect(line).toContain("MAIN Buyer Main Warehouse");
    }
    expect(lines[1]).toContain("84.5");
  });

  it("starts with a byte-order mark so Excel reads it as UTF-8, and ends every line with CRLF", () => {
    const csv = text(shipmentCsv(data(), "x", "y"));
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("quotes a barcode with a trailing blank so the check character survives a spreadsheet", () => {
    const csv = text(shipmentCsv(data(), "x", "y"));
    expect(csv).toContain(`"${blankCheck}"`);
  });

  it("neutralises text that a spreadsheet would run as a formula, but never a number", () => {
    const csv = text(shipmentCsv(data({ driverName: "=HYPERLINK(\"http://x\")", transporter: "+44 haulage", bales: [{ barcode: buildTicketBarcode(1000001), growerNo: "-V1", lotNo: null, buyerGrade: null, massKg: "84.5" }] }), "x", "y"));
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'+44 haulage");
    expect(csv).toContain("'-V1");
    expect(csv).toContain(",84.5");
  });

  it("quotes a driver name that contains a comma", () => {
    expect(text(shipmentCsv(data({ driverName: "Moyo, T" }), "x", "y"))).toContain('"Moyo, T"');
  });
});

describe("shipmentFilename", () => {
  it("names the file after the shipment and replaces anything unsafe", () => {
    expect(shipmentFilename("SHP-MZ-2026-0001", "csv")).toBe("shipment_SHP-MZ-2026-0001.csv");
    expect(shipmentFilename("SHP/../x y", "json")).toBe("shipment_SHP_.._x_y.json");
  });
});
