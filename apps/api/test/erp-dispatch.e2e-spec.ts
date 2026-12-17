import { SHIPMENT_FILE_COLUMNS } from "@tobacco/validation";
import { API, PASSWORD, bearer, boot, describeDb, loginStaff, type Harness } from "./helpers";
import { erpFlow } from "./erp-flow.helpers";

/**
 * Internal ERP — floor dispatch (Phase 10, Manual 09) on a real database. Ports apps/web/src/mock/domain/dispatch.test.ts (same
 * verbatim refusals, same order of checks) and adds what the mock could not show: a bale is claimed with a conditional update so two
 * clerks cannot put it on two notes, posting re-checks every bale with its sale LOCKED (a sale un-released a moment ago blocks the
 * post even if the clerk had already pressed Done), a clerk restricted to another selling point is refused, and a shipment file is
 * history the database itself will not rewrite.
 */
describeDb("ERP floor dispatch API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let clerk: string;
  let sup: string;
  let dps: string;

  const base = { product: "GREEN", noTransportDetails: false, transportName: "Zim Haulage", truckReg: "ZAB 1234", driver: "Moses Phiri", driverNationalId: "63-111111-A-11", driverCell: "0771111111" };

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_006_001 });
    await f.setSaleDate();
    [clerk, sup, dps] = await Promise.all([f.as("dispatch-clerk"), f.as("dispatch-supervisor"), f.as("data-processing-supervisor")]);
  });
  afterAll(async () => {
    await h?.close();
  });

  const newNote = async (warehouseCode = "CURVERID", token = clerk) => (await f.post(token, "/erp/dispatch/notes", { ...base, warehouseCode }).expect(201)).body as { id: string; ref: string; state: string; totalBales: number; totalMass: number; baleIds: string[] };
  const scan = (noteId: string, barcode: string, token = clerk) => f.post(token, `/erp/dispatch/notes/${noteId}/scan`, { barcode });
  const done = (noteId: string, token = clerk) => f.post(token, `/erp/dispatch/notes/${noteId}/loading-done`);
  const post = (noteId: string, body: object = {}, token = clerk) => f.post(token, `/erp/dispatch/notes/${noteId}/post`, body);
  const cancel = (noteId: string, reason: string, token = sup) => f.post(token, `/erp/dispatch/notes/${noteId}/cancel`, { reason });
  const reset = (noteId: string, reason: string, token = sup) => f.post(token, `/erp/dispatch/notes/${noteId}/reset`, { reason });
  const shipmentFile = (noteId: string, token = sup) => f.post(token, `/erp/dispatch/notes/${noteId}/shipment-file`);
  const noteOf = (id: string) => h.prisma.floorDispatchNote.findUniqueOrThrow({ where: { id } });
  const baleOf = (ticket: string) => h.prisma.floorBale.findFirstOrThrow({ where: { ticketBarcode: ticket } });
  const auditOf = (action: string, entityId: string) => h.prisma.auditLog.findMany({ where: { action, entityId }, orderBy: { occurredAt: "asc" } });

  /** A Balanced, RELEASED sale of `bales` bales (buyer JM, who packs at CURVERID): what the floor may dispatch. */
  const releasedSale = async (bales = 2, prices?: number[]) => {
    const d = await f.balancedSale({ bales, prices });
    await f.post(dps, `/erp/sales/${d.saleId}/release`).expect(200);
    return d;
  };

  describe("set-up facts the specs rely on", () => {
    it("buyer JM packs at CURVERID and DEMOWH2 is another active warehouse", async () => {
      expect((await h.prisma.floorBuyer.findUniqueOrThrow({ where: { code: "JM" } })).packingWarehouseCode).toBe("CURVERID");
      expect((await h.prisma.floorWarehouse.findUniqueOrThrow({ where: { code: "DEMOWH2" } })).active).toBe(true);
    });
  });

  describe("initiate", () => {
    it("creates a Draft note with an FLDN reference that counts up; the transport details are kept", async () => {
      const a = await newNote();
      expect(a).toMatchObject({ state: "DRAFT", warehouseCode: "CURVERID", totalBales: 0, totalMass: 0, baleIds: [], transportName: "Zim Haulage", truckReg: "ZAB 1234", driver: "Moses Phiri" });
      expect(a.ref).toMatch(/^FLDN\/\d{4}\/\d{2}\/\d{4}$/);
      expect(a.id).toMatch(/^fldn-\d{6}-\d{4}$/);
      const b = await newNote();
      expect(Number(b.ref.slice(-4))).toBe(Number(a.ref.slice(-4)) + 1);
      const audit = await auditOf("dispatch.create", a.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ entityRef: a.ref });
    });

    it("needs transport details unless 'No Transportation Details' is ticked — and then keeps none", async () => {
      const bad = await f.post(clerk, "/erp/dispatch/notes", { ...base, warehouseCode: "CURVERID", transportName: "", truckReg: "" }).expect(422);
      expect(JSON.stringify(bad.body.error)).toMatch(/Transport name is required/);
      const ok = (await f.post(clerk, "/erp/dispatch/notes", { warehouseCode: "CURVERID", product: "GREEN", noTransportDetails: true, transportName: "Ignored", truckReg: "IGN 1" }).expect(201)).body;
      expect(ok).toMatchObject({ noTransportDetails: true });
      expect(ok.transportName).toBeUndefined();
      expect(ok.truckReg).toBeUndefined();
    });

    it("an unknown or inactive destination warehouse is refused with the documented pointer; creating a note needs dispatch.create", async () => {
      expect(f.err(await f.post(clerk, "/erp/dispatch/notes", { ...base, warehouseCode: "NOPE" }).expect(422)).message).toMatch(/Destination warehouse not found or inactive/);
      await h.prisma.floorWarehouse.update({ where: { code: "DEMOWH2" }, data: { active: false } });
      try {
        expect(f.err(await f.post(clerk, "/erp/dispatch/notes", { ...base, warehouseCode: "DEMOWH2" }).expect(422)).message).toMatch(/not found or inactive/);
      } finally {
        await h.prisma.floorWarehouse.update({ where: { code: "DEMOWH2" }, data: { active: true } });
      }
      await f.post(await f.as("receiving-clerk"), "/erp/dispatch/notes", { ...base, warehouseCode: "CURVERID" }).expect(403);
      await h.http().post(`${API}/erp/dispatch/notes`).send({ ...base, warehouseCode: "CURVERID" }).expect(401);
    });

    it("the snapshot never refuses: dispatch staff see notes newest first with their bales, others get nothing", async () => {
      const note = await newNote();
      const snap = (await f.get(clerk, "/erp/dispatch/snapshot").expect(200)).body;
      expect(snap.dispatchNotes[0].id).toBe(note.id);
      expect(Array.isArray(snap.shipmentExports)).toBe(true);
      const outsider = (await f.get(await f.as("timb-clerk"), "/erp/dispatch/snapshot").expect(200)).body;
      expect(outsider).toEqual({ dispatchNotes: [], shipmentExports: [] });
      await h.http().get(`${API}/erp/dispatch/snapshot`).expect(401);
    });
  });

  describe("scan", () => {
    it("accepts released JM bales for CURVERID and keeps the totals; the scan is audited", async () => {
      const d = await releasedSale(3);
      const masses = [112, 98, 105];
      await f.setMasses(d.gdnId, masses);
      const note = await newNote();
      for (const t of d.ticketBarcodes) {
        const res = (await scan(note.id, t).expect(200)).body;
        expect(res.baleId).toBeTruthy();
      }
      const after = await noteOf(note.id);
      expect([after.totalBales, after.totalMass]).toEqual([3, 315]);
      const snap = (await f.get(clerk, "/erp/dispatch/snapshot").expect(200)).body.dispatchNotes.find((n: { id: string }) => n.id === note.id);
      expect(snap.baleIds).toHaveLength(3);
      expect(await auditOf("dispatch.scan", note.id)).toHaveLength(3);
      const b = await baleOf(d.ticketBarcodes[0]!);
      expect(b.dispatchNoteId).toBe(note.id);
    });

    it("refuses an unknown barcode with the documented text and changes nothing", async () => {
      const note = await newNote();
      expect(f.err(await scan(note.id, "1000009999").expect(422)).message).toBe("Cannot find the bale: 1000009999");
      expect(await noteOf(note.id)).toMatchObject({ totalBales: 0, totalMass: 0 });
    });

    it("refuses a bale whose sale has not been released", async () => {
      const d = await f.balancedSale({ bales: 1 });
      const note = await newNote();
      const t = d.ticketBarcodes[0]!;
      const e = f.err(await scan(note.id, t).expect(422));
      expect(e.message).toBe(`Bale '${t}' cannot be dispatched: its sale has not been released yet.`);
      expect(e.details?.key).toBe("DISPATCH_NOT_RELEASED");
      expect((await baleOf(t)).dispatchNoteId).toBeNull();
    });

    it("refuses a bale whose buyer packs at a different warehouse", async () => {
      const d = await releasedSale(1);
      const note = await newNote("DEMOWH2");
      expect(f.err(await scan(note.id, d.ticketBarcodes[0]!).expect(422)).message).toMatch(/wrong warehouse — its buyer packs at CURVERID/);
    });

    it("refuses the rejected sale codes RO, RH and CO — and a code that is not on the list passes", async () => {
      const d = await releasedSale(4);
      const note = await newNote();
      for (const [i, code] of (["RO", "RH", "CO"] as const).entries()) {
        const t = d.ticketBarcodes[i]!;
        await h.prisma.floorBale.updateMany({ where: { ticketBarcode: t }, data: { saleCode: code } });
        expect(f.err(await scan(note.id, t).expect(422)).message).toMatch(new RegExp(`rejected sale code \\(${code}\\)`));
        expect((await baleOf(t)).dispatchNoteId).toBeNull();
      }
      await h.prisma.floorBale.updateMany({ where: { ticketBarcode: d.ticketBarcodes[3]! }, data: { saleCode: "OK" } });
      await scan(note.id, d.ticketBarcodes[3]!).expect(200);
    });

    it("never dispatches a bale twice — not on another note and not on the same note", async () => {
      const d = await releasedSale(1);
      const a = await newNote();
      const b = await newNote();
      await scan(a.id, d.ticketBarcodes[0]!).expect(200);
      expect(f.err(await scan(b.id, d.ticketBarcodes[0]!).expect(422)).message).toBe(`Bale '${d.ticketBarcodes[0]}' is already on dispatch note ${a.ref}.`);
      expect(f.err(await scan(a.id, d.ticketBarcodes[0]!).expect(422)).message).toMatch(/already on dispatch note/);
      expect((await noteOf(a.id)).totalBales).toBe(1);
      expect((await noteOf(b.id)).totalBales).toBe(0);
    });

    it("needs dispatch.scan and a Draft note; an unknown note is 404", async () => {
      const d = await releasedSale(2);
      const note = await newNote();
      await scan(note.id, d.ticketBarcodes[0]!, await f.as("accounts")).expect(403);
      await scan(note.id, d.ticketBarcodes[0]!).expect(200);
      await post(note.id, { confirmWithoutDone: true }).expect(200);
      expect(f.err(await scan(note.id, d.ticketBarcodes[1]!).expect(422)).message).toBe("Bales can only be scanned onto a draft dispatch note.");
      await scan("fldn-209912-9999", d.ticketBarcodes[0]!).expect(404);
    });

    it("a clerk who may only work at another selling point is refused for this floor's bale", async () => {
      const d = await releasedSale(1);
      try {
        await h.prisma.sellingPoint.upsert({ where: { id: "BU" }, update: {}, create: { id: "BU", code: "BU", name: "Other floor" } });
        const roleId = "custom-dispatch-bu";
        await h.prisma.role.upsert({ where: { id: roleId }, update: {}, create: { id: roleId, name: "Dispatch at BU", permissions: ["dispatch.view", "dispatch.create", "dispatch.scan", "dispatch.post"], source: "Custom role" } });
        const hash = (await h.prisma.staffUser.findUniqueOrThrow({ where: { email: "admin@tobacco-erp.test" } })).passwordHash;
        await h.prisma.staffUser.create({ data: { email: "bu.dispatch@tobacco-erp.test", name: "BU Dispatch", passwordHash: hash, activatedAt: new Date(), roles: { create: [{ roleId }] }, sellingPoints: { create: [{ sellingPointId: "BU" }] } } });
        const bu = bearer(await loginStaff(h, "bu.dispatch@tobacco-erp.test", PASSWORD));
        const note = await newNote("CURVERID", bu);
        const res = await scan(note.id, d.ticketBarcodes[0]!, bu).expect(403);
        expect(res.body.error.code).toBe("SELLING_POINT_FORBIDDEN");
        expect((await baleOf(d.ticketBarcodes[0]!)).dispatchNoteId).toBeNull();
        await scan(note.id, d.ticketBarcodes[0]!).expect(200); // the unrestricted clerk may take the very same bale: only the scope refused it
      } finally {
        // a second ACTIVE selling point changes which floor an unrestricted user is pinned to (the context takes the first by code), so leave none behind
        await h.prisma.staffUser.deleteMany({ where: { email: "bu.dispatch@tobacco-erp.test" } });
        await h.prisma.role.deleteMany({ where: { id: "custom-dispatch-bu" } });
        await h.prisma.sellingPoint.deleteMany({ where: { id: "BU" } });
      }
    });

    it("is atomic: a refused scan changes nothing (note, totals, bale, audit)", async () => {
      const d = await f.balancedSale({ bales: 1 }); // not released
      const note = await newNote();
      const before = { note: await noteOf(note.id), audit: await h.prisma.auditLog.count({ where: { entityId: note.id } }), bale: await baleOf(d.ticketBarcodes[0]!) };
      await scan(note.id, d.ticketBarcodes[0]!).expect(422);
      expect(await noteOf(note.id)).toEqual(before.note);
      expect(await h.prisma.auditLog.count({ where: { entityId: note.id } })).toBe(before.audit);
      expect(await baleOf(d.ticketBarcodes[0]!)).toEqual(before.bale);
    });
  });

  describe("races", () => {
    it("two clerks scanning the same bale onto two notes: exactly one wins and the bale is on exactly one note", async () => {
      const d = await releasedSale(1);
      const [a, b] = [await newNote(), await newNote()];
      const other = await f.as("dispatch-supervisor"); // a second person (the supervisor also holds dispatch.scan)
      const results = await Promise.all([scan(a.id, d.ticketBarcodes[0]!, clerk), scan(b.id, d.ticketBarcodes[0]!, other)]);
      const codes = results.map((r) => r.status).sort();
      expect(codes).toEqual([200, 422]);
      const loser = results.find((r) => r.status === 422)!;
      expect(f.err(loser).details?.key).toBe("DISPATCH_ALREADY_ON_NOTE");
      const bale = await baleOf(d.ticketBarcodes[0]!);
      const winner = results[0]!.status === 200 ? a : b;
      expect(bale.dispatchNoteId).toBe(winner.id);
      expect((await noteOf(a.id)).totalBales + (await noteOf(b.id)).totalBales).toBe(1);
    });

    it("the same bale scanned twice at once onto one note is accepted once", async () => {
      const d = await releasedSale(1);
      const note = await newNote();
      const results = await Promise.all([scan(note.id, d.ticketBarcodes[0]!), scan(note.id, d.ticketBarcodes[0]!), scan(note.id, d.ticketBarcodes[0]!)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 422, 422]);
      expect((await noteOf(note.id)).totalBales).toBe(1);
    });

    it("posting re-checks every bale with its sale LOCKED: a sale un-released while the post waits blocks it", async () => {
      const d = await releasedSale(2);
      const note = await newNote();
      for (const t of d.ticketBarcodes) await scan(note.id, t).expect(200);
      await done(note.id).expect(200);

      let pending: Promise<{ status: number; body: { error?: { message?: string } } }> | undefined;
      await h.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM sales WHERE id = ${d.saleId} FOR UPDATE`; // the reversal holds the sale…
        pending = post(note.id).then((r) => r); // …the post starts and has to wait for it
        await new Promise((r) => setTimeout(r, 400));
        await tx.sale.update({ where: { id: d.saleId }, data: { released: false } }); // …and the sale is un-released before it commits
      });
      const res = await pending!;
      expect(res.status).toBe(422);
      expect(res.body.error?.message).toMatch(/The dispatch note is not valid: .*not been released/);
      expect((await noteOf(note.id)).state).toBe("DRAFT");
      expect(await auditOf("dispatch.post", note.id)).toHaveLength(0);
    });
  });

  describe("remove bale, Done and post", () => {
    const loaded = async (bales = 3) => {
      const d = await releasedSale(bales);
      await f.setMasses(d.gdnId, [100, 101, 102, 103].slice(0, bales));
      const note = await newNote();
      for (const t of d.ticketBarcodes) await scan(note.id, t).expect(200);
      return { d, note };
    };

    it("removes a bale on a draft note, frees it, and it can be scanned again", async () => {
      const { d, note } = await loaded(3);
      const bale = await baleOf(d.ticketBarcodes[0]!);
      const res = (await f.post(clerk, `/erp/dispatch/notes/${note.id}/remove-bale`, { baleId: bale.id }).expect(200)).body;
      expect([res.totalBales, res.totalMass]).toEqual([2, 203]);
      expect((await baleOf(d.ticketBarcodes[0]!)).dispatchNoteId).toBeNull();
      await scan(note.id, d.ticketBarcodes[0]!).expect(200);
      expect((await noteOf(note.id)).totalBales).toBe(3);
      expect(await auditOf("dispatch.remove-bale", note.id)).toHaveLength(1);
    });

    it("a bale that is not on this note cannot be removed from it", async () => {
      const { note } = await loaded(1);
      const other = await releasedSale(1);
      const stray = await baleOf(other.ticketBarcodes[0]!);
      expect(f.err(await f.post(clerk, `/erp/dispatch/notes/${note.id}/remove-bale`, { baleId: stray.id }).expect(422)).message).toBe("That bale is not on this dispatch note.");
    });

    it("refuses removal on a posted note with the documented message", async () => {
      const { d, note } = await loaded(2);
      await done(note.id).expect(200);
      await post(note.id).expect(200);
      const bale = await baleOf(d.ticketBarcodes[0]!);
      const e = f.err(await f.post(clerk, `/erp/dispatch/notes/${note.id}/remove-bale`, { baleId: bale.id }).expect(422));
      expect(e.message).toBe("You can only remove bales from a draft dispatch note.");
      expect((await baleOf(d.ticketBarcodes[0]!)).dispatchNoteId).toBe(note.id);
    });

    it("needs bales and 'Done' (or an explicit confirmation) to post; a posted note carries its date, poster and audit", async () => {
      const empty = await newNote();
      expect(f.err(await post(empty.id).expect(422)).message).toMatch(/at least one bale/);
      expect(f.err(await done(empty.id).expect(422)).message).toMatch(/Scan at least one bale/);

      const { note } = await loaded(3);
      expect(f.err(await post(note.id).expect(422)).message).toMatch(/Click Done/);
      await done(note.id).expect(200);
      const posted = (await post(note.id).expect(200)).body;
      expect(posted).toMatchObject({ state: "POSTED", dispatchDate: f.today, totalBales: 3 });
      expect(posted.postedBy).toBeTruthy();
      expect(posted.postedAt).toBeTruthy();
      const audit = await auditOf("dispatch.post", note.id);
      expect(audit).toHaveLength(1);
      expect(f.err(await post(note.id).expect(422)).message).toBe("Only a draft dispatch note can be posted.");
      expect(f.err(await done(note.id).expect(422)).message).toBe("Only a draft dispatch note can be marked as loaded.");
    });

    it("confirmWithoutDone posts a note whose load was never marked done", async () => {
      const { note } = await loaded(1);
      expect((await post(note.id, { confirmWithoutDone: true }).expect(200)).body.state).toBe("POSTED");
    });

    it("changing the load after 'Done' requires Done again", async () => {
      const { d, note } = await loaded(3);
      await done(note.id).expect(200);
      expect((await noteOf(note.id)).loadingDoneAt).not.toBeNull();
      await f.post(clerk, `/erp/dispatch/notes/${note.id}/remove-bale`, { baleId: (await baleOf(d.ticketBarcodes[2]!)).id }).expect(200);
      expect((await noteOf(note.id)).loadingDoneAt).toBeNull();
      expect(f.err(await post(note.id).expect(422)).message).toMatch(/Click Done/);
      await done(note.id).expect(200);
      await scan(note.id, d.ticketBarcodes[2]!).expect(200); // scanning also clears Done
      expect((await noteOf(note.id)).loadingDoneAt).toBeNull();
    });

    it("re-validates at post time: a sale un-released after scanning blocks the post and the note stays Draft", async () => {
      const { d, note } = await loaded(2);
      await done(note.id).expect(200);
      await h.prisma.sale.update({ where: { id: d.saleId }, data: { released: false } });
      const e = f.err(await post(note.id).expect(422));
      expect(e.message).toMatch(/^The dispatch note is not valid: Bale '\d+[0-9A-Z]' cannot be dispatched: its sale has not been released yet\. \(\+1 more\)$/);
      expect(await noteOf(note.id)).toMatchObject({ state: "DRAFT", postedAt: null });
      await h.prisma.sale.update({ where: { id: d.saleId }, data: { released: true } });
      await post(note.id).expect(200);
    });

    it("clerks cannot post without dispatch.post; no token is 401", async () => {
      const { note } = await loaded(1);
      await done(note.id).expect(200);
      await post(note.id, {}, await f.as("accounts")).expect(403);
      await h.http().post(`${API}/erp/dispatch/notes/${note.id}/post`).send({}).expect(401);
    });
  });

  describe("cancel, delete and reset", () => {
    it("cancels a Draft with a reason, frees the bales and keeps the note and its record of bales", async () => {
      const d = await releasedSale(2);
      const note = await newNote();
      for (const t of d.ticketBarcodes) await scan(note.id, t).expect(200);
      await cancel(note.id, "Wrong truck", clerk).expect(403);
      await cancel(note.id, "").expect(422);
      const cancelled = (await cancel(note.id, "Wrong truck").expect(200)).body;
      expect(cancelled).toMatchObject({ state: "CANCELLED", cancelReason: "Wrong truck" });
      const row = await noteOf(note.id);
      expect(row.cancelledBaleIds).toHaveLength(2);
      expect(row.cancelledBy).toBeTruthy();
      for (const t of d.ticketBarcodes) expect((await baleOf(t)).dispatchNoteId).toBeNull();
      expect((await auditOf("dispatch.cancel", note.id))[0]).toMatchObject({ reason: "Wrong truck" });
      // the snapshot still lists it, with the bales it held
      const listed = (await f.get(clerk, "/erp/dispatch/snapshot").expect(200)).body.dispatchNotes.find((n: { id: string }) => n.id === note.id);
      expect(listed.baleIds).toHaveLength(2);
      // …and the freed bales go on another note
      const next = await newNote();
      await scan(next.id, d.ticketBarcodes[0]!).expect(200);
      // a cancelled note takes no more bales and cannot be cancelled again
      expect(f.err(await scan(note.id, d.ticketBarcodes[1]!).expect(422)).message).toMatch(/draft dispatch note/);
      expect(f.err(await cancel(note.id, "Again please").expect(422)).message).toMatch(/Only a draft dispatch note can be cancelled/);
    });

    it("cannot cancel a posted note", async () => {
      const d = await releasedSale(1);
      const note = await newNote();
      await scan(note.id, d.ticketBarcodes[0]!).expect(200);
      await post(note.id, { confirmWithoutDone: true }).expect(200);
      expect(f.err(await cancel(note.id, "Changed mind").expect(422)).message).toMatch(/Only a draft dispatch note can be cancelled/);
      expect((await noteOf(note.id)).state).toBe("POSTED");
    });

    it("never deletes: the verbatim documented message, and the note stays", async () => {
      const note = await newNote();
      const res = await h.http().delete(`${API}/erp/dispatch/notes/${note.id}`).set("Authorization", sup).expect(422);
      expect(f.err(res).message).toBe("You cannot delete dispatch notes. Please cancel them instead.");
      expect(await noteOf(note.id)).toMatchObject({ state: "DRAFT" });
      await h.http().delete(`${API}/erp/dispatch/notes/${note.id}`).set("Authorization", await f.as("accounts")).expect(403);
    });

    it("a supervisor resets a Posted note to Draft (with a reason); a draft cannot be reset; the clerk cannot", async () => {
      const d = await releasedSale(2);
      const note = await newNote();
      for (const t of d.ticketBarcodes) await scan(note.id, t).expect(200);
      expect(f.err(await reset(note.id, "Load error").expect(422)).message).toBe("Only a posted dispatch note can be reset to draft.");
      await post(note.id, { confirmWithoutDone: true }).expect(200);
      await reset(note.id, "Load error", clerk).expect(403);
      await reset(note.id, "").expect(422);
      const draft = (await reset(note.id, "Load error").expect(200)).body;
      expect(draft.state).toBe("DRAFT");
      expect(draft.postedAt).toBeUndefined();
      expect(draft.dispatchDate).toBeUndefined();
      expect(await noteOf(note.id)).toMatchObject({ state: "DRAFT", postedAt: null, postedBy: null, dispatchDate: null, loadingDoneAt: null });
      expect((await auditOf("dispatch.reset", note.id))[0]).toMatchObject({ reason: "Load error" });
      // reset is how bales come off a posted note
      await f.post(clerk, `/erp/dispatch/notes/${note.id}/remove-bale`, { baleId: (await baleOf(d.ticketBarcodes[0]!)).id }).expect(200);
      expect((await noteOf(note.id)).totalBales).toBe(1);
    });

    it("a note whose shipment file exists can no longer be reset", async () => {
      const d = await releasedSale(1);
      const note = await newNote();
      await scan(note.id, d.ticketBarcodes[0]!).expect(200);
      await post(note.id, { confirmWithoutDone: true }).expect(200);
      await shipmentFile(note.id).expect(201);
      expect(f.err(await reset(note.id, "Too late").expect(422)).message).toMatch(/shipment file was already generated/);
      expect((await noteOf(note.id)).state).toBe("POSTED");
    });
  });

  describe("shipment file", () => {
    it("needs a Posted note (documented message) and dispatch.generate-shipment-file", async () => {
      const note = await newNote();
      expect(f.err(await shipmentFile(note.id).expect(422)).message).toBe("The dispatch note must be in Posted state to generate a shipment file.");
      const d = await releasedSale(1);
      await scan(note.id, d.ticketBarcodes[0]!).expect(200);
      await post(note.id, { confirmWithoutDone: true }).expect(200);
      await shipmentFile(note.id, clerk).expect(403);
    });

    it("produces the flagged demo-format CSV, one row per bale, and keeps every file as history", async () => {
      const d = await releasedSale(3);
      await f.setMasses(d.gdnId, [112, 98, 105]);
      const note = await newNote();
      for (const t of d.ticketBarcodes) await scan(note.id, t).expect(200);
      await post(note.id, { confirmWithoutDone: true }).expect(200);

      const first = (await shipmentFile(note.id).expect(201)).body;
      expect(first.filename).toBe(`${note.ref.replaceAll("/", "_")}.csv`);
      expect(first).toMatchObject({ isMockFormat: true, rowCount: 3 });
      const lines = first.csv.trim().split(/\r?\n/);
      expect(lines[0]).toBe(SHIPMENT_FILE_COLUMNS.join(","));
      expect(lines).toHaveLength(4);
      expect(lines[1]).toContain(note.ref);
      expect(lines[1]).toContain("CURVERID");
      expect(lines[1]).toContain("JM");
      expect(lines[1]).toContain(f.today);
      for (const t of d.ticketBarcodes) expect(first.csv).toContain(t);

      const second = (await shipmentFile(note.id).expect(201)).body;
      expect(second.filename).toBe(`${note.ref.replaceAll("/", "_")}_v2.csv`);
      expect(await h.prisma.shipmentExport.count({ where: { dispatchNoteId: note.id } })).toBe(2);
      expect(await auditOf("dispatch.generate-shipment-file", note.id)).toHaveLength(2);
      const snap = (await f.get(clerk, "/erp/dispatch/snapshot").expect(200)).body.shipmentExports.filter((s: { dispatchNoteId: string }) => s.dispatchNoteId === note.id);
      expect(snap).toHaveLength(2);
    });

    it("a generated file is history: the database refuses to change or delete it", async () => {
      const d = await releasedSale(1);
      const note = await newNote();
      await scan(note.id, d.ticketBarcodes[0]!).expect(200);
      await post(note.id, { confirmWithoutDone: true }).expect(200);
      await shipmentFile(note.id).expect(201);
      const file = await h.prisma.shipmentExport.findFirstOrThrow({ where: { dispatchNoteId: note.id } });
      await expect(h.prisma.shipmentExport.update({ where: { id: file.id }, data: { csv: "tampered" } })).rejects.toThrow();
      await expect(h.prisma.shipmentExport.delete({ where: { id: file.id } })).rejects.toThrow();
      expect((await h.prisma.shipmentExport.findUniqueOrThrow({ where: { id: file.id } })).csv).toBe(file.csv);
    });
  });
});
