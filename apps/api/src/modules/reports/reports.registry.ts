import type { ReportId } from "@tobacco/shared";
import { stockByGrade, stockByLocation, inventoryPosition, warehouseMovements } from "./queries/inventory";
import { flowDiskImports, invoiceCharges, purchaseRegister, purchasesByGrade } from "./queries/purchases";
import { dispatchedShipments } from "./queries/dispatched";
import { processedStock, processingReconciliation } from "./queries/processing";
import { baleDiscrepancies, purchaseShipmentReceived, receivingSessions, shipmentRegister } from "./queries/receiving";
import { missingBales, salesReconciliation } from "./queries/sales-reconciliation";
import type { ReportRunner } from "./reports.types";

/** report id -> the function that builds its rows. The columns, filters and permissions live in the shared catalogue. */
export const REPORT_RUNNERS: Record<ReportId, ReportRunner> = {
  "purchase-register": purchaseRegister,
  "invoice-charges": invoiceCharges,
  "purchases-by-grade": purchasesByGrade,
  "flow-disk-imports": flowDiskImports,
  "sales-reconciliation": salesReconciliation,
  "purchase-shipment-received": purchaseShipmentReceived,
  "shipment-register": shipmentRegister,
  "dispatched-shipments": dispatchedShipments,
  "receiving-sessions": receivingSessions,
  "bale-discrepancies": baleDiscrepancies,
  "missing-bales": missingBales,
  "stock-by-location": stockByLocation,
  "stock-by-grade": stockByGrade,
  "inventory-position": inventoryPosition,
  "warehouse-movements": warehouseMovements,
  "processing-reconciliation": processingReconciliation,
  "processed-stock": processedStock,
};
