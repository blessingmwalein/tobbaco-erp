import { Decimal } from "@tobacco/shared";
import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow, dayBefore } from "./erp-flow.helpers";

/**
 * Internal ERP — grower payments (Phase 9, Manual 08) on a real database. THIS PREPARES PAYMENTS TO REAL PEOPLE: nothing here may
 * ever send a payment instruction anywhere, and a line may only become PAID through a recorded, verified bank confirmation.
 * Ports apps/web/src/mock/domain/payments.test.ts (the 13 documented CSV columns, the exact net amounts, the verbatim messages) and
 * adds what the mock could not show: one live schedule per pay batch and currency even when two accountants press Generate at once,
 * a confirmation reference that proves ONE payment, a line that cannot be confirmed and failed at the same moment, a schedule status
 * that always follows its lines, payment history that cannot be edited or deleted, and bank account numbers masked for people who
 * do not handle payments.
 *
 * Starts from the documented sale day after the deduction run: V100060 net $499.43, V100061 net $342.64.
 */
describeDb("ERP payments API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let accounts: string;
  let batchNo: number;
  let base: { invoicesDate: string; sellingPointId: string; batchNo: number; currency: string };

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_006_001, growerBase: 400_000 });
    await f.setSaleDate();
    await f.startOfDay();
    await f.documentedDay();
    await f.importStopOrder();
    const run = (await f.post(await f.as("data-processing-supervisor"), "/erp/deductions/process", { sellingPointId: "EL" }).expect(200)).body;
    batchNo = run.payBatchNo;
    accounts = await f.as("accounts");
    base = { invoicesDate: f.today, sellingPointId: "EL", batchNo, currency: "USD" };
  });
  afterAll(async () => {
    await h?.close();
  });

  const generate = (body: object = base, token = accounts) => f.post(token, "/erp/payments/schedules", body);
  const csv = (id: string, token = accounts) => f.post(token, `/erp/payments/schedules/${id}/csv`);
  const cloudpay = (id: string, token = accounts) => f.post(token, `/erp/payments/schedules/${id}/cloudpay-mock`);
  const confirm = (lineId: string, reference: string, amount: string, token = accounts) => f.post(token, `/erp/payments/lines/${lineId}/confirm`, { reference, amount });
  const failure = (lineId: string, reason: string, token = accounts) => f.post(token, `/erp/payments/lines/${lineId}/failure`, { reason });
  const money = (cents: number) => (cents / 100).toFixed(2);
  const linesOf = (scheduleId: string) => h.prisma.paymentScheduleLine.findMany({ where: { scheduleId }, orderBy: { growerNo: "asc" } });
  const scheduleOf = (id: string) => h.prisma.paymentSchedule.findUniqueOrThrow({ where: { id } });
  const kinds = async (scheduleId: string) => (await h.prisma.paymentTransaction.findMany({ where: { scheduleId }, orderBy: { at: "asc" } })).map((t) => t.kind);

  /** A USD schedule for the documented pay batch, generated once and shared by the tests that follow it. */
  let usd: { id: string; ref: string };
  let line60: { id: string; amountCents: bigint };
  let line61: { id: string; amountCents: bigint };

  describe("generating a schedule", () => {
    it("is for accounts only: a receiving clerk and a data processing supervisor cannot; no token is 401", async () => {
      await generate(base, await f.as("receiving-clerk")).expect(403);
      await generate(base, await f.as("data-processing-supervisor")).expect(403);
      await h.http().post(`${API}/erp/payments/schedules`).send(base).expect(401);
      expect(await h.prisma.paymentSchedule.count()).toBe(0);
    });

    it("creates a USD schedule for the pay batch with both growers at their exact net amounts", async () => {
      const res = (await generate().expect(201)).body;
      expect(res.excluded).toEqual([]);
      expect(res.schedules).toHaveLength(1);
      expect(res.schedules[0]).toMatchObject({ ref: `PSCH-${batchNo}-USD`, payBatchNo: batchNo, currency: "USD", status: "GENERATED" });
      usd = res.schedules[0];
      const lines = await linesOf(usd.id);
      expect(lines.map((l) => [l.growerNo, Number(l.amountCents), l.status])).toEqual([["V100060", 49943, "PENDING"], ["V100061", 34264, "PENDING"]]);
      [line60, line61] = lines as unknown as [typeof line60, typeof line61];
      expect(await kinds(usd.id)).toEqual(["SCHEDULE_GENERATED"]);
      expect(await h.prisma.auditLog.count({ where: { action: "payments.generate-schedule", entityId: usd.id } })).toBe(1);
    });

    it("refuses a duplicate schedule for the same pay batch and currency, and creates nothing", async () => {
      const again = await generate().expect(422);
      expect(f.err(again).message).toMatch(/already exists/);
      expect(await h.prisma.paymentSchedule.count({ where: { payBatchNo: batchNo, currency: "USD" } })).toBe(1);
      const all = await generate({ ...base, batchNo: 0 }).expect(422); // batch 0 = every unpaid sale: nothing is left unscheduled
      expect(f.err(all).message).toMatch(/already exists|No unpaid records found/);
    });

    it("leaves out growers with no bank account in that currency and converts the rest at the Start-of-Day rate (UQ-04, unverified)", async () => {
      const res = (await generate({ ...base, currency: "ZWL" }).expect(201)).body;
      expect(res.excluded).toEqual([{ growerNo: "V100061", name: expect.any(String), reason: "No ZWL bank account on file", payBatchNo: batchNo }]);
      const lines = await linesOf(res.schedules[0].id);
      expect(lines).toHaveLength(1);
      expect(Number(lines[0]!.amountCents)).toBe(new Decimal(49943).mul("26.68450000").toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber());
      expect(lines[0]!.currency).toBe("ZWL");
      expect(res.schedules[0].excluded).toHaveLength(1);
    });

    it("uses the documented messages in the documented order", async () => {
      expect(f.err(await generate({ ...base, invoicesDate: "2026-09-20" }).expect(422)).message).toBe("Cannot Find the Sale Date in Receiving Department");
      const other = dayBefore(f.today);
      await h.prisma.receivingSaleDate.create({ data: { id: `rsd-${other}`, sellingPointId: "EL", date: new Date(`${other}T00:00:00.000Z`), isActive: false, canScanFloorSummary: true } });
      expect(f.err(await generate({ ...base, invoicesDate: other }).expect(422)).message).toBe("Cannot Find the Start of Date in Data Processing");
      await f.post(await f.as("data-processing-supervisor"), "/erp/setup/start-of-day", { sellingDate: other, exchangeRate: "26.5" }).expect(201);
      expect(f.err(await generate({ ...base, invoicesDate: other, batchNo: 0 }).expect(422)).message).toBe("No unpaid records found for this date and selling point");
      expect(f.err(await generate({ ...base, batchNo: 4242 }).expect(422)).message).toMatch(/No unpaid records found/);
    });

    it("does not create an empty schedule when nobody has a bank account in the currency", async () => {
      const before = await h.prisma.paymentSchedule.count();
      const res = await generate({ ...base, currency: "EUR" }).expect(422);
      expect(f.err(res).message).toBeTruthy();
      expect(await h.prisma.paymentSchedule.count()).toBe(before);
    });
  });

  describe("safeguards: nothing is paid until the bank says so", () => {
    it("downloading the bank CSV does NOT mark anyone paid; it has the 13 documented columns and records the download", async () => {
      const out = (await csv(usd.id).expect(200)).body;
      expect(out.headers).toEqual(["Transaction_Type", "Beneficiary", "Currency", "Credit_Account", "transaction_date", "Amount", "Debit_Account", "Company_Name", "Batch_Reference", "Transaction_Id", "Bank_Code", "Bank", "Branch_Code"]);
      expect(out.rows).toHaveLength(2);
      expect(out.rows[0].slice(0, 3)).toEqual(["CREDIT", expect.any(String), "USD"]);
      expect(out.rows[0][5]).toBe("499.43");
      expect(out.rows[0][4]).toBe(f.today);
      expect(out.rows[0][8]).toBe(String(batchNo));
      expect(out.rows[0][9]).toBe(`${batchNo}-USD-1`);
      expect(out.csv.split(/\r?\n/)[0]).toBe(out.headers.join(","));
      expect(out.message).toBe("Downloading the CSV doesn't mark growers as paid.");
      expect((await linesOf(usd.id)).every((l) => l.status === "PENDING")).toBe(true);
      expect(await scheduleOf(usd.id)).toMatchObject({ status: "GENERATED", csvDownloads: 1 });
      expect(await kinds(usd.id)).toEqual(["SCHEDULE_GENERATED", "CSV_DOWNLOADED"]);
      expect(await h.prisma.auditLog.count({ where: { action: "payments.export", entityId: usd.id } })).toBe(1);
    });

    it("the CloudPay MOCK submits but never marks anything paid, and says nothing was sent", async () => {
      const out = (await cloudpay(usd.id).expect(200)).body;
      expect(out.submitted).toBe(2);
      expect(out.message).toContain("nothing was sent to any bank");
      expect((await linesOf(usd.id)).map((l) => l.status)).toEqual(["SUBMITTED", "SUBMITTED"]);
      expect((await scheduleOf(usd.id)).status).toBe("SUBMITTED");
      const mock = (await h.prisma.paymentTransaction.findMany({ where: { scheduleId: usd.id, kind: "CLOUDPAY_SUBMITTED_MOCK" } })).map((t) => t.note);
      expect(mock).toHaveLength(2);
      expect(mock.every((n) => n.includes("MOCK"))).toBe(true);
      expect(await h.prisma.paymentScheduleLine.count({ where: { status: "PAID" } })).toBe(0); // across the whole database
    });

    it("a confirmation needs a reference and the EXACT amount; only then is the line PAID, and the sale learns its payment reference", async () => {
      expect(f.err(await confirm(line60.id, "", "499.43").expect(422)).message).toMatch(/reference is required/);
      expect(f.err(await confirm(line60.id, "BANK-REF-1", "499.42").expect(422)).message).toMatch(/does not match the scheduled amount 499.43/);
      expect(f.err(await confirm(line60.id, "BANK-REF-1", "abc").expect(422)).message).toMatch(/decimal/);
      expect((await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: line60.id } })).status).toBe("SUBMITTED");

      const paid = (await confirm(line60.id, "BANK-REF-1", "499.43").expect(200)).body;
      expect(paid).toMatchObject({ status: "PAID", confirmationRef: "BANK-REF-1" });
      expect((await scheduleOf(usd.id)).status).toBe("PARTIALLY_PAID");
      expect((await h.prisma.sale.findFirstOrThrow({ where: { growerNo: "V100060", payBatchNo: batchNo } })).usdPaymentRef).toBe("BANK-REF-1");
      expect(await kinds(usd.id)).toContain("CONFIRMED");
      expect(await h.prisma.auditLog.count({ where: { action: "payments.confirm-payment", entityId: line60.id } })).toBe(1);
    });

    it("a reference proves ONE payment; a paid line cannot be confirmed twice; paying the last line completes the schedule", async () => {
      expect(f.err(await confirm(line61.id, "BANK-REF-1", "342.64").expect(422)).message).toMatch(/already been used/);
      expect(f.err(await confirm(line60.id, "BANK-REF-9", "499.43").expect(422)).message).toMatch(/already confirmed/);
      await confirm(line61.id, "BANK-REF-2", "342.64").expect(200);
      expect((await scheduleOf(usd.id)).status).toBe("PAID");
      expect(await h.prisma.paymentTransaction.count({ where: { scheduleId: usd.id, kind: "CONFIRMED" } })).toBe(2);
    });

    it("a confirmed payment cannot be marked failed", async () => {
      expect(f.err(await failure(line60.id, "oops").expect(422)).message).toMatch(/cannot be marked failed/);
      expect((await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: line60.id } })).status).toBe("PAID");
    });
  });

  describe("failures and retries on a schedule of their own", () => {
    let zwl: { id: string };
    let zwlLine: { id: string; transactionId: string };

    it("a failure is a new history row, the line can be retried, and history only ever grows", async () => {
      zwl = await h.prisma.paymentSchedule.findFirstOrThrow({ where: { payBatchNo: batchNo, currency: "ZWL" } });
      zwlLine = (await linesOf(zwl.id))[0]!;
      expect(f.err(await failure(zwlLine.id, "").expect(422)).message).toMatch(/reason is required/);
      await failure(zwlLine.id, "Account closed").expect(200);
      expect(await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: zwlLine.id } })).toMatchObject({ status: "FAILED", failureReason: "Account closed" });
      expect((await scheduleOf(zwl.id)).status).toBe("FAILED");
      const before = await h.prisma.paymentTransaction.count({ where: { scheduleId: zwl.id } });
      await cloudpay(zwl.id).expect(200); // retry the failed line
      expect(await h.prisma.paymentTransaction.count({ where: { scheduleId: zwl.id } })).toBeGreaterThan(before);
      expect((await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: zwlLine.id } })).status).toBe("SUBMITTED");
      expect((await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: zwlLine.id } })).failureReason).toBeNull();
      expect(await h.prisma.auditLog.count({ where: { action: "payments.record-failure", entityId: zwlLine.id } })).toBe(1);
    });

    it("a schedule with nothing left to submit says so", async () => {
      expect(f.err(await cloudpay(usd.id).expect(422)).message).toMatch(/no unpaid lines/);
    });

    it("when every line of a schedule failed, the same pay batch can be scheduled again: the new schedule has its own reference, the old one stays as history", async () => {
      await failure(zwlLine.id, "Bank rejected the file").expect(200);
      expect((await scheduleOf(zwl.id)).status).toBe("FAILED");
      const again = (await generate({ ...base, currency: "ZWL" }).expect(201)).body;
      expect(again.schedules[0]).toMatchObject({ ref: `PSCH-${batchNo}-ZWL-R2`, status: "GENERATED" });
      expect(again.schedules[0].csvFilename).toBe(`payment_schedule_${batchNo}_ZWL_r2.csv`);
      const newLine = (await linesOf(again.schedules[0].id))[0]!;
      expect(newLine.transactionId).toBe(`${batchNo}-ZWL-R2-1`);
      expect(newLine.transactionId).not.toBe(zwlLine.transactionId);
      expect(await h.prisma.paymentSchedule.count({ where: { payBatchNo: batchNo, currency: "ZWL" } })).toBe(2);
      expect(await h.prisma.paymentSchedule.count({ where: { payBatchNo: batchNo, currency: "ZWL", status: { not: "FAILED" } } })).toBe(1); // one live schedule
      expect((await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: zwlLine.id } })).status).toBe("FAILED"); // the failed history is untouched
      expect(f.err(await generate({ ...base, currency: "ZWL" }).expect(422)).message).toMatch(/already exists \(PSCH-\d+-ZWL-R2\)/);
    });
  });

  describe("who may do what", () => {
    it("export, mock submission and confirmation are separate permissions", async () => {
      const dps = await f.as("data-processing-supervisor");
      await confirm(line60.id, "R1", "499.43", dps).expect(403);
      await csv(usd.id, await f.as("data-clerk")).expect(403);
      await cloudpay(usd.id, await f.as("receiving-clerk")).expect(403);
      await failure(line60.id, "x y z", dps).expect(403);
      expect((await f.get(await f.as("receiving-clerk"), "/erp/payments/snapshot").expect(200)).body).toEqual({ schedules: [], lines: [], transactions: [] }); // never refused, just empty
      await h.http().get(`${API}/erp/payments/snapshot`).expect(401);
    });

    it("full bank account numbers are shown only to staff who handle payments, and are never written to the audit trail", async () => {
      const full = (await f.get(accounts, "/erp/payments/snapshot").expect(200)).body;
      const fullLine = full.lines.find((l: { growerNo: string; scheduleId: string }) => l.growerNo === "V100060" && l.scheduleId === usd.id);
      expect(fullLine.creditAccount).toMatch(/^\d{6,}$/);
      const supervisor = await f.as("supervisor"); // may view payments, does not handle them
      const masked = (await f.get(supervisor, "/erp/payments/snapshot").expect(200)).body;
      const maskedLine = masked.lines.find((l: { id: string }) => l.id === fullLine.id);
      expect(maskedLine.creditAccount).not.toBe(fullLine.creditAccount);
      expect(JSON.stringify(masked)).not.toContain(fullLine.creditAccount);
      const audits = JSON.stringify(await h.prisma.auditLog.findMany({ where: { action: { startsWith: "payments." } } }));
      expect(audits).not.toContain(fullLine.creditAccount);
    });
  });

  describe("history is append-only", () => {
    it("a payment transaction can be neither changed nor deleted (trigger), and a payment reference can be used only once (unique index)", async () => {
      const t = await h.prisma.paymentTransaction.findFirstOrThrow();
      await expect(h.prisma.$executeRawUnsafe(`UPDATE payment_transactions SET note = 'edited' WHERE id = '${t.id}'`)).rejects.toThrow();
      await expect(h.prisma.$executeRawUnsafe(`DELETE FROM payment_transactions WHERE id = '${t.id}'`)).rejects.toThrow();
      await expect(h.prisma.paymentScheduleLine.update({ where: { id: line61.id }, data: { confirmationRef: "BANK-REF-1" } })).rejects.toThrow();
    });
  });

  describe("races", () => {
    it("two accountants press Generate for the same batch at once: one schedule, the other is told it exists", async () => {
      const s = await newProcessedBatch();
      const [x, y] = await Promise.all([generate({ ...base, batchNo: s.payBatchNo }), generate({ ...base, batchNo: s.payBatchNo })]);
      expect([x.status, y.status].sort()).toEqual([201, 422]);
      expect(await h.prisma.paymentSchedule.count({ where: { payBatchNo: s.payBatchNo, currency: "USD" } })).toBe(1);
    });

    it("two confirmations of the same line at once: one is recorded, the other is refused, one history row", async () => {
      const s = await newProcessedBatch();
      const sch = (await generate({ ...base, batchNo: s.payBatchNo }).expect(201)).body.schedules[0];
      const line = (await linesOf(sch.id))[0]!;
      const amount = money(Number(line.amountCents));
      const [x, y] = await Promise.all([confirm(line.id, "RACE-A", amount), confirm(line.id, "RACE-B", amount)]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.paymentTransaction.count({ where: { lineId: line.id, kind: "CONFIRMED" } })).toBe(1);
      expect(await h.prisma.paymentScheduleLine.count({ where: { id: line.id, status: "PAID" } })).toBe(1);
    });

    it("the same reference on two different lines at once: only one line is paid with it", async () => {
      const s = await newProcessedBatch();
      const sch = (await generate({ ...base, batchNo: s.payBatchNo }).expect(201)).body.schedules[0];
      const [a, b] = await linesOf(sch.id);
      const [x, y] = await Promise.all([confirm(a!.id, "SHARED-REF", money(Number(a!.amountCents))), confirm(b!.id, "SHARED-REF", money(Number(b!.amountCents)))]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.paymentScheduleLine.count({ where: { confirmationRef: "SHARED-REF" } })).toBe(1);
    });

    it("a confirmation and a failure for the same line at once: the bank's confirmation always ends up recorded, a failure is never recorded over a payment, and the schedule status follows the lines", async () => {
      const s = await newProcessedBatch();
      const sch = (await generate({ ...base, batchNo: s.payBatchNo }).expect(201)).body.schedules[0];
      const line = (await linesOf(sch.id))[0]!;
      const [c, fl] = await Promise.all([confirm(line.id, "RACE-C", money(Number(line.amountCents))), failure(line.id, "Bank rejected it")]);
      // Either the failure ran first (then the later confirmation PAID the failed line, as the bank said) or the confirmation ran first (then the failure is refused).
      expect(c.status).toBe(200);
      expect([200, 422]).toContain(fl.status);
      expect((await h.prisma.paymentScheduleLine.findUniqueOrThrow({ where: { id: line.id } })).status).toBe("PAID");
      const history = (await h.prisma.paymentTransaction.findMany({ where: { lineId: line.id }, orderBy: { at: "asc" } })).map((t) => t.kind);
      expect(history.filter((k) => k === "CONFIRMED")).toHaveLength(1);
      if (fl.status === 200) expect(history).toEqual(["FAILED", "CONFIRMED"]);
      else expect(history).toEqual(["CONFIRMED"]);
      const lines = await linesOf(sch.id);
      expect((await scheduleOf(sch.id)).status).toBe(lines.every((l) => l.status === "PAID") ? "PAID" : "PARTIALLY_PAID");
    });
  });

  /**
   * Brings two more growers' sales to Processed under a NEW pay batch, so a race starts from unpaid lines. Uses fresh growers with a
   * USD bank account each; the deduction run takes whatever is Balanced, which is only these two sales by now.
   */
  async function newProcessedBatch(): Promise<{ payBatchNo: number }> {
    const dps = await f.as("data-processing-supervisor");
    for (let i = 0; i < 2; i++) {
      const growerNo = await f.newGrower();
      await h.prisma.growerBankAccount.create({ data: { id: `gba-${growerNo}`, growerNo, bankName: "Demo Bank A", bankCode: "DBA", branchCode: "001", accountNo: `41${growerNo.slice(1)}01`, accountName: `Test ${growerNo}`, currency: "USD", isDemo: true } });
      const r = await f.receive({ growerNo, bales: 1 });
      await f.setMasses(r.gdnId, [100]);
      const tickets = await f.confirmTickets(r);
      const lay = await f.lay(tickets, 5);
      await f.captureAll(tickets, [200]);
      await f.postBatch(lay.batchRefNo, tickets, [200]);
      await f.post(dps, `/erp/sales/${lay.saleId}/balance`).expect(200);
    }
    const run = (await f.post(dps, "/erp/deductions/process", { sellingPointId: "EL" }).expect(200)).body;
    return { payBatchNo: run.payBatchNo };
  }
});
