import { describe, expect, it } from "vitest";
import { markNotificationsReadSchema, notificationVisibleTo } from "./notifications";

const who = (permissions: string[], sellingPointIds: string[] = []) => ({ permissions: new Set(permissions), sellingPointIds });

describe("notificationVisibleTo", () => {
  it("no audience and no floor is for every signed-in user", () => {
    expect(notificationVisibleTo({ audience: null, sellingPointId: null }, who([]))).toBe(true);
  });

  it("an audience is a permission the person must hold", () => {
    const n = { audience: "approvals.decide", sellingPointId: null };
    expect(notificationVisibleTo(n, who(["approvals.decide"]))).toBe(true);
    expect(notificationVisibleTo(n, who(["approvals.view"]))).toBe(false);
  });

  it("a floor reaches people who work there, or everywhere", () => {
    const n = { audience: null, sellingPointId: "EL" };
    expect(notificationVisibleTo(n, who([]))).toBe(true); // no restriction = every floor
    expect(notificationVisibleTo(n, who([], ["EL"]))).toBe(true);
    expect(notificationVisibleTo(n, who([], ["BU"]))).toBe(false);
  });

  it("both must hold", () => {
    const n = { audience: "payments.view", sellingPointId: "EL" };
    expect(notificationVisibleTo(n, who(["payments.view"], ["EL"]))).toBe(true);
    expect(notificationVisibleTo(n, who(["payments.view"], ["BU"]))).toBe(false);
    expect(notificationVisibleTo(n, who([], ["EL"]))).toBe(false);
  });
});

describe("markNotificationsReadSchema", () => {
  const id = "3f2b8c1e-6a52-4d7e-9a53-0d1e2f3a4b5c";
  it("takes 'all' or a list of ids, not both and not neither", () => {
    expect(markNotificationsReadSchema.safeParse({ all: true }).success).toBe(true);
    expect(markNotificationsReadSchema.safeParse({ ids: [id] }).success).toBe(true);
    expect(markNotificationsReadSchema.safeParse({}).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ all: true, ids: [id] }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ all: false }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: ["x"] }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: Array.from({ length: 501 }, () => id) }).success).toBe(false);
  });
});
