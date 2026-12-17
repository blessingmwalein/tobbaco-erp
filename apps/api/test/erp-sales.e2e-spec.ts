import { ticketValueCents } from "@tobacco/shared";
import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow } from "./erp-flow.helpers";

/**
 * Internal ERP — sales balancing, release and approvals (Phase 7, Manual 06 Step 5) on a real database. Ports
 * apps/web/src/mock/domain/{sales,approvals}.test.ts (same verbatim refusals, same order of checks) and adds what the mock could
 * not show: balancing re-runs every check on the server with the sale row locked, a capture cannot slip in after (or during) the
 * balance, and an approval and the reversal it authorises commit together, once, even if two approvers decide at the same moment.
 */
describeDb("ERP sales and approvals API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let clerk: string;
  let dps: string;
  let approver: string;

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_004_001 });
    await f.setSaleDate();
    [clerk, dps, approver] = await Promise.all([f.as("data-clerk"), f.as("data-processing-supervisor"), f.as("supervisor")]);
  });
  afterAll(async () => {
    await h?.close();
  });

  const preview = async (saleId: string) => (await f.get(dps, `/erp/sales/${saleId}/balance-preview`).expect(200)).body;
  const balance = (saleId: string, token = dps) => f.post(token, `/erp/sales/${saleId}/balance`);
  const release = (saleId: string, token = dps) => f.post(token, `/erp/sales/${saleId}/release`);
  const reverse = (saleId: string, reason: string, token = dps) => f.post(token, `/erp/sales/${saleId}/reverse`, { reason });
  const decide = (token: string, id: string, decision: "APPROVED" | "REJECTED", reason?: string) => f.post(token, `/erp/approvals/${id}/decide`, { decision, ...(reason ? { reason } : {}) });
  const saleOf = (saleId: string) => h.prisma.sale.findUniqueOrThrow({ where: { id: saleId } });
  const balesOf = (gdnId: string) => h.prisma.floorBale.findMany({ where: { deliveryNoteId: gdnId, ejected: false }, orderBy: [{ group: "asc" }, { lot: "asc" }] });

  describe("balance preview", () => {
    it("a ready sale passes every check; gross = Σ price × mass", async () => {
      const d = await f.readyToBalance({ bales: 3 });
      const p = await preview(d.saleId);
      const bales = await balesOf(d.gdnId);
      const gross = bales.reduce((sum, b, i) => sum + ticketValueCents(f.DOCUMENTED_PRICES[i]!, b.mass), 0);
      expect(p).toMatchObject({ canBalance: true, baleCount: 3, purchasedCount: 3, unsoldCount: 0, totalMassKg: bales.reduce((s, b) => s + b.mass, 0), grossValueCents: gross });
      expect(p.issues).toEqual([]);
      expect(p.checks.every((c: { passed: boolean }) => c.passed)).toBe(true);
    });

    it("lists every problem at once and blocks: missing grade, an invalid buyer grade, a captured price that differs from the batch", async () => {
      const d = await f.readyToBalance({ bales: 3 });
      const [b0, b1, b2] = await balesOf(d.gdnId);
      await h.prisma.floorBale.update({ where: { id: b0!.id }, data: { timbGrade: null } });
      await h.prisma.floorBale.update({ where: { id: b1!.id }, data: { buyerCode: "KT" } }); // KT trades 21OF / 22OF, not 11OF
      await h.prisma.floorBale.update({ where: { id: b2!.id }, data: { priceCents: 190, batchPriceCents: 195 } });
      const p = await preview(d.saleId);
      expect(p.canBalance).toBe(false);
      const byCheck = (c: string) => p.issues.filter((i: { check: string }) => i.check === c);
      expect(byCheck("classification")[0]).toMatchObject({ barcode: b0!.ticketBarcode, message: `Ticket ${b0!.ticketBarcode} is missing TIMB grade` });
      expect(byCheck("buyer-grade")[0]).toMatchObject({ barcode: b1!.ticketBarcode });
      expect(byCheck("buyer-grade")[0].message).toContain("Invalid Buyer Grade: 11OF");
      expect(byCheck("price-match")[0]).toMatchObject({ barcode: b2!.ticketBarcode, key: "BALANCE_PRICE_MISMATCH" });
      expect(byCheck("price-match")[0].message).toContain("captured 190, batch 195");
      expect(p.issues).toHaveLength(3);
      expect(p.checks.find((c: { id: string }) => c.id === "buyer").passed).toBe(true);
    });

    it("a Draft sale with an unposted batch is blocked, and nothing is silently skipped", async () => {
      const d = await f.laidDelivery({ bales: 3 });
      const p = await preview(d.saleId);
      expect(p.canBalance).toBe(false);
      expect(p.issues.some((i: { check: string; assumption?: boolean }) => i.check === "batch-posted" && i.assumption)).toBe(true);
      expect(p.issues.filter((i: { barcode?: string }) => i.barcode)).toHaveLength(12); // grade, buyer, buyer grade and price, for each of 3 bales
    });

    it("an unsold bale: a sale code with an ordinary grade is refused; with a reason grade it passes and is left out of the total", async () => {
      const d = await f.readyToBalance({ bales: 3 });
      const bales = await balesOf(d.gdnId);
      const last = bales[2]!;
      await h.prisma.floorBale.update({ where: { id: last.id }, data: { saleCode: "RO" } });
      const bad = await preview(d.saleId);
      expect(bad.issues).toHaveLength(1);
      expect(bad.issues[0]).toMatchObject({ check: "unsold-reason", key: "INVALID_REASON_REJECTED" });
      await h.prisma.floorBale.update({ where: { id: last.id }, data: { timbGrade: "X01" } });
      const ok = await preview(d.saleId);
      expect(ok.issues).toEqual([]);
      expect(ok).toMatchObject({ purchasedCount: 2, unsoldCount: 1, grossValueCents: ticketValueCents(212, bales[0]!.mass) + ticketValueCents(198, bales[1]!.mass) });
    });

    it("an unknown buyer code is reported, and a pending approval blocks balancing", async () => {
      const d = await f.readyToBalance({ bales: 2 });
      const [b0] = await balesOf(d.gdnId);
      await h.prisma.floorBale.update({ where: { id: b0!.id }, data: { buyerCode: "ZZ" } });
      expect((await preview(d.saleId)).issues.some((i: { key?: string }) => i.key === "INVALID_BUYER")).toBe(true);
      await h.prisma.floorBale.update({ where: { id: b0!.id }, data: { buyerCode: "JM" } });

      const other = await f.readyToBalance({ bales: 2 });
      await f.post(dps, "/erp/approvals", { entityType: "Sale", entityId: other.saleId, entityRef: `Salesmaster ${other.saleRefNo}`, action: "sale.reverse", reason: "test" }).expect(201);
      const p = await preview(other.saleId);
      expect(p.pendingApprovals).toBe(1);
      expect(p.canBalance).toBe(false);
    });

    it("an unknown sale is 404; viewing needs sales.view", async () => {
      await f.get(dps, "/erp/sales/nope/balance-preview").expect(404);
      await f.get(await f.as("ticket-clerk"), "/erp/sales/nope/balance-preview").expect(403);
      await h.http().get(`${API}/erp/sales/nope/balance-preview`).expect(401);
    });
  });

  describe("balancing", () => {
    it("Draft → Balanced with the audit row; a second balance is refused", async () => {
      const d = await f.readyToBalance({ bales: 3 });
      const sale = (await balance(d.saleId).expect(200)).body;
      expect(sale.status).toBe("BALANCED");
      expect(await saleOf(d.saleId)).toMatchObject({ status: "BALANCED" });
      expect((await saleOf(d.saleId)).balancedAt).not.toBeNull();
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "sales.balance", entityId: d.saleId } });
      expect(JSON.stringify(audit.previous)).toContain("DRAFT");
      expect(f.err(await balance(d.saleId).expect(422)).message).toMatch(/already processed/);
    });

    it("refuses with the first failing check's verbatim message and changes nothing", async () => {
      const d = await f.readyToBalance({ bales: 3 });
      const [, b1] = await balesOf(d.gdnId);
      await h.prisma.floorBale.update({ where: { id: b1!.id }, data: { batchPriceCents: 199 } }); // captured 198
      expect(f.err(await balance(d.saleId).expect(422)).message).toBe(`Balancing stops on a price mismatch: ticket ${b1!.ticketBarcode} captured 198, batch 199`);
      expect((await saleOf(d.saleId)).status).toBe("DRAFT");
      expect(await h.prisma.auditLog.count({ where: { action: "sales.balance", entityId: d.saleId } })).toBe(0);

      const missing = await f.laidDelivery({ bales: 2 });
      const m = f.err(await balance(missing.saleId).expect(422));
      expect(m.message).toBeTruthy();
      expect((await saleOf(missing.saleId)).status).toBe("DRAFT");
    });

    it("needs sales.balance; a floor-summary clerk and a data clerk cannot", async () => {
      const d = await f.readyToBalance({ bales: 1 });
      await balance(d.saleId, await f.as("floor-summary-clerk")).expect(403);
      await balance(d.saleId, clerk).expect(403);
      expect((await saleOf(d.saleId)).status).toBe("DRAFT");
    });

    it("two supervisors balancing the same sale at once: one balances, the other is refused, one audit row", async () => {
      const d = await f.readyToBalance({ bales: 2 });
      const [x, y] = await Promise.all([balance(d.saleId), balance(d.saleId)]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.auditLog.count({ where: { action: "sales.balance", entityId: d.saleId } })).toBe(1);
    });

    it("a capture cannot slip in beside the balance: either the price is saved and the balance is refused, or the sale balances and the capture is refused", async () => {
      for (let round = 0; round < 4; round++) {
        const d = await f.readyToBalance({ bales: 2 });
        const [capture, bal] = await Promise.all([f.post(clerk, "/erp/data-capture/buying", { barcode: d.ticketBarcodes[0], price: "999" }), balance(d.saleId)]);
        const sale = await saleOf(d.saleId);
        const bales = await balesOf(d.gdnId);
        if (sale.status === "BALANCED") {
          expect([capture.status, bal.status]).toEqual([422, 200]);
          expect(bales.every((b) => b.priceCents === b.batchPriceCents)).toBe(true); // nothing slipped in after the checks
        } else {
          expect([capture.status, bal.status]).toEqual([200, 422]);
          expect(f.err(bal).message).toMatch(/price mismatch/);
        }
      }
    });
  });

  describe("release", () => {
    it("a Draft sale cannot be released; a Balanced one can, once; accounts cannot", async () => {
      const d = await f.readyToBalance({ bales: 2 });
      expect(f.err(await release(d.saleId).expect(422)).message).toMatch(/Draft sale cannot be released/);
      await balance(d.saleId).expect(200);
      await release(d.saleId, await f.as("accounts")).expect(403);
      const released = (await release(d.saleId).expect(200)).body;
      expect(released).toMatchObject({ released: true });
      expect((await saleOf(d.saleId)).releasedAt).not.toBeNull();
      expect(f.err(await release(d.saleId).expect(422)).message).toMatch(/already released/);
    });
  });

  describe("approvals and reversal", () => {
    it("a reversal request raises a pending approval (setting: sale.reverse needs approval) and leaves the sale Balanced; a second request is refused", async () => {
      const d = await f.balancedSale({ bales: 2 });
      const res = (await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body;
      expect(res.mode).toBe("REQUESTED");
      expect(res.approval).toMatchObject({ status: "PENDING", entityType: "Sale", entityId: d.saleId, entityRef: `Salesmaster ${d.saleRefNo}`, action: "sale.reverse" });
      expect(res.approval.ref).toMatch(/^APR-\d{4}$/);
      expect((await saleOf(d.saleId)).status).toBe("BALANCED");
      expect(f.err(await reverse(d.saleId, "again").expect(422)).message).toMatch(/already a pending approval/);
      expect(await h.prisma.auditLog.count({ where: { action: "approvals.request", entityRef: res.approval.ref } })).toBe(1);
    });

    it("only Balanced sales can be reversed: a Draft is refused", async () => {
      const d = await f.readyToBalance({ bales: 1 });
      expect(f.err(await reverse(d.saleId, "Not balanced yet").expect(422)).message).toMatch(/Only a Balanced sale/);
    });

    it("the requester cannot decide their own request; another approver approves and the sale returns to Draft in the same step", async () => {
      const d = await f.balancedSale({ bales: 2 });
      const id = (await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body.approval.id as string;
      expect(f.err(await decide(dps, id, "APPROVED").expect(422)).message).toBe("You cannot approve your own request. Another approver must decide it.");
      expect((await h.prisma.approval.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");

      const done = (await decide(approver, id, "APPROVED", "Agreed").expect(200)).body;
      expect(done).toMatchObject({ status: "APPROVED", decisionReason: "Agreed" });
      const sale = await saleOf(d.saleId);
      expect(sale).toMatchObject({ status: "DRAFT", released: false });
      expect(sale.balancedAt).toBeNull();
      expect(await h.prisma.auditLog.count({ where: { entityId: d.saleId, action: "sales.reverse" } })).toBe(1);
      expect(await h.prisma.auditLog.count({ where: { entityId: id, action: "approvals.approve" } })).toBe(1);
      expect(f.err(await decide(approver, id, "REJECTED", "too late").expect(422)).message).toMatch(/already approved/);
    });

    it("rejecting needs a reason and leaves the sale untouched", async () => {
      const d = await f.balancedSale({ bales: 1 });
      const id = (await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body.approval.id as string;
      expect(f.err(await decide(approver, id, "REJECTED").expect(422)).message).toMatch(/reason is required to reject/);
      expect((await decide(approver, id, "REJECTED", "Prices are correct").expect(200)).body.status).toBe("REJECTED");
      expect((await saleOf(d.saleId)).status).toBe("BALANCED");
    });

    it("if the setting does not require approval the reversal is immediate (and still needs a reason)", async () => {
      const admin = await f.as("system-admin");
      const values = (await f.get(admin, "/erp/settings").expect(200)).body.values as Record<string, unknown>;
      await f.put(admin, "/erp/settings", { ...values, approvalRequiredFor: [] }).expect(200);
      try {
        const d = await f.balancedSale({ bales: 1 });
        await reverse(d.saleId, "").expect(422);
        expect((await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body.mode).toBe("REVERSED");
        expect((await saleOf(d.saleId)).status).toBe("DRAFT");
        expect(await h.prisma.approval.count({ where: { entityId: d.saleId } })).toBe(0);
      } finally {
        await f.put(admin, "/erp/settings", { ...values }).expect(200);
      }
    });

    it("permissions: deciding needs approvals.decide, reversing sales.reverse, a generic request approvals.request", async () => {
      const d = await f.balancedSale({ bales: 1 });
      const id = (await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body.approval.id as string;
      await decide(clerk, id, "APPROVED").expect(403);
      await reverse(d.saleId, "nope", await f.as("receiving-supervisor")).expect(403);
      await f.post(clerk, "/erp/approvals", { entityType: "Bale", entityId: "bale-1", entityRef: "x", action: "bale.correct", reason: "test" }).expect(403);
      await h.http().post(`${API}/erp/approvals`).send({}).expect(401);
    });

    it("generic requests work, the requester may withdraw them, and the snapshot lists them", async () => {
      const sup = await f.as("receiving-supervisor");
      const a = (await f.post(sup, "/erp/approvals", { entityType: "Bale", entityId: "bale-1", entityRef: "2609170001", action: "bale.correct", reason: "Wrong group number" }).expect(201)).body;
      expect(a.status).toBe("PENDING");
      expect((await f.post(sup, `/erp/approvals/${a.id}/cancel`).expect(200)).body.status).toBe("CANCELLED");
      expect(f.err(await f.post(sup, `/erp/approvals/${a.id}/cancel`).expect(422)).message).toMatch(/already cancelled/);
      const snap = (await f.get(approver, "/erp/approvals/snapshot").expect(200)).body;
      expect(snap.approvals.length).toBeGreaterThan(3);
    });

    it("two approvers deciding one request at the same moment: it is decided once and the sale is reversed once", async () => {
      const d = await f.balancedSale({ bales: 2 });
      const id = (await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body.approval.id as string;
      const admin = await f.as("system-admin"); // has no approvals.decide: use the supervisor twice, the second decision must find it decided
      const [x, y] = await Promise.all([decide(approver, id, "APPROVED", "ok"), decide(approver, id, "APPROVED", "ok")]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.auditLog.count({ where: { entityId: d.saleId, action: "sales.reverse" } })).toBe(1);
      expect((await saleOf(d.saleId)).status).toBe("DRAFT");
      void admin;
    });

    it("two people asking for the same reversal at once: one request is raised, the other is told one is pending", async () => {
      const d = await f.balancedSale({ bales: 1 });
      const [x, y] = await Promise.all([reverse(d.saleId, "Wrong buyer grade captured"), reverse(d.saleId, "Wrong buyer grade captured")]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.approval.count({ where: { entityId: d.saleId, status: "PENDING" } })).toBe(1);
    });

    it("a sale reversed and then corrected can be balanced again", async () => {
      const d = await f.balancedSale({ bales: 2 });
      const id = (await reverse(d.saleId, "Wrong buyer grade captured").expect(200)).body.approval.id as string;
      await decide(approver, id, "APPROVED", "ok").expect(200);
      expect((await balance(d.saleId).expect(200)).body.status).toBe("BALANCED"); // the checks still pass: nothing was lost in the reversal
    });
  });
});
