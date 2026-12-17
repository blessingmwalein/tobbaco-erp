import { Inject, Injectable } from "@nestjs/common";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Permission } from "@tobacco/shared";
import {
  NOTIFICATION_LIST_LIMIT,
  NOTIFICATION_WINDOW_DAYS,
  type ErpNotificationList,
  type MarkNotificationsReadBody,
  type NotificationLevel,
} from "@tobacco/validation";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";

/** What the caller says happened. `audience` is the permission whose holders should hear about it (omit = everyone signed in). */
export interface NewNotification {
  level: NotificationLevel;
  title: string;
  body: string;
  href?: string;
  audience?: Permission;
  sellingPointId?: string;
}

type Writer = Pick<PrismaClient, "erpNotification">;

/**
 * The bell. Producers call `emit` with the TRANSACTION of the thing that happened, so a notification exists if and only if the change it
 * announces was committed (a rolled-back post never rings the bell). Readers get what is for them: the permission the notification names
 * and the floor it belongs to (the same rule as the pure `notificationVisibleTo`), newest first, last 30 days; read state is per person.
 */
@Injectable()
export class ErpNotificationsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async emit(db: Writer, actor: StaffPrincipal | null, n: NewNotification): Promise<void> {
    await db.erpNotification.create({
      data: { level: n.level, title: n.title, body: n.body, href: n.href ?? null, audience: n.audience ?? null, sellingPointId: n.sellingPointId ?? null, actorId: actor?.id ?? null },
    });
  }

  /** Visibility as a query: inside the window, for a permission this person holds (or for everyone), and for a floor they work at. */
  visibleWhere(actor: StaffPrincipal, now = new Date()): Prisma.ErpNotificationWhereInput {
    const since = new Date(now.getTime() - NOTIFICATION_WINDOW_DAYS * 86_400_000);
    return {
      createdAt: { gte: since },
      AND: [
        { OR: [{ audience: null }, { audience: { in: [...actor.permissions] } }] },
        ...(actor.sellingPointIds.length > 0 ? [{ OR: [{ sellingPointId: null }, { sellingPointId: { in: actor.sellingPointIds } }] }] : []),
      ],
    };
  }

  async list(actor: StaffPrincipal): Promise<ErpNotificationList> {
    const where = this.visibleWhere(actor);
    const [rows, unread] = await Promise.all([
      this.prisma.erpNotification.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: NOTIFICATION_LIST_LIMIT, include: { reads: { where: { userId: actor.id }, select: { userId: true } } } }),
      this.prisma.erpNotification.count({ where: { ...where, reads: { none: { userId: actor.id } } } }),
    ]);
    return {
      items: rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), level: r.level as NotificationLevel, title: r.title, body: r.body, ...(r.href ? { href: r.href } : {}), read: r.reads.length > 0 })),
      unread,
    };
  }

  /** Mark some (ids the person can see) or all of their unread notifications read. Idempotent. Returns the unread count that is left. */
  async markRead(actor: StaffPrincipal, body: MarkNotificationsReadBody): Promise<{ unread: number }> {
    const where = this.visibleWhere(actor);
    const target = await this.prisma.erpNotification.findMany({
      where: { ...where, reads: { none: { userId: actor.id } }, ...("ids" in body ? { id: { in: body.ids } } : {}) },
      select: { id: true },
      take: 5_000,
    });
    if (target.length > 0) await this.prisma.erpNotificationRead.createMany({ data: target.map((t) => ({ notificationId: t.id, userId: actor.id })), skipDuplicates: true });
    return { unread: await this.prisma.erpNotification.count({ where: { ...where, reads: { none: { userId: actor.id } } } }) };
  }
}
