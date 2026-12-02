import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { ROLES } from "@tobacco/shared";
import { ensureErpFoundation } from "../prisma/erp-foundation";
import { describeDb, resetDatabase } from "./helpers";

/** `pnpm erp:bootstrap` — the production-safe way to get roles, a selling point, a season and the FIRST administrator in. */
describeDb("ERP bootstrap (first install)", () => {
  let prisma: PrismaClient;
  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
    await resetDatabase(prisma);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("creates the documented roles (not the demo-only one), a selling point and a season — and no users", async () => {
    const r = await ensureErpFoundation(prisma, { seasonYear: 2026 });
    expect(r.createdRoles.sort()).toEqual(ROLES.filter((x) => !x.isDemoOnly).map((x) => x.id).sort());
    expect(await prisma.role.count({ where: { isDemoOnly: true } })).toBe(0);
    expect((await prisma.sellingPoint.findMany()).map((s) => s.code)).toEqual(["EL"]);
    expect((await prisma.season.findMany()).map((s) => ({ id: s.id, active: s.active }))).toEqual([{ id: "season-2026", active: true }]);
    expect(await prisma.staffUser.count()).toBe(0);
    expect(await prisma.timbGrade.count()).toBe(0); // no demo reference data in a real install
  });

  it("creates the first administrator WITHOUT a password and hands back a one-time activation token", async () => {
    const r = await ensureErpFoundation(prisma, { firstAdmin: { email: " Owner@Floor.example ", name: "Floor Owner" } });
    expect(r.createdAdmin?.email).toBe("owner@floor.example");
    const user = await prisma.staffUser.findUniqueOrThrow({ where: { email: "owner@floor.example" }, include: { roles: true } });
    expect(user.passwordHash).toBeNull(); // no default password is ever baked into a production database
    expect(user.roles.map((x) => x.roleId)).toEqual(["system-admin"]);
    const token = r.createdAdmin!.activationToken;
    const stored = await prisma.oneTimeToken.findFirstOrThrow({ where: { principalId: user.id, kind: "ACCOUNT_ACTIVATION" } });
    expect(stored.tokenHash).toBe(createHash("sha256").update(token).digest("hex")); // only the hash is stored
    expect(stored.tokenHash).not.toBe(token);
    expect(stored.principalType).toBe("STAFF");
  });

  it("is idempotent and never creates a second administrator while one is active", async () => {
    const again = await ensureErpFoundation(prisma, { firstAdmin: { email: "someone.else@floor.example", name: "Someone Else" } });
    expect(again.createdRoles).toEqual([]);
    expect(again.createdAdmin).toBeUndefined();
    expect(await prisma.staffUser.count()).toBe(1);
    expect(await prisma.role.count()).toBe(ROLES.filter((x) => !x.isDemoOnly).length);
  });

  it("never overwrites a system role an administrator changed", async () => {
    await prisma.role.update({ where: { id: "supervisor" }, data: { permissions: ["sale-day.view"] } });
    await ensureErpFoundation(prisma);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: "supervisor" } })).permissions).toEqual(["sale-day.view"]);
  });

  it("creates a replacement administrator when the only one was deactivated", async () => {
    await prisma.staffUser.update({ where: { email: "owner@floor.example" }, data: { active: false } });
    const r = await ensureErpFoundation(prisma, { firstAdmin: { email: "new.owner@floor.example", name: "New Owner" } });
    expect(r.createdAdmin?.email).toBe("new.owner@floor.example");
  });
});
