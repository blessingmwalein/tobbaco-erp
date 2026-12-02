-- CreateEnum
CREATE TYPE "ReturnKind" AS ENUM ('BALES', 'CARTONS');

-- CreateEnum
CREATE TYPE "CartonStatus" AS ENUM ('EXPECTED', 'IN_STOCK', 'DISPATCHED', 'EXCEPTION');

-- AlterTable: a return is either the original bale-for-bale return or a receipt of processed cartons into a processed warehouse
ALTER TABLE "processing_returns" ADD COLUMN     "kind" "ReturnKind" NOT NULL DEFAULT 'BALES',
ADD COLUMN     "warehouseId" UUID;

-- CreateTable
CREATE TABLE "cartons" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "barcode" VARCHAR(10) NOT NULL,
    "serial" INTEGER NOT NULL,
    "returnId" UUID NOT NULL,
    "dispatchId" UUID NOT NULL,
    "grade" TEXT NOT NULL,
    "massKg" DECIMAL(10,1) NOT NULL,
    "status" "CartonStatus" NOT NULL DEFAULT 'EXPECTED',
    "currentWarehouseId" UUID,
    "currentBayId" UUID,
    "currentRowId" UUID,
    "storedAt" TIMESTAMP(3),
    "storedById" UUID,
    "labelPrintedAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cartons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carton_movements" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "cartonId" UUID NOT NULL,
    "type" "MovementType" NOT NULL,
    "toWarehouseId" UUID,
    "toBayId" UUID,
    "toRowId" UUID,
    "reason" TEXT NOT NULL,
    "performedById" UUID NOT NULL,
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refType" "MovementRefType" NOT NULL DEFAULT 'MANUAL',
    "refId" UUID,

    CONSTRAINT "carton_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cartons_buyerOrganisationId_barcode_key" ON "cartons"("buyerOrganisationId", "barcode");
CREATE INDEX "cartons_buyerOrganisationId_status_idx" ON "cartons"("buyerOrganisationId", "status");
CREATE INDEX "cartons_returnId_idx" ON "cartons"("returnId");
CREATE INDEX "cartons_dispatchId_idx" ON "cartons"("dispatchId");
CREATE INDEX "cartons_currentWarehouseId_currentBayId_currentRowId_idx" ON "cartons"("currentWarehouseId", "currentBayId", "currentRowId");
CREATE INDEX "carton_movements_cartonId_performedAt_idx" ON "carton_movements"("cartonId", "performedAt");

-- AddForeignKey
ALTER TABLE "cartons" ADD CONSTRAINT "cartons_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "processing_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cartons" ADD CONSTRAINT "cartons_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "dispatches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "carton_movements" ADD CONSTRAINT "carton_movements_cartonId_fkey" FOREIGN KEY ("cartonId") REFERENCES "cartons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A carton weighs something; its place is complete (a deck needs its bay, a bay its warehouse); and only a carton in stock has a place.
ALTER TABLE "cartons" ADD CONSTRAINT "cartons_mass_positive" CHECK ("massKg" > 0);
ALTER TABLE "cartons" ADD CONSTRAINT "cartons_location_hierarchy" CHECK (
  ("currentRowId" IS NULL OR "currentBayId" IS NOT NULL) AND ("currentBayId" IS NULL OR "currentWarehouseId" IS NOT NULL)
);
ALTER TABLE "cartons" ADD CONSTRAINT "cartons_no_location_unless_stored" CHECK ("status" = 'IN_STOCK' OR "currentWarehouseId" IS NULL);

-- The carton movement ledger is append-only, like the bale ledger: history is corrected with new rows, never edited.
CREATE TRIGGER "carton_movements_immutable"
  BEFORE UPDATE OR DELETE ON "carton_movements"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
