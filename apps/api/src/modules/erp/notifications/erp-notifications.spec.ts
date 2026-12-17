import "reflect-metadata";
import type { Permission } from "@tobacco/shared";
import type { StaffPrincipal } from "../../../common/principal";
import { ErpNotificationsService } from "./erp-notifications.service";

const staff = (permissions: Permission[], sellingPointIds: string[] = []): StaffPrincipal => ({ type: "STAFF", id: "u1", name: "N", email: "n@x.test", roleIds: ["r"], permissions: new Set(permissions), sellingPointIds });
const NOW = new Date("2026-12-16T10:00:00.000Z");

function make(rows: Array<{ id: string; createdAt: Date; level: string; title: string; body: string; href: string | null; reads: Array<{ userId: string }> }> = [], unread = 0) {
  const prisma = {
    erpNotification: { findMany: jest.fn(async (_a: unknown) => rows), count: jest.fn(async (_a: unknown) => unread), create: jest.fn(async (_a: unknown) => ({})) },
    erpNotificationRead: { createMany: jest.fn(async (_a: unknown) => ({ count: 0 })) },
  };
  return { svc: new ErpNotificationsService(prisma as never), prisma };
}

describe("ErpNotificationsService", () => {
  it("emit writes one row with the audience and floor it was given (and none when it was not)", async () => {
    const { svc } = make();
    const create = jest.fn(async (_a: unknown) => ({}));
    await svc.emit({ erpNotification: { create } } as never, staff([]), { level: "warning", title: "Payment failed", body: "V1: x", href: "/finance/payments/3", audience: "payments.view", sellingPointId: "EL" });
    await svc.emit({ erpNotification: { create } } as never, null, { level: "success", title: "Start of Day posted", body: "2026-12-16 at 26.68" });
    expect(create.mock.calls[0]![0]).toEqual({ data: { level: "warning", title: "Payment failed", body: "V1: x", href: "/finance/payments/3", audience: "payments.view", sellingPointId: "EL", actorId: "u1" } });
    expect(create.mock.calls[1]![0]).toEqual({ data: { level: "success", title: "Start of Day posted", body: "2026-12-16 at 26.68", href: null, audience: null, sellingPointId: null, actorId: null } });
  });

  it("the visibility query is: last 30 days, for a permission held or for all — and a floor clause only for a restricted user", () => {
    const { svc } = make();
    const open = svc.visibleWhere(staff(["approvals.decide"]), NOW) as { createdAt: { gte: Date }; AND: unknown[] };
    expect(open.createdAt.gte.toISOString()).toBe("2026-11-16T10:00:00.000Z");
    expect(open.AND).toEqual([{ OR: [{ audience: null }, { audience: { in: ["approvals.decide"] } }] }]);
    const scoped = svc.visibleWhere(staff([], ["EL"]), NOW) as { AND: unknown[] };
    expect(scoped.AND).toEqual([{ OR: [{ audience: null }, { audience: { in: [] } }] }, { OR: [{ sellingPointId: null }, { sellingPointId: { in: ["EL"] } }] }]);
  });

  it("lists newest first with this person's read state and the unread count", async () => {
    const rows = [
      { id: "a", createdAt: new Date("2026-12-16T09:00:00.000Z"), level: "warning", title: "T", body: "B", href: "/approvals", reads: [] },
      { id: "b", createdAt: new Date("2026-12-15T09:00:00.000Z"), level: "info", title: "T2", body: "B2", href: null, reads: [{ userId: "u1" }] },
    ];
    const { svc, prisma } = make(rows, 1);
    const out = await svc.list(staff([]));
    expect(out.unread).toBe(1);
    expect(out.items).toEqual([
      { id: "a", at: "2026-12-16T09:00:00.000Z", level: "warning", title: "T", body: "B", href: "/approvals", read: false },
      { id: "b", at: "2026-12-15T09:00:00.000Z", level: "info", title: "T2", body: "B2", read: true },
    ]);
    const args = prisma.erpNotification.findMany.mock.calls[0]![0] as { orderBy: unknown; take: number; include: unknown };
    expect(args.take).toBe(100);
    expect(args.include).toEqual({ reads: { where: { userId: "u1" }, select: { userId: true } } });
  });

  it("marking read touches only what the person can see and has not read, and is idempotent", async () => {
    const { svc, prisma } = make();
    prisma.erpNotification.findMany.mockResolvedValueOnce([{ id: "a" }, { id: "b" }] as never);
    await svc.markRead(staff(["payments.view"]), { ids: ["a", "b", "c"] });
    const find = prisma.erpNotification.findMany.mock.calls[0]![0] as { where: { reads: unknown; id: unknown } };
    expect(find.where.reads).toEqual({ none: { userId: "u1" } });
    expect(find.where.id).toEqual({ in: ["a", "b", "c"] });
    expect(prisma.erpNotificationRead.createMany.mock.calls[0]![0]).toEqual({ data: [{ notificationId: "a", userId: "u1" }, { notificationId: "b", userId: "u1" }], skipDuplicates: true });

    prisma.erpNotification.findMany.mockResolvedValueOnce([] as never);
    prisma.erpNotificationRead.createMany.mockClear();
    await svc.markRead(staff([]), { all: true });
    expect(prisma.erpNotificationRead.createMany).not.toHaveBeenCalled();
    expect((prisma.erpNotification.findMany.mock.calls[1]![0] as { where: Record<string, unknown> }).where).not.toHaveProperty("id");
  });
});
