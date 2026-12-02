import { MESSAGES, type Permission } from "@tobacco/shared";
import { API, PASSWORD, bearer, boot, describeDb, loginStaff, type Harness } from "./helpers";

/**
 * Internal ERP — registers (growers, bank accounts, creditors, buyers) and daily setup (sale dates, Start of Day). Increment 2.
 * Ports the rules of apps/web/src/mock/domain/{daily-setup,timb}.ts with the same messages, and adds what the mock could not:
 * selling-point scope, concurrency, masking of payment data.
 */
const emailOf = (roleId: string) => (roleId === "system-admin" ? "admin@tobacco-erp.test" : `${roleId}@tobacco-erp.test`);

describeDb("ERP registers and daily setup API", () => {
  let h: Harness;
  let admin: string;
  const as = async (roleId: string) => bearer(await loginStaff(h, emailOf(roleId)));
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const post = (t: string, p: string, b?: object) => h.http().post(`${API}${p}`).set("Authorization", t).send(b ?? {});
  const put = (t: string, p: string, b?: object) => h.http().put(`${API}${p}`).set("Authorization", t).send(b ?? {});

  let n = 0;
  /** A staff user holding exactly these permissions (and optionally restricted to selling points), signed in. */
  const staffWith = async (permissions: Permission[], sellingPointIds: string[] = []): Promise<string> => {
    n++;
    const roleId = `custom-test-${n}`;
    await h.prisma.role.create({ data: { id: roleId, name: `Test role ${n}`, permissions, source: "Custom role" } });
    const hash = (await h.prisma.staffUser.findUniqueOrThrow({ where: { email: emailOf("system-admin") } })).passwordHash;
    const email = `test.user.${n}@tobacco-erp.test`;
    await h.prisma.staffUser.create({
      data: { email, name: `Test User ${n}`, passwordHash: hash, activatedAt: new Date(), roles: { create: [{ roleId }] }, sellingPoints: { create: sellingPointIds.map((sellingPointId) => ({ sellingPointId })) } },
    });
    return bearer(await loginStaff(h, email, PASSWORD));
  };

  beforeAll(async () => {
    h = await boot();
    admin = await as("system-admin");
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("daily setup — sale dates", () => {
    let rsup: string;
    beforeAll(async () => {
      rsup = await as("receiving-supervisor"); // sale-day.create + sale-day.activate
    });

    it("only holders of sale-day.create may create one (the receiving clerk may not)", async () => {
      await post(await as("receiving-clerk"), "/erp/setup/sale-dates", { date: "2026-12-01", isActive: false, canScanFloorSummary: true }).expect(403);
      await post(await as("timb-clerk"), "/erp/setup/sale-dates", { date: "2026-12-01", isActive: false, canScanFloorSummary: true }).expect(403);
    });

    it("creates a sale date for the user's selling point, audited, and refuses a duplicate with the mock's message", async () => {
      const res = await post(rsup, "/erp/setup/sale-dates", { date: "2026-12-01", isActive: true, canScanFloorSummary: true }).expect(201);
      expect(res.body).toMatchObject({ id: "rsd-2026-12-01", sellingPointId: "EL", date: "2026-12-01", isActive: true, canScanFloorSummary: true });
      const dup = await post(rsup, "/erp/setup/sale-dates", { date: "2026-12-01", isActive: false, canScanFloorSummary: true }).expect(422);
      expect(dup.body.error.message).toBe("A receiving sale date for 2026-12-01 already exists. Activate the existing one instead.");
      expect(dup.body.error.details.field).toBe("date");
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "sale-date.create", entityId: "rsd-2026-12-01" } });
      expect(audit.entityRef).toBe("2026-12-01");
    });

    it("activating a date unticks the previous one — exactly one is active", async () => {
      await post(rsup, "/erp/setup/sale-dates", { date: "2026-12-02", isActive: true, canScanFloorSummary: true }).expect(201);
      const active = await h.prisma.receivingSaleDate.findMany({ where: { isActive: true } });
      expect(active.map((d) => d.id)).toEqual(["rsd-2026-12-02"]);
      const back = await post(rsup, "/erp/setup/sale-dates/rsd-2026-12-01/active", { isActive: true }).expect(200);
      expect(back.body.isActive).toBe(true);
      expect((await h.prisma.receivingSaleDate.findMany({ where: { isActive: true } })).map((d) => d.id)).toEqual(["rsd-2026-12-01"]);
      await post(rsup, "/erp/setup/sale-dates/rsd-2026-12-01/active", { isActive: false }).expect(200);
      expect(await h.prisma.receivingSaleDate.count({ where: { isActive: true } })).toBe(0);
      const actions = (await h.prisma.auditLog.findMany({ where: { entityType: "ReceivingSaleDate" }, orderBy: { occurredAt: "asc" } })).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(["sale-date.create", "sale-date.activate", "sale-date.deactivate"]));
      await post(rsup, "/erp/setup/sale-dates/rsd-1999-01-01/active", { isActive: true }).expect(404);
    });

    it("creating an ACTIVE date also needs sale-day.activate (Manual 01 gives them to different supervisors)", async () => {
      const createOnly = await staffWith(["sale-day.create", "sale-day.view"]);
      const denied = await post(createOnly, "/erp/setup/sale-dates", { date: "2026-12-10", isActive: true, canScanFloorSummary: true }).expect(403);
      expect(denied.body.error.code).toBe("PERMISSION_DENIED");
      await post(createOnly, "/erp/setup/sale-dates", { date: "2026-12-10", isActive: false, canScanFloorSummary: true }).expect(201);
      await post(createOnly, "/erp/setup/sale-dates/rsd-2026-12-10/active", { isActive: true }).expect(403); // activation is its own permission
    });

    it("validates the date", async () => {
      const bad = await post(rsup, "/erp/setup/sale-dates", { date: "2026-02-30", isActive: false, canScanFloorSummary: true }).expect(422);
      expect(bad.body.error.details[0].message).toBe("That is not a real calendar date");
      await post(rsup, "/erp/setup/sale-dates", { date: "tomorrow", isActive: false, canScanFloorSummary: true }).expect(422);
    });

    it("floor-summary scanning follows the ACTIVE date; with none active it refuses with the manual's message", async () => {
      const toggler = await as("supervisor"); // floor-summary.toggle-scanning
      expect(await h.prisma.receivingSaleDate.count({ where: { isActive: true } })).toBe(0);
      const none = await post(toggler, "/erp/setup/floor-scanning", { enabled: false }).expect(422);
      expect(none.body.error.message).toBe(MESSAGES.FLOOR_ADD_SALE_DATE.text);
      expect(none.body.error.details.key).toBe("FLOOR_ADD_SALE_DATE");
      await post(rsup, "/erp/setup/sale-dates/rsd-2026-12-02/active", { isActive: true }).expect(200);
      const off = await post(toggler, "/erp/setup/floor-scanning", { enabled: false }).expect(200);
      expect(off.body).toMatchObject({ id: "rsd-2026-12-02", canScanFloorSummary: false });
      await post(toggler, "/erp/setup/floor-scanning", { enabled: true }).expect(200);
      expect((await h.prisma.auditLog.findMany({ where: { action: "floor-summary.toggle-scanning" } })).length).toBe(2);
      await post(await as("receiving-clerk"), "/erp/setup/floor-scanning", { enabled: false }).expect(403);
    });

    it("two supervisors creating ACTIVE dates at once leave exactly one active; the same date twice creates one", async () => {
      const other = await as("supervisor");
      const both = await Promise.all([
        post(rsup, "/erp/setup/sale-dates", { date: "2026-12-20", isActive: true, canScanFloorSummary: true }),
        post(other, "/erp/setup/sale-dates", { date: "2026-12-21", isActive: true, canScanFloorSummary: true }),
      ]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      expect(await h.prisma.receivingSaleDate.count({ where: { isActive: true } })).toBe(1);

      const same = await Promise.all([
        post(rsup, "/erp/setup/sale-dates", { date: "2026-12-22", isActive: false, canScanFloorSummary: true }),
        post(other, "/erp/setup/sale-dates", { date: "2026-12-22", isActive: false, canScanFloorSummary: true }),
      ]);
      expect(same.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(await h.prisma.receivingSaleDate.count({ where: { date: new Date("2026-12-22T00:00:00Z") } })).toBe(1);
    });
  });

  describe("daily setup — Start of Day", () => {
    let dps: string;
    beforeAll(async () => {
      dps = await as("data-processing-supervisor"); // sale-day.post
    });

    it("only holders of sale-day.post may post it", async () => {
      await post(await as("receiving-supervisor"), "/erp/setup/start-of-day", { sellingDate: "2026-12-01", exchangeRate: "26.6845" }).expect(403);
      await post(await as("receiving-clerk"), "/erp/setup/start-of-day", { sellingDate: "2026-12-01", exchangeRate: "26.6845" }).expect(403);
    });

    it("posts with the rate stored to 8 decimals, audited with the rate as the reason", async () => {
      const res = await post(dps, "/erp/setup/start-of-day", { sellingDate: "2026-12-01", exchangeRate: " 26.6845 " }).expect(201);
      expect(res.body).toMatchObject({ id: "sod-2026-12-01", sellingPointId: "EL", sellingDate: "2026-12-01", exchangeRate: "26.68450000", status: "POSTED" });
      expect(res.body.postedBy).toBeTruthy();
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "start-of-day.post", entityId: "sod-2026-12-01" } });
      expect(audit.reason).toBe("Exchange rate 26.68450000");
    });

    it("refuses a rate that is not above zero (the manual's message), a non-number, and an absurd one", async () => {
      for (const bad of ["0", "-3", "abc", "NaN", "Infinity"]) {
        const r = await post(dps, "/erp/setup/start-of-day", { sellingDate: "2026-12-02", exchangeRate: bad }).expect(422);
        expect(r.body.error.message).toBe(MESSAGES.SOD_RATE_NOT_POSITIVE.text);
      }
      const big = await post(dps, "/erp/setup/start-of-day", { sellingDate: "2026-12-02", exchangeRate: "99999999999" }).expect(422);
      expect(big.body.error.message).toBe("The exchange rate is too large.");
      expect(await h.prisma.startOfDay.count({ where: { sellingDate: new Date("2026-12-02T00:00:00Z") } })).toBe(0);
    });

    it("refuses a second Start of Day for the same day (UQ-16), even when two arrive at once", async () => {
      const dup = await post(dps, "/erp/setup/start-of-day", { sellingDate: "2026-12-01", exchangeRate: "27" }).expect(422);
      expect(dup.body.error.message).toBe("Start of Day for 2026-12-01 is already posted. Whether a posted rate can be changed is not documented (UQ-16).");
      const [a, b] = await Promise.all([
        post(dps, "/erp/setup/start-of-day", { sellingDate: "2026-12-05", exchangeRate: "26" }),
        post(await as("supervisor"), "/erp/setup/start-of-day", { sellingDate: "2026-12-05", exchangeRate: "28" }),
      ]);
      expect([a.status, b.status].sort()).toEqual([201, 422]);
      expect(await h.prisma.startOfDay.count({ where: { sellingDate: new Date("2026-12-05T00:00:00Z") } })).toBe(1);
    });
  });

  describe("selling-point scope", () => {
    it("a user restricted to one selling point cannot act at another, and only sees their own records", async () => {
      await put(admin, "/erp/reference/selling-points", { code: "BL", name: "Bulawayo Floor", saleRooms: ["A"], floorRows: 8, active: true }).expect(200);
      const blOnly = await staffWith(["sale-day.create", "sale-day.activate", "sale-day.post", "sale-day.view"], ["BL"]);
      const denied = await post(blOnly, "/erp/setup/sale-dates", { date: "2027-01-05", isActive: false, canScanFloorSummary: true, sellingPointId: "EL" }).expect(403);
      expect(denied.body.error.code).toBe("SELLING_POINT_FORBIDDEN");
      // with no selling point named, their default is the one they work at
      const ok = await post(blOnly, "/erp/setup/sale-dates", { date: "2027-01-05", isActive: true, canScanFloorSummary: true }).expect(201);
      expect(ok.body.sellingPointId).toBe("BL");
      await post(blOnly, "/erp/setup/start-of-day", { sellingDate: "2027-01-05", exchangeRate: "30", sellingPointId: "EL" }).expect(403);
      await post(blOnly, "/erp/setup/start-of-day", { sellingDate: "2027-01-05", exchangeRate: "30" }).expect(201);
      // EL's active date is untouched by BL activating its own
      expect(await h.prisma.receivingSaleDate.count({ where: { sellingPointId: "EL", isActive: true } })).toBe(1);
      expect(await h.prisma.receivingSaleDate.count({ where: { sellingPointId: "BL", isActive: true } })).toBe(1);
      // the other selling point's records are invisible in their snapshot and cannot be activated
      const snap = (await get(blOnly, "/erp/setup/snapshot").expect(200)).body;
      expect(snap.receivingSaleDates.every((d: { sellingPointId: string }) => d.sellingPointId === "BL")).toBe(true);
      expect(snap.startOfDays.every((s: { sellingPointId: string }) => s.sellingPointId === "BL")).toBe(true);
      await post(blOnly, "/erp/setup/sale-dates/rsd-2026-12-01/active", { isActive: true }).expect(403);
      // an unrestricted user sees both
      const all = (await get(admin, "/erp/setup/snapshot").expect(200)).body;
      expect(new Set(all.receivingSaleDates.map((d: { sellingPointId: string }) => d.sellingPointId))).toEqual(new Set(["EL", "BL"]));
    });

    it("an unknown selling point is refused", async () => {
      const r = await post(await as("receiving-supervisor"), "/erp/setup/sale-dates", { date: "2027-02-01", isActive: false, canScanFloorSummary: true, sellingPointId: "ZZ" }).expect(422);
      expect(r.body.error.message).toBe("Unknown selling point: ZZ");
    });
  });

  describe("registers — reading", () => {
    it("every staff user gets grower names and creditors; phone numbers and bank accounts need growers.view", async () => {
      const seeded = await h.prisma.grower.count();
      expect(seeded).toBeGreaterThan(40);
      const clerk = (await get(await as("ticket-clerk"), "/erp/registers/snapshot").expect(200)).body; // no growers.view
      expect(clerk.growers).toHaveLength(seeded);
      expect(clerk.growers.every((g: { cellphone?: string }) => g.cellphone === undefined)).toBe(true);
      expect(clerk.growerBankAccounts).toEqual([]);
      expect(clerk.creditors.length).toBeGreaterThan(0);

      const receiving = (await get(await as("receiving-clerk"), "/erp/registers/snapshot").expect(200)).body; // growers.view, no bank rights
      expect(receiving.growers.some((g: { cellphone?: string }) => g.cellphone)).toBe(true);
      expect(receiving.growerBankAccounts.length).toBeGreaterThan(0);
      expect(receiving.growerBankAccounts.every((a: { accountNo: string }) => a.accountNo.startsWith("••••"))).toBe(true);

      const accounts = (await get(await as("accounts"), "/erp/registers/snapshot").expect(200)).body; // growers.edit-bank
      expect(accounts.growerBankAccounts.some((a: { accountNo: string }) => !a.accountNo.startsWith("••••"))).toBe(true);
    });

    it("lists growers with search and paging (growers.view)", async () => {
      const page = (await get(await as("receiving-clerk"), "/erp/registers/growers?q=V100&pageSize=5&page=2").expect(200)).body;
      expect(page).toMatchObject({ page: 2, pageSize: 5 });
      expect(page.items).toHaveLength(5);
      const one = (await get(admin, "/erp/registers/growers/v100060").expect(200)).body;
      expect(one.grower.growerNo).toBe("V100060");
      await get(admin, "/erp/registers/growers/V999999").expect(404);
      await get(await as("ticket-clerk"), "/erp/registers/growers").expect(403);
    });
  });

  describe("registers — bank accounts", () => {
    const body = { growerNo: "V100060", currency: "ZWL", bankName: "Demo Bank", bankCode: "0001", branchCode: "010", accountNo: "123456789012", accountName: "C CHINGOMA" };
    let accounts: string;
    let id: string;
    beforeAll(async () => {
      accounts = await as("accounts");
      await h.prisma.growerBankAccount.deleteMany({ where: { growerNo: "V100060" } });
    });

    it("only holders of growers.edit-bank may change bank accounts", async () => {
      await post(await as("receiving-clerk"), "/erp/registers/bank-accounts", body).expect(403);
      await post(await as("supervisor"), "/erp/registers/bank-accounts", body).expect(403);
    });

    it("adds an account (id follows grower + currency) and audits it WITHOUT the full account number", async () => {
      const res = await post(accounts, "/erp/registers/bank-accounts", body).expect(201);
      id = res.body.id;
      expect(res.body).toMatchObject({ id: "bank-V100060-ZWL", growerNo: "V100060", currency: "ZWL", accountNo: "123456789012" });
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "growers.add-bank", entityId: id } });
      expect(JSON.stringify(audit)).not.toContain("123456789012");
      expect(JSON.stringify(audit.next)).toContain("••••9012");
    });

    it("one account per grower and currency; unknown grower; currency must be USD or the configured local currency", async () => {
      expect((await post(accounts, "/erp/registers/bank-accounts", body).expect(422)).body.error.message).toBe("V100060 already has a ZWL bank account. Edit it instead.");
      const unknown = await post(accounts, "/erp/registers/bank-accounts", { ...body, growerNo: "V999999" }).expect(422);
      expect(unknown.body.error.message).toBe(MESSAGES.GROWER_INVALID.text);
      expect((await post(accounts, "/erp/registers/bank-accounts", { ...body, currency: "EUR" }).expect(422)).body.error.message).toBe("Currency must be one of USD, ZWL.");
      // the local currency is a setting
      await put(admin, "/erp/settings", { localCurrencyCode: "ZWG", rejectedSaleCodes: ["RO", "RH", "CO"], unbookedPolicy: "WARN", requireDifferentBatchUser: false, approvalRequiredFor: ["sale.reverse"], companyName: "X", debitAccount: "D-1", bankCsvTransactionType: "CREDIT" }).expect(200);
      await post(accounts, "/erp/registers/bank-accounts", { ...body, currency: "ZWG", accountNo: "ZWG-0001" }).expect(201);
      await post(admin, "/erp/settings/reset").expect(200);
      await h.prisma.growerBankAccount.delete({ where: { id: "bank-V100060-ZWG" } });
    });

    it("validates each field with the mock's messages", async () => {
      const msgs = async (patch: object) => ((await post(accounts, "/erp/registers/bank-accounts", { ...body, currency: "USD", ...patch }).expect(422)).body.error.details as Array<{ message: string }>).map((d) => d.message);
      expect(await msgs({ bankName: " " })).toContain("Bank name is required.");
      expect(await msgs({ bankCode: "" })).toContain("Bank code is required.");
      expect(await msgs({ branchCode: "" })).toContain("Branch code is required.");
      expect(await msgs({ accountName: "" })).toContain("Account name is required.");
      expect(await msgs({ accountNo: "12" })).toContain("Account number must be 4–24 letters, digits or dashes.");
    });

    it("edits an account (and cannot move it to another grower), with before/after audited", async () => {
      const upd = await put(accounts, `/erp/registers/bank-accounts/${id}`, { ...body, bankName: "Other Bank", accountNo: "999988887777" }).expect(200);
      expect(upd.body).toMatchObject({ bankName: "Other Bank", accountNo: "999988887777" });
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "growers.edit-bank", entityId: id } });
      expect(audit.previous).toMatchObject({ bankName: "Demo Bank", accountNo: "••••9012" });
      expect(audit.next).toMatchObject({ bankName: "Other Bank", accountNo: "••••7777" });
      expect((await put(accounts, `/erp/registers/bank-accounts/${id}`, { ...body, growerNo: "V100061" }).expect(422)).body.error.message).toBe("A bank account cannot be moved to another grower.");
      await put(accounts, "/erp/registers/bank-accounts/bank-nope", body).expect(404);
    });

    it("removing needs a reason (3+ characters); the removal is audited with it", async () => {
      expect((await post(accounts, `/erp/registers/bank-accounts/${id}/remove`, { reason: "x" }).expect(422)).body.error.details[0].message).toBe("A reason is required (at least 3 characters).");
      await post(accounts, `/erp/registers/bank-accounts/${id}/remove`, { reason: "Closed account" }).expect(204);
      expect(await h.prisma.growerBankAccount.count({ where: { id } })).toBe(0);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "growers.remove-bank", entityId: id } });
      expect(audit.reason).toBe("Closed account");
      await post(accounts, `/erp/registers/bank-accounts/${id}/remove`, { reason: "Closed account" }).expect(404);
    });

    it("two people adding the same grower + currency at once create exactly one", async () => {
      const other = await staffWith(["growers.edit-bank", "growers.view"]);
      const r = await Promise.all([post(accounts, "/erp/registers/bank-accounts", { ...body, growerNo: "V100061", accountNo: "AAAA1111" }), post(other, "/erp/registers/bank-accounts", { ...body, growerNo: "V100061", accountNo: "BBBB2222" })]);
      expect(r.map((x) => x.status).sort()).toEqual([201, 422]);
      expect(await h.prisma.growerBankAccount.count({ where: { growerNo: "V100061", currency: "ZWL" } })).toBe(1);
    });
  });

  describe("registers — buyers", () => {
    it("creates and edits a buyer with the mock's rules; needs admin.reference-data", async () => {
      await put(await as("receiving-clerk"), "/erp/registers/buyers", { code: "ZZ", name: "Z", grades: [], isNew: true }).expect(403);
      const created = (await put(admin, "/erp/registers/buyers", { code: "nb", name: " New Buyer ", packingWarehouseCode: "curverid", grades: ["11of", "12OF", "11OF"], isNew: true }).expect(200)).body;
      expect(created).toMatchObject({ code: "NB", name: "New Buyer", packingWarehouseCode: "CURVERID", grades: ["11OF", "12OF"] });
      expect((await put(admin, "/erp/registers/buyers", { code: "NB", name: "x", grades: [], isNew: true }).expect(422)).body.error.message).toBe("Buyer NB already exists.");
      expect((await put(admin, "/erp/registers/buyers", { code: "QQ", name: "x", grades: [] }).expect(422)).body.error.message).toBe("Buyer QQ not found.");
      expect((await put(admin, "/erp/registers/buyers", { code: "NB", name: "x", packingWarehouseCode: "NOWHERE", grades: [] }).expect(422)).body.error.message).toBe("Warehouse NOWHERE is not set up.");
      expect((await put(admin, "/erp/registers/buyers", { code: "NB", name: "x", grades: ["A"] }).expect(422)).body.error.details[0].message).toBe("Buyer grades must be 2–8 letters or digits, separated by commas or spaces.");
      const edited = (await put(admin, "/erp/registers/buyers", { code: "NB", name: "New Buyer Ltd", packingWarehouseCode: "CURVERID", grades: ["14OF"] }).expect(200)).body;
      expect(edited.grades).toEqual(["14OF"]);
      // the warehouse now lists the buyer (kept in step with the buyer's packing warehouse)
      const wh = ((await get(admin, "/erp/reference/warehouses")).body as Array<{ code: string; buyerCodes: string[] }>).find((w) => w.code === "CURVERID")!;
      expect(wh.buyerCodes).toEqual(expect.arrayContaining(["JM", "NB"]));
      const actions = (await h.prisma.auditLog.findMany({ where: { entityType: "Buyer", entityId: "NB" }, orderBy: { occurredAt: "asc" } })).map((a) => a.action);
      expect(actions).toEqual(["buyers.create", "buyers.edit"]);
    });
  });
});
