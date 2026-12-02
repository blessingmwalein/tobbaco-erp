-- AlterEnum
ALTER TYPE "BuyerRole" ADD VALUE 'WAREHOUSE_SUPERVISOR';

-- CreateEnum
CREATE TYPE "ShortfallReason" AS ENUM ('LOST_IN_TRANSIT', 'NOT_DISPATCHED', 'NOT_RECEIVED', 'OTHER');

-- CreateEnum
CREATE TYPE "ShortfallStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'RESOLVED', 'APPROVED');

-- CreateEnum
CREATE TYPE "ShortfallOutcome" AS ENUM ('FOUND', 'LOST');

-- CreateTable
CREATE TABLE "bale_shortfalls" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "purchaseId" UUID NOT NULL,
    "baleId" UUID NOT NULL,
    "shipmentId" UUID,
    "reason" "ShortfallReason" NOT NULL,
    "status" "ShortfallStatus" NOT NULL DEFAULT 'OPEN',
    "outcome" "ShortfallOutcome",
    "note" TEXT,
    "resolutionNote" TEXT,
    "approvalNote" TEXT,
    "raisedById" UUID NOT NULL,
    "raisedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "investigatedById" UUID,
    "investigatedAt" TIMESTAMP(3),
    "resolvedById" UUID,
    "resolvedAt" TIMESTAMP(3),
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "selfApproved" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bale_shortfalls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bale_shortfalls_buyerOrganisationId_status_idx" ON "bale_shortfalls"("buyerOrganisationId", "status");

-- CreateIndex
CREATE INDEX "bale_shortfalls_purchaseId_status_idx" ON "bale_shortfalls"("purchaseId", "status");

-- CreateIndex
CREATE INDEX "bale_shortfalls_baleId_idx" ON "bale_shortfalls"("baleId");

-- AddForeignKey
ALTER TABLE "bale_shortfalls" ADD CONSTRAINT "bale_shortfalls_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bale_shortfalls" ADD CONSTRAINT "bale_shortfalls_baleId_fkey" FOREIGN KEY ("baleId") REFERENCES "bales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bale_shortfalls" ADD CONSTRAINT "bale_shortfalls_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "buyer_shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A bale has at most ONE shortfall in progress. Approved ones stay as history, so the same bale can be reported again later. The service
-- claims a bale with an insert; this index makes a concurrent second report fail instead of creating a duplicate.
CREATE UNIQUE INDEX "bale_shortfalls_one_unapproved_per_bale" ON "bale_shortfalls"("baleId") WHERE "status" <> 'APPROVED';

-- The status and the outcome always agree: no outcome until it is resolved, and always one after; an approval records who and when.
ALTER TABLE "bale_shortfalls" ADD CONSTRAINT "bale_shortfalls_outcome_matches_status"
  CHECK (("status" IN ('OPEN', 'INVESTIGATING') AND "outcome" IS NULL) OR ("status" IN ('RESOLVED', 'APPROVED') AND "outcome" IS NOT NULL));
ALTER TABLE "bale_shortfalls" ADD CONSTRAINT "bale_shortfalls_approval_recorded"
  CHECK ("status" <> 'APPROVED' OR ("approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL));
