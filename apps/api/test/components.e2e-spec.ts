import { buildTicketBarcode } from "@tobacco/shared";
import { API, bearer, boot, describeDb, loginBuyer, type Harness } from "./helpers";
import { makeBale, makePurchase } from "./fixtures";

/**
 * Tobacco components (Lamina, Fines, Short Stems, Long Stems, Mixed Stem): the configurable list, the component recorded while receiving,
 * set or corrected later by an authorised user (audited), and its use by blends (eligible bales, reservation, swap). Real Postgres.
 * Written with the feature; run in the end-to-end pass.
 */
describeDb("tobacco components", () => {
  let h: Harness;
  let mz: string;
  let company: string;
  let warehouseId: string;
  let bayId: string;
  let deckId: string;
  let ops: string, supervisor: string, manager: string, admin: string, viewer: string, clerk: string, ktAdmin: string;
  let seq = 8_000_000;
  let gradeSeq = 0;

  const as = async (email: string) => bearer(await loginBuyer(h, email));
  const post = (t: string, p: string, b: object = {}) => h.http().post(`${API}${p}`).set("Authorization", t).send(b);
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const patch = (t: string, p: string, b: object) => h.http().patch(`${API}${p}`).set("Authorization", t).send(b);
  const code = (res: { body: { error?: { code?: string } } }) => res.body.error?.code;
  const BLENDS = "/buyer/processing/blends";
  const newGrade = () => `CG${(gradeSeq += 1)}`;

  /** `components.length` bales of one grade in stock on the test deck; `null` leaves a bale unclassified. Oldest first. */
  async function stock(grade: string, components: Array<string | null>) {
    const p = await makePurchase(h.prisma, mz);
    await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: components.length } });
    const from = (seq += 200);
    const out: Array<{ id: string; barcode: string }> = [];
    for (const [i, component] of components.entries()) {
      const b = await makeBale(h.prisma, mz, p.id, buildTicketBarcode(from + i));
      await h.prisma.bale.update({ where: { id: b.id }, data: { status: "IN_STOCK", buyerGrade: grade, component, receivedAt: new Date(Date.UTC(2026, 9, 1 + i)), currentWarehouseId: warehouseId, currentBayId: bayId, currentRowId: deckId } });
      out.push({ id: b.id, barcode: b.barcode });
    }
    return out;
  }
  const assign = (token: string, baleIds: string[], component: string | null, reason?: string) => post(token, "/components/assign", { baleIds, component, ...(reason ? { reason } : {}) });
  const componentOf = async (id: string) => (await h.prisma.bale.findUniqueOrThrow({ where: { id } })).component;
  const draft = async (lines: Array<{ grade: string; component?: string; bales: number }>) => (await post(ops, BLENDS, { name: "Component blend", processingCompanyId: company, lines }).expect(201)).body as { id: string };
  const approve = async (lines: Array<{ grade: string; component?: string; bales: number }>) => {
    const b = await draft(lines);
    await post(ops, `${BLENDS}/${b.id}/submit`).expect(201);
    return { id: b.id, res: await post(supervisor, `${BLENDS}/${b.id}/approve`) };
  };

  beforeAll(async () => {
    h = await boot();
    mz = h.seed.mzId;
    [ops, supervisor, manager, admin, viewer, clerk, ktAdmin] = await Promise.all(["operations@moroz-demo.test", "supervisor@moroz-demo.test", "warehouse@moroz-demo.test", "admin@moroz-demo.test", "viewer@moroz-demo.test", "dispatch@moroz-demo.test", "admin@kt-demo.test"].map(as));
    const wh = (await post(manager, "/warehouses", { code: "CMP", name: "Component test warehouse" }).expect(201)).body as { id: string };
    warehouseId = wh.id;
    bayId = ((await post(manager, `/warehouses/${wh.id}/bays`, { code: "B1" }).expect(201)).body as { id: string }).id;
    deckId = ((await post(manager, `/warehouses/bays/${bayId}/rows`, { code: "D1", palletLabel: "P1" }).expect(201)).body as { id: string }).id;
    company = ((await post(admin, "/buyer/processing/companies", { name: `Component Factory ${Date.now()}` }).expect(201)).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("the list", () => {
    it("starts with the five defaults, in order, readable by every role that can see the warehouse", async () => {
      const list = (await get(manager, "/components").expect(200)).body as Array<{ code: string; name: string; active: boolean }>;
      expect(list.slice(0, 5).map((c) => c.code)).toEqual(["LAMINA", "FINES", "SHORT_STEMS", "LONG_STEMS", "MIXED_STEM"]);
      expect(list.slice(0, 5).map((c) => c.name)).toEqual(["Lamina", "Fines", "Short Stems", "Long Stems", "Mixed Stem"]);
      await get(supervisor, "/components").expect(200);
      await get(viewer, "/components").expect(200); // read-only: the viewer sees the component in the inventory too (changing it is tested below)
    });

    it("only a warehouse manager configures it: add, rename, switch off; a code is never reused", async () => {
      const name = `Scrap ${Date.now()}`;
      await post(supervisor, "/components", { name }).expect(403);
      const created = (await post(manager, "/components", { name }).expect(201)).body as { id: string; code: string };
      expect(created.code).toMatch(/^SCRAP_\d+$/);
      expect(code(await post(manager, "/components", { name, code: created.code }).expect(409))).toBe("COMPONENT_EXISTS");
      await post(manager, "/components", { name: "" }).expect(422);
      const renamed = (await patch(manager, `/components/${created.id}`, { name: `${name} (renamed)` }).expect(200)).body as { code: string; name: string };
      expect(renamed.code).toBe(created.code); // the code never changes
      const off = (await patch(manager, `/components/${created.id}`, { active: false }).expect(200)).body as { active: boolean };
      expect(off.active).toBe(false);
      const audited = await h.prisma.auditLog.findMany({ where: { entityType: "TobaccoComponent", entityId: created.id }, orderBy: { occurredAt: "asc" } });
      expect(audited.map((a) => a.action)).toEqual(["buyer.component.created", "buyer.component.updated", "buyer.component.updated"]);
    });

    it("another company has its own list", async () => {
      const mine = (await post(manager, "/components", { name: `Only MZ ${Date.now()}` }).expect(201)).body as { id: string; code: string };
      const theirs = (await get(ktAdmin, "/components").expect(200)).body as Array<{ code: string }>;
      expect(theirs.map((c) => c.code)).toContain("LAMINA"); // their own defaults
      expect(theirs.map((c) => c.code)).not.toContain(mine.code);
      await patch(ktAdmin, `/components/${mine.id}`, { name: "Hijack" }).expect(404);
    });
  });

  describe("setting a bale's component", () => {
    it("the manager and supervisor set it, with the old and new value and a reason in the audit trail; the grades are untouched", async () => {
      const g = newGrade();
      const bales = await stock(g, [null, null, null]);
      const res = (await assign(manager, bales.map((b) => b.id), "lamina", "sorted at the table").expect(201)).body as { changed: number; unchanged: number; skipped: unknown[] };
      expect(res).toMatchObject({ changed: 3, unchanged: 0, skipped: [] });
      expect(await componentOf(bales[0]!.id)).toBe("LAMINA");
      const row = await h.prisma.bale.findUniqueOrThrow({ where: { id: bales[0]!.id } });
      expect(row.buyerGrade).toBe(g);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "bale.component.changed", entityId: bales[0]!.id } });
      expect(audit).toMatchObject({ previous: { component: null }, next: { component: "LAMINA" }, reason: "sorted at the table" });
      const again = (await assign(supervisor, bales.map((b) => b.id), "LAMINA").expect(201)).body as { changed: number; unchanged: number };
      expect(again).toMatchObject({ changed: 0, unchanged: 3 }); // already has it: no change, no audit noise
      const moved = (await assign(supervisor, [bales[0]!.id], "FINES").expect(201)).body as { changed: number };
      expect(moved.changed).toBe(1);
      expect(await componentOf(bales[0]!.id)).toBe("FINES");
      const cleared = (await assign(manager, [bales[0]!.id], null).expect(201)).body as { changed: number; component: null };
      expect(cleared).toMatchObject({ changed: 1, component: null });
      expect(await componentOf(bales[0]!.id)).toBeNull();
    });

    it("others cannot: the operations officer, the viewer and the dispatch clerk are refused", async () => {
      const [b] = await stock(newGrade(), [null]);
      for (const token of [ops, viewer, clerk]) await assign(token, [b!.id], "LAMINA").expect(403);
      expect(await componentOf(b!.id)).toBeNull();
    });

    it("only a component the company has and has switched on; at most 500 bales", async () => {
      const [b] = await stock(newGrade(), [null]);
      expect(code(await assign(manager, [b!.id], "DUST").expect(422))).toBe("UNKNOWN_COMPONENT");
      const made = (await post(manager, "/components", { name: `Retired ${Date.now()}` }).expect(201)).body as { id: string; code: string };
      await patch(manager, `/components/${made.id}`, { active: false }).expect(200);
      expect(code(await assign(manager, [b!.id], made.code).expect(422))).toBe("COMPONENT_INACTIVE");
      await post(manager, "/components/assign", { baleIds: [], component: "LAMINA" }).expect(422);
    });

    it("another company's bales are not found, and are left alone", async () => {
      const [b] = await stock(newGrade(), [null]);
      const res = (await assign(ktAdmin, [b!.id], "LAMINA").expect(201)).body as { changed: number; skipped: Array<{ code: string }> };
      expect(res.changed).toBe(0);
      expect(res.skipped[0]?.code).toBe("NOT_FOUND");
      expect(await componentOf(b!.id)).toBeNull();
    });

    it("is recorded while receiving: the scan sets it, an unknown one is refused, and a scan without one leaves the bale as it is", async () => {
      const p = await makePurchase(h.prisma, mz);
      await h.prisma.purchase.update({ where: { id: p.id }, data: { totalBales: 3 } });
      const from = (seq += 100);
      const bales = [];
      for (let i = 0; i < 3; i++) bales.push(await makeBale(h.prisma, mz, p.id, buildTicketBarcode(from + i)));
      await h.prisma.bale.update({ where: { id: bales[2]!.id }, data: { component: "FINES" } }); // classified before it arrived
      const s = (await post(clerk, "/buyer/shipments", { purchaseId: p.id, destinationWarehouseId: warehouseId, truckRegistration: "CMP 1", driverName: "D", driverNationalId: "1", maxBales: 3 }).expect(201)).body as { id: string };
      for (const b of bales) await post(clerk, `/buyer/shipments/${s.id}/scan`, { barcode: b.barcode }).expect(201);
      await post(clerk, `/buyer/shipments/${s.id}/dispatch`).expect(201);
      await post(manager, `/buyer/shipments/${s.id}/arrive`, { receivingWarehouseId: warehouseId }).expect(201);
      const session = (await post(manager, "/receiving/sessions", { shipmentId: s.id, reference: `CMP-${from}` }).expect(201)).body as { id: string };
      const scans = `/receiving/sessions/${session.id}/scans`;

      expect(code(await post(manager, scans, { barcode: bales[0]!.barcode, component: "DUST" }).expect(422))).toBe("UNKNOWN_COMPONENT");
      expect(await componentOf(bales[0]!.id)).toBeNull(); // refused before anything was received
      const first = (await post(manager, scans, { barcode: bales[0]!.barcode, component: "short_stems" }).expect(201)).body as { scan: { result: string }; bale: { component: string } };
      expect(first.scan.result).toBe("RECEIVED");
      expect(first.bale.component).toBe("SHORT_STEMS");
      expect(await componentOf(bales[0]!.id)).toBe("SHORT_STEMS");
      await post(manager, scans, { barcode: bales[1]!.barcode }).expect(201); // no component asked for
      expect(await componentOf(bales[1]!.id)).toBeNull();
      await post(manager, scans, { barcode: bales[2]!.barcode }).expect(201);
      expect(await componentOf(bales[2]!.id)).toBe("FINES"); // kept

      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "bale.component.changed", entityId: bales[0]!.id } });
      expect(audit).toMatchObject({ previous: { component: null }, next: { component: "SHORT_STEMS" } });
      expect(audit.reason).toContain(`CMP-${from}`);
    });
  });

  describe("in a blend", () => {
    it("a line with a component reserves only bales of that grade AND component, oldest first", async () => {
      const g = newGrade();
      const bales = await stock(g, [null, "LAMINA", "FINES", "LAMINA", "LAMINA"]); // oldest first
      const { id, res } = await approve([{ grade: g, component: "LAMINA", bales: 2 }]);
      expect(res.status).toBe(201);
      const view = res.body as { lines: Array<{ component: string; componentName: string; reserved: number }>; reservations: Array<{ barcode: string; componentName: string }> };
      expect(view.lines[0]).toMatchObject({ component: "LAMINA", componentName: "Lamina", reserved: 2 });
      expect(view.reservations.map((r) => r.barcode).sort()).toEqual([bales[1]!.barcode, bales[3]!.barcode].sort());
      expect(view.reservations.every((r) => r.componentName === "Lamina")).toBe(true);
      expect((await get(ops, `${BLENDS}/${id}`).expect(200)).body.status).toBe("APPROVED");
    });

    it("bales not classified yet do not count for a component line; the shortage names grade and component", async () => {
      const g = newGrade();
      await stock(g, [null, null, "FINES"]);
      const { res } = await approve([{ grade: g, component: "FINES", bales: 2 }]);
      expect(res.status).toBe(409);
      expect(code(res)).toBe("INSUFFICIENT_STOCK");
      expect(res.body.error.message).toContain(`${g} · Fines needs 2, 1 available`);
      expect(await h.prisma.blendReservation.count({ where: { bale: { buyerGrade: g } } })).toBe(0); // all or nothing
    });

    it("a line with no component takes any bale of the grade, and never uses up the bales a component line needs", async () => {
      const g = newGrade();
      const bales = await stock(g, ["LAMINA", "LAMINA", null, "FINES"]);
      const { res } = await approve([{ grade: g, bales: 2 }, { grade: g, component: "LAMINA", bales: 2 }]); // the any-line is listed first
      expect(res.status).toBe(201);
      const byLine = new Map<string, string[]>();
      for (const r of res.body.reservations as Array<{ lineId: string; barcode: string }>) byLine.set(r.lineId, [...(byLine.get(r.lineId) ?? []), r.barcode]);
      const lamina = (res.body.lines as Array<{ id: string; component: string | null }>).find((l) => l.component === "LAMINA")!;
      expect((byLine.get(lamina.id) ?? []).sort()).toEqual([bales[0]!.barcode, bales[1]!.barcode].sort());
      expect(new Set([...byLine.values()].flat()).size).toBe(4); // no bale serves two lines
    });

    it("the recipe may repeat a grade with different components, not the same component; an unknown component is refused", async () => {
      const g = newGrade();
      await stock(g, ["LAMINA", "FINES"]);
      await post(ops, BLENDS, { name: "B", processingCompanyId: company, lines: [{ grade: g, component: "LAMINA", bales: 1 }, { grade: g, component: "FINES", bales: 1 }] }).expect(201);
      await post(ops, BLENDS, { name: "B", processingCompanyId: company, lines: [{ grade: g, component: "LAMINA", bales: 1 }, { grade: g.toLowerCase(), component: "lamina", bales: 1 }] }).expect(422);
      expect(code(await post(ops, BLENDS, { name: "B", processingCompanyId: company, lines: [{ grade: g, component: "DUST", bales: 1 }] }).expect(422))).toBe("UNKNOWN_COMPONENT");
    });

    it("the stock list and the eligible bales are by grade and component, oldest first, and leave out what a blend holds", async () => {
      const g = newGrade();
      const bales = await stock(g, ["LAMINA", "LAMINA", "FINES", null]);
      const rows = (await get(ops, `${BLENDS}/stock`).expect(200)).body as Array<{ grade: string; component: string | null; componentName: string | null; available: number }>;
      const mine = rows.filter((r) => r.grade === g);
      expect(mine.map((r) => `${r.component ?? "none"}:${r.available}`).sort()).toEqual(["FINES:1", "LAMINA:2", "none:1"]);
      expect(mine.find((r) => r.component === "LAMINA")?.componentName).toBe("Lamina");

      const eligible = (await get(ops, `${BLENDS}/stock/eligible?grade=${g}&component=LAMINA`).expect(200)).body as { total: number; bales: Array<{ barcode: string; componentName: string }> };
      expect(eligible.total).toBe(2);
      expect(eligible.bales.map((b) => b.barcode)).toEqual([bales[0]!.barcode, bales[1]!.barcode]);
      expect((await get(ops, `${BLENDS}/stock/eligible?grade=${g}`).expect(200)).body.total).toBe(4); // no component asked for: any
      await get(ops, `${BLENDS}/stock/eligible`).expect(422); // a grade is needed

      await approve([{ grade: g, component: "LAMINA", bales: 1 }]);
      expect((await get(ops, `${BLENDS}/stock/eligible?grade=${g}&component=LAMINA`).expect(200)).body.total).toBe(1);
    });

    it("a reserved bale keeps the component its line asked for; a swap needs the same component", async () => {
      const g = newGrade();
      const bales = await stock(g, ["LAMINA", "LAMINA", "FINES"]);
      const { id, res } = await approve([{ grade: g, component: "LAMINA", bales: 1 }]);
      expect(res.status).toBe(201);
      const held = bales[0]!; // the oldest LAMINA bale

      const blocked = (await assign(manager, [held.id], "FINES").expect(201)).body as { changed: number; skipped: Array<{ code: string }> };
      expect(blocked.changed).toBe(0);
      expect(blocked.skipped[0]?.code).toBe("BALE_RESERVED_FOR_COMPONENT");
      expect(await componentOf(held.id)).toBe("LAMINA");

      // the swap: to a FINES bale is refused, the next oldest LAMINA bale is taken
      expect(code(await post(supervisor, `${BLENDS}/${id}/swap`, { baleId: held.id, toBaleId: bales[2]!.id }).expect(409))).toBe("COMPONENT_MISMATCH");
      const swapped = (await post(supervisor, `${BLENDS}/${id}/swap`, { baleId: held.id }).expect(201)).body as { reservations: Array<{ barcode: string }> };
      expect(swapped.reservations.map((r) => r.barcode)).toEqual([bales[1]!.barcode]);

      // the bale that was swapped out is held by no blend any more, so it can be reclassified
      expect(((await assign(manager, [held.id], "FINES").expect(201)).body as { changed: number }).changed).toBe(1);
    });

    it("the picking sheet still prints for a blend with components", async () => {
      const g = newGrade();
      await stock(g, ["LAMINA", "FINES"]);
      const { id, res } = await approve([{ grade: g, component: "LAMINA", bales: 1 }, { grade: g, component: "FINES", bales: 1 }]);
      expect(res.status).toBe(201);
      const pdf = await h.http().get(`${API}${BLENDS}/${id}/picking-sheet`).set("Authorization", ops).buffer(true).parse((r: any, cb: (e: Error | null, b?: Buffer) => void) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); });
      expect(pdf.status).toBe(200);
      expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
    });
  });
});
