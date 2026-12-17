import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow } from "./erp-flow.helpers";

/**
 * Internal ERP — ticket printing (Phase 6, Manual 04) on a real database. Ports apps/web/src/mock/domain/tickets.test.ts (same
 * documented barcodes 1000001013 / 1000001024 / 1000001035, same verbatim messages) and adds what the mock could not show: two
 * clerks racing for the same barcodes, parallel "Use Next Barcode" on one roll, two confirmations of one delivery, the audit rows.
 */
describeDb("ERP tickets API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let ticket: string;

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_001_001 }); // the documented 1000001013 run is used once, below; the others start further on
    await f.setSaleDate();
    ticket = await f.as("ticket-clerk");
  });
  afterAll(async () => {
    await h?.close();
  });

  const start = (token: string, gdnId: string, startBarcode: string) => f.post(token, "/erp/tickets/deliveries/start-barcode", { gdnId, startBarcode });
  const next = (token: string, gdnId: string) => f.post(token, "/erp/tickets/deliveries/next-barcode", { gdnId });
  const print = (token: string, gdnId: string, reason?: string) => f.post(token, "/erp/tickets/deliveries/print", { gdnId, ...(reason ? { reason } : {}) });
  const confirm = (token: string, gdnId: string) => f.post(token, "/erp/tickets/deliveries/confirm", { gdnId });
  const reverse = (token: string, gdnId: string, reason: string) => f.post(token, "/erp/tickets/deliveries/reverse", { gdnId, reason });
  const rollOf = async (roleId: string) => {
    const user = await h.prisma.staffUser.findFirstOrThrow({ where: { email: `${roleId}@tobacco-erp.test` } });
    return h.prisma.userNextBarcode.findUniqueOrThrow({ where: { userId: user.id } });
  };
  const stateOf = async (gdnId: string) => (await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: gdnId } })).state;

  describe("who may do what", () => {
    it("allocating, printing, confirming and reversing each need their own permission; no token is 401", async () => {
      const r = await f.receive();
      const floorClerk = await f.as("floor-summary-clerk");
      const receivingClerk = await f.as("receiving-clerk");
      await start(floorClerk, r.gdnId, f.freshStart(3)).expect(403);
      await next(receivingClerk, r.gdnId).expect(403);
      await start(ticket, r.gdnId, f.freshStart(3)).expect(200);
      await print(floorClerk, r.gdnId).expect(403);
      await print(ticket, r.gdnId).expect(200);
      await confirm(floorClerk, r.gdnId).expect(403);
      await confirm(ticket, r.gdnId).expect(200);
      await reverse(ticket, r.gdnId, "Wrong roll used").expect(403); // the ticket clerk may not reverse; a supervisor may
      const outsider = (await f.get(await f.as("timb-clerk"), "/erp/tickets/snapshot").expect(200)).body; // never refused, just empty
      expect(outsider.ticketEvents).toEqual([]);
      await h.http().post(`${API}/erp/tickets/deliveries/start-barcode`).send({}).expect(401);
      await h.http().get(`${API}/erp/tickets/snapshot`).expect(401);
    });
  });

  describe("allocating ticket barcodes", () => {
    let g1: Awaited<ReturnType<typeof f.receive>>;
    let g2: Awaited<ReturnType<typeof f.receive>>;

    it("gives 1000001013 / 1000001024 / 1000001035 from start 1000001013, in group then lot order, and says so verbatim", async () => {
      g1 = await f.receive({ bales: 3 });
      const res = await start(ticket, g1.gdnId, "1000001013").expect(200);
      expect(res.body).toMatchObject({ first: "1000001013", last: "1000001035", count: 3, message: "3 barcodes allocated (1000001013 – 1000001035)" });
      expect(await f.ticketBarcodes(g1.gdnId)).toEqual(["1000001013", "1000001024", "1000001035"]);
      const lots = (await h.prisma.floorBale.findMany({ where: { deliveryNoteId: g1.gdnId }, orderBy: { ticketBarcode: "asc" } })).map((b) => b.lot);
      expect(lots).toEqual(["1", "2", "3"]);
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: g1.gdnId } })).startBarcode).toBe("1000001013");
      // counts 3 tickets, not 23: the numeric range is not the bale count
      expect(await h.prisma.floorBale.count({ where: { deliveryNoteId: g1.gdnId, ticketBarcode: { not: null } } })).toBe(3);
    });

    it("Use Next Barcode continues the same user's roll, and the roll belongs to the user", async () => {
      g2 = await f.receive({ bales: 2 });
      const res = await next(ticket, g2.gdnId).expect(200);
      expect(res.body).toMatchObject({ first: "1000001046", last: "1000001057", count: 2 });
      expect((await rollOf("ticket-clerk")).barcode).toBe("1000001068");
      const other = await f.as("demo-operator"); // never set a start barcode
      const g3 = await f.receive({ bales: 1 });
      const refused = await next(other, g3.gdnId).expect(422);
      expect(f.err(refused).message).toBe("There is no previously set barcode");
      expect(f.err(refused).details?.key).toBe("NO_PREVIOUS_BARCODE");
    });

    it("refuses Use Next Barcode when this delivery already has barcodes", async () => {
      expect(f.err(await next(ticket, g1.gdnId).expect(422)).message).toMatch(/Barcodes are already allocated/);
    });

    it("rejects a malformed start barcode with the verbatim message and allocates nothing", async () => {
      const r = await f.receive({ bales: 2 });
      for (const bad of ["100000101", "1000001014", "10000010AB"]) {
        const res = await start(ticket, r.gdnId, bad).expect(422);
        expect(f.err(res).message).toBe("Please enter a valid barcode");
        expect(f.err(res).details?.field).toBe("startBarcode");
      }
      await start(ticket, r.gdnId, "").expect(422);
      expect(await f.ticketBarcodes(r.gdnId)).toEqual([]);
    });

    it("rejects a start barcode that overlaps tickets already allocated this season, and the failed attempt leaves the second delivery untouched", async () => {
      const r = await f.receive({ bales: 2 });
      const res = await start(ticket, r.gdnId, "1000001024").expect(422); // inside g1's run
      expect(f.err(res).message).toBe("Barcodes already used in Tickets");
      expect(await f.ticketBarcodes(r.gdnId)).toEqual([]);
      // a run that would START outside but run into another delivery's tickets is refused too
      const edge = await start(ticket, r.gdnId, f.ticketBarcode(100_000_100)).expect(422); // 100, 101(? start of g1 is 101)... overlaps at 101
      expect(f.err(edge).details?.key).toBe("BARCODES_ALREADY_USED");
    });

    it("needs an active, current sale date", async () => {
      const r = await f.receive({ bales: 1 });
      await h.prisma.receivingSaleDate.updateMany({ data: { date: new Date("2026-01-05T00:00:00.000Z") } });
      expect(f.err(await start(ticket, r.gdnId, f.freshStart(1)).expect(422)).message).toBe("Date has expired. Please set a valid sale date");
      await h.prisma.receivingSaleDate.updateMany({ data: { isActive: false } });
      expect(f.err(await start(ticket, r.gdnId, f.freshStart(1)).expect(422)).message).toBe("Please set a sale date");
      await f.setSaleDate();
      await start(ticket, r.gdnId, f.freshStart(1)).expect(200);
    });

    it("refuses a delivery that is not waiting for tickets (still Open, or unknown)", async () => {
      const clerk = await f.as("receiving-clerk");
      const growerNo = await f.newGrower();
      const note = (await f.post(clerk, "/erp/receiving/transporter-notes", { transporterName: "Tendai Moyo", idNumber: "63-123456-A-42", vehicleReg: "AEX 1234", phone: "0772123456" }).expect(201)).body;
      await f.post(clerk, `/erp/receiving/transporter-notes/${note.id}/growers`, { growerNo, location: "A", bales: 1 }).expect(201);
      const done = (await f.post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body;
      await start(ticket, done.gdns[0].id, f.freshStart(1)).expect(422); // the delivery is Open: no bale yet, receiving has not closed it
      await start(ticket, "not-a-delivery", f.freshStart(1)).expect(404);
      await start(ticket, "00000000-0000-4000-8000-000000000000", f.freshStart(1)).expect(404);
    });
  });

  describe("print, confirm, reprint, reverse", () => {
    it("refuses to confirm while a bale has no barcode, naming the line; then confirm locks the allocation", async () => {
      const r = await f.receive({ bales: 3 });
      expect(f.err(await confirm(ticket, r.gdnId).expect(422)).message).toBe("Bale has no barcode in line 1");
      expect(await stateOf(r.gdnId)).toBe("TICKETS_PRINTING");
      expect(f.err(await print(ticket, r.gdnId).expect(422)).details?.key).toBe("BALE_NO_BARCODE");

      const first = f.freshStart(3);
      await start(ticket, r.gdnId, first).expect(200);
      expect((await print(ticket, r.gdnId).expect(200)).body).toEqual({ count: 3, reprint: false });
      const done = (await confirm(ticket, r.gdnId).expect(200)).body;
      expect(done.message).toBe(`Ticket printing confirmed — delivery ${r.docNo} is now Checked`);
      expect(done.note.state).toBe("CHECKED");
      const bales = await h.prisma.floorBale.findMany({ where: { deliveryNoteId: r.gdnId } });
      expect(bales.every((b) => b.printed && b.ticketDate)).toBe(true);
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: r.gdnId } })).ticketsConfirmedAt).not.toBeNull();
      // "After you confirm a delivery, your next barcode is saved automatically."
      const saved = await rollOf("ticket-clerk");
      expect(saved.barcode).toBe(f.ticketBarcode(Number(first.slice(0, 9)) + 3));
      // the allocation is locked once Checked
      expect(f.err(await start(ticket, r.gdnId, f.freshStart(3)).expect(422)).message).toMatch(/already Checked/);
      expect(f.err(await confirm(ticket, r.gdnId).expect(422)).message).toMatch(/already Checked/);
      const events = await h.prisma.ticketEvent.findMany({ where: { gdnId: r.gdnId }, orderBy: { at: "asc" } });
      expect(events.map((e) => e.kind)).toEqual(["ALLOCATE", "PRINT", "CONFIRM"]);
      expect(await h.prisma.auditLog.count({ where: { entityId: r.gdnId, action: { in: ["tickets.set-start-barcode", "tickets.print", "tickets.confirm"] } } })).toBe(3);
    });

    it("an Open delivery cannot be printed; a reprint of a confirmed one needs a reason and is recorded as a reprint", async () => {
      const r = await f.receive({ bales: 2 });
      await f.confirmTickets(r);
      expect(f.err(await print(ticket, r.gdnId).expect(422)).message).toMatch(/reason/i);
      const again = (await print(ticket, r.gdnId, "Tickets damaged on the floor").expect(200)).body;
      expect(again).toEqual({ count: 2, reprint: true });
      const last = await h.prisma.ticketEvent.findFirstOrThrow({ where: { gdnId: r.gdnId }, orderBy: { at: "desc" } });
      expect(last.kind).toBe("REPRINT");
      expect(await h.prisma.auditLog.count({ where: { entityId: r.gdnId, action: "tickets.reprint", reason: "Tickets damaged on the floor" } })).toBe(1);
    });

    it("only a supervisor reverses; the barcodes stay allocated and the tickets are marked unprinted (UQ-19)", async () => {
      const r = await f.receive({ bales: 3 });
      const before = await f.confirmTickets(r);
      const supervisor = await f.as("receiving-supervisor");
      await reverse(ticket, r.gdnId, "Wrong roll used").expect(403);
      await reverse(supervisor, r.gdnId, "x").expect(422); // a reason of at least 3 characters is required
      const res = (await reverse(supervisor, r.gdnId, "Wrong roll used").expect(200)).body;
      expect(res.note.state).toBe("TICKETS_PRINTING");
      expect(await f.ticketBarcodes(r.gdnId)).toEqual(before);
      expect((await h.prisma.floorBale.findMany({ where: { deliveryNoteId: r.gdnId } })).every((b) => !b.printed && b.ticketDate === null)).toBe(true);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { entityId: r.gdnId, action: "tickets.reverse-printing" } });
      expect(audit.reason).toBe("Wrong roll used");
      // after reversing, the same barcodes can be confirmed again
      await confirm(ticket, r.gdnId).expect(200);
    });

    it("a delivery that is already Laid cannot be reversed", async () => {
      const laid = await f.laidDelivery({ bales: 2 });
      const supervisor = await f.as("receiving-supervisor");
      expect(f.err(await reverse(supervisor, laid.gdnId, "Too late now").expect(422)).message).toMatch(/already Laid/);
      expect(await stateOf(laid.gdnId)).toBe("LAID");
    });
  });

  describe("interrupted ticket and split sale", () => {
    it("re-allocates the bales after the last printed barcode from the new start", async () => {
      const r = await f.receive({ bales: 3 });
      const first = f.freshStart(3);
      await start(ticket, r.gdnId, first).expect(200);
      const run = await f.ticketBarcodes(r.gdnId);
      const newStart = f.freshStart(1);
      const res = (await f.post(ticket, "/erp/tickets/deliveries/interrupted", { gdnId: r.gdnId, lastPrintedBarcode: run[1], newStartBarcode: newStart }).expect(200)).body;
      expect(res).toMatchObject({ count: 1, first: newStart, lastPrinted: run[1] });
      expect(await f.ticketBarcodes(r.gdnId)).toEqual([run[0], run[1], newStart]);
      const saved = await rollOf("ticket-clerk");
      expect(saved.barcode).toBe(f.ticketBarcode(Number(newStart.slice(0, 9)) + 1));
      // a "last printed" barcode that is not on this delivery is refused and changes nothing
      await f.post(ticket, "/erp/tickets/deliveries/interrupted", { gdnId: r.gdnId, lastPrintedBarcode: "1000009999", newStartBarcode: f.freshStart(1) }).expect(422);
      expect(await f.ticketBarcodes(r.gdnId)).toEqual([run[0], run[1], newStart]);
    });

    it("Split this sale only records a simulated note and changes no bale", async () => {
      const r = await f.receive({ bales: 2 });
      const before = JSON.stringify(await h.prisma.floorBale.findMany({ where: { deliveryNoteId: r.gdnId }, orderBy: { id: "asc" } }));
      const res = await f.post(ticket, "/erp/tickets/deliveries/split-note", { gdnId: r.gdnId, note: "Two bales to a second sale" }).expect(200);
      expect(res.body).toEqual({ recorded: true });
      expect(JSON.stringify(await h.prisma.floorBale.findMany({ where: { deliveryNoteId: r.gdnId }, orderBy: { id: "asc" } }))).toBe(before);
      expect(await h.prisma.auditLog.count({ where: { entityId: r.gdnId, action: "tickets.split-sale-note" } })).toBe(1);
      await f.post(ticket, "/erp/tickets/deliveries/split-note", { gdnId: r.gdnId, note: "x" }).expect(422);
    });
  });

  describe("races", () => {
    it("two deliveries given the SAME start barcode at once: one wins, the other is refused, no barcode is ever used twice", async () => {
      const [a, b] = [await f.receive({ bales: 3 }), await f.receive({ bales: 3 })];
      const shared = f.freshStart(3);
      const [ra, rb] = await Promise.all([start(ticket, a.gdnId, shared), start(ticket, b.gdnId, shared)]); // only the ticket clerk role may allocate: two requests, one lock
      expect([ra.status, rb.status].sort()).toEqual([200, 422]);
      const loser = ra.status === 422 ? ra : rb;
      expect(f.err(loser).message).toBe("Barcodes already used in Tickets");
      const used = await h.prisma.floorBale.findMany({ where: { id: { in: (await h.prisma.floorBale.findMany({ where: { deliveryNoteId: { in: [a.gdnId, b.gdnId] } } })).map((x) => x.id) }, ticketBarcode: { not: null } } });
      expect(new Set(used.map((x) => x.ticketBarcode)).size).toBe(used.length);
      expect(used).toHaveLength(3);
    });

    it("six deliveries take 'Use Next Barcode' on one roll at the same moment: six contiguous, never overlapping runs", async () => {
      const roll = f.freshStart(20); // the six runs use roll + 1 … roll + 12
      const seed = await f.receive({ bales: 1 });
      await start(ticket, seed.gdnId, roll).expect(200); // sets the roll's cursor to roll + 1
      const six = await Promise.all(Array.from({ length: 6 }, () => f.receive({ bales: 2 })));
      const results = await Promise.all(six.map((d) => next(ticket, d.gdnId)));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
      const barcodes = (await Promise.all(six.map((d) => f.ticketBarcodes(d.gdnId)))).flat();
      expect(barcodes).toHaveLength(12);
      expect(new Set(barcodes).size).toBe(12);
      const numbers = barcodes.map((x) => Number(x.slice(0, 9))).sort((x, y) => x - y);
      expect(numbers[numbers.length - 1]! - numbers[0]!).toBe(11); // no gaps: the roll was used strictly in turn
      expect(numbers[0]).toBe(Number(roll.slice(0, 9)) + 1);
    });

    it("two confirmations of the same delivery at once: one confirmation, one refusal, one CONFIRM event", async () => {
      const r = await f.receive({ bales: 2 });
      await start(ticket, r.gdnId, f.freshStart(2)).expect(200);
      await print(ticket, r.gdnId).expect(200);
      const [x, y] = await Promise.all([confirm(ticket, r.gdnId), confirm(ticket, r.gdnId)]);
      expect([x.status, y.status].sort()).toEqual([200, 422]);
      expect(await h.prisma.ticketEvent.count({ where: { gdnId: r.gdnId, kind: "CONFIRM" } })).toBe(1);
      expect(await stateOf(r.gdnId)).toBe("CHECKED");
    });
  });

  describe("snapshot", () => {
    it("lists this user's roll and the events of the deliveries they may work at", async () => {
      const snap = (await f.get(ticket, "/erp/tickets/snapshot").expect(200)).body;
      expect(snap.ticketEvents.length).toBeGreaterThan(10);
      expect(snap.ticketEvents.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(["ALLOCATE", "PRINT", "CONFIRM", "REPRINT", "REVERSE", "INTERRUPT"]));
      expect(snap.nextBarcode).toMatch(/^\d{9}[0-9A-Z]$/); // nine digits and a check character
      const supervisor = await f.as("receiving-supervisor"); // has no roll of their own
      expect((await f.get(supervisor, "/erp/tickets/snapshot").expect(200)).body.nextBarcode).toBeNull(); // another user's roll is not shown
    });
  });
});
