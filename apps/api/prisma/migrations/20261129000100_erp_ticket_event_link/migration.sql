-- AddForeignKey
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_gdnId_fkey" FOREIGN KEY ("gdnId") REFERENCES "delivery_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
