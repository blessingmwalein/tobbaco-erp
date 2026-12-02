-- CreateEnum
CREATE TYPE "ErpDispatchState" AS ENUM ('DRAFT', 'POSTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "floor_bales" ADD COLUMN     "dispatchNoteId" TEXT;

-- CreateTable
CREATE TABLE "floor_dispatch_notes" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "state" "ErpDispatchState" NOT NULL DEFAULT 'DRAFT',
    "warehouseCode" TEXT NOT NULL,
    "product" TEXT NOT NULL DEFAULT 'GREEN',
    "noTransportDetails" BOOLEAN NOT NULL DEFAULT false,
    "transportName" TEXT,
    "truckReg" TEXT,
    "driver" TEXT,
    "driverNationalId" TEXT,
    "driverCell" TEXT,
    "totalBales" INTEGER NOT NULL DEFAULT 0,
    "totalMass" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "loadingDoneAt" TIMESTAMP(3),
    "dispatchDate" DATE,
    "postedBy" UUID,
    "postedAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "cancelledBy" UUID,
    "cancelledAt" TIMESTAMP(3),
    "mobileCreated" BOOLEAN NOT NULL DEFAULT false,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "floor_dispatch_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_exports" (
    "id" UUID NOT NULL,
    "dispatchNoteId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generatedBy" UUID,
    "rowCount" INTEGER NOT NULL,
    "csv" TEXT NOT NULL,
    "isMockFormat" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "shipment_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "floor_dispatch_notes_ref_key" ON "floor_dispatch_notes"("ref");

-- CreateIndex
CREATE INDEX "floor_dispatch_notes_state_createdAt_idx" ON "floor_dispatch_notes"("state", "createdAt");

-- CreateIndex
CREATE INDEX "floor_dispatch_notes_warehouseCode_idx" ON "floor_dispatch_notes"("warehouseCode");

-- CreateIndex
CREATE INDEX "shipment_exports_dispatchNoteId_generatedAt_idx" ON "shipment_exports"("dispatchNoteId", "generatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_exports_dispatchNoteId_filename_key" ON "shipment_exports"("dispatchNoteId", "filename");

-- CreateIndex
CREATE INDEX "floor_bales_dispatchNoteId_idx" ON "floor_bales"("dispatchNoteId");

-- AddForeignKey
ALTER TABLE "floor_bales" ADD CONSTRAINT "floor_bales_dispatchNoteId_fkey" FOREIGN KEY ("dispatchNoteId") REFERENCES "floor_dispatch_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_dispatch_notes" ADD CONSTRAINT "floor_dispatch_notes_warehouseCode_fkey" FOREIGN KEY ("warehouseCode") REFERENCES "floor_warehouses"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_exports" ADD CONSTRAINT "shipment_exports_dispatchNoteId_fkey" FOREIGN KEY ("dispatchNoteId") REFERENCES "floor_dispatch_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Shipment files are history: a later file is a new row, never an overwrite or a deletion.
CREATE TRIGGER "shipment_exports_immutable"
  BEFORE UPDATE OR DELETE ON "shipment_exports"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
