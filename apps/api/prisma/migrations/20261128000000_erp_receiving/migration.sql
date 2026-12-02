-- CreateEnum
CREATE TYPE "ErpTransporterNoteState" AS ENUM ('OPEN', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ErpDeliveryNoteState" AS ENUM ('OPEN', 'TICKETS_PRINTING', 'CHECKED', 'LAID');

-- CreateTable
CREATE TABLE "transporter_notes" (
    "id" TEXT NOT NULL,
    "docNo" TEXT NOT NULL,
    "state" "ErpTransporterNoteState" NOT NULL DEFAULT 'OPEN',
    "sellingPointId" TEXT NOT NULL,
    "transporterName" TEXT NOT NULL,
    "idNumber" TEXT NOT NULL,
    "vehicleReg" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "permitNo" TEXT,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "transporter_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transporter_note_lines" (
    "id" UUID NOT NULL,
    "noteId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "growerNo" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "bales" INTEGER NOT NULL,
    "saleDay" INTEGER NOT NULL,
    "saleMonth" INTEGER NOT NULL,
    "gdnId" TEXT,

    CONSTRAINT "transporter_note_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_notes" (
    "id" TEXT NOT NULL,
    "docNo" TEXT NOT NULL,
    "transporterNoteId" TEXT,
    "growerNo" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "row" INTEGER,
    "balesDeclared" INTEGER NOT NULL,
    "state" "ErpDeliveryNoteState" NOT NULL DEFAULT 'OPEN',
    "sellingPointId" TEXT NOT NULL,
    "sellingDate" DATE NOT NULL,
    "season" INTEGER NOT NULL,
    "floorSale" INTEGER NOT NULL DEFAULT 1,
    "startBarcode" TEXT,
    "lotHighest" INTEGER,
    "lotLowest" INTEGER,
    "deliveryClosedAt" TIMESTAMP(3),
    "ticketsConfirmedAt" TIMESTAMP(3),
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "floor_bales" (
    "id" TEXT NOT NULL,
    "scaleBarcode" TEXT NOT NULL,
    "ticketBarcode" TEXT,
    "growerNo" TEXT NOT NULL,
    "deliveryNoteId" TEXT NOT NULL,
    "group" INTEGER NOT NULL,
    "lot" TEXT NOT NULL,
    "mass" DOUBLE PRECISION NOT NULL,
    "ejected" BOOLEAN NOT NULL DEFAULT false,
    "printed" BOOLEAN NOT NULL DEFAULT false,
    "capturedBy" UUID,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "floor_bales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scale_readings" (
    "scaleBarcode" TEXT NOT NULL,
    "mass" DOUBLE PRECISION NOT NULL,
    "weighedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scaleId" TEXT NOT NULL DEFAULT 'SCALE-1',
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "scale_readings_pkey" PRIMARY KEY ("scaleBarcode")
);

-- CreateIndex
CREATE UNIQUE INDEX "transporter_notes_docNo_key" ON "transporter_notes"("docNo");

-- CreateIndex
CREATE INDEX "transporter_notes_sellingPointId_state_idx" ON "transporter_notes"("sellingPointId", "state");

-- CreateIndex
CREATE INDEX "transporter_note_lines_noteId_position_idx" ON "transporter_note_lines"("noteId", "position");

-- CreateIndex
CREATE INDEX "transporter_note_lines_growerNo_saleMonth_saleDay_idx" ON "transporter_note_lines"("growerNo", "saleMonth", "saleDay");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_notes_docNo_key" ON "delivery_notes"("docNo");

-- CreateIndex
CREATE INDEX "delivery_notes_growerNo_state_idx" ON "delivery_notes"("growerNo", "state");

-- CreateIndex
CREATE INDEX "delivery_notes_sellingPointId_state_idx" ON "delivery_notes"("sellingPointId", "state");

-- CreateIndex
CREATE INDEX "delivery_notes_season_idx" ON "delivery_notes"("season");

-- CreateIndex
CREATE INDEX "floor_bales_deliveryNoteId_idx" ON "floor_bales"("deliveryNoteId");

-- CreateIndex
CREATE INDEX "floor_bales_growerNo_idx" ON "floor_bales"("growerNo");

-- CreateIndex
CREATE INDEX "floor_bales_scaleBarcode_idx" ON "floor_bales"("scaleBarcode");

-- AddForeignKey
ALTER TABLE "transporter_note_lines" ADD CONSTRAINT "transporter_note_lines_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "transporter_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transporter_note_lines" ADD CONSTRAINT "transporter_note_lines_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_transporterNoteId_fkey" FOREIGN KEY ("transporterNoteId") REFERENCES "transporter_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_bales" ADD CONSTRAINT "floor_bales_deliveryNoteId_fkey" FOREIGN KEY ("deliveryNoteId") REFERENCES "delivery_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_bales" ADD CONSTRAINT "floor_bales_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A scale reading is consumed while a NON-ejected bale carries its barcode: the database refuses a second one even when two clerks
-- capture the same bale at the same instant (the service maps the violation to the manual's "already captured" message).
CREATE UNIQUE INDEX "floor_bales_scale_barcode_active_key" ON "floor_bales" ("scaleBarcode") WHERE NOT "ejected";
