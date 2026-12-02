-- CreateEnum
CREATE TYPE "BlendStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PICKING', 'COLLECTED', 'DISPATCHED', 'CANCELLED');

-- CreateTable
CREATE TABLE "blends" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "processingCompanyId" UUID NOT NULL,
    "status" "BlendStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "approvalNote" TEXT,
    "selfApproved" BOOLEAN NOT NULL DEFAULT false,
    "sentBackNote" TEXT,
    "pickingPrintedAt" TIMESTAMP(3),
    "pickingPrintedById" UUID,
    "collectedAt" TIMESTAMP(3),
    "dispatchedAt" TIMESTAMP(3),
    "dispatchedById" UUID,
    "dispatchId" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "cancelReason" TEXT,

    CONSTRAINT "blends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blend_lines" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "blendId" UUID NOT NULL,
    "grade" TEXT NOT NULL,
    "bales" INTEGER NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "blend_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blend_reservations" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "blendId" UUID NOT NULL,
    "blendLineId" UUID NOT NULL,
    "baleId" UUID NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reservedById" UUID NOT NULL,
    "collectedAt" TIMESTAMP(3),
    "collectedById" UUID,
    "releasedAt" TIMESTAMP(3),
    "releaseReason" TEXT,

    CONSTRAINT "blend_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "blends_dispatchId_key" ON "blends"("dispatchId");
CREATE UNIQUE INDEX "blends_buyerOrganisationId_reference_key" ON "blends"("buyerOrganisationId", "reference");
CREATE INDEX "blends_buyerOrganisationId_status_idx" ON "blends"("buyerOrganisationId", "status");
CREATE UNIQUE INDEX "blend_lines_blendId_grade_key" ON "blend_lines"("blendId", "grade");
CREATE INDEX "blend_reservations_blendId_idx" ON "blend_reservations"("blendId");
CREATE INDEX "blend_reservations_baleId_idx" ON "blend_reservations"("baleId");

-- AddForeignKey
ALTER TABLE "blends" ADD CONSTRAINT "blends_processingCompanyId_fkey" FOREIGN KEY ("processingCompanyId") REFERENCES "processing_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "blends" ADD CONSTRAINT "blends_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "dispatches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "blend_lines" ADD CONSTRAINT "blend_lines_blendId_fkey" FOREIGN KEY ("blendId") REFERENCES "blends"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "blend_reservations" ADD CONSTRAINT "blend_reservations_blendId_fkey" FOREIGN KEY ("blendId") REFERENCES "blends"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "blend_reservations" ADD CONSTRAINT "blend_reservations_blendLineId_fkey" FOREIGN KEY ("blendLineId") REFERENCES "blend_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "blend_reservations" ADD CONSTRAINT "blend_reservations_baleId_fkey" FOREIGN KEY ("baleId") REFERENCES "bales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A bale is held by at most ONE blend at a time. Approval claims bales with an insert; this index makes two blends reserving the same bale at
-- the same moment fail instead of both succeeding. Released reservations (swapped out, cancelled, dispatched) stay as history.
CREATE UNIQUE INDEX "blend_reservations_one_active_per_bale" ON "blend_reservations"("baleId") WHERE "releasedAt" IS NULL;

-- A blend line asks for at least one bale; an approved (or later) blend records who approved it; a dispatched one records its dispatch.
ALTER TABLE "blend_lines" ADD CONSTRAINT "blend_lines_bales_positive" CHECK ("bales" >= 1);
ALTER TABLE "blends" ADD CONSTRAINT "blends_approval_recorded" CHECK ("status" NOT IN ('APPROVED', 'PICKING', 'COLLECTED', 'DISPATCHED') OR ("approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL));
ALTER TABLE "blends" ADD CONSTRAINT "blends_dispatch_recorded" CHECK ("status" <> 'DISPATCHED' OR "dispatchId" IS NOT NULL);
