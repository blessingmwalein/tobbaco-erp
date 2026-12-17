-- CreateTable
CREATE TABLE "erp_notifications" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "level" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "href" TEXT,
    "audience" TEXT,
    "sellingPointId" TEXT,
    "actorId" UUID,

    CONSTRAINT "erp_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "erp_notification_reads" (
    "notificationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "erp_notification_reads_pkey" PRIMARY KEY ("notificationId","userId")
);

-- CreateIndex
CREATE INDEX "erp_notifications_createdAt_idx" ON "erp_notifications"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "erp_notification_reads_userId_idx" ON "erp_notification_reads"("userId");

-- AddForeignKey
ALTER TABLE "erp_notification_reads" ADD CONSTRAINT "erp_notification_reads_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "erp_notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "erp_notification_reads" ADD CONSTRAINT "erp_notification_reads_userId_fkey" FOREIGN KEY ("userId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The level is one of the four the bell shows; a notification always says something.
ALTER TABLE "erp_notifications" ADD CONSTRAINT "erp_notifications_level_check" CHECK ("level" IN ('info', 'success', 'warning', 'error'));
ALTER TABLE "erp_notifications" ADD CONSTRAINT "erp_notifications_text_check" CHECK (length(btrim("title")) > 0 AND length(btrim("body")) > 0);
