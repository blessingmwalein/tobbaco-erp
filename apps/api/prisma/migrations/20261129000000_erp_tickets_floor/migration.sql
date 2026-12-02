-- CreateEnum
CREATE TYPE "ErpTicketEventKind" AS ENUM ('ALLOCATE', 'PRINT', 'REPRINT', 'CONFIRM', 'REVERSE', 'INTERRUPT');

-- CreateEnum
CREATE TYPE "ErpFloorScanResult" AS ENUM ('OK', 'DUPLICATE', 'INVALID');

-- CreateEnum
CREATE TYPE "ErpSaleState" AS ENUM ('DRAFT', 'BALANCED', 'PROCESSED');

-- CreateEnum
CREATE TYPE "ErpPriceBatchState" AS ENUM ('DRAFT', 'POSTED');

-- AlterTable
ALTER TABLE "floor_bales" ADD COLUMN     "floorRow" INTEGER,
ADD COLUMN     "saleId" TEXT,
ADD COLUMN     "scannedAt" TIMESTAMP(3),
ADD COLUMN     "ticketDate" DATE;

-- CreateTable
CREATE TABLE "ticket_events" (
    "id" UUID NOT NULL,
    "gdnId" TEXT NOT NULL,
    "kind" "ErpTicketEventKind" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID,
    "detail" TEXT NOT NULL,

    CONSTRAINT "ticket_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_next_barcodes" (
    "userId" UUID NOT NULL,
    "barcode" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_next_barcodes_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "floor_scans" (
    "id" UUID NOT NULL,
    "barcode" TEXT NOT NULL,
    "row" INTEGER,
    "saleRoom" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID,
    "result" "ErpFloorScanResult" NOT NULL DEFAULT 'OK',
    "message" TEXT NOT NULL,

    CONSTRAINT "floor_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "floor_summaries" (
    "id" TEXT NOT NULL,
    "gdnId" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "sellingDate" DATE NOT NULL,
    "season" INTEGER NOT NULL,
    "district" INTEGER NOT NULL,
    "row" INTEGER NOT NULL,
    "groupFirst" INTEGER NOT NULL,
    "groupLast" INTEGER NOT NULL,
    "totalBales" INTEGER NOT NULL,
    "unbooked" INTEGER NOT NULL,
    "sellingTime" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "floor_summaries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales" (
    "id" TEXT NOT NULL,
    "refNo" INTEGER NOT NULL,
    "saleNo" INTEGER NOT NULL,
    "growerNo" TEXT NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "floorCode" TEXT NOT NULL,
    "saleDate" DATE NOT NULL,
    "gdnId" TEXT NOT NULL,
    "priceBatchId" TEXT,
    "status" "ErpSaleState" NOT NULL DEFAULT 'DRAFT',
    "released" BOOLEAN NOT NULL DEFAULT false,
    "releasedAt" TIMESTAMP(3),
    "releasedBy" UUID,
    "payBatchNo" INTEGER,
    "zwgPaymentRef" TEXT,
    "usdPaymentRef" TEXT,
    "balancedAt" TIMESTAMP(3),
    "balancedBy" UUID,
    "processedAt" TIMESTAMP(3),
    "processedBy" UUID,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_batches" (
    "id" TEXT NOT NULL,
    "refNo" INTEGER NOT NULL,
    "saleId" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "saleNo" INTEGER NOT NULL,
    "sellingDate" DATE NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "status" "ErpPriceBatchState" NOT NULL DEFAULT 'DRAFT',
    "postedBy" UUID,
    "postedAt" TIMESTAMP(3),
    "lastUpdatedBy" UUID,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_batches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ticket_events_gdnId_at_idx" ON "ticket_events"("gdnId", "at");

-- CreateIndex
CREATE INDEX "floor_scans_at_idx" ON "floor_scans"("at");

-- CreateIndex
CREATE UNIQUE INDEX "floor_summaries_gdnId_key" ON "floor_summaries"("gdnId");

-- CreateIndex
CREATE INDEX "floor_summaries_growerNo_sellingDate_idx" ON "floor_summaries"("growerNo", "sellingDate");

-- CreateIndex
CREATE INDEX "floor_summaries_sellingDate_idx" ON "floor_summaries"("sellingDate");

-- CreateIndex
CREATE UNIQUE INDEX "sales_refNo_key" ON "sales"("refNo");

-- CreateIndex
CREATE UNIQUE INDEX "sales_gdnId_key" ON "sales"("gdnId");

-- CreateIndex
CREATE INDEX "sales_saleDate_status_idx" ON "sales"("saleDate", "status");

-- CreateIndex
CREATE INDEX "sales_growerNo_idx" ON "sales"("growerNo");

-- CreateIndex
CREATE UNIQUE INDEX "price_batches_refNo_key" ON "price_batches"("refNo");

-- CreateIndex
CREATE UNIQUE INDEX "price_batches_saleId_key" ON "price_batches"("saleId");

-- CreateIndex
CREATE INDEX "price_batches_sellingDate_status_idx" ON "price_batches"("sellingDate", "status");

-- AddForeignKey
ALTER TABLE "floor_bales" ADD CONSTRAINT "floor_bales_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_batches" ADD CONSTRAINT "price_batches_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
