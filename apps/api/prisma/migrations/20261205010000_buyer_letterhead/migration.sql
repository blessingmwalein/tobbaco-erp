-- AlterEnum
ALTER TYPE "DocumentKind" ADD VALUE 'LOGO';

-- AlterTable
ALTER TABLE "buyer_organisations" ADD COLUMN     "logoDocumentId" UUID,
ADD COLUMN     "taxNo" TEXT;
