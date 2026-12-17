import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow, dayBefore } from "./erp-flow.helpers";

/**
 * Internal ERP — stop orders and deductions (Phase 8, Manual 07) on a real database. THIS MOVES MONEY, so these are the deepest
 * tests of the project. Ports apps/web/src/mock/domain/stop-orders.test.ts (the documented $173.11 reconciliation, 11 lines, pay
 * batch (1001 in the manual; a fresh database numbers from 1), net $499.43 / $342.64, the order 1→5 within a sale, the refusals in order) and adds what the mock could not show:
 *  - the whole run is ONE transaction: a failure on the second sale leaves the first Balanced and every debt untouched;
 *  - only one run at a time, and never beside a TIMB import (one advisory lock): two runs never process a sale twice;
 *  - posted deduction lines refuse update and delete (database trigger).
 *
 * The run processes EVERY Balanced sale of the selling point, so each test brings its own sales to Balanced and asserts on those.
 * Floor charges are the illustrative per-grower amounts (UQ-05): the documented growers V100060 / V100061 have them, fresh growers
 * get amounts written by the test.
 */
describeDb("ERP deductions API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let dps: string;

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_005_001, growerBase: 300_000 });
    await f.setSaleDate();
    dps = await f.as("data-processing-supervisor");
  });
  afterAll(async () => {
    await h?.close();
  });

  const run = (token = dps) => f.post(token, "/erp/deductions/process", { sellingPointId: "EL" });
  const checklist = (token = dps) => f.get(token, "/erp/deductions/checklist?sellingPointId=EL");
  const sums = (xs: Array<{ amountCents: number }>) => xs.reduce((a, d) => a + d.amountCents, 0);
  const linesOf = (saleId: string) => h.prisma.deduction.findMany({ where: { saleId }, orderBy: [{ createdAt: "asc" }, { sequence: "asc" }] });
  const saleOf = (id: string) => h.prisma.sale.findUniqueOrThrow({ where: { id } });

  /** A fresh grower with floor-charge amounts for the first charges (in order), a Balanced sale of `bales` bales, and the prices given. */
  const chargedSale = async (chargeAmounts: number[], opts: { bales?: number; prices?: number[]; masses?: number[] } = {}) => {
    const growerNo = await f.newGrower();
    const charges = await h.prisma.growerCharge.findMany({ where: { active: true }, orderBy: { order: "asc" } });
    for (const [i, cents] of chargeAmounts.entries()) await h.prisma.growerChargeAmount.create({ data: { chargeCode: charges[i]!.code, growerNo, amountCents: cents } });
    const r = await f.receive({ growerNo, bales: opts.bales ?? 1 });
    if (opts.masses) await f.setMasses(r.gdnId, opts.masses);
    const tickets = await f.confirmTickets(r);
    const lay = await f.lay(tickets, 3);
    const prices = opts.prices ?? [200];
    await f.captureAll(tickets, prices);
    await f.postBatch(lay.batchRefNo, tickets, prices);
    await f.post(dps, `/erp/sales/${lay.saleId}/balance`).expect(200);
    return { charges, ...r, tickets, ...lay };
  };

  describe("before anything is balanced", () => {
    it("says so plainly when there is nothing to process", async () => {
      await f.startOfDay();
      const res = await run().expect(422);
      expect(f.err(res).message).toMatch(/no Balanced sales/);
      expect(await h.prisma.payBatch.count()).toBe(0);
    });

    it("needs deductions.process: a data clerk and accounts cannot run it or add a debt; viewing needs deductions.view", async () => {
      await run(await f.as("data-clerk")).expect(403);
      await run(await f.as("accounts")).expect(403);
      await f.post(await f.as("data-clerk"), "/erp/deductions/internal-invoices", { growerNo: "V100060", creditorCode: "00050", description: "x", amount: "1" }).expect(403);
      await checklist(await f.as("receiving-clerk")).expect(403);
      await h.http().post(`${API}/erp/deductions/process`).send({ sellingPointId: "EL" }).expect(401);
      await f.get(await f.as("accounts"), "/erp/deductions/snapshot").expect(200);
    });
  });

  describe("the documented sale day: $173.11 over 11 lines", () => {
    let batchNo = 0;
    let day: Awaited<ReturnType<typeof f.documentedDay>>;
    let result: { payBatchNo: number; sales: Array<{ growerNo: string; grossCents: number; totalCents: number; netCents: number; capped: boolean; lines: Array<{ sequence: number; source: string }> }>; warnings: string[]; message: string };

    it("the checklist previews the numbers the run will post, and a missing stop-order file is only advice", async () => {
      day = await f.documentedDay();
      const noFile = (await checklist().expect(200)).body;
      expect(noFile.stopOrderFileImported).toBe(false);
      expect(noFile.blockers).toEqual([]);
      await f.importStopOrder().then((r) => expect(r.status).toBe(201));
      const check = (await checklist().expect(200)).body;
      expect(check.blockers).toEqual([]);
      expect(check.balancedSaleIds).toHaveLength(2);
      expect(check.stopOrderFileImported).toBe(true);
      expect(check.totals).toEqual({ grossCents: 62573 + 38945, deductionsCents: 17311, netCents: 62573 + 38945 - 17311 });
      expect(await h.prisma.deduction.count()).toBe(0); // a checklist writes nothing
    });

    it("processing posts exactly 11 lines totalling $173.11 under the run's pay batch, and each sale becomes Processed", async () => {
      result = (await run().expect(200)).body;
      // The manual shows pay batch 1001; a fresh database numbers from 1 (the first number is a setting nobody has asked for yet).
      batchNo = result.payBatchNo;
      expect(batchNo).toBe(1);
      expect(result.message).toBe(`Stop Order Processing complete: 2 sales processed, pay batch ${batchNo}.`);
      const all = await h.prisma.deduction.findMany();
      expect(all).toHaveLength(11);
      expect(sums(all)).toBe(17311);
      expect(sums(all.filter((d) => d.source === "GROWER_CHARGE"))).toBe(12311);
      expect(sums(all.filter((d) => d.source === "TIMB_STOP_ORDER"))).toBe(5000);
      const batch = await h.prisma.payBatch.findUniqueOrThrow({ where: { no: batchNo }, include: { sales: { select: { id: true } } } });
      expect(batch.sales.map((s) => s.id).sort()).toEqual([day.v60.saleId, day.v61.saleId].sort());
      expect(batch.saleDate.toISOString().slice(0, 10)).toBe(f.today);
      for (const s of [day.v60, day.v61]) expect(await saleOf(s.saleId)).toMatchObject({ status: "PROCESSED", payBatchNo: batchNo });
      expect((await saleOf(day.v60.saleId)).processedAt).not.toBeNull();
    });

    it("net payouts are exact to the cent: V100060 $499.43, V100061 $342.64", async () => {
      const v60 = result.sales.find((s) => s.growerNo === "V100060")!;
      const v61 = result.sales.find((s) => s.growerNo === "V100061")!;
      expect([v60.grossCents, v60.totalCents, v60.netCents]).toEqual([62573, 12630, 49943]);
      expect([v61.grossCents, v61.totalCents, v61.netCents]).toEqual([38945, 4681, 34264]);
      expect(v60.capped || v61.capped).toBe(false);
    });

    it("deductions come in the documented order 1→5, the stop order last, and the stop order records what was paid", async () => {
      const v60 = await linesOf(day.v60.saleId);
      const seqs = v60.map((d) => d.sequence);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(v60.at(-1)).toMatchObject({ source: "TIMB_STOP_ORDER", sequence: 5, creditorCode: "00050", amountCents: 5000 });
      expect(v60.map((d) => d.payBatchNo)).toEqual(Array(v60.length).fill(batchNo));
      expect((await h.prisma.stopOrder.findFirstOrThrow({ where: { growerNo: "V100060" } })).paidAmountCents).toBe(5000);
      expect(await h.prisma.deduction.count({ where: { growerNo: "V100061", source: "TIMB_STOP_ORDER" } })).toBe(0);
    });

    it("every sale and the run itself are audited", async () => {
      expect(await h.prisma.auditLog.count({ where: { action: "sales.process" } })).toBe(2);
      const run = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "deductions.process" } });
      expect(run.entityId).toBe(String(batchNo));
      expect(run.reason).toBe("2 sale(s) processed");
    });

    it("the snapshot reconciles to the same figures (what the Deductions dashboard reads)", async () => {
      const snap = (await f.get(await f.as("accounts"), "/erp/deductions/snapshot").expect(200)).body;
      expect(snap.deductions).toHaveLength(11);
      expect(sums(snap.deductions)).toBe(17311);
      expect(new Set(snap.deductions.map((d: { creditorCode: string }) => d.creditorCode)).size).toBe(6);
      expect(new Set(snap.deductions.map((d: { growerNo: string }) => d.growerNo)).size).toBe(2);
      expect(snap.payBatches[0]).toMatchObject({ no: batchNo });
    });

    it("cannot run twice: the second run finds nothing Balanced and posts nothing", async () => {
      const again = await run().expect(422);
      expect(f.err(again).message).toMatch(/no Balanced sales/);
      expect(await h.prisma.deduction.count()).toBe(11);
      expect(await h.prisma.payBatch.count()).toBe(1);
    });
  });

  describe("the rules of the run", () => {
    it("internal invoices (2) and merchant loans (3) come between floor charges (1) and stop orders (5), and they settle", async () => {
      const s = await chargedSale([1000, 500], { prices: [300], masses: [100] }); // gross 30000
      await f.post(dps, "/erp/deductions/internal-invoices", { growerNo: s.growerNo, creditorCode: "00061", description: "Inputs", amount: "10.00" }).expect(201);
      await f.post(dps, "/erp/deductions/merchant-loans", { growerNo: s.growerNo, creditorCode: "00061", balance: "20.00" }).expect(201);
      await h.prisma.stopOrder.create({ data: { timbFile: `EL_stoporders_${f.today.replace(/-/g, "")}.txt`, fileDate: new Date(`${f.today}T00:00:00.000Z`), growerNo: s.growerNo, creditorCode: "00050", stopOrderNo: 1, amount1Cents: 700, amount2Cents: 0, amount3Cents: 0, priority: 1, recType: "06", percent: 0, season: 2026 } });
      await run().expect(200);
      const lines = await linesOf(s.saleId);
      expect(lines.map((d) => d.sequence)).toEqual([1, 1, 2, 3, 5]);
      expect(sums(lines)).toBe(1000 + 500 + 1000 + 2000 + 700);
      expect((await h.prisma.internalInvoice.findFirstOrThrow({ where: { growerNo: s.growerNo } })).status).toBe("SETTLED");
      expect((await h.prisma.merchantLoan.findFirstOrThrow({ where: { growerNo: s.growerNo } })).status).toBe("SETTLED");
    });

    it("processes without the stop order when no file was imported, and says nothing was deducted for a stop order of another day (STOP_NOT_DEDUCTED)", async () => {
      const plain = await chargedSale([800], { prices: [250], masses: [100] });
      const other = await chargedSale([600], { prices: [250], masses: [100] });
      const yesterday = dayBefore(f.today);
      await h.prisma.stopOrder.create({ data: { timbFile: `EL_stoporders_${yesterday.replace(/-/g, "")}.txt`, fileDate: new Date(`${yesterday}T00:00:00.000Z`), growerNo: other.growerNo, creditorCode: "00050", stopOrderNo: 1, amount1Cents: 900, amount2Cents: 0, amount3Cents: 0, priority: 1, recType: "06", percent: 0, season: 2026 } });
      const res = (await run().expect(200)).body;
      expect(sums(await linesOf(plain.saleId))).toBe(800);
      expect((await linesOf(other.saleId)).some((d) => d.source === "TIMB_STOP_ORDER")).toBe(false);
      expect((await h.prisma.stopOrder.findFirstOrThrow({ where: { growerNo: other.growerNo } })).paidAmountCents).toBe(0);
      expect(res.warnings.join(" ")).toContain("Stop order not deducted");
      expect(res.warnings.join(" ")).toContain(`EL_stoporders_${yesterday.replace(/-/g, "")}.txt`);
    });

    it("limits deductions to the sale value and flags it (UQ-22)", async () => {
      const s = await chargedSale([], { prices: [100], masses: [50] }); // gross 5000
      await f.post(dps, "/erp/deductions/internal-invoices", { growerNo: s.growerNo, creditorCode: "00061", description: "Huge invoice", amount: "9999.00" }).expect(201);
      const res = (await run().expect(200)).body;
      const sale = res.sales.find((x: { growerNo: string }) => x.growerNo === s.growerNo);
      expect(sale).toMatchObject({ capped: true, netCents: 0, totalCents: sale.grossCents, grossCents: 5000 });
      expect(res.warnings.join(" ")).toContain("UQ-22");
      expect(sums(await linesOf(s.saleId))).toBe(5000); // never more than the grower is owed
      // what could not be taken stays owed: the invoice is not SETTLED
      expect((await h.prisma.internalInvoice.findFirstOrThrow({ where: { growerNo: s.growerNo } })).status).not.toBe("SETTLED");
    });

    it("a settled debt is taken once: running again takes nothing more from it", async () => {
      const first = await chargedSale([], { prices: [200], masses: [100] });
      await f.post(dps, "/erp/deductions/internal-invoices", { growerNo: first.growerNo, creditorCode: "00061", description: "Once", amount: "15.00" }).expect(201);
      await run().expect(200);
      expect(sums(await linesOf(first.saleId))).toBe(1500);
      expect((await h.prisma.internalInvoice.findFirstOrThrow({ where: { growerNo: first.growerNo } })).status).toBe("SETTLED");
      await run().expect(422); // nothing Balanced is left, so nothing is taken again
      expect(sums(await linesOf(first.saleId))).toBe(1500);
    });

    it("is blocked by a pending approval and processes nothing; it works again once the request is withdrawn", async () => {
      const s = await chargedSale([400], { prices: [200], masses: [100] });
      const requested = (await f.post(dps, `/erp/sales/${s.saleId}/reverse`, { reason: "Wrong grade captured" }).expect(200)).body.approval.id as string;
      const blocked = await run().expect(422);
      expect(f.err(blocked).message).toBe("There are :: 1 :: Pending Approvals. Approve them first.");
      expect(await saleOf(s.saleId)).toMatchObject({ status: "BALANCED", payBatchNo: null });
      expect(await linesOf(s.saleId)).toHaveLength(0);
      await f.post(dps, `/erp/approvals/${requested}/cancel`).expect(200);
      await run().expect(200);
      expect((await saleOf(s.saleId)).status).toBe("PROCESSED");
    });

    it("is blocked when Start of Day has no exchange rate for the sale date, and nothing is processed", async () => {
      const s = await chargedSale([400], { prices: [200], masses: [100] });
      const sod = await h.prisma.startOfDay.findMany();
      await h.prisma.startOfDay.deleteMany({});
      try {
        const res = await run().expect(422);
        expect(f.err(res).message).toBe("Exchange rate is not set for this sale. Post Start of Day for the sale date.");
        expect((await saleOf(s.saleId)).status).toBe("BALANCED");
      } finally {
        await h.prisma.startOfDay.createMany({ data: sod });
      }
      await run().expect(200);
    });
  });

  describe("all or nothing", () => {
    it("a failure on the second sale rolls the whole run back: the first sale is still Balanced, no line, no pay batch, no debt touched", async () => {
      const a = await chargedSale([700], { prices: [200], masses: [100] });
      const b = await chargedSale([300], { prices: [200], masses: [100] });
      await f.post(dps, "/erp/deductions/internal-invoices", { growerNo: a.growerNo, creditorCode: "00061", description: "Inputs", amount: "5.00" }).expect(201);
      await h.prisma.stopOrder.create({ data: { timbFile: `EL_stoporders_${f.today.replace(/-/g, "")}.txt`, fileDate: new Date(`${f.today}T00:00:00.000Z`), growerNo: a.growerNo, creditorCode: "00050", stopOrderNo: 1, amount1Cents: 250, amount2Cents: 0, amount3Cents: 0, priority: 1, recType: "06", percent: 0, season: 2026 } });
      const batchesBefore = await h.prisma.payBatch.count();
      // a test-only trigger makes the update of the SECOND sale fail, after the first one was fully processed inside the transaction
      await h.prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_sale() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'test failure on %', NEW.id; END; $$ LANGUAGE plpgsql`);
      await h.prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_sale_trg BEFORE UPDATE ON sales FOR EACH ROW WHEN (NEW.id = '${b.saleId}' AND NEW.status = 'PROCESSED') EXECUTE FUNCTION test_fail_sale()`);
      try {
        await run().expect(500);
        for (const s of [a, b]) expect(await saleOf(s.saleId)).toMatchObject({ status: "BALANCED", payBatchNo: null });
        expect(await linesOf(a.saleId)).toHaveLength(0);
        expect(await h.prisma.payBatch.count()).toBe(batchesBefore);
        expect((await h.prisma.stopOrder.findFirstOrThrow({ where: { growerNo: a.growerNo } })).paidAmountCents).toBe(0);
        expect((await h.prisma.internalInvoice.findFirstOrThrow({ where: { growerNo: a.growerNo } })).status).toBe("OPEN");
        expect(await h.prisma.auditLog.count({ where: { action: "sales.process", entityId: { in: [a.saleId, b.saleId] } } })).toBe(0);
      } finally {
        await h.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_sale_trg ON sales`);
        await h.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_fail_sale()`);
      }
      // …and once the fault is gone the same run succeeds, with the pay batch number the failed run did not use up
      const ok = (await run().expect(200)).body;
      expect(ok.payBatchNo).toBe((await h.prisma.payBatch.findFirstOrThrow({ orderBy: { no: "desc" } })).no);
      expect(sums(await linesOf(a.saleId))).toBe(700 + 500 + 250);
    });
  });

  describe("one run at a time", () => {
    it("two runs pressed at the same moment: one processes the sales, the other finds nothing left, and no sale is processed twice", async () => {
      const s = await chargedSale([900], { prices: [200], masses: [100] });
      const batchesBefore = await h.prisma.payBatch.count();
      const [x, y] = await Promise.all([run(), run()]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.payBatch.count()).toBe(batchesBefore + 1);
      expect(await linesOf(s.saleId)).toHaveLength(1);
      expect(await h.prisma.auditLog.count({ where: { action: "sales.process", entityId: s.saleId } })).toBe(1);
    });

    it("a run and a TIMB stop-order import at the same moment never leave a stop order paid more than it was deducted", async () => {
      const s = await chargedSale([], { prices: [300], masses: [100] });
      await h.prisma.grower.update({ where: { growerNo: s.growerNo }, data: {} });
      const header = "stop_order_no,grower_no,creditor_code,creditor_name,amount_1,amount_2,amount_3,priority,rec_type,percent";
      const line = `1,${s.growerNo},00050,Creditor,25.00,0,0,1,06,0`;
      const file = `${header}\n${line}\n`;
      const first = await f.importStopOrder(f.today, file);
      expect(first.body.ok).toBe(true); // the line exists, unpaid
      const [imp, proc] = await Promise.all([f.importStopOrder(f.today, file), run()]);
      expect([imp.status, proc.status]).toEqual([201, 200]);
      const deducted = sums((await linesOf(s.saleId)).filter((d) => d.source === "TIMB_STOP_ORDER"));
      const paid = (await h.prisma.stopOrder.findMany({ where: { growerNo: s.growerNo } })).reduce((a, so) => a + so.paidAmountCents, 0);
      expect(paid).toBe(deducted); // whichever came first, what was deducted is exactly what the stop order records as paid
      expect(deducted).toBe(2500);
    });
  });

  describe("posted lines are history", () => {
    it("a deduction line can be neither changed nor deleted, even by someone with database access (trigger)", async () => {
      const line = await h.prisma.deduction.findFirstOrThrow();
      await expect(h.prisma.$executeRawUnsafe(`UPDATE deductions SET "amountCents" = 1 WHERE id = '${line.id}'`)).rejects.toThrow();
      await expect(h.prisma.$executeRawUnsafe(`DELETE FROM deductions WHERE id = '${line.id}'`)).rejects.toThrow();
      expect((await h.prisma.deduction.findUniqueOrThrow({ where: { id: line.id } })).amountCents).toBe(line.amountCents);
    });
  });

  describe("supporting records", () => {
    it("an internal invoice and a merchant loan need a real grower, a real creditor and a positive amount", async () => {
      const bad = (body: object) => f.post(dps, "/erp/deductions/internal-invoices", body);
      expect(f.err(await bad({ growerNo: "V999999", creditorCode: "00061", description: "x", amount: "10" }).expect(422)).details?.key).toBe("GROWER_INVALID");
      expect(f.err(await bad({ growerNo: "V100060", creditorCode: "99999", description: "x", amount: "10" }).expect(422)).message).toBe("Creditor 99999 not found");
      for (const amount of ["0", "-5", "abc"]) expect(f.err(await bad({ growerNo: "V100060", creditorCode: "00061", description: "x", amount }).expect(422)).message).toBeTruthy();
      const loan = await f.post(dps, "/erp/deductions/merchant-loans", { growerNo: "v100060", creditorCode: "00061", balance: "120.00" }).expect(201);
      expect(loan.body).toMatchObject({ growerNo: "V100060", balanceCents: 12000, status: "OPEN" });
      expect(await h.prisma.auditLog.count({ where: { action: "merchant-loan.create", entityId: loan.body.id } })).toBe(1);
    });

    it("a floor charge can be renamed, reordered and switched off — its formula is not configurable (UQ-05)", async () => {
      const charge = await h.prisma.growerCharge.findFirstOrThrow({ orderBy: { order: "asc" } });
      const res = await f.put(dps, `/erp/deductions/grower-charges/${charge.code}`, { name: "Renamed levy", order: charge.order, active: true }).expect(200);
      expect(res.body.name).toBe("Renamed levy");
      expect((await h.prisma.creditor.findUniqueOrThrow({ where: { code: charge.creditorCode } })).name).toBe("Renamed levy");
      await f.put(dps, `/erp/deductions/grower-charges/${charge.code}`, { name: " ", order: 1, active: true }).expect(422);
      await f.put(dps, "/erp/deductions/grower-charges/NOPE", { name: "x", order: 1, active: true }).expect(422);
      await f.put(dps, `/erp/deductions/grower-charges/${charge.code}`, { name: charge.name, order: charge.order, active: charge.active }).expect(200);
    });
  });
});
