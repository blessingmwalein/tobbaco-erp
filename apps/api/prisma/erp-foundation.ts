/**
 * ERP foundation data — idempotent, safe to run repeatedly, and shared by:
 *   - `pnpm erp:bootstrap`  (production/first install: roles, selling point, season, the FIRST administrator),
 *   - the demo seed and the integration tests (`demo: true` adds demo reference data and one demo user per role).
 *
 * Rules:
 *   - System roles are only CREATED when missing. An administrator may have changed a system role (with explicit confirmation);
 *     re-running this never overwrites such a change.
 *   - The first administrator is created only when NO active System Administrator exists, with NO password: the caller gets an
 *     activation token to hand over, so no default password is ever baked into a production database.
 */
import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { hash } from "@node-rs/argon2";
import { ROLES, SYSTEM_ADMIN_ROLE_ID } from "@tobacco/shared";
import { createSeedDb } from "@tobacco/shared/fixtures";

const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const ACTIVATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface FoundationOptions {
  /** Adds demo reference data (grades, buyers, warehouses …) and one demo staff user per role (all with `demoPassword`). */
  demo?: boolean;
  demoPassword?: string;
  /** Creates the first System Administrator (activation required) when none is active. */
  firstAdmin?: { email: string; name: string };
  /** Year of the first season when none exists (default: the current year). */
  seasonYear?: number;
}

export interface FoundationResult {
  createdRoles: string[];
  createdAdmin?: { id: string; email: string; activationToken: string; expiresAt: Date };
}

export async function ensureErpFoundation(prisma: PrismaClient, opts: FoundationOptions = {}): Promise<FoundationResult> {
  const result: FoundationResult = { createdRoles: [] };

  // 1. Roles (data, not code). The demo-only all-stage role exists only in demo installs.
  for (const role of ROLES) {
    if (role.isDemoOnly && !opts.demo) continue;
    const existing = await prisma.role.findUnique({ where: { id: role.id }, select: { id: true } });
    if (existing) continue;
    await prisma.role.create({
      data: { id: role.id, name: role.name, description: role.description, permissions: role.permissions, isSystem: role.isSystem, isDemoOnly: role.isDemoOnly ?? false, source: role.source },
    });
    result.createdRoles.push(role.id);
  }

  // 2. Selling point and season (the documented floor: Ethical Sales Floor, code EL, room A).
  if ((await prisma.sellingPoint.count()) === 0) {
    const sp = createSeedDb().sellingPoints[0]!;
    await prisma.sellingPoint.create({ data: { id: sp.id, code: sp.code, name: sp.name, saleRooms: sp.saleRooms, floorRows: sp.floorRows, active: true } });
  }
  if ((await prisma.season.count()) === 0) {
    const year = opts.seasonYear ?? new Date().getFullYear();
    await prisma.season.create({ data: { id: `season-${year}`, year, active: true } });
  }

  // 3. Demo reference data + one demo user per role.
  if (opts.demo) await seedDemoReference(prisma, opts.demoPassword);

  // 4. First administrator (activation link, never a default password).
  if (opts.firstAdmin) {
    const active = await prisma.staffUser.count({ where: { active: true, roles: { some: { roleId: SYSTEM_ADMIN_ROLE_ID } } } });
    if (active === 0) {
      const email = opts.firstAdmin.email.trim().toLowerCase();
      const user = await prisma.staffUser.upsert({
        where: { email },
        update: { active: true, roles: { deleteMany: {}, create: [{ roleId: SYSTEM_ADMIN_ROLE_ID }] } },
        create: { email, name: opts.firstAdmin.name.trim(), passwordHash: null, roles: { create: [{ roleId: SYSTEM_ADMIN_ROLE_ID }] } },
      });
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + ACTIVATION_TTL_MS);
      await prisma.oneTimeToken.updateMany({ where: { kind: "ACCOUNT_ACTIVATION", principalType: "STAFF", principalId: user.id, usedAt: null }, data: { usedAt: new Date() } });
      await prisma.oneTimeToken.create({ data: { kind: "ACCOUNT_ACTIVATION", principalType: "STAFF", principalId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt } });
      result.createdAdmin = { id: user.id, email, activationToken: token, expiresAt };
    }
  }
  return result;
}

/** Demo reference data from the same fixtures the mock layer uses, flagged `isDemo` where the manuals do not document it. */
async function seedDemoReference(prisma: PrismaClient, password?: string): Promise<void> {
  const seed = createSeedDb();
  for (const w of seed.warehouses) {
    await prisma.floorWarehouse.upsert({ where: { code: w.code }, update: {}, create: { code: w.code, name: w.name, active: w.active, isDemo: w.isDemo ?? false } });
  }
  for (const b of seed.buyers) {
    await prisma.floorBuyer.upsert({
      where: { code: b.code },
      update: {},
      create: { code: b.code, name: b.name, packingWarehouseCode: b.packingWarehouseCode ?? null, grades: b.grades, isDemo: b.isDemo ?? false },
    });
  }
  for (const g of seed.timbGrades) {
    await prisma.timbGrade.upsert({ where: { code: g.code }, update: {}, create: { code: g.code, description: g.description ?? null, isReason: g.isReason, isDemo: g.isDemo ?? false } });
  }
  for (const l of seed.baleLocations) await prisma.baleLocation.upsert({ where: { code: l.code }, update: {}, create: l });
  for (const s of seed.seasons) await prisma.season.upsert({ where: { id: s.id }, update: {}, create: { id: s.id, year: s.year, active: false } });
  // Exactly one active season: the seed's active one (when nothing else is active yet).
  if ((await prisma.season.count({ where: { active: true } })) === 0) {
    const active = seed.seasons.find((s) => s.active);
    if (active) await prisma.season.update({ where: { id: active.id }, data: { active: true } });
  }

  // Registers: growers, their bank accounts and the creditors (the manuals' documented ones are not flagged demo).
  for (const g of seed.growers) {
    await prisma.grower.upsert({
      where: { growerNo: g.growerNo },
      update: {},
      create: { growerNo: g.growerNo, firstName: g.firstName, surname: g.surname, initial: g.initial ?? null, district: g.district, cellphone: g.cellphone ?? null, active: g.active, season: g.season, isDemo: g.isDemo ?? false },
    });
  }
  for (const c of seed.creditors) {
    await prisma.creditor.upsert({ where: { code: c.code }, update: {}, create: { code: c.code, name: c.name, kind: c.kind, cellphone: c.cellphone ?? null, isDemo: c.isDemo ?? false } });
  }
  for (const a of seed.growerBankAccounts) {
    await prisma.growerBankAccount.upsert({
      where: { id: a.id },
      update: {},
      create: { id: a.id, growerNo: a.growerNo, currency: a.currency, bankName: a.bankName, bankCode: a.bankCode, branchCode: a.branchCode, accountNo: a.accountNo, accountName: a.accountName, isDemo: a.isDemo ?? false },
    });
  }

  // Floor charges and their ILLUSTRATIVE per-grower amounts (the real formula is undocumented, UQ-05). Demo data only.
  for (const c of seed.growerCharges) {
    await prisma.growerCharge.upsert({
      where: { code: c.code },
      update: {},
      create: { code: c.code, name: c.name, creditorCode: c.creditorCode, order: c.order, currency: c.currency, active: c.active, isDemo: c.isDemo ?? false },
    });
    for (const [growerNo, amountCents] of Object.entries(c.demoAmountCentsByGrower)) {
      await prisma.growerChargeAmount.upsert({ where: { chargeCode_growerNo: { chargeCode: c.code, growerNo } }, update: {}, create: { chargeCode: c.code, growerNo, amountCents } });
    }
  }

  if (!password) return;
  const passwordHash = await hash(password, ARGON);
  for (const u of seed.users) {
    const email = u.roleIds[0] === SYSTEM_ADMIN_ROLE_ID ? "admin@tobacco-erp.test" : `${u.roleIds[0]}@tobacco-erp.test`;
    const row = await prisma.staffUser.upsert({
      where: { email },
      update: { passwordHash, active: true },
      create: { email, name: u.roleIds[0] === SYSTEM_ADMIN_ROLE_ID ? "ERP Administrator" : u.name, passwordHash, activatedAt: new Date() },
    });
    for (const roleId of u.roleIds) {
      await prisma.staffUserRole.upsert({ where: { staffUserId_roleId: { staffUserId: row.id, roleId } }, update: {}, create: { staffUserId: row.id, roleId } });
    }
  }
}
