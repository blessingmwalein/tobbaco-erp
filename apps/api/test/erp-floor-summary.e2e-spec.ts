import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow, dayBefore, yymmdd } from "./erp-flow.helpers";

/**
 * Internal ERP — floor summary (Phase 6, Manual 05) on a real database. Ports apps/web/src/mock/domain/floor-summary.test.ts (same
 * verbatim messages, same order of checks) and adds what the mock could not show: the last scan of a delivery lays it and creates
 * the sale, price batch and floor summary in ONE transaction; two scanners cannot both record one ticket, nor both believe they
 * scanned the last bale; sale and batch numbers are never repeated, even when deliveries complete at the same moment.
 */
describeDb("ERP floor summary API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let clerk: string;

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_002_001 });
    await f.setSaleDate();
    clerk = await f.as("floor-summary-clerk");
  });
  afterAll(async () => {
    await h?.close();
  });

  const scan = (token: string, barcode: string, row: number | string = 1, extra: object = {}) => f.post(token, "/erp/floor-summary/scan", { row, barcode, ...extra });
  const checked = async (bales = 3) => {
    const r = await f.receive({ bales });
    return { ...r, tickets: await f.confirmTickets(r) };
  };

  describe("the documented delivery: three tickets into row 1", () => {
    it("Scanned 1 of 3, 2 of 3, then the last scan lays the delivery and creates the draft sale, price batch and floor summary together", async () => {
      const d = await checked(3);
      const a = (await scan(clerk, d.tickets[0]!).expect(200)).body;
      expect(a).toMatchObject({ outcome: "SCANNED", message: "Scanned 1 of 3", growerNo: d.growerNo, lot: "1", group: 1, row: 1, barcode: d.tickets[0] });
      expect((await scan(clerk, d.tickets[1]!, 1).expect(200)).body.message).toBe("Scanned 2 of 3");
      expect(await h.prisma.sale.count({ where: { gdnId: d.gdnId } })).toBe(0); // nothing is created until the LAST bale
      const c = (await scan(clerk, d.tickets[2]!).expect(200)).body;
      expect(c.outcome).toBe("COMPLETE");
      expect(c.message).toContain("Scanned 3 of 3");
      expect(c.message).toContain(`${d.docNo} is Laid, draft sale #${c.saleRefNo} created`);

      const note = await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: d.gdnId } });
      expect(note).toMatchObject({ state: "LAID", row: 1 });
      const sale = await h.prisma.sale.findUniqueOrThrow({ where: { id: c.saleId } });
      expect(sale).toMatchObject({ refNo: c.saleRefNo, growerNo: d.growerNo, status: "DRAFT", gdnId: d.gdnId, priceBatchId: `batch-${c.batchRefNo}` });
      expect(sale.released).toBe(false);
      const batch = await h.prisma.priceBatch.findUniqueOrThrow({ where: { id: `batch-${c.batchRefNo}` } });
      expect(batch).toMatchObject({ status: "DRAFT", saleId: c.saleId, growerNo: d.growerNo });
      const summary = await h.prisma.floorSummary.findFirstOrThrow({ where: { gdnId: d.gdnId } });
      expect(summary).toMatchObject({ growerNo: d.growerNo, row: 1, totalBales: 3, groupFirst: 1, groupLast: 1 });
      const bales = await h.prisma.floorBale.findMany({ where: { deliveryNoteId: d.gdnId } });
      expect(bales.every((b) => b.saleId === c.saleId && b.floorRow === 1 && b.scannedAt)).toBe(true);
      expect(await h.prisma.floorScan.count({ where: { barcode: { in: d.tickets } } })).toBe(3);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "floor-summary.complete", entityRef: d.docNo } });
      expect(audit.entityType).toBe("FloorSummary");
    });

    it("a second delivery in row 2 takes the next sale and batch numbers, and unbooked bales are counted against the grower's booking", async () => {
      const first = await f.laidDelivery({ bales: 1 });
      const growerNo = await f.newGrower();
      // booked 2 for today, delivers 3
      const bookedId = `EL${yymmdd(f.today)}9001`;
      await h.prisma.growerBooking.create({ data: { id: `booking-${bookedId}`, bookedId, growerNo, sellDate: new Date(`${f.today}T00:00:00.000Z`), bookDate: new Date(`${dayBefore(f.today)}T00:00:00.000Z`), season: 2026, balesBooked: 2, floor: "EL" } });
      const d = await f.laidDelivery({ growerNo, bales: 3, row: 2 });
      expect(d.saleRefNo).toBe(first.saleRefNo + 1);
      expect(d.batchRefNo).toBe(first.batchRefNo + 1);
      const summary = await h.prisma.floorSummary.findFirstOrThrow({ where: { gdnId: d.gdnId } });
      expect(summary).toMatchObject({ row: 2, totalBales: 3, unbooked: 1 });
    });
  });

  describe("refusals (verbatim) change nothing", () => {
    it("floor scanning switched off, and no active sale date today", async () => {
      const d = await checked(2);
      await f.setSaleDate(false);
      const off = await scan(clerk, d.tickets[0]!).expect(422);
      expect(f.err(off).message).toBe("Floor Summary scanning is currently off. Ask the receiving manager to turn it on.");
      await h.prisma.receivingSaleDate.updateMany({ data: { isActive: false } });
      expect(f.err(await scan(clerk, d.tickets[0]!).expect(422)).message).toBe("Please Add a Current Sale Date,.");
      await f.setSaleDate(true);
      expect(await h.prisma.floorScan.count({ where: { barcode: { in: d.tickets } } })).toBe(0);
      await scan(clerk, d.tickets[0]!).expect(200); // and it works once the manager turns it back on
    });

    it("a blank or non-integer row", async () => {
      const d = await checked(2);
      expect(f.err(await scan(clerk, d.tickets[0]!, "").expect(422)).message).toBe("Please enter a Row Number");
      for (const bad of ["A", "1.5"]) expect(f.err(await scan(clerk, d.tickets[0]!, bad).expect(422)).message).toBe("Please enter an integer for Row Number");
      expect(await h.prisma.floorBale.count({ where: { deliveryNoteId: d.gdnId, scannedAt: { not: null } } })).toBe(0);
    });

    it("an unknown barcode, and the SCALE barcode scanned instead of the ticket", async () => {
      const d = await checked(2);
      expect(f.err(await scan(clerk, "9999999999").expect(422)).message).toBe("Cannot find the bale: 9999999999");
      expect(f.err(await scan(clerk, d.scaleBarcodes[0]!).expect(422)).message).toBe(`Cannot find the bale: ${d.scaleBarcodes[0]}`);
    });

    it("a delivery whose tickets are not confirmed is 'not supposed to be on the floor'", async () => {
      const r = await f.receive({ bales: 2 });
      await f.post(await f.as("ticket-clerk"), "/erp/tickets/deliveries/start-barcode", { gdnId: r.gdnId, startBarcode: f.freshStart(2) }).expect(200);
      const tickets = await f.ticketBarcodes(r.gdnId);
      const res = await scan(clerk, tickets[0]!).expect(422);
      expect(f.err(res).message).toBe("This bale is not supposed to be on the floor. Please check with supervisor");
      expect(f.err(res).details?.key).toBe("FLOOR_NOT_ON_FLOOR");
    });

    it("a ticket scanned twice is refused with its row, and nothing is recorded", async () => {
      const d = await checked(3);
      await scan(clerk, d.tickets[0]!, 4).expect(200);
      const before = await h.prisma.floorScan.count();
      const again = await scan(clerk, d.tickets[0]!, 4).expect(422);
      expect(f.err(again).message).toBe(`Ticket ${d.tickets[0]} was already scanned (row 4)`);
      expect(await h.prisma.floorScan.count()).toBe(before);
    });

    it("a re-scan of a finished delivery still says 'already scanned', not 'not on the floor'", async () => {
      const laid = await f.laidDelivery({ bales: 2 });
      expect(f.err(await scan(clerk, laid.ticketBarcodes[0]!, 1).expect(422)).message).toMatch(/already scanned/);
    });

    it("a delivery that belongs to another selling point", async () => {
      const d = await checked(2);
      await h.prisma.sellingPoint.upsert({ where: { id: "XX" }, update: {}, create: { id: "XX", code: "XX", name: "Other Floor", active: true, saleRooms: ["A"], floorRows: 5 } });
      await h.prisma.receivingSaleDate.create({ data: { id: "rsd-xx", sellingPointId: "XX", date: new Date(`${f.today}T00:00:00.000Z`), isActive: true, canScanFloorSummary: true } });
      const res = await scan(clerk, d.tickets[0]!, 1, { sellingPointId: "XX" }).expect(422);
      expect(f.err(res).message).toBe("This delivery is for Ethical Sales Floor");
      await h.prisma.receivingSaleDate.delete({ where: { id: "rsd-xx" } });
    });

    it("needs the floor-summary.scan permission; no token is 401", async () => {
      const d = await checked(1);
      await scan(await f.as("receiving-clerk"), d.tickets[0]!).expect(403);
      await scan(await f.as("ticket-clerk"), d.tickets[0]!).expect(403);
      await h.http().post(`${API}/erp/floor-summary/scan`).send({ row: 1, barcode: d.tickets[0] }).expect(401);
      await h.http().get(`${API}/erp/floor-summary/snapshot`).expect(401);
    });
  });

  describe("Check Floor Summary and the back-office list", () => {
    it("shows the row, groups and total bales for a grower on a date, accepting a lower-case grower number", async () => {
      const laid = await f.laidDelivery({ bales: 3, row: 7 });
      const r = (await f.get(clerk, `/erp/floor-summary/check?date=${f.today}&growerNo=${laid.growerNo.toLowerCase()}`).expect(200)).body;
      expect(r.found).toBe(true);
      expect(r.summaries[0]).toMatchObject({ rows: [7], groups: "1", totalBales: 3, gdnDocNo: laid.docNo });
      expect(r.growerName).toContain(laid.growerNo);
    });

    it("an unknown grower or date is 'not found'; a bad date is a validation error", async () => {
      expect((await f.get(clerk, `/erp/floor-summary/check?date=${f.today}&growerNo=V100043`).expect(200)).body.found).toBe(false);
      expect((await f.get(clerk, `/erp/floor-summary/check?date=2020-01-01&growerNo=V100060`).expect(200)).body.found).toBe(false);
      await f.get(clerk, `/erp/floor-summary/check?date=17-09-2026&growerNo=V100060`).expect(422);
    });

    it("the snapshot holds the summaries, sales, batches and the latest scans", async () => {
      const snap = (await f.get(clerk, "/erp/floor-summary/snapshot").expect(200)).body;
      expect(snap.floorSummaries.length).toBeGreaterThan(2);
      expect(snap.sales.length).toBe(snap.floorSummaries.length);
      expect(snap.priceBatches.length).toBe(snap.sales.length);
      expect(snap.floorScans.length).toBeGreaterThan(5);
      expect(snap.sales.every((s: { status: string }) => s.status === "DRAFT")).toBe(true);
    });
  });

  describe("races", () => {
    it("two scanners scan the same ticket at once: one is recorded, the other is told it was already scanned", async () => {
      const d = await checked(2);
      const [x, y] = await Promise.all([scan(clerk, d.tickets[0]!, 1), scan(clerk, d.tickets[0]!, 2)]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(f.err(x.status === 422 ? x : y).message).toMatch(/was already scanned \(row [12]\)/);
      expect(await h.prisma.floorScan.count({ where: { barcode: d.tickets[0] } })).toBe(1);
    });

    it("all eight tickets of one delivery scanned in parallel: exactly one scan completes it, and exactly one sale, batch and summary exist", async () => {
      const d = await checked(8);
      const results = await Promise.all(d.tickets.map((t) => scan(clerk, t, 3)));
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
      expect(results.filter((r) => r.body.outcome === "COMPLETE")).toHaveLength(1);
      expect(results.map((r) => r.body.scanned).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]); // each scan saw its own place in the order
      expect(await h.prisma.sale.count({ where: { gdnId: d.gdnId } })).toBe(1);
      expect(await h.prisma.floorSummary.count({ where: { gdnId: d.gdnId } })).toBe(1);
      expect(await h.prisma.priceBatch.count({ where: { growerNo: d.growerNo } })).toBe(1);
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: d.gdnId } })).state).toBe("LAID");
    });

    it("five deliveries completed at the same moment get five different, consecutive sale and batch numbers", async () => {
      const five = await Promise.all(Array.from({ length: 5 }, () => checked(1)));
      const results = await Promise.all(five.map((d) => scan(clerk, d.tickets[0]!, 5)));
      expect(results.every((r) => r.status === 200 && r.body.outcome === "COMPLETE")).toBe(true);
      const refs = results.map((r) => r.body.saleRefNo as number).sort((a, b) => a - b);
      expect(new Set(refs).size).toBe(5);
      expect(refs[4]! - refs[0]!).toBe(4);
      const batches = results.map((r) => r.body.batchRefNo as number).sort((a, b) => a - b);
      expect(batches[4]! - batches[0]!).toBe(4);
    });
  });
});
