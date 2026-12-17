import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow } from "./erp-flow.helpers";

/**
 * Internal ERP — data capture and price batches (Phase 7, Manual 06) on a real database. Ports
 * apps/web/src/mock/domain/{data-capture,batches}.test.ts (same documented bale 1000001013 → JM / 11OF / 212, same verbatim
 * messages) and adds what the mock could not show: a capture cannot slip in once its sale is balanced, two clerks capturing one
 * bale are serialised, and the batch posts exactly once.
 */
describeDb("ERP data capture and price batches API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let clerk: string;
  let dps: string;

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_003_001 });
    await f.setSaleDate();
    clerk = await f.as("data-clerk");
    dps = await f.as("data-processing-supervisor");
  });
  afterAll(async () => {
    await h?.close();
  });

  const lookup = (token: string, barcode: string) => f.post(token, "/erp/data-capture/lookup", { barcode });
  const buying = (token: string, body: object) => f.post(token, "/erp/data-capture/buying", body);
  const classify = (token: string, body: object) => f.post(token, "/erp/data-capture/classification", body);
  const all = (token: string, body: object) => f.post(token, "/erp/data-capture/all-details", body);
  const field = (res: { body: { fields: Array<{ field: string; ok: boolean; message?: string }> } }, name: string) => res.body.fields.find((x) => x.field === name);
  const baleOf = (barcode: string) => h.prisma.floorBale.findFirstOrThrow({ where: { ticketBarcode: barcode } });
  const setBatchPrice = (token: string, batchRef: number, barcode: string, price: number | string | null) => f.post(token, `/erp/batches/batch-${batchRef}/price`, { barcode, price });

  describe("look-up of a bale", () => {
    it("identifies the bale: grower, mass, SEQ, group, lot, sale date, bales in the sale", async () => {
      const d = await f.laidDelivery({ bales: 3 });
      const v = (await lookup(clerk, d.ticketBarcodes[1]!).expect(200)).body;
      const bale = await baleOf(d.ticketBarcodes[1]!);
      expect(v).toMatchObject({ growerNo: d.growerNo, mass: bale.mass, seq: 2, group: 1, lot: "2", saleDate: f.today, balesInSale: 3, saleRefNo: d.saleRefNo, saleId: d.saleId });
    });

    it("refuses an unknown barcode, a delivery with no sale yet, and a sale that is already balanced", async () => {
      expect(f.err(await lookup(clerk, "1234567890").expect(422)).message).toBe("Cannot find the bale: 1234567890");
      const r = await f.receive({ bales: 2 });
      const tickets = await f.confirmTickets(r); // Checked, not yet scanned on the floor: no draft sale
      expect(f.err(await lookup(clerk, tickets[0]!).expect(422)).message).toBe(`The state of this barcode does not allow Data Capturing: ${tickets[0]}`);
      const balanced = await f.balancedSale({ bales: 2 });
      expect(f.err(await lookup(clerk, balanced.ticketBarcodes[0]!).expect(422)).message).toBe(`Barcode already processed for Sales Sheet: #${balanced.saleRefNo}`);
    });

    it("needs data-capture.view; no token is 401", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      await lookup(await f.as("receiving-clerk"), d.ticketBarcodes[0]!).expect(403);
      await h.http().post(`${API}/erp/data-capture/lookup`).send({ barcode: d.ticketBarcodes[0] }).expect(401);
    });
  });

  describe("e-Buying — each field is validated on its own", () => {
    it("the documented capture: buyer jm, grade 11of, price 212 are saved upper-cased and audited", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      const res = await buying(clerk, { barcode: d.ticketBarcodes[0], buyer: "jm", buyerGrade: "11of", price: "212" }).expect(200);
      expect(res.body).toMatchObject({ savedAny: true, rejectedAny: false });
      expect(await baleOf(d.ticketBarcodes[0]!)).toMatchObject({ buyerCode: "JM", buyerGrade: "11OF", priceCents: 212 });
      expect(res.body.view).toMatchObject({ buyerCode: "JM", buyerGrade: "11OF", priceCents: 212 });
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "data-capture.buyer", entityRef: d.ticketBarcodes[0] } });
      expect(audit.entityType).toBe("Bale");
      expect(JSON.stringify(audit.next)).toContain("212");
    });

    it("an invalid buyer grade is not saved, but the valid price and buyer on the same form are", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      const res = await buying(clerk, { barcode: d.ticketBarcodes[0], buyer: "JM", buyerGrade: "ZZ9", price: "212" }).expect(200);
      expect(res.body).toMatchObject({ savedAny: true, rejectedAny: true });
      expect(field(res, "buyerGrade")).toMatchObject({ ok: false, message: "Invalid Buyer Grade: ZZ9" });
      expect(field(res, "price")?.ok).toBe(true);
      const bale = await baleOf(d.ticketBarcodes[0]!);
      expect([bale.priceCents, bale.buyerCode, bale.buyerGrade]).toEqual([212, "JM", null]);
    });

    it("a buyer grade must belong to the buyer, and an unknown buyer is 'Invalid Buyer'", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      const kt = await buying(clerk, { barcode: d.ticketBarcodes[0], buyer: "KT", buyerGrade: "11OF" }).expect(200);
      expect(field(kt, "buyer")?.ok).toBe(true);
      expect(field(kt, "buyerGrade")?.message).toBe("Invalid Buyer Grade: 11OF");
      const d2 = await f.laidDelivery({ bales: 1 });
      const xx = await buying(clerk, { barcode: d2.ticketBarcodes[0], buyer: "xx", buyerGrade: "11OF" }).expect(200);
      expect(field(xx, "buyer")?.message).toBe("Invalid Buyer: XX");
      expect(field(xx, "buyerGrade")?.ok).toBe(false);
      expect((await baleOf(d2.ticketBarcodes[0]!)).buyerCode).toBeNull();
    });

    it("the price must be a whole number of US cents per kg", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      for (const bad of ["21.5", "abc", "0", "-5"]) {
        const res = await buying(clerk, { barcode: d.ticketBarcodes[0], price: bad }).expect(200);
        expect(res.body.fields[0]).toMatchObject({ field: "price", ok: false });
      }
      expect((await baleOf(d.ticketBarcodes[0]!)).priceCents).toBeNull();
    });

    it("the sale code is upper-cased and can be cleared; an empty submission is refused", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      await buying(clerk, { barcode: d.ticketBarcodes[0], saleCode: "ro" }).expect(200);
      expect((await baleOf(d.ticketBarcodes[0]!)).saleCode).toBe("RO");
      await buying(clerk, { barcode: d.ticketBarcodes[0], clearSaleCode: true }).expect(200);
      expect((await baleOf(d.ticketBarcodes[0]!)).saleCode).toBeNull();
      expect(f.err(await buying(clerk, { barcode: d.ticketBarcodes[0] }).expect(422)).message).toMatch(/missing/);
    });

    it("needs data-capture.capture-buyer: a floor-summary clerk cannot", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      await buying(await f.as("floor-summary-clerk"), { barcode: d.ticketBarcodes[0], buyer: "JM" }).expect(403);
      expect((await baleOf(d.ticketBarcodes[0]!)).buyerCode).toBeNull();
    });
  });

  describe("classification and all details", () => {
    it("TIMB grade a10 is saved upper-cased with the hessian owner; an invalid grade is rejected with the verbatim text", async () => {
      const d = await f.laidDelivery({ bales: 2 });
      const ok = await classify(clerk, { barcode: d.ticketBarcodes[0], timbGrade: "a10", hessianOwner: "Grower" }).expect(200);
      expect(ok.body.rejectedAny).toBe(false);
      expect(await baleOf(d.ticketBarcodes[0]!)).toMatchObject({ timbGrade: "A10", hessianOwner: "Grower" });
      const bad = await classify(clerk, { barcode: d.ticketBarcodes[1], timbGrade: "zzz" }).expect(200);
      expect(bad.body.fields[0].message).toBe("Invalid TIMB Grade / Reason: ZZZ");
      expect(bad.body.savedAny).toBe(false);
      expect((await baleOf(d.ticketBarcodes[1]!)).timbGrade).toBeNull();
    });

    it("all details: the documented first bale in one go; classification needs data-capture.classify", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      await classify(await f.as("timb-clerk"), { barcode: d.ticketBarcodes[0], timbGrade: "A10" }).expect(403);
      const res = await all(clerk, { barcode: d.ticketBarcodes[0], timbGrade: "A10", buyer: "JM", buyerGrade: "11OF", price: 212 }).expect(200);
      expect(res.body.rejectedAny).toBe(false);
      expect(await baleOf(d.ticketBarcodes[0]!)).toMatchObject({ timbGrade: "A10", buyerCode: "JM", buyerGrade: "11OF", priceCents: 212 });
      expect(await h.prisma.auditLog.count({ where: { action: "data-capture.all-details", entityRef: d.ticketBarcodes[0] } })).toBe(1);
    });
  });

  describe("price batch (Manual 06, Step 4)", () => {
    it("sets a batch price, rejects a price that is not whole and a ticket from another sale, and allows clearing", async () => {
      const d = await f.laidDelivery({ bales: 2 });
      const other = await f.laidDelivery({ bales: 1 });
      const ok = (await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[1]!, "185").expect(200)).body;
      expect(ok).toEqual({ barcode: d.ticketBarcodes[1], batchPriceCents: 185 });
      expect((await baleOf(d.ticketBarcodes[1]!)).batchPriceCents).toBe(185);
      expect((await h.prisma.priceBatch.findUniqueOrThrow({ where: { id: `batch-${d.batchRefNo}` } })).lastUpdatedBy).toBeTruthy();
      expect(f.err(await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[1]!, "18.5").expect(422)).message).toMatch(/whole number/);
      expect(f.err(await setBatchPrice(clerk, d.batchRefNo, other.ticketBarcodes[0]!, "205").expect(422)).message).toBe(`Ticket ${other.ticketBarcodes[0]} is not part of batch ${d.batchRefNo}`);
      await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[1]!, "").expect(200);
      expect((await baleOf(d.ticketBarcodes[1]!)).batchPriceCents).toBeNull();
      expect(await h.prisma.auditLog.count({ where: { action: "batch.set-price", entityId: `batch-${d.batchRefNo}` } })).toBe(2);
    });

    it("a bale that was not bought needs no batch price and is not counted when posting", async () => {
      const d = await f.laidDelivery({ bales: 3 });
      await buying(clerk, { barcode: d.ticketBarcodes[2], saleCode: "RO" }).expect(200);
      expect(f.err(await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[2]!, 185).expect(422)).message).toBe(`Ticket ${d.ticketBarcodes[2]} was not bought (sale code RO) — it needs no batch price.`);
      await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[0]!, 212).expect(200);
      await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[1]!, 198).expect(200);
      const posted = (await f.post(dps, `/erp/batches/batch-${d.batchRefNo}/post`).expect(200)).body;
      expect(posted.status).toBe("POSTED");
    });

    it("Post Batch refuses while purchased tickets lack a batch price, then posts once and locks the batch", async () => {
      const d = await f.laidDelivery({ bales: 3 });
      await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[0]!, 212).expect(200);
      expect(f.err(await f.post(dps, `/erp/batches/batch-${d.batchRefNo}/post`).expect(422)).message).toBe("Enter a batch price for every purchased ticket before posting (2 missing).");
      await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[1]!, 198).expect(200);
      await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[2]!, 185).expect(200);
      const posted = (await f.post(dps, `/erp/batches/batch-${d.batchRefNo}/post`).expect(200)).body;
      expect(posted.status).toBe("POSTED");
      expect(await h.prisma.auditLog.count({ where: { action: "batch.post", entityId: `batch-${d.batchRefNo}` } })).toBe(1);
      expect(f.err(await f.post(dps, `/erp/batches/batch-${d.batchRefNo}/post`).expect(422)).message).toMatch(/already posted/);
      expect(f.err(await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[0]!, 1).expect(422)).message).toMatch(/already been posted/);
      await f.get(dps, "/erp/batches/nope").expect(404);
    });

    it("a data clerk can capture batch prices but not post; a supervisor cannot capture prices", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      await f.post(clerk, `/erp/batches/batch-${d.batchRefNo}/post`).expect(403);
      await setBatchPrice(dps, d.batchRefNo, d.ticketBarcodes[0]!, 212).expect(403);
      await f.post(dps, "/erp/batches/batch-999999/post").expect(404);
    });

    it("with the setting 'a different clerk enters the batch price' (UQ-21, unverified) the clerk who captured the price is refused", async () => {
      const admin = await f.as("system-admin");
      const values = (await f.get(admin, "/erp/settings").expect(200)).body.values as Record<string, unknown>;
      await f.put(admin, "/erp/settings", { ...values, requireDifferentBatchUser: true }).expect(200);
      try {
        const d = await f.laidDelivery({ bales: 1 });
        await buying(clerk, { barcode: d.ticketBarcodes[0], buyer: "JM", buyerGrade: "11OF", price: "212" }).expect(200);
        expect(f.err(await setBatchPrice(clerk, d.batchRefNo, d.ticketBarcodes[0]!, 212).expect(422)).message).toMatch(/different clerk/);
        const second = await f.as("demo-operator");
        expect((await setBatchPrice(second, d.batchRefNo, d.ticketBarcodes[0]!, 212).expect(200)).body.batchPriceCents).toBe(212);
      } finally {
        await f.put(admin, "/erp/settings", { ...values, requireDifferentBatchUser: false }).expect(200);
      }
    });
  });

  describe("races", () => {
    it("two clerks save different fields of the same bale at once: both are kept", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      const [a, b] = await Promise.all([
        classify(clerk, { barcode: d.ticketBarcodes[0], timbGrade: "A10" }),
        buying(clerk, { barcode: d.ticketBarcodes[0], buyer: "JM", buyerGrade: "11OF", price: "205" }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(await baleOf(d.ticketBarcodes[0]!)).toMatchObject({ timbGrade: "A10", buyerCode: "JM", buyerGrade: "11OF", priceCents: 205 });
    });

    it("two clerks capture a different price for one bale at once: one of the two prices is kept, never a mixture, and both are audited", async () => {
      const d = await f.laidDelivery({ bales: 1 });
      await Promise.all([buying(clerk, { barcode: d.ticketBarcodes[0], price: "301" }), buying(clerk, { barcode: d.ticketBarcodes[0], price: "302" })]);
      expect([301, 302]).toContain((await baleOf(d.ticketBarcodes[0]!)).priceCents);
      expect(await h.prisma.auditLog.count({ where: { action: "data-capture.buyer", entityRef: d.ticketBarcodes[0] } })).toBe(2);
    });

    it("posting one batch twice at once posts it once", async () => {
      const d = await f.laidDelivery({ bales: 2 });
      await f.captureAll(d.ticketBarcodes);
      for (const [i, t] of d.ticketBarcodes.entries()) await setBatchPrice(clerk, d.batchRefNo, t, f.DOCUMENTED_PRICES[i]!).expect(200);
      const [x, y] = await Promise.all([f.post(dps, `/erp/batches/batch-${d.batchRefNo}/post`), f.post(dps, `/erp/batches/batch-${d.batchRefNo}/post`)]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.auditLog.count({ where: { action: "batch.post", entityId: `batch-${d.batchRefNo}` } })).toBe(1);
    });
  });
});
