-- AlterEnum
ALTER TYPE "BuyerRole" ADD VALUE 'DISPATCH_CLERK';

-- AlterEnum
ALTER TYPE "BuyerShipmentStatus" ADD VALUE 'DRAFT';

-- AlterEnum
ALTER TYPE "MovementRefType" ADD VALUE 'SHIPMENT';

-- AlterTable
ALTER TABLE "buyer_shipments" ADD COLUMN     "dispatchedAt" TIMESTAMP(3),
ADD COLUMN     "dispatchedById" UUID,
ADD COLUMN     "driverNationalId" TEXT,
ADD COLUMN     "maxBales" INTEGER;

-- Truck capacity: a limit is at least one bale, and what is loaded never exceeds it. The service enforces this with an atomic conditional
-- increment; these constraints are the database's own backstop if anything ever bypasses it.
ALTER TABLE "buyer_shipments" ADD CONSTRAINT "buyer_shipments_max_bales_positive" CHECK ("maxBales" IS NULL OR "maxBales" >= 1);
ALTER TABLE "buyer_shipments" ADD CONSTRAINT "buyer_shipments_loaded_within_capacity" CHECK ("maxBales" IS NULL OR "expectedBales" <= "maxBales");
