-- CreateEnum
CREATE TYPE "ErpApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- AlterTable
ALTER TABLE "floor_bales" ADD COLUMN     "batchPriceCents" INTEGER,
ADD COLUMN     "buyerCode" TEXT,
ADD COLUMN     "buyerGrade" TEXT,
ADD COLUMN     "hessianOwner" TEXT,
ADD COLUMN     "priceCents" INTEGER,
ADD COLUMN     "saleCode" TEXT,
ADD COLUMN     "timbGrade" TEXT;

-- CreateTable
CREATE TABLE "approvals" (
    "id" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityRef" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "requestedBy" UUID NOT NULL,
    "requestReason" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "ErpApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "decidedBy" UUID,
    "decisionReason" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "approvals_ref_key" ON "approvals"("ref");

-- CreateIndex
CREATE INDEX "approvals_status_requestedAt_idx" ON "approvals"("status", "requestedAt");

-- CreateIndex
CREATE INDEX "approvals_entityId_idx" ON "approvals"("entityId");

-- One pending request per entity and action: two people asking for the same thing at once get one request (the service returns the
-- "already a pending approval" message to the second).
CREATE UNIQUE INDEX "approvals_one_pending_key" ON "approvals" ("entityId", "action") WHERE "status" = 'PENDING';
