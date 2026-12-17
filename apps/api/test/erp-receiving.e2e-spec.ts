import { SAMPLE_FILES } from "@tobacco/shared/fixtures";
import { API, PASSWORD, bearer, boot, describeDb, loginStaff, type Harness } from "./helpers";

/**
 * Internal ERP — receiving (Phase 5, Manual 03) on a real database. Ports apps/web/src/mock/domain/receiving.test.ts (same
 * truck, same verbatim messages, same order of checks) and adds what the mock could not show: two clerks racing for one scale
 * barcode, capture racing a complete-delivery, selling-point scope, the audit rows.
 *
 * The truck: Tendai Moyo, AEX 1234, V100060 × 3 and V100061 × 2 at location A.
 */
const emailOf = (roleId: string) => `${roleId}@tobacco-erp.test`;
const harareToday = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare" }).format(new Date());
const yymmdd = (iso: string) => iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10);
const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
const TRUCK = { transporterName: "Tendai Moyo", idNumber: "63-123456-A-42", vehicleReg: "AEX 1234", phone: "0772123456" };

describeDb("ERP receiving API", () => {
  let h: Harness;
  let clerk: string;
  let supervisor: string;
  let admin: string;
  const today = harareToday();
  const as = async (roleId: string) => bearer(await loginStaff(h, roleId === "system-admin" ? "admin@tobacco-erp.test" : emailOf(roleId)));
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const post = (t: string, p: string, b?: object) => h.http().post(`${API}${p}`).set("Authorization", t).send(b ?? {});
  const put = (t: string, p: string, b?: object) => h.http().put(`${API}${p}`).set("Authorization", t).send(b ?? {});
  const err = (res: { body: { error?: { code?: string; message?: string; details?: { key?: string; field?: string } } } }) => res.body.error!;

  const newNote = async (token = clerk) => (await post(token, "/erp/receiving/transporter-notes", TRUCK).expect(201)).body as { id: string; docNo: string; state: string; vehicleReg: string; growers: Array<{ growerNo: string; bales: number; saleDay: number; saleMonth: number; gdnId?: string }> };
  const addGrower = (token: string, noteId: string, growerNo: string, bales: number, location = "A") => post(token, `/erp/receiving/transporter-notes/${noteId}/growers`, { growerNo, location, bales });
  const weigh = async (token = clerk) => (await post(token, "/erp/receiving/scale/weigh").expect(201)).body as { scaleBarcode: string; mass: number };
  const capture = (token: string, scaleBarcode: string, growerNo: string, group: number | string, lot: string) => post(token, "/erp/receiving/bales", { scaleBarcode, growerNo, group, lot });
  const completeDelivery = (token: string, growerNo: string) => post(token, "/erp/receiving/deliveries/complete", { growerNo });
  /** A grower nobody else uses: capture goes to a grower's OLDEST open delivery, so a test must not share a grower with another. */
  let growerSeq = 200_000;
  const newGrower = async () => {
    const growerNo = `V${++growerSeq}`;
    await h.prisma.grower.create({ data: { growerNo, firstName: "Test", surname: growerNo, district: 1, active: true, season: 2026, isDemo: true } });
    return growerNo;
  };
  const liveBales = (deliveryNoteId: string) => h.prisma.floorBale.count({ where: { deliveryNoteId, ejected: false } });

  beforeAll(async () => {
    h = await boot();
    [clerk, supervisor, admin] = await Promise.all([as("receiving-clerk"), as("receiving-supervisor"), as("system-admin")]);
    // growers V100060/V100061 are in the demo seed; the grower register file adds V100150 (a grower with no delivery)
    const timb = await as("timb-clerk");
    const growers = SAMPLE_FILES.find((s) => s.key === "growers-sample")!;
    await post(timb, "/erp/timb/import", { type: growers.importType, filename: growers.filename, content: growers.content }).expect(201);
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("permissions", () => {
    it("a ticket clerk cannot receive; a receiving clerk cannot eject", async () => {
      const ticket = await as("ticket-clerk");
      await post(ticket, "/erp/receiving/transporter-notes", TRUCK).expect(403);
      await post(clerk, "/erp/receiving/bales/eject", { scaleBarcode: "2609170001", reason: "Captured on the wrong grower" }).expect(403);
      await h.http().get(`${API}/erp/receiving/snapshot`).expect(401);
    });
  });

  describe("the receiving sale date", () => {
    it("adding a grower needs an active receiving sale date, and one in the past is refused", async () => {
      const note = await newNote();
      expect(note).toMatchObject({ state: "OPEN", vehicleReg: "AEX1234" }); // the registration's spaces are removed
      expect(note.docNo).toMatch(/^TDN\d{7}$/);
      let res = await addGrower(clerk, note.id, "V100060", 3).expect(422);
      expect(err(res).details?.key).toBe("SALE_DATE_MISSING");
      expect(err(res).message).toBe("Please set a sale date");
      await h.prisma.receivingSaleDate.create({ data: { id: `rsd-${dayBefore(today)}`, sellingPointId: "EL", date: new Date(`${dayBefore(today)}T00:00:00.000Z`), isActive: true, canScanFloorSummary: false } });
      res = await addGrower(clerk, note.id, "V100060", 3).expect(422);
      expect(err(res).details?.key).toBe("SALE_DATE_EXPIRED");
      await h.prisma.receivingSaleDate.deleteMany({});
      await h.prisma.receivingSaleDate.create({ data: { id: `rsd-${today}`, sellingPointId: "EL", date: new Date(`${today}T00:00:00.000Z`), isActive: true, canScanFloorSummary: true } });
    });
  });

  describe("the transporter delivery note", () => {
    it("rejects an unknown grower and an unknown location with the verbatim text", async () => {
      const note = await newNote();
      const g = await addGrower(clerk, note.id, "V999999", 2).expect(422);
      expect(err(g).message).toBe("Please check format and validity of grower number");
      expect(err(g).details?.field).toBe("growerNo");
      const loc = await addGrower(clerk, note.id, "V100060", 2, "ZZZ").expect(422);
      expect(err(loc).message).toContain("Unknown receiving location");
    });

    it("warns when the declared bales exceed the booking, and the setting can make it block (UQ-09, configurable)", async () => {
      // bookings for today, imported the way the clerk would: V100060 × 3 and V100061 × 2
      const timb = await as("timb-clerk");
      const booking =
        "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked\n" +
        `EL${yymmdd(today)}0001,V100060,Tendai,Chari,${today},${dayBefore(today)},3\n` +
        `EL${yymmdd(today)}0002,V100061,Rudo,Moyo,${today},${dayBefore(today)},2\n`;
      await post(timb, "/erp/timb/import", { type: "GROWER_BOOKING", filename: `ELS_ETHICAL_${today.replace(/-/g, "")}.txt`, content: booking }).expect(201);

      const note = await newNote();
      const ok = await addGrower(clerk, note.id, "V100060", 3).expect(201);
      expect(ok.body.warning).toBeUndefined();
      expect(ok.body.line).toMatchObject({ growerNo: "V100060", location: "A", bales: 3, saleDay: Number(today.slice(8)), saleMonth: Number(today.slice(5, 7)) });
      const over = await addGrower(clerk, note.id, "V100061", 5).expect(201);
      expect(over.body.warning).toMatch(/Grower V100061 declared \d+ bales but booked 2/);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "receiving.add-grower", entityId: note.id }, orderBy: { occurredAt: "desc" } });
      expect(audit.reason).toMatch(/declared/); // the warning is kept with the line

      const settings = (await get(admin, "/erp/settings").expect(200)).body.values as Record<string, unknown>;
      await put(admin, "/erp/settings", { ...settings, unbookedPolicy: "BLOCK" }).expect(200);
      try {
        const blocked = await addGrower(clerk, note.id, "V100061", 9).expect(422);
        expect(err(blocked).details?.key).toBe("BOOKING_MISMATCH");
        expect(err(blocked).details?.field).toBe("bales");
      } finally {
        await put(admin, "/erp/settings", { ...settings, unbookedPolicy: "WARN" }).expect(200);
      }
    });

    it("removes a grower line, edits the details while Open, refuses to edit once completed, and refuses to complete an empty note", async () => {
      const note = await newNote();
      const [ga, gb] = [await newGrower(), await newGrower()];
      expect(err(await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(422)).message).toContain("at least one grower");
      await addGrower(clerk, note.id, ga, 1).expect(201);
      await addGrower(clerk, note.id, gb, 1).expect(201);
      const removed = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/growers/remove`, { index: 1 }).expect(200)).body;
      expect(removed.growers.map((g: { growerNo: string }) => g.growerNo)).toEqual([ga]);
      await post(clerk, `/erp/receiving/transporter-notes/${note.id}/growers/remove`, { index: 5 }).expect(422);
      const edited = (await put(clerk, `/erp/receiving/transporter-notes/${note.id}`, { ...TRUCK, vehicleReg: "aex 9999" }).expect(200)).body;
      expect(edited.vehicleReg).toBe("AEX9999");
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "receiving.update-transporter-note", entityId: note.id } });
      expect(JSON.stringify(audit.previous)).toContain("AEX1234");
      await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200);
      expect(err(await put(clerk, `/erp/receiving/transporter-notes/${note.id}`, TRUCK).expect(422)).message).toMatch(/Open transporter/);
      expect(err(await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(422)).message).toMatch(/already completed/);
    });
  });

  describe("the documented truck, end to end", () => {
    let truck: { id: string };
    let gdn60: { id: string; docNo: string };
    let gdn61: { id: string; docNo: string };
    let readings: string[];

    it("completing the note creates one GDN per grower, numbered in REVERSE order of adding (UQ-26)", async () => {
      truck = await newNote();
      await addGrower(clerk, truck.id, "V100060", 3).expect(201);
      await addGrower(clerk, truck.id, "V100061", 2).expect(201);
      const done = (await post(clerk, `/erp/receiving/transporter-notes/${truck.id}/complete`).expect(200)).body;
      expect(done.note.state).toBe("COMPLETED");
      expect(done.gdns.map((g: { growerNo: string }) => g.growerNo)).toEqual(["V100061", "V100060"]);
      [gdn61, gdn60] = done.gdns;
      expect(Number(gdn61!.docNo.slice(3))).toBeLessThan(Number(gdn60!.docNo.slice(3)));
      expect(done.gdns[1]).toMatchObject({ balesDeclared: 3, state: "OPEN", sellingDate: today });
      const lines = done.note.growers as Array<{ growerNo: string; gdnId: string }>;
      expect(lines.find((l) => l.growerNo === "V100060")!.gdnId).toBe(gdn60!.id);
    });

    it("captures the bales: the tally counts up, the mass comes from the scale, a digits-only grower number is accepted", async () => {
      readings = [];
      for (let i = 0; i < 3; i++) readings.push((await weigh()).scaleBarcode);
      expect(readings[0]).toMatch(new RegExp(`^${yymmdd(today)}\\d{4}$`));
      const results = [];
      for (const [i, code] of readings.entries()) results.push((await capture(clerk, code, i === 0 ? "100060" : "V100060", 1, String(i + 1)).expect(201)).body);
      expect(results.map((r) => [r.captured, r.declared, r.balanced])).toEqual([[1, 3, false], [2, 3, false], [3, 3, true]]);
      expect(results[0].message).toBe("Bale added");
      expect(results[0].bale.growerNo).toBe("V100060");
      const mass = (await h.prisma.scaleReading.findUniqueOrThrow({ where: { scaleBarcode: readings[0]! } })).mass;
      expect(results[0].bale.mass).toBe(mass);
      expect(await h.prisma.auditLog.count({ where: { action: "receiving.capture-bale", entityRef: { in: readings } } })).toBe(3);
    });

    it("applies the manual's checks in order, verbatim, and a failed attempt saves nothing", async () => {
      const spare = (await weigh()).scaleBarcode;
      const before = await h.prisma.floorBale.count();
      const cap = (over: Partial<{ scaleBarcode: string; growerNo: string; group: number | string; lot: string }>) => capture(clerk, over.scaleBarcode ?? spare, over.growerNo ?? "V100061", over.group ?? 1, over.lot ?? "1");
      expect(err(await cap({ scaleBarcode: "123" }).expect(422)).message).toBe("Please check barcode");
      expect(err(await cap({ growerNo: "V999999" }).expect(422)).message).toBe("Please check format and validity of grower number");
      expect(err(await cap({ growerNo: "V100150" }).expect(422)).message).toBe("The grower number does not have any pending delivery note");
      expect(err(await cap({ scaleBarcode: `${yymmdd(today)}9999` }).expect(422)).details?.key).toBe("SCALE_READING_MISSING");
      expect(err(await cap({ group: 0 }).expect(422)).details?.key).toBe("GROUP_INVALID");
      expect(err(await cap({ lot: "/3" }).expect(422)).message).toBe("Please enter a valid lot number");
      expect(err(await cap({ lot: "3a" }).expect(422)).message).toBe("Please enter a valid lot number");
      expect(await h.prisma.floorBale.count()).toBe(before);
      await cap({ lot: "12/3" }).expect(201); // a lot such as 12/3 is valid
      readings.push(spare);
    });

    it("refuses a scale barcode captured twice, and one already on a closed delivery", async () => {
      expect(err(await capture(clerk, readings[3]!, "V100061", 1, "5").expect(422)).details?.key).toBe("BALE_ALREADY_CAPTURED");
      const done = (await completeDelivery(clerk, "V100060").expect(200)).body;
      expect(done.message).toBe(`Delivery Document #${gdn60!.docNo} for grower V100060 is closed`);
      expect(done.note).toMatchObject({ state: "TICKETS_PRINTING", lotHighest: 3, lotLowest: 1 });
      expect(done.note.deliveryClosedAt).toBeTruthy();
      expect(err(await capture(clerk, readings[0]!, "V100061", 1, "7").expect(422)).message).toBe("Bale is already associated with a Closed Document");
      const extra = (await weigh()).scaleBarcode;
      expect(err(await capture(clerk, extra, "V100060", 1, "4").expect(422)).details?.key).toBe("NO_PENDING_DELIVERY");
    });

    it("will not complete a delivery whose tally is short, over, or has a repeated group and lot", async () => {
      // V100061 declared 2 and has 1 bale (lot 12/3)
      expect(err(await completeDelivery(clerk, "V100061").expect(422)).details?.key).toBe("TALLY_LESS");
      await capture(clerk, (await weigh()).scaleBarcode, "V100061", 1, "12/3").expect(201); // the same group and lot as the first
      expect((await completeDelivery(clerk, "V100061").expect(422)).body.error.message).toBe("Repeated Group & Lot Number Combination in line 2");
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: gdn61!.id } })).state).toBe("OPEN");
      await capture(clerk, (await weigh()).scaleBarcode, "V100061", 1, "13").expect(201);
      expect(err(await completeDelivery(clerk, "V100061").expect(422)).details?.key).toBe("TALLY_GREATER");
    });
  });

  describe("eject bale (supervisor)", () => {
    it("needs the permission and a reason, is audited, keeps the ejected row as history and lets the bale be captured again", async () => {
      const gr = await newGrower();
      const note = await newNote();
      await addGrower(clerk, note.id, gr, 1).expect(201);
      const done = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body;
      const gdn = done.gdns[0] as { id: string };
      const code = (await weigh()).scaleBarcode;
      await capture(clerk, code, gr, 1, "1").expect(201);

      await post(clerk, "/erp/receiving/bales/eject", { scaleBarcode: code, reason: "Captured on the wrong grower" }).expect(403);
      await post(supervisor, "/erp/receiving/bales/eject", { scaleBarcode: code, reason: "x" }).expect(422);
      const res = await post(supervisor, "/erp/receiving/bales/eject", { scaleBarcode: code, reason: "Captured on the wrong grower" }).expect(200);
      expect(res.body.bale.ejected).toBe(true);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "receiving.eject-bale", entityRef: code } });
      expect(audit.reason).toBe("Captured on the wrong grower");
      expect(await liveBales(gdn.id)).toBe(0);
      // the same scale barcode can now be captured again (a second row; the ejected one stays as history)
      await capture(clerk, code, gr, 1, "1").expect(201);
      expect(await h.prisma.floorBale.count({ where: { scaleBarcode: code } })).toBe(2);
      expect(err(await post(supervisor, "/erp/receiving/bales/eject", { scaleBarcode: `${yymmdd(today)}9998`, reason: "Wrong bale" }).expect(422)).message).toBe("Please check barcode");
    });

    it("reopens a closed delivery that has no ticket barcodes yet", async () => {
      const gr = await newGrower();
      const note = await newNote();
      await addGrower(clerk, note.id, gr, 1).expect(201);
      const gdn = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body.gdns[0] as { id: string };
      const code = (await weigh()).scaleBarcode;
      await capture(clerk, code, gr, 1, "1").expect(201);
      await completeDelivery(clerk, gr).expect(200);
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: gdn.id } })).state).toBe("TICKETS_PRINTING");
      const res = await post(supervisor, "/erp/receiving/bales/eject", { scaleBarcode: code, reason: "Wrong bale" }).expect(200);
      expect(res.body.reopened).toBe(true);
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: gdn.id } })).state).toBe("OPEN");
    });

    it("refuses once ticket barcodes exist on the delivery (reverse printing first)", async () => {
      const gr = await newGrower();
      const note = await newNote();
      await addGrower(clerk, note.id, gr, 1).expect(201);
      const gdn = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body.gdns[0] as { id: string };
      const code = (await weigh()).scaleBarcode;
      await capture(clerk, code, gr, 1, "1").expect(201);
      await completeDelivery(clerk, gr).expect(200);
      await h.prisma.floorBale.updateMany({ where: { scaleBarcode: code, ejected: false }, data: { ticketBarcode: `T${Date.now()}`.slice(0, 10) } });
      const res = await post(supervisor, "/erp/receiving/bales/eject", { scaleBarcode: code, reason: "Wrong bale" }).expect(422);
      expect(err(res).message).toMatch(/Ticket barcodes are already allocated/); // the server's wording (UQ-17); the mock says "Reverse printing"
      expect((await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: gdn.id } })).state).toBe("TICKETS_PRINTING");
    });
  });

  describe("two clerks at once", () => {
    it("the same scale barcode captured by two clerks at the same moment: exactly one wins, the other is told it is captured", async () => {
      const gr = await newGrower();
      const note = await newNote();
      await addGrower(clerk, note.id, gr, 3).expect(201);
      const gdn = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body.gdns[0] as { id: string };
      const code = (await weigh()).scaleBarcode;
      const clerk2 = await as("receiving-supervisor");
      const results = await Promise.all([capture(clerk, code, gr, 1, "1"), capture(clerk2, code, gr, 1, "2")]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      const loser = results.find((r) => r.status === 422)!;
      expect(err(loser).details?.key).toBe("BALE_ALREADY_CAPTURED");
      expect(await liveBales(gdn.id)).toBe(1);
    });

    it("six different bales captured at once into one delivery all land, each seeing its own tally", async () => {
      const gr = await newGrower();
      const note = await newNote();
      await addGrower(clerk, note.id, gr, 6).expect(201);
      const gdn = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body.gdns[0] as { id: string };
      const codes: string[] = [];
      for (let i = 0; i < 6; i++) codes.push((await weigh()).scaleBarcode);
      const results = await Promise.all(codes.map((c, i) => capture(clerk, c, gr, 1, String(i + 1))));
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201, 201]);
      expect(results.map((r) => r.body.captured).sort()).toEqual([1, 2, 3, 4, 5, 6]);
      expect(results.filter((r) => r.body.balanced)).toHaveLength(1);
      expect(await liveBales(gdn.id)).toBe(6);
    });

    it("a capture racing the completion of the same delivery never leaves a closed delivery with the wrong tally", async () => {
      const gr = await newGrower();
      const note = await newNote();
      await addGrower(clerk, note.id, gr, 2).expect(201);
      const gdn = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body.gdns[0] as { id: string };
      const [a, b, c] = [(await weigh()).scaleBarcode, (await weigh()).scaleBarcode, (await weigh()).scaleBarcode];
      await capture(clerk, a, gr, 1, "1").expect(201);
      await capture(clerk, b, gr, 1, "2").expect(201);
      await Promise.all([completeDelivery(clerk, gr), capture(clerk, c, gr, 1, "3")]);
      const after = await h.prisma.deliveryNote.findUniqueOrThrow({ where: { id: gdn.id } });
      const live = await liveBales(gdn.id);
      if (after.state === "TICKETS_PRINTING") expect(live).toBe(2); // completed first: the third bale was refused
      else expect([after.state, live]).toEqual(["OPEN", 3]); // captured first: completing was refused (tally greater)
    });
  });

  describe("selling-point scope and the snapshot", () => {
    it("a user restricted to another selling point sees none of this floor's documents and cannot change them", async () => {
      await h.prisma.sellingPoint.create({ data: { id: "BU", code: "BU", name: "Other floor" } });
      const roleId = "custom-receiving-bu";
      await h.prisma.role.create({ data: { id: roleId, name: "Receiving at BU", permissions: ["receiving.view", "receiving.create-delivery", "receiving.add-grower", "receiving.complete-delivery", "receiving.capture-bale"], source: "Custom role" } });
      const hash = (await h.prisma.staffUser.findUniqueOrThrow({ where: { email: "admin@tobacco-erp.test" } })).passwordHash;
      await h.prisma.staffUser.create({ data: { email: "bu.clerk@tobacco-erp.test", name: "BU Clerk", passwordHash: hash, activatedAt: new Date(), roles: { create: [{ roleId }] }, sellingPoints: { create: [{ sellingPointId: "BU" }] } } });
      const bu = bearer(await loginStaff(h, "bu.clerk@tobacco-erp.test", PASSWORD));

      const snap = (await get(bu, "/erp/receiving/snapshot").expect(200)).body;
      expect([snap.transporterNotes.length, snap.deliveryNotes.length, snap.bales.length]).toEqual([0, 0, 0]);
      const full = (await get(supervisor, "/erp/receiving/snapshot").expect(200)).body;
      expect(full.transporterNotes.length).toBeGreaterThan(5);
      expect(full.bales.length).toBeGreaterThan(5);
      expect(full.scaleReadings.length).toBeGreaterThan(0);

      const note = await newNote();
      expect([403, 404, 422]).toContain((await addGrower(bu, note.id, "V100060", 1)).status);
      expect([403, 404, 422]).toContain((await post(bu, `/erp/receiving/transporter-notes/${note.id}/complete`)).status);
      // nothing about the other floor's note changed
      expect((await h.prisma.transporterNote.findUniqueOrThrow({ where: { id: note.id } })).state).toBe("OPEN");
    });
  });
});
