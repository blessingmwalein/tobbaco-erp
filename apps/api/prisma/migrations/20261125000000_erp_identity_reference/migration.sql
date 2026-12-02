-- AlterTable
ALTER TABLE "staff_users" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "permissionDenies" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "permissionGrants" TEXT[] DEFAULT ARRAY[]::TEXT[],
ALTER COLUMN "passwordHash" DROP NOT NULL;

-- CreateTable
CREATE TABLE "roles" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "permissions" TEXT[],
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isDemoOnly" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'Custom role',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_user_roles" (
    "staffUserId" UUID NOT NULL,
    "roleId" TEXT NOT NULL,

    CONSTRAINT "staff_user_roles_pkey" PRIMARY KEY ("staffUserId","roleId")
);

-- CreateTable
CREATE TABLE "staff_user_selling_points" (
    "staffUserId" UUID NOT NULL,
    "sellingPointId" TEXT NOT NULL,

    CONSTRAINT "staff_user_selling_points_pkey" PRIMARY KEY ("staffUserId","sellingPointId")
);

-- CreateTable
CREATE TABLE "seasons" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "selling_points" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "saleRooms" TEXT[],
    "floorRows" INTEGER NOT NULL DEFAULT 12,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "selling_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bale_locations" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,

    CONSTRAINT "bale_locations_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "timb_grades" (
    "code" TEXT NOT NULL,
    "description" TEXT,
    "isReason" BOOLEAN NOT NULL DEFAULT false,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "timb_grades_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "floor_buyers" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "packingWarehouseCode" TEXT,
    "grades" TEXT[],
    "isDemo" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "floor_buyers_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "floor_warehouses" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "floor_warehouses_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "erp_sequences" (
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '',
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "erp_sequences_pkey" PRIMARY KEY ("key","scope")
);

-- CreateTable
CREATE TABLE "erp_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "erp_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "staff_user_roles_roleId_idx" ON "staff_user_roles"("roleId");

-- CreateIndex
CREATE INDEX "staff_user_selling_points_sellingPointId_idx" ON "staff_user_selling_points"("sellingPointId");

-- CreateIndex
CREATE UNIQUE INDEX "seasons_year_key" ON "seasons"("year");

-- CreateIndex
CREATE UNIQUE INDEX "selling_points_code_key" ON "selling_points"("code");

-- CreateIndex
CREATE INDEX "audit_logs_occurredAt_idx" ON "audit_logs"("occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- AddForeignKey
ALTER TABLE "staff_user_roles" ADD CONSTRAINT "staff_user_roles_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_user_roles" ADD CONSTRAINT "staff_user_roles_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_user_selling_points" ADD CONSTRAINT "staff_user_selling_points_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_user_selling_points" ADD CONSTRAINT "staff_user_selling_points_sellingPointId_fkey" FOREIGN KEY ("sellingPointId") REFERENCES "selling_points"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_buyers" ADD CONSTRAINT "floor_buyers_packingWarehouseCode_fkey" FOREIGN KEY ("packingWarehouseCode") REFERENCES "floor_warehouses"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- Role names are unique ignoring case ("Supervisor" == "supervisor"), as the administration screen already enforces.
CREATE UNIQUE INDEX "roles_name_lower_key" ON "roles" (lower("name"));

-- Exactly one season is active (activating one deactivates the rest inside one transaction; this index is the backstop).
CREATE UNIQUE INDEX "seasons_one_active_key" ON "seasons" ("active") WHERE "active";
