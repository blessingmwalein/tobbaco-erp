import { ALL_PERMISSIONS, ROLES, documentedSettingsDefaults } from "@tobacco/shared";
import { API, PASSWORD, bearer, boot, describeDb, loginBuyer, loginStaff, type Harness } from "./helpers";

/**
 * Internal ERP — identity, RBAC, settings, reference data and audit (Increment 1).
 * Ports the rules of apps/web/src/mock/domain/admin.ts to the real API, with the SAME messages.
 */
const emailOf = (roleId: string) => (roleId === "system-admin" ? "admin@tobacco-erp.test" : `${roleId}@tobacco-erp.test`);

describeDb("ERP administration API", () => {
  let h: Harness;
  let admin: string;
  const as = async (roleId: string) => bearer(await loginStaff(h, emailOf(roleId)));
  const get = (token: string, path: string) => h.http().get(`${API}${path}`).set("Authorization", token);
  const post = (token: string, path: string, body?: object) => h.http().post(`${API}${path}`).set("Authorization", token).send(body ?? {});
  const put = (token: string, path: string, body?: object) => h.http().put(`${API}${path}`).set("Authorization", token).send(body ?? {});
  const del = (token: string, path: string) => h.http().delete(`${API}${path}`).set("Authorization", token);

  beforeAll(async () => {
    h = await boot();
    admin = await as("system-admin");
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("sign-in and effective permissions", () => {
    it("seeds the documented roles and one demo user per role", async () => {
      const roles = await h.prisma.role.findMany();
      expect(roles.map((r) => r.id).sort()).toEqual(ROLES.map((r) => r.id).sort());
      expect(await h.prisma.staffUser.count()).toBe(ROLES.length);
    });

    it.each(ROLES.filter((r) => !r.isDemoOnly).map((r) => [r.id, r.permissions] as const))("%s signs in and receives exactly its role's permissions", async (roleId, permissions) => {
      const res = await get(await as(roleId), "/erp/me").expect(200);
      expect(res.body.permissions).toEqual([...permissions].sort());
      expect(res.body.user.roleIds).toEqual([roleId]);
      expect(res.body.context.businessDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(res.body.context.sellingPointId).toBe("EL");
    });

    it("never returns a password hash", async () => {
      const res = await get(admin, "/erp/users").expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/i);
    });
  });

  describe("RBAC matrix — the server is the control, not the UI", () => {
    const endpoints: Array<[string, "get" | "post" | "put", string, string]> = [
      ["admin.users", "get", "/erp/users", "list users"],
      ["admin.roles", "post", "/erp/roles", "create a role"],
      ["admin.settings", "put", "/erp/settings", "save settings"],
      ["admin.reference-data", "post", "/erp/reference/seasons", "create a season"],
      ["audit.view", "get", "/erp/audit", "read the audit log"],
    ];
    it.each(endpoints)("only holders of %s may call it (%s %s)", async (permission, method, path) => {
      for (const role of ROLES.filter((r) => !r.isDemoOnly)) {
        const token = await as(role.id);
        const res = method === "get" ? await get(token, path) : method === "post" ? await post(token, path, {}) : await put(token, path, {});
        if (role.permissions.includes(permission as never)) expect([200, 201, 422]).toContain(res.status); // allowed (422 = empty body fails validation, after the guard)
        else {
          expect(res.status).toBe(403);
          expect(res.body.error.code).toBe("PERMISSION_DENIED");
          expect(res.body.error.details.missing).toContain(permission);
        }
      }
    });

    it("any signed-in staff user can read roles, settings and reference data (the UI needs them)", async () => {
      const token = await as("receiving-clerk");
      for (const path of ["/erp/roles", "/erp/settings", "/erp/reference/seasons", "/erp/reference/selling-points", "/erp/reference/timb-grades", "/erp/reference/warehouses", "/erp/reference/buyers", "/erp/admin/snapshot"]) {
        await get(token, path).expect(200);
      }
    });

    it("a buyer token can never reach /erp (not even a buyer administrator)", async () => {
      const buyer = bearer(await loginBuyer(h, "admin@moroz-demo.test"));
      for (const path of ["/erp/me", "/erp/users", "/erp/roles", "/erp/settings", "/erp/audit", "/erp/admin/snapshot", "/erp/reference/seasons"]) {
        const res = await get(buyer, path);
        expect([401, 403]).toContain(res.status);
        expect(res.body.error.code).toBe("STAFF_ONLY");
      }
    });

    it("no token → 401", async () => {
      await h.http().get(`${API}/erp/me`).expect(401);
    });

    it("floor staff can no longer manage buyer companies or read the dev mailbox (needs admin.users)", async () => {
      const clerk = await as("receiving-clerk");
      for (const [m, p] of [["get", "/staff/buyer-organisations"], ["get", "/staff/dev-mailbox"]] as const) {
        const res = await (m === "get" ? get(clerk, p) : post(clerk, p));
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("PERMISSION_DENIED");
      }
      await get(admin, "/staff/buyer-organisations").expect(200);
    });
  });

  describe("users", () => {
    const newUser = { name: "Night Clerk", email: "night.clerk@tobacco-erp.test", roleIds: ["receiving-clerk"], sellingPointIds: [], grant: [], deny: [], active: true };

    it("invites a user: no password until activation, a one-time link is returned, nothing secret is audited", async () => {
      const res = await post(admin, "/erp/users", newUser).expect(201);
      expect(res.body.user).toMatchObject({ name: "Night Clerk", email: newUser.email, roleIds: ["receiving-clerk"], active: true, pendingActivation: true });
      expect(res.body.activation.url).toMatch(/\/activate\?token=[\w-]{40,}/);
      const row = await h.prisma.staffUser.findUniqueOrThrow({ where: { email: newUser.email } });
      expect(row.passwordHash).toBeNull();

      // cannot sign in before activating — and the answer is the same as for a wrong password (no probing)
      const pre = await h.http().post(`${API}/auth/staff/login`).send({ email: newUser.email, password: PASSWORD });
      expect(pre.status).toBe(401);
      expect(pre.body.error.code).toBe("INVALID_CREDENTIALS");

      const audits = await h.prisma.auditLog.findMany({ where: { entityRef: newUser.email } });
      expect(audits.map((a) => a.action).filter((a) => a.startsWith("user.")).sort()).toEqual(["user.activation-link", "user.create"]);
      expect(audits.map((a) => a.action)).toContain("auth.login.failed"); // the pre-activation sign-in attempt is audited too
      expect(JSON.stringify(audits)).not.toContain(res.body.activation.url.split("token=")[1]);
    });

    it("activates with a one-time link, then signs in; the link cannot be reused", async () => {
      const issued = (await post(admin, `/erp/users/${(await h.prisma.staffUser.findUniqueOrThrow({ where: { email: newUser.email } })).id}/activation-link`).expect(200)).body;
      expect(issued.kind).toBe("activation");
      const link = issued.url as string;
      const token = link.split("token=")[1];
      await h.http().post(`${API}/auth/activate`).send({ token, password: "Night-Clerk-2026!" }).expect(204);
      await h.http().post(`${API}/auth/activate`).send({ token, password: "Night-Clerk-2026!" }).expect(400);
      const login = await h.http().post(`${API}/auth/staff/login`).send({ email: newUser.email, password: "Night-Clerk-2026!" }).expect(200);
      expect(login.body.principal).toMatchObject({ type: "STAFF", roles: ["receiving-clerk"] });
      expect(login.body.principal.permissions).toContain("receiving.capture-bale");
      const row = await h.prisma.staffUser.findUniqueOrThrow({ where: { email: newUser.email } });
      expect(row.activatedAt).not.toBeNull();
      // an activated user who forgot the password gets a RESET link instead (1 hour), and the audit trail says so without the secret
      const again = await post(admin, `/erp/users/${row.id}/activation-link`).expect(200);
      expect(again.body).toMatchObject({ kind: "reset" });
      expect(again.body.url).toMatch(/\/reset-password\?token=/);
      await h.http().post(`${API}/auth/reset-password`).send({ token: again.body.url.split("token=")[1], password: "Night-Clerk-2026!" }).expect(204);
      await h.http().post(`${API}/auth/staff/login`).send({ email: newUser.email, password: "Night-Clerk-2026!" }).expect(200);
      expect((await h.prisma.auditLog.findMany({ where: { entityId: row.id, action: "user.reset-link" } })).length).toBe(1);
    });

    it("a role change takes effect on the user's very next request (permissions are never cached in the token)", async () => {
      const row = await h.prisma.staffUser.findUniqueOrThrow({ where: { email: newUser.email } });
      const token = bearer((await h.http().post(`${API}/auth/staff/login`).send({ email: newUser.email, password: "Night-Clerk-2026!" }).expect(200)).body.accessToken);
      await get(token, "/erp/audit").expect(403);
      await put(admin, `/erp/users/${row.id}`, { ...newUser, roleIds: ["receiving-clerk", "supervisor"], grant: ["audit.view"] }).expect(200);
      await get(token, "/erp/audit").expect(200); // same token, new permission
      await put(admin, `/erp/users/${row.id}`, { ...newUser, roleIds: ["receiving-clerk"], grant: ["audit.view"], deny: ["audit.view"] }).expect(422); // granted AND denied
      await put(admin, `/erp/users/${row.id}`, { ...newUser, roleIds: ["receiving-clerk"], deny: ["receiving.capture-bale"] }).expect(200);
      expect((await get(token, "/erp/me").expect(200)).body.permissions).not.toContain("receiving.capture-bale");
    });

    it("deactivating signs the user out everywhere, at once", async () => {
      const row = await h.prisma.staffUser.findUniqueOrThrow({ where: { email: newUser.email } });
      const login = await h.http().post(`${API}/auth/staff/login`).send({ email: newUser.email, password: "Night-Clerk-2026!" }).expect(200);
      await post(admin, `/erp/users/${row.id}/active`, { active: false, reason: "left the company" }).expect(200);
      await get(bearer(login.body.accessToken), "/erp/me").expect(401);
      await h.http().post(`${API}/auth/refresh`).send({ refreshToken: login.body.refreshToken }).expect(401);
      await post(admin, `/erp/users/${row.id}/active`, { active: true }).expect(200);
      const audit = await h.prisma.auditLog.findMany({ where: { entityId: row.id, action: { in: ["user.deactivate", "user.reactivate"] } }, orderBy: { occurredAt: "asc" } });
      expect(audit.map((a) => a.action)).toEqual(["user.deactivate", "user.reactivate"]);
      expect(audit[0]!.reason).toBe("left the company");
    });

    it("validates like the mock did (verbatim messages)", async () => {
      const res = await post(admin, "/erp/users", { ...newUser, email: "not-an-email", roleIds: [] }).expect(422);
      const messages = res.body.error.details.map((d: { message: string }) => d.message);
      expect(messages).toContain("Enter a valid email address");
      expect(messages).toContain("Assign at least one role");
      const unknown = await post(admin, "/erp/users", { ...newUser, email: "x@tobacco-erp.test", roleIds: ["nope"] }).expect(422);
      expect(unknown.body.error.message).toBe("Unknown role: nope");
      expect(unknown.body.error.details.field).toBe("roleIds");
      const dup = await post(admin, "/erp/users", { ...newUser, email: "ADMIN@tobacco-erp.test" }).expect(422);
      expect(dup.body.error.message).toBe("Another user already uses admin@tobacco-erp.test");
    });

    it("protects the last System Administrator and self-lockout (same rules and messages as the mock)", async () => {
      const me = (await get(admin, "/erp/me").expect(200)).body.user;
      const body = { name: me.name, email: me.email, roleIds: me.roleIds, sellingPointIds: [], grant: [], deny: [], active: true };
      expect((await post(admin, `/erp/users/${me.id}/active`, { active: false }).expect(422)).body.error.message).toBe("You cannot deactivate your own account");
      expect((await put(admin, `/erp/users/${me.id}`, { ...body, active: false }).expect(422)).body.error.message).toBe("You cannot deactivate your own account");
      expect((await put(admin, `/erp/users/${me.id}`, { ...body, roleIds: ["supervisor"] }).expect(422)).body.error.message).toBe("At least one active System Administrator must remain");
      expect((await put(admin, `/erp/users/${me.id}`, { ...body, deny: ["admin.users"] }).expect(422)).body.error.message).toBe("You cannot remove your own user-administration access");
    });

    it("two administrators demoting each other at the same moment cannot leave nobody in charge", async () => {
      const second = (await post(admin, "/erp/users", { name: "Second Admin", email: "second.admin@tobacco-erp.test", roleIds: ["system-admin"], sellingPointIds: [], grant: [], deny: [], active: true }).expect(201)).body.user;
      const link = (await post(admin, `/erp/users/${second.id}/activation-link`).expect(200)).body.url as string;
      await h.http().post(`${API}/auth/activate`).send({ token: link.split("token=")[1], password: "Second-Admin-2026!" }).expect(204);
      const secondToken = bearer((await h.http().post(`${API}/auth/staff/login`).send({ email: second.email, password: "Second-Admin-2026!" }).expect(200)).body.accessToken);
      const firstId = (await get(admin, "/erp/me")).body.user.id as string;
      // each tries to demote the OTHER (not themselves) at once
      const results = await Promise.all([
        put(admin, `/erp/users/${second.id}`, { name: second.name, email: second.email, roleIds: ["supervisor"], sellingPointIds: [], grant: [], deny: [], active: true }),
        put(secondToken, `/erp/users/${firstId}`, { name: "ERP Administrator", email: "admin@tobacco-erp.test", roleIds: ["supervisor"], sellingPointIds: [], grant: [], deny: [], active: true }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]); // exactly one wins
      expect(await h.prisma.staffUser.count({ where: { active: true, roles: { some: { roleId: "system-admin" } } } })).toBe(1);
      // restore for later tests
      await h.prisma.staffUserRole.deleteMany({ where: { staffUserId: { in: [firstId, second.id] } } });
      await h.prisma.staffUserRole.create({ data: { staffUserId: firstId, roleId: "system-admin" } });
      await h.prisma.staffUser.update({ where: { id: second.id }, data: { active: false } });
    });
  });

  describe("roles", () => {
    it("creates a custom role, and a role can be edited without a deployment", async () => {
      const res = await post(admin, "/erp/roles", { name: "Night Shift Receiver", description: "Receiving at night", permissions: ["receiving.view", "receiving.capture-bale", "receiving.view"] }).expect(201);
      expect(res.body).toMatchObject({ id: "custom-night-shift-receiver", name: "Night Shift Receiver", isSystem: false, permissions: ["receiving.view", "receiving.capture-bale"] });
      const upd = await put(admin, "/erp/roles/custom-night-shift-receiver", { name: "Night Shift Receiver", description: "x", permissions: ["receiving.view"] }).expect(200);
      expect(upd.body.permissions).toEqual(["receiving.view"]);
      expect((await post(admin, "/erp/roles", { name: "night shift receiver", permissions: [] }).expect(422)).body.error.message).toBe("A role named “night shift receiver” already exists");
      expect((await post(admin, "/erp/roles", { name: "Ab", permissions: [] }).expect(422)).body.error.details[0].message).toBe("Role name must be at least 3 characters");
      expect((await post(admin, "/erp/roles", { name: "Typo role", permissions: ["receiving.vew"] }).expect(422)).body.error.details[0].message).toBe("Unknown permission: receiving.vew");
    });

    it("protects system roles and the administrator role", async () => {
      const supervisor = ROLES.find((r) => r.id === "supervisor")!;
      const body = { name: supervisor.name, description: supervisor.description, permissions: supervisor.permissions };
      expect((await put(admin, "/erp/roles/supervisor", body).expect(422)).body.error.message).toBe("System roles are protected. Confirm explicitly that you want to change a system role.");
      await put(admin, "/erp/roles/supervisor", { ...body, confirmSystemEdit: true }).expect(200);
      expect((await put(admin, "/erp/roles/system-admin", { name: "System Administrator", description: "", permissions: ["audit.view"], confirmSystemEdit: true }).expect(422)).body.error.message).toBe("The System Administrator role must keep user and role administration, or nobody could fix access.");
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "role.update", entityId: "supervisor" } });
      expect(audit.reason).toBe("System role changed with explicit confirmation");
    });

    it("refuses to delete a role that is still in use, a system role, or an unknown role", async () => {
      const u = (await post(admin, "/erp/users", { name: "Holder", email: "holder@tobacco-erp.test", roleIds: ["custom-night-shift-receiver"], sellingPointIds: [], grant: [], deny: [], active: true }).expect(201)).body.user;
      expect((await del(admin, "/erp/roles/custom-night-shift-receiver").expect(422)).body.error.message).toBe("Role is still assigned to 1 user(s): Holder");
      expect((await del(admin, "/erp/roles/supervisor").expect(422)).body.error.message).toBe("Only custom roles can be deleted. System and demo roles are protected.");
      await del(admin, "/erp/roles/nope").expect(404);
      await h.prisma.staffUser.delete({ where: { id: u.id } });
      await del(admin, "/erp/roles/custom-night-shift-receiver").expect(204);
    });

    it("every permission key in every shipped role is a real permission (data cannot drift from code)", async () => {
      const roles = (await get(admin, "/erp/roles").expect(200)).body as Array<{ permissions: string[] }>;
      for (const r of roles) for (const p of r.permissions) expect(ALL_PERMISSIONS as string[]).toContain(p);
    });
  });

  describe("settings", () => {
    it("starts at the documented defaults and flags the unverified ones with their open question", async () => {
      const res = await get(admin, "/erp/settings").expect(200);
      expect(res.body.values).toEqual(documentedSettingsDefaults());
      const meta = Object.fromEntries((res.body.items as Array<{ key: string; isDefault: boolean; unverified?: { uq: string } }>).map((i) => [i.key, i]));
      expect(meta.localCurrencyCode!.unverified!.uq).toBe("UQ-04");
      expect(meta.unbookedPolicy!.unverified!.uq).toBe("UQ-09");
      expect(meta.approvalRequiredFor!.unverified!.uq).toBe("UQ-06");
      expect(meta.requireDifferentBatchUser!.unverified!.uq).toBe("UQ-21");
      expect(meta.companyName!.unverified).toBeUndefined();
      expect(meta.localCurrencyCode!.isDefault).toBe(true);
    });

    it("saves, audits only what changed, and resets to the documented defaults", async () => {
      const next = { ...documentedSettingsDefaults(), localCurrencyCode: "zwg", rejectedSaleCodes: ["ro", "RH", "ro", "CO", "xy"], unbookedPolicy: "BLOCK" };
      const res = await put(admin, "/erp/settings", next).expect(200);
      expect(res.body).toMatchObject({ localCurrencyCode: "ZWG", rejectedSaleCodes: ["RO", "RH", "CO", "XY"], unbookedPolicy: "BLOCK" });
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "settings.update" }, orderBy: { occurredAt: "desc" } });
      expect(audit.entityRef).toBe("localCurrencyCode, rejectedSaleCodes, unbookedPolicy");
      expect(audit.reason).toBe("Local currency changed ZWL → ZWG");
      expect(audit.next).toMatchObject({ localCurrencyCode: "ZWG", unbookedPolicy: "BLOCK" });
      expect((await get(admin, "/erp/settings")).body.items.find((i: { key: string }) => i.key === "localCurrencyCode").isDefault).toBe(false);

      const reset = await post(admin, "/erp/settings/reset").expect(200);
      expect(reset.body).toEqual(documentedSettingsDefaults());
      expect(await h.prisma.erpSetting.count()).toBe(0);
    });

    it("validates with the mock's messages", async () => {
      const d = documentedSettingsDefaults();
      const msg = async (patch: object) => ((await put(admin, "/erp/settings", { ...d, ...patch }).expect(422)).body.error.details as Array<{ message: string }>)[0]!.message;
      expect(await msg({ localCurrencyCode: "ZW" })).toBe("Local currency code must be three letters (e.g. ZWL)");
      expect(await msg({ rejectedSaleCodes: [] })).toBe("Keep at least one rejected sale code (documented: RO, RH, CO)");
      expect(await msg({ rejectedSaleCodes: ["TOOLONG"] })).toBe("Sale codes are 1–4 letters or digits");
      expect(await msg({ unbookedPolicy: "MAYBE" })).toBe("Unbooked policy must be WARN or BLOCK");
      expect(await msg({ companyName: "  " })).toBe("Company name is required (used in the bank CSV)");
    });

    it("hides the bank debit account from staff who do not handle payments, and masks it in the audit trail", async () => {
      await put(admin, "/erp/settings", { ...documentedSettingsDefaults(), debitAccount: "ZW-BANK-123456789" }).expect(200);
      expect((await get(await as("accounts"), "/erp/settings")).body.values.debitAccount).toBe("ZW-BANK-123456789");
      expect((await get(await as("receiving-clerk"), "/erp/settings")).body.values.debitAccount).toBe("••••••••");
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "settings.update" }, orderBy: { occurredAt: "desc" } });
      expect(JSON.stringify(audit)).not.toContain("123456789");
      expect(JSON.stringify(audit.next)).toContain("••••6789");
      await post(admin, "/erp/settings/reset").expect(200);
    });
  });

  describe("reference data", () => {
    it("seasons: exactly one is active", async () => {
      await post(admin, "/erp/reference/seasons", { year: 2027 }).expect(201);
      expect((await post(admin, "/erp/reference/seasons", { year: 2027 }).expect(422)).body.error.message).toBe("Season 2027 already exists");
      expect((await post(admin, "/erp/reference/seasons", { year: 1999 }).expect(422)).body.error.details[0].message).toBe("Season year must be between 2000 and 2100");
      await post(admin, "/erp/reference/seasons/season-2027/activate").expect(200);
      const seasons = (await get(admin, "/erp/reference/seasons")).body as Array<{ year: number; active: boolean }>;
      expect(seasons.filter((s) => s.active).map((s) => s.year)).toEqual([2027]);
      expect((await get(admin, "/erp/me")).body.context.seasonYear).toBe(2027);
      await post(admin, "/erp/reference/seasons/season-2026/activate").expect(200);
      await post(admin, "/erp/reference/seasons/season-1999/activate").expect(404);
    });

    it("selling points: code is the key; the last active one cannot be switched off", async () => {
      const sp = { code: "bl", name: "Bulawayo Floor", saleRooms: ["a", "b"], floorRows: 8, active: true };
      const created = (await put(admin, "/erp/reference/selling-points", sp).expect(200)).body;
      expect(created).toMatchObject({ id: "BL", code: "BL", saleRooms: ["A", "B"] });
      await put(admin, "/erp/reference/selling-points", { ...sp, name: "Bulawayo Sales Floor" }).expect(200);
      expect((await put(admin, "/erp/reference/selling-points", { ...sp, code: "x", name: "X", saleRooms: [] }).expect(422)).body.error.details.map((d: { message: string }) => d.message)).toEqual(expect.arrayContaining(["Selling point code is 2–4 letters or digits (e.g. EL)", "Add at least one sale room (e.g. A)"]));
      await put(admin, "/erp/reference/selling-points", { ...sp, active: false }).expect(200);
      expect((await put(admin, "/erp/reference/selling-points", { code: "EL", name: "Ethical Sales Floor", saleRooms: ["A"], floorRows: 12, active: false }).expect(422)).body.error.message).toBe("The current selling point cannot be deactivated");
    });

    it("bale locations and TIMB grades: create, edit, delete", async () => {
      await put(admin, "/erp/reference/bale-locations", { code: "c", description: "Receiving row C" }).expect(200);
      expect((await put(admin, "/erp/reference/bale-locations", { code: "C", description: "Row C (renamed)" }).expect(200)).body.description).toBe("Row C (renamed)");
      expect((await put(admin, "/erp/reference/bale-locations", { code: "TOOLONG", description: "x" }).expect(422)).body.error.details[0].message).toBe("Location code is 1–3 letters or digits (e.g. A)");
      await del(admin, "/erp/reference/bale-locations/C").expect(204);
      await del(admin, "/erp/reference/bale-locations/C").expect(404);

      const g = (await put(admin, "/erp/reference/timb-grades", { code: "q1f", description: " Quality 1 ", isReason: false }).expect(200)).body;
      expect(g).toMatchObject({ code: "Q1F", description: "Quality 1", isReason: false });
      await del(admin, "/erp/reference/timb-grades/Q1F").expect(204);
      const audits = await h.prisma.auditLog.findMany({ where: { entityType: "TimbGrade", entityId: "Q1F" }, orderBy: { occurredAt: "asc" } });
      expect(audits.map((a) => a.action)).toEqual(["timb-grade.create", "timb-grade.delete"]);
    });

    it("warehouses keep each buyer's packing warehouse in step", async () => {
      const before = (await get(admin, "/erp/reference/warehouses")).body as Array<{ code: string; buyerCodes: string[] }>;
      expect(before.find((w) => w.code === "CURVERID")!.buyerCodes).toEqual(["JM"]);
      await put(admin, "/erp/reference/warehouses", { code: "newwh", name: "New Packing Warehouse", buyerCodes: ["JM"], active: true }).expect(200);
      let buyers = (await get(admin, "/erp/reference/buyers")).body as Array<{ code: string; packingWarehouseCode?: string }>;
      expect(buyers.find((b) => b.code === "JM")!.packingWarehouseCode).toBe("NEWWH");
      expect(((await get(admin, "/erp/reference/warehouses")).body as Array<{ code: string; buyerCodes: string[] }>).find((w) => w.code === "CURVERID")!.buyerCodes).toEqual([]);
      await put(admin, "/erp/reference/warehouses", { code: "NEWWH", name: "New Packing Warehouse", buyerCodes: [], active: true }).expect(200);
      buyers = (await get(admin, "/erp/reference/buyers")).body;
      expect(buyers.find((b) => b.code === "JM")!.packingWarehouseCode).toBeUndefined();
      expect((await put(admin, "/erp/reference/warehouses", { code: "NEWWH", name: "x", buyerCodes: ["ZZ"], active: true }).expect(422)).body.error.message).toBe("Unknown buyer: ZZ");
      expect((await post(admin, "/erp/reference/warehouses/NEWWH/active", { active: false }).expect(200)).body.active).toBe(false);
      await post(admin, "/erp/reference/warehouses/NOPE/active", { active: false }).expect(404);
      // put the demo buyer back for later suites
      await put(admin, "/erp/reference/warehouses", { code: "CURVERID", name: "CURVERID", buyerCodes: ["JM"], active: true }).expect(200);
    });
  });

  describe("audit view", () => {
    it("lists staff activity newest first, filterable, and hides buyer-company rows", async () => {
      const all = (await get(admin, "/erp/audit?pageSize=200").expect(200)).body;
      expect(all.total).toBeGreaterThan(5);
      expect(all.items[0]).toMatchObject({ userName: expect.any(String), action: expect.any(String), at: expect.stringMatching(/Z$/) });
      const times = all.items.map((i: { at: string }) => i.at);
      expect([...times].sort().reverse()).toEqual(times);
      expect(all.items.every((i: { action: string }) => !i.action.startsWith("buyer."))).toBe(true);

      const only = (await get(admin, "/erp/audit?action=settings.reset").expect(200)).body;
      expect(only.items.length).toBeGreaterThan(0);
      expect(only.items.every((i: { action: string }) => i.action === "settings.reset")).toBe(true);
      const search = (await get(admin, "/erp/audit?q=night.clerk").expect(200)).body;
      expect(search.items.some((i: { entityRef: string }) => i.entityRef === "night.clerk@tobacco-erp.test")).toBe(true);
      const facets = (await get(admin, "/erp/audit/facets").expect(200)).body;
      expect(facets.actions).toContain("user.create");
    });

    it("never exposes buyer-company audit rows, and only audit.view may read", async () => {
      await loginBuyer(h, "admin@moroz-demo.test"); // writes a buyer audit row (organisation set)
      const rows = (await get(admin, "/erp/audit?pageSize=200").expect(200)).body.items as Array<{ entityRef?: string; action: string }>;
      expect(rows.some((r) => r.entityRef === "admin@moroz-demo.test" && r.action === "auth.login")).toBe(false);
      await get(await as("receiving-clerk"), "/erp/audit").expect(403);
    });
  });

  describe("every /erp route is guarded (route sweep)", () => {
    it("each handler is staff-only; every write names the permission it needs", async () => {
      const { Reflector } = await import("@nestjs/core");
      const { PRINCIPAL_TYPE_KEY, STAFF_PERMISSIONS_KEY, IS_PUBLIC_KEY } = await import("../src/common/decorators");
      const reflector = h.app.get(Reflector);
      // Every controller registered in the running application (no DiscoveryModule needed: read Nest's module container).
      const container = (h.app as unknown as { container: { getModules(): Map<string, { controllers: Map<unknown, { metatype: unknown }> }> } }).container;
      const controllers = [...container.getModules().values()].flatMap((m) => [...m.controllers.values()]);
      const problems: string[] = [];
      let checked = 0;
      for (const wrapper of controllers) {
        const cls = wrapper.metatype as (new (...a: never[]) => object) | null;
        if (!cls) continue;
        const base = Reflect.getMetadata("path", cls) as string | undefined;
        if (!base?.startsWith("erp")) continue;
        for (const name of Object.getOwnPropertyNames(cls.prototype)) {
          const handler = (cls.prototype as Record<string, unknown>)[name];
          if (name === "constructor" || typeof handler !== "function") continue;
          const method = Reflect.getMetadata("method", handler as object) as number | undefined; // RequestMethod enum; undefined = not a route
          if (method === undefined) continue;
          checked++;
          const where = `${cls.name}.${name}`;
          const targets = [handler, cls] as unknown as Array<new (...a: never[]) => object>;
          if (reflector.getAllAndOverride(IS_PUBLIC_KEY, targets)) problems.push(`${where} is @Public`);
          if (reflector.getAllAndOverride(PRINCIPAL_TYPE_KEY, targets) !== "STAFF") problems.push(`${where} is not staff-only`);
          const perms = reflector.getAllAndOverride<string[]>(STAFF_PERMISSIONS_KEY, targets);
          const isRead = method === 0; // RequestMethod.GET
          if (!isRead && (!perms || perms.length === 0)) problems.push(`${where} is a write without @RequireStaffPermission`);
        }
      }
      expect(checked).toBeGreaterThan(25);
      expect(problems).toEqual([]);
    });
  });
});
