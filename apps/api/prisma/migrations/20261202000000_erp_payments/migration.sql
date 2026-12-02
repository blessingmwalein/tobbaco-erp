-- CreateEnum
CREATE TYPE "ErpScheduleStatus" AS ENUM ('DRAFT', 'GENERATED', 'SUBMITTED', 'PARTIALLY_PAID', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "ErpPaymentLineStatus" AS ENUM ('PENDING', 'SUBMITTED', 'PAID', 'FAILED');

-- CreateEnum
CREATE TYPE "ErpPaymentTxKind" AS ENUM ('SCHEDULE_GENERATED', 'CSV_DOWNLOADED', 'CLOUDPAY_SUBMITTED_MOCK', 'CONFIRMED', 'FAILED', 'RECONCILED_NOTE');

-- CreateTable
CREATE TABLE "payment_schedules" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "payBatchNo" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "invoicesDate" DATE NOT NULL,
    "sellingPointId" TEXT NOT NULL,
    "status" "ErpScheduleStatus" NOT NULL DEFAULT 'GENERATED',
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generatedBy" UUID,
    "excluded" JSONB NOT NULL DEFAULT '[]',
    "csvFilename" TEXT NOT NULL,
    "csvDownloads" INTEGER NOT NULL DEFAULT 0,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "payment_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_schedule_lines" (
    "id" TEXT NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "growerNo" TEXT NOT NULL,
    "beneficiary" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "creditAccount" TEXT NOT NULL,
    "amountCents" BIGINT NOT NULL,
    "debitAccount" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "batchReference" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "bankCode" TEXT NOT NULL,
    "bank" TEXT NOT NULL,
    "branchCode" TEXT NOT NULL,
    "transactionType" TEXT NOT NULL,
    "transactionDate" DATE NOT NULL,
    "status" "ErpPaymentLineStatus" NOT NULL DEFAULT 'PENDING',
    "failureReason" TEXT,
    "confirmationRef" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "confirmedBy" UUID,

    CONSTRAINT "payment_schedule_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "scheduleId" TEXT NOT NULL,
    "lineId" TEXT,
    "kind" "ErpPaymentTxKind" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID,
    "reference" TEXT,
    "amountCents" BIGINT,
    "note" TEXT NOT NULL,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_schedules_ref_key" ON "payment_schedules"("ref");

-- CreateIndex
CREATE INDEX "payment_schedules_sellingPointId_invoicesDate_idx" ON "payment_schedules"("sellingPointId", "invoicesDate");

-- CreateIndex
CREATE INDEX "payment_schedules_payBatchNo_idx" ON "payment_schedules"("payBatchNo");

-- CreateIndex
CREATE INDEX "payment_schedule_lines_growerNo_idx" ON "payment_schedule_lines"("growerNo");

-- CreateIndex
CREATE INDEX "payment_schedule_lines_scheduleId_status_idx" ON "payment_schedule_lines"("scheduleId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_schedule_lines_scheduleId_transactionId_key" ON "payment_schedule_lines"("scheduleId", "transactionId");

-- CreateIndex
CREATE INDEX "payment_transactions_scheduleId_at_idx" ON "payment_transactions"("scheduleId", "at");

-- AddForeignKey
ALTER TABLE "payment_schedules" ADD CONSTRAINT "payment_schedules_payBatchNo_fkey" FOREIGN KEY ("payBatchNo") REFERENCES "pay_batches"("no") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_schedule_lines" ADD CONSTRAINT "payment_schedule_lines_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "payment_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_schedule_lines" ADD CONSTRAINT "payment_schedule_lines_growerNo_fkey" FOREIGN KEY ("growerNo") REFERENCES "growers"("growerNo") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "payment_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One LIVE schedule per pay batch and currency (a Failed schedule may be generated again). The database refuses a duplicate even when
-- two accountants press Generate at the same moment; the service turns the violation into the "already exists" message.
CREATE UNIQUE INDEX "payment_schedules_one_live_key" ON "payment_schedules" ("payBatchNo", "currency") WHERE "status" <> 'FAILED';

-- A confirmation reference proves ONE payment: it can never be used for a second line.
CREATE UNIQUE INDEX "payment_lines_confirmation_ref_key" ON "payment_schedule_lines" ("confirmationRef") WHERE "confirmationRef" IS NOT NULL;

-- Payment history and posted deduction lines are append-only ("never edited or deleted — corrections are new rows").
CREATE TRIGGER "payment_transactions_immutable"
  BEFORE UPDATE OR DELETE ON "payment_transactions"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
CREATE TRIGGER "deductions_immutable"
  BEFORE UPDATE OR DELETE ON "deductions"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
