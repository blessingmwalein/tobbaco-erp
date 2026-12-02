-- CreateEnum
CREATE TYPE "ErpCreditorKind" AS ENUM ('TIMB_CREDITOR', 'FLOOR_CHARGE');

-- CreateEnum
CREATE TYPE "ErpStartOfDayState" AS ENUM ('DRAFT', 'POSTED');

-- CreateTable
CREATE TABLE "growers" (
    "growerNo" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "surname" TEXT NOT NULL,
    "initial" TEXT,
    "district" INTEGER NOT NULL,
    "cellphone" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "season" INTEGER NOT NULL,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "growers_pkey" PRIMARY KEY ("growerNo")
);

-- CreateTable
CREATE TABLE "grower_bank_accounts" (
    "id" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "bankCode" TEXT NOT NULL,
    "branchCode" TEXT NOT NULL,
    "accountNo" TEXT NOT NULL,
    "accountName" TEXT NOT NULL,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grower_bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "creditors" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ErpCreditorKind" NOT NULL,
    "cellphone" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "creditors_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "receiving_sale_dates" (
    "id" TEXT NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "canScanFloorSummary" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receiving_sale_dates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "start_of_days" (
    "id" TEXT NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "sellingDate" DATE NOT NULL,
    "exchangeRate" DECIMAL(18,8) NOT NULL,
    "status" "ErpStartOfDayState" NOT NULL DEFAULT 'POSTED',
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "postedBy" UUID,
    "postedAt" TIMESTAMP(3),

    CONSTRAINT "start_of_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "growers_surname_firstName_idx" ON "growers"("surname", "firstName");

-- CreateIndex
CREATE UNIQUE INDEX "grower_bank_accounts_growerNo_currency_key" ON "grower_bank_accounts"("growerNo", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "receiving_sale_dates_sellingPointId_date_key" ON "receiving_sale_dates"("sellingPointId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "start_of_days_sellingPointId_sellingDate_key" ON "start_of_days"("sellingPointId", "sellingDate");

-- AddForeignKey
ALTER TABLE "grower_bank_accounts" ADD CONSTRAINT "grower_bank_accounts_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one active receiving sale date per selling point (activating one deactivates the rest inside one transaction;
-- this index is the backstop that makes two concurrent activations impossible).
CREATE UNIQUE INDEX "receiving_sale_dates_one_active_key" ON "receiving_sale_dates" ("sellingPointId") WHERE "isActive";
