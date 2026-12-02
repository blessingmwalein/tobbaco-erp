-- AlterTable
ALTER TABLE "floor_dispatch_notes" ADD COLUMN     "cancelledBaleIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
