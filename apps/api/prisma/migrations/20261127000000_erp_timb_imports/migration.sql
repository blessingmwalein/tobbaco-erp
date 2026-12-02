-- CreateEnum
CREATE TYPE "ErpImportType" AS ENUM ('GROWER_REGISTER', 'CREDITOR_REGISTER', 'GROWER_BOOKING', 'STOP_ORDER');

-- CreateEnum
CREATE TYPE "ErpImportStatus" AS ENUM ('COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED');

-- CreateTable
CREATE TABLE "erp_import_jobs" (
    "id" UUID NOT NULL,
    "ref" TEXT NOT NULL,
    "type" "ErpImportType" NOT NULL,
    "filename" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" "ErpImportStatus" NOT NULL,
    "created" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "rowErrors" JSONB NOT NULL DEFAULT '[]',
    "content" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "resultMessage" TEXT,
    "isSample" BOOLEAN NOT NULL DEFAULT true,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "userId" UUID,

    CONSTRAINT "erp_import_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grower_bookings" (
    "id" TEXT NOT NULL,
    "bookedId" TEXT NOT NULL,
    "sellDate" DATE NOT NULL,
    "season" INTEGER NOT NULL,
    "growerNo" TEXT NOT NULL,
    "bookDate" DATE NOT NULL,
    "balesBooked" INTEGER NOT NULL,
    "sourceBales" INTEGER NOT NULL DEFAULT 0,
    "floor" TEXT NOT NULL,
    "bookedBy" TEXT NOT NULL DEFAULT 'TIMB Online',
    "importJobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grower_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stop_orders" (
    "id" UUID NOT NULL,
    "timbFile" TEXT NOT NULL,
    "fileDate" DATE NOT NULL,
    "growerNo" TEXT NOT NULL,
    "creditorCode" TEXT NOT NULL,
    "stopOrderNo" INTEGER NOT NULL,
    "amount1Cents" INTEGER NOT NULL,
    "amount2Cents" INTEGER NOT NULL,
    "amount3Cents" INTEGER NOT NULL,
    "paidAmountCents" INTEGER NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL,
    "recType" TEXT NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "season" INTEGER NOT NULL,
    "importJobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stop_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "erp_import_jobs_ref_key" ON "erp_import_jobs"("ref");

-- CreateIndex
CREATE INDEX "erp_import_jobs_type_checksum_idx" ON "erp_import_jobs"("type", "checksum");

-- CreateIndex
CREATE INDEX "erp_import_jobs_startedAt_idx" ON "erp_import_jobs"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "grower_bookings_bookedId_key" ON "grower_bookings"("bookedId");

-- CreateIndex
CREATE INDEX "grower_bookings_sellDate_idx" ON "grower_bookings"("sellDate");

-- CreateIndex
CREATE INDEX "grower_bookings_growerNo_idx" ON "grower_bookings"("growerNo");

-- CreateIndex
CREATE INDEX "stop_orders_growerNo_idx" ON "stop_orders"("growerNo");

-- CreateIndex
CREATE INDEX "stop_orders_creditorCode_idx" ON "stop_orders"("creditorCode");

-- CreateIndex
CREATE UNIQUE INDEX "stop_orders_fileDate_stopOrderNo_growerNo_creditorCode_key" ON "stop_orders"("fileDate", "stopOrderNo", "growerNo", "creditorCode");

-- AddForeignKey
ALTER TABLE "grower_bookings" ADD CONSTRAINT "grower_bookings_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stop_orders" ADD CONSTRAINT "stop_orders_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stop_orders" ADD CONSTRAINT "stop_orders_creditorCode_fkey" FOREIGN KEY ("creditorCode") REFERENCES "creditors"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
