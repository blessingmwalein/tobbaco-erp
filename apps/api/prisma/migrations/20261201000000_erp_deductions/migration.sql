-- CreateEnum
CREATE TYPE "ErpDeductionSource" AS ENUM ('GROWER_CHARGE', 'INTERNAL_INVOICE', 'MERCHANT_LOAN', 'TIMB_INVOICE', 'TIMB_STOP_ORDER');

-- CreateEnum
CREATE TYPE "ErpDebtStatus" AS ENUM ('OPEN', 'SETTLED');

-- CreateTable
CREATE TABLE "grower_charges" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "creditorCode" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "grower_charges_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "grower_charge_amounts" (
    "chargeCode" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,

    CONSTRAINT "grower_charge_amounts_pkey" PRIMARY KEY ("chargeCode","growerNo")
);

-- CreateTable
CREATE TABLE "internal_invoices" (
    "id" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "creditorCode" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "ErpDebtStatus" NOT NULL DEFAULT 'OPEN',
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "internal_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merchant_loans" (
    "id" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "creditorCode" TEXT NOT NULL,
    "balanceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "ErpDebtStatus" NOT NULL DEFAULT 'OPEN',
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merchant_loans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pay_batches" (
    "no" INTEGER NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "saleDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" UUID,

    CONSTRAINT "pay_batches_pkey" PRIMARY KEY ("no")
);

-- CreateTable
CREATE TABLE "deductions" (
    "id" UUID NOT NULL,
    "saleId" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "source" "ErpDeductionSource" NOT NULL,
    "sequence" INTEGER NOT NULL,
    "creditorCode" TEXT NOT NULL,
    "creditorName" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "paidCents" INTEGER NOT NULL,
    "payBatchNo" INTEGER NOT NULL,
    "sellingDate" DATE NOT NULL,
    "isDemoAmount" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deductions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "internal_invoices_growerNo_status_idx" ON "internal_invoices"("growerNo", "status");

-- CreateIndex
CREATE INDEX "merchant_loans_growerNo_status_idx" ON "merchant_loans"("growerNo", "status");

-- CreateIndex
CREATE INDEX "pay_batches_sellingPointId_saleDate_idx" ON "pay_batches"("sellingPointId", "saleDate");

-- CreateIndex
CREATE INDEX "deductions_saleId_sequence_idx" ON "deductions"("saleId", "sequence");

-- CreateIndex
CREATE INDEX "deductions_payBatchNo_idx" ON "deductions"("payBatchNo");

-- CreateIndex
CREATE INDEX "deductions_sellingDate_idx" ON "deductions"("sellingDate");

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_payBatchNo_fkey" FOREIGN KEY ("payBatchNo") REFERENCES "pay_batches"("no") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grower_charges" ADD CONSTRAINT "grower_charges_creditorCode_fkey" FOREIGN KEY ("creditorCode") REFERENCES "creditors"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grower_charge_amounts" ADD CONSTRAINT "grower_charge_amounts_chargeCode_fkey" FOREIGN KEY ("chargeCode") REFERENCES "grower_charges"("code") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grower_charge_amounts" ADD CONSTRAINT "grower_charge_amounts_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_invoices" ADD CONSTRAINT "internal_invoices_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_invoices" ADD CONSTRAINT "internal_invoices_creditorCode_fkey" FOREIGN KEY ("creditorCode") REFERENCES "creditors"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_loans" ADD CONSTRAINT "merchant_loans_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_loans" ADD CONSTRAINT "merchant_loans_creditorCode_fkey" FOREIGN KEY ("creditorCode") REFERENCES "creditors"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deductions" ADD CONSTRAINT "deductions_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deductions" ADD CONSTRAINT "deductions_payBatchNo_fkey" FOREIGN KEY ("payBatchNo") REFERENCES "pay_batches"("no") ON DELETE RESTRICT ON UPDATE CASCADE;
