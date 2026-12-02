import type { PrismaClient } from "@prisma/client";
import { fail } from "./erp-error";
import type { ErpContext } from "../settings/erp-settings.service";

/**
 * Ticket printing and receiving need an active receiving sale date that is not in the past (Manual 01/04). Returns the date (yyyy-mm-dd).
 * `SALE_DATE_MISSING` when none is active, `SALE_DATE_EXPIRED` when the active one is before today (Africa/Harare business date).
 */
export async function requireActiveSaleDate(db: Pick<PrismaClient, "receivingSaleDate">, ctx: ErpContext): Promise<string> {
  const d = await db.receivingSaleDate.findFirst({ where: { sellingPointId: ctx.sellingPointId, isActive: true } });
  if (!d) throw fail("SALE_DATE_MISSING");
  const date = d.date.toISOString().slice(0, 10);
  if (date < ctx.businessDate) throw fail("SALE_DATE_EXPIRED");
  return date;
}
