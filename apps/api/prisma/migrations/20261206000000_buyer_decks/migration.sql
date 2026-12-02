-- AlterTable: a warehouse row is a DECK (grade set aside for it, and the label of the pallet at its bottom)
ALTER TABLE "warehouse_rows" ADD COLUMN     "grade" TEXT,
ADD COLUMN     "palletLabel" TEXT;

-- A deck's capacity, when it has one, is at least one bale. The arranger enforces it under a row lock; this is the database's own
-- backstop against a nonsensical value.
ALTER TABLE "warehouse_rows" ADD CONSTRAINT "warehouse_rows_capacity_positive" CHECK ("capacityBales" IS NULL OR "capacityBales" >= 1);
