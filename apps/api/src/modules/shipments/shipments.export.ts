import type { ReportColumnDto } from "@tobacco/shared";
import { buildCsvReport, type ExportDocument } from "../../common/export";

/**
 * The exported shipment file. Two formats from one data set:
 *  - JSON in the `leaflogix-shipment` layout the import already reads, so a file can travel to another system and come back;
 *  - CSV, one row per bale with the shipment, truck and driver repeated, for people and spreadsheets.
 * The real warehouse file layout is not documented (like UQ-12), so these are OUR formats. A bale barcode can end in a blank check
 * character: it is written untrimmed (JSON as-is; CSV quoted by the export kit).
 */
export interface ShipmentExportData {
  reference: string;
  /** yyyy-mm-dd */
  dispatchDate: string;
  purchaseReference: string;
  destination: { code: string; name: string };
  dispatchLocation: string | null;
  truckRegistration: string;
  trailerRegistration: string | null;
  driverName: string;
  driverNationalId: string | null;
  driverPhone: string | null;
  transporter: string | null;
  bales: Array<{ barcode: string; growerNo: string | null; lotNo: string | null; buyerGrade: string | null; massKg: string }>;
}

const totalMassKg = (d: ShipmentExportData): string => d.bales.reduce((a, b) => a + Number(b.massKg), 0).toFixed(1);

export function shipmentJson(d: ShipmentExportData): string {
  return JSON.stringify(
    {
      format: "leaflogix-shipment",
      version: 1,
      source_shipment_id: d.reference,
      shipment: {
        destination: d.destination.name,
        carrier: d.transporter ?? undefined,
        vehicle: d.truckRegistration,
        driver: d.driverName,
        departure_date: d.dispatchDate,
        bale_count: d.bales.length,
        mass: totalMassKg(d),
      },
      bales: d.bales.map((b) => ({ barcode: b.barcode, grower: b.growerNo ?? undefined, mass: b.massKg, buyer_grade: b.buyerGrade ?? undefined, lot: b.lotNo ?? undefined })),
    },
    null,
    2,
  );
}

const col = (key: string, header: string, format: ReportColumnDto["format"] = "text"): ReportColumnDto => ({ key, header, format });

/** One row per bale; the shipment details repeat on every row so each line stands alone in a spreadsheet. */
export const SHIPMENT_CSV_COLUMNS: ReportColumnDto[] = [
  col("reference", "Shipment_Reference"),
  col("dispatchDate", "Dispatch_Date", "date"),
  col("purchase", "Purchase_Reference"),
  col("warehouse", "Destination_Warehouse"),
  col("truck", "Truck_Registration"),
  col("trailer", "Trailer_Registration"),
  col("driver", "Driver_Name"),
  col("driverId", "Driver_National_Id"),
  col("driverPhone", "Driver_Phone"),
  col("transporter", "Transporter"),
  col("barcode", "Barcode", "mono"),
  col("grower", "Grower_No"),
  col("lot", "Lot_No"),
  col("grade", "Buyer_Grade"),
  col("mass", "Mass_Kg", "mass"),
];

export function shipmentCsv(d: ShipmentExportData, generatedBy: string, company: string): Buffer {
  const doc: ExportDocument = {
    title: `Shipment ${d.reference}`,
    company,
    generatedAt: new Date(),
    generatedBy,
    filters: [],
    tiles: [],
    sections: [
      {
        columns: SHIPMENT_CSV_COLUMNS,
        rows: d.bales.map((b) => ({
          reference: d.reference,
          dispatchDate: d.dispatchDate,
          purchase: d.purchaseReference,
          warehouse: `${d.destination.code} ${d.destination.name}`,
          truck: d.truckRegistration,
          trailer: d.trailerRegistration,
          driver: d.driverName,
          driverId: d.driverNationalId,
          driverPhone: d.driverPhone,
          transporter: d.transporter,
          barcode: b.barcode,
          grower: b.growerNo,
          lot: b.lotNo,
          grade: b.buyerGrade,
          mass: b.massKg,
        })),
      },
    ],
  };
  return buildCsvReport(doc);
}

/** `shipment_SHP-MZ-2026-0001.csv` — the reference holds letters, digits and dashes only, but anything else is replaced. */
export const shipmentFilename = (reference: string, format: "csv" | "json"): string => `shipment_${reference.replace(/[^A-Za-z0-9._-]/g, "_")}.${format}`;
