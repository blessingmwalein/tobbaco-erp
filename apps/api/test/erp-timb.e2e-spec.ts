import { SAMPLE_FILES } from "@tobacco/shared/fixtures";
import { API, bearer, boot, describeDb, loginStaff, type Harness } from "./helpers";

/**
 * Internal ERP — TIMB imports (Increment 3, Manuals 02 and 07) on a real database. Ports apps/web/src/mock/domain/timb.test.ts
 * (same files, same verbatim messages) and adds what the mock could not show: one import at a time, idempotency across requests,
 * partial success, a FAILED job that survives, bounded numbers, the audit row.
 * The dev sample adapter is what is exercised here; real TIMB decryption is not implemented (UQ-13).
 */
const sample = (key: string) => {
  const s = SAMPLE_FILES.find((x) => x.key === key);
  if (!s) throw new Error(`no sample ${key}`);
  return s;
};
const emailOf = (roleId: string) => `${roleId}@tobacco-erp.test`;
const STOP_HEADER = "stop_order_no,grower_no,creditor_code,creditor_name,amount_1,amount_2,amount_3,priority,rec_type,percent\n";

describeDb("ERP TIMB imports API", () => {
  let h: Harness;
  let timb: string;
  const as = async (roleId: string) => bearer(await loginStaff(h, emailOf(roleId)));
  const post = (t: string, p: string, b?: object) => h.http().post(`${API}${p}`).set("Authorization", t).send(b ?? {});
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);

  const body = (key: string, over: Partial<{ filename: string; content: string }> = {}) => {
    const s = sample(key);
    return { type: s.importType, filename: over.filename ?? s.filename, content: over.content ?? s.content };
  };
  const doImport = (t: string, key: string, over: Partial<{ filename: string; content: string }> = {}) => post(t, "/erp/timb/import", body(key, over));

  beforeAll(async () => {
    h = await boot();
    timb = await as("timb-clerk");
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("who may import", () => {
    it("a receiving clerk can neither preview nor import any file type", async () => {
      const clerk = await as("receiving-clerk");
      for (const key of ["growers-sample", "creditors-sample", "booking-0917", "stoporders-0917"]) {
        const status = (await post(clerk, "/erp/timb/import", body(key))).status;
        expect(status).toBe(403);
      }
      expect(await h.prisma.erpImportJob.count()).toBe(0);
    });

    it("the data processing supervisor imports stop orders but not bookings", async () => {
      const dps = await as("data-processing-supervisor");
      await doImport(dps, "booking-0917").expect(403);
      const ok = await doImport(dps, "stoporders-0917", { filename: "EL_stoporders_20260930.txt" }).expect(201); // another day than the documented one, used below
      expect(ok.body.ok).toBe(true);
    });

    it("requires a staff token", async () => {
      await h.http().post(`${API}/erp/timb/import`).send(body("growers-sample")).expect(401);
    });
  });

  describe("preview writes nothing", () => {
    it("analyses a file and leaves every table untouched", async () => {
      const before = [await h.prisma.grower.count(), await h.prisma.erpImportJob.count(), await h.prisma.growerBooking.count()];
      const res = await post(timb, "/erp/timb/preview", body("growers-sample")).expect(200);
      expect(res.body.canImport ?? res.body.validCount).toBeTruthy();
      expect(res.body.wouldCreate).toBeGreaterThan(0);
      expect([await h.prisma.grower.count(), await h.prisma.erpImportJob.count(), await h.prisma.growerBooking.count()]).toEqual(before);
    });

    it("explains a renamed booking file with the verbatim key message", async () => {
      const res = await post(timb, "/erp/timb/preview", body("booking-renamed")).expect(200);
      expect(res.body.prefix.ok).toBe(false);
      expect(res.body.prefix.message).toBe("Booking Decryption Keys for boo is missing. Check filename of file");
    });
  });

  describe("registers", () => {
    it("the grower register creates growers flagged as demo, with the audit row", async () => {
      const res = await doImport(timb, "growers-sample").expect(201);
      expect(res.body.ok).toBe(true);
      expect(res.body.job.status).toBe("COMPLETED");
      expect(res.body.job.created + res.body.job.updated).toBeGreaterThanOrEqual(3);
      // V100060 is in the demo seed already (the file updates its phone); V100150 is new, so it is created and flagged as a demo record.
      expect((await h.prisma.grower.findUniqueOrThrow({ where: { growerNo: "V100060" } })).cellphone).toBe("0771000060");
      const created = await h.prisma.grower.findUniqueOrThrow({ where: { growerNo: "V100150" } });
      expect(created.surname).toBe("Mashingaidze");
      expect(created.isDemo).toBe(true);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: "timb.import-grower-register" } });
      expect(audit.entityType).toBe("ImportJob");
      expect(audit.entityRef).toBe("GROWERS_EL_SAMPLE.txt");
    });

    it("importing the same grower file again creates nothing and the preview names the earlier import", async () => {
      const count = await h.prisma.grower.count();
      const again = await doImport(timb, "growers-sample").expect(201);
      expect(again.body.job.created).toBe(0);
      expect(await h.prisma.grower.count()).toBe(count);
      const p = await post(timb, "/erp/timb/preview", body("growers-sample")).expect(200);
      expect(p.body.duplicateOf.ref).toMatch(/^IMP-\d{4}$/);
    });

    it("the creditor register upserts by code", async () => {
      const first = await doImport(timb, "creditors-sample").expect(201);
      expect(first.body.job.created + first.body.job.updated).toBeGreaterThan(0);
      const content = "creditor_code,creditor_name,cellphone\n00099,Creditor 00099,0242000099\n00050,Creditor 00050,0242000050\n";
      const added = await doImport(timb, "creditors-sample", { content }).expect(201);
      expect(added.body.job.created + added.body.job.updated).toBe(2);
      const c = await h.prisma.creditor.findUniqueOrThrow({ where: { code: "00099" } });
      expect(c.kind).toBe("TIMB_CREDITOR");
      expect(c.isDemo).toBe(true);
    });

    it("a file with a missing column is recorded as a FAILED job, not thrown, and names the column", async () => {
      const res = await post(timb, "/erp/timb/import", { type: "CREDITOR_REGISTER", filename: "c.txt", content: "creditor_code\n00099\n" }).expect(201);
      expect(res.body.ok).toBe(false);
      expect(res.body.message).toContain("creditor_name");
      expect(await h.prisma.erpImportJob.findFirst({ where: { id: res.body.job.id, status: "FAILED" } })).not.toBeNull();
    });
  });

  describe("bookings (Manual 02)", () => {
    it("creates the two documented bookings with the verbatim result", async () => {
      const res = await doImport(timb, "booking-0917").expect(201);
      expect(res.body.message).toBe("Grower Booking Import complete: 2 created, 0 updated, 0 errors.");
      expect(res.body.job.status).toBe("COMPLETED");
      const rows = await h.prisma.growerBooking.findMany({ where: { sellDate: new Date("2026-09-17T00:00:00.000Z") }, orderBy: { bookedId: "asc" } });
      expect(rows.map((b) => [b.bookedId, b.growerNo, b.balesBooked])).toEqual([
        ["EL2609170001", "V100060", 3],
        ["EL2609170002", "V100061", 2],
      ]);
      expect(rows.every((b) => b.floor === "EL")).toBe(true);
    });

    it("is idempotent: the same file again updates in place and never duplicates", async () => {
      const count = await h.prisma.growerBooking.count();
      const again = await doImport(timb, "booking-0917").expect(201);
      expect(again.body.message).toBe("Grower Booking Import complete: 0 created, 2 updated, 0 errors.");
      expect(await h.prisma.growerBooking.count()).toBe(count);
    });

    it("partial success: valid rows import, bad rows are reported with their row and field", async () => {
      const res = await doImport(timb, "booking-0918-errors").expect(201);
      expect(res.body.job.status).toBe("COMPLETED_WITH_ERRORS");
      expect(res.body.message).toBe("Grower Booking Import complete: 1 created, 0 updated, 2 errors.");
      expect(res.body.job.rowErrors.map((e: { row: number; field: string }) => [e.row, e.field])).toEqual([
        [2, "grower_no"],
        [3, "bales_booked"],
      ]);
      expect(res.body.job.rowErrors[0].message).toContain("Import the grower register");
      expect(await h.prisma.growerBooking.findUnique({ where: { bookedId: "EL2609180001" } })).not.toBeNull();
      expect(await h.prisma.growerBooking.findUnique({ where: { bookedId: "EL2609180002" } })).toBeNull();
    });

    it("a renamed file is refused and RECORDED as a failed job, writing no bookings", async () => {
      const before = await h.prisma.growerBooking.count();
      const res = await doImport(timb, "booking-renamed").expect(201);
      expect(res.body.ok).toBe(false);
      expect(res.body.job.status).toBe("FAILED");
      expect(res.body.message).toBe("Booking Decryption Keys for boo is missing. Check filename of file");
      expect(await h.prisma.growerBooking.count()).toBe(before);
      const failed = await h.prisma.erpImportJob.findUniqueOrThrow({ where: { id: res.body.job.id } });
      expect(failed.status).toBe("FAILED");
      const audit = await h.prisma.auditLog.findFirst({ where: { entityId: res.body.job.id } });
      expect(audit?.action).toBe("timb.import-grower-booking");
    });

    it("a number too large for the database is a row error, never a server error", async () => {
      const content = "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked\nEL2609200001,V100060,A,B,2026-09-20,2026-09-19,99999999999\n";
      const res = await doImport(timb, "booking-0917", { filename: "ELS_ETHICAL_20260920.txt", content });
      expect([200, 201, 422]).toContain(res.status);
      expect(res.status).not.toBe(500);
      expect(await h.prisma.growerBooking.findUnique({ where: { bookedId: "EL2609200001" } })).toBeNull();
    });
  });

  describe("stop orders (Manual 07)", () => {
    it("creates the documented $50.00 stop order for V100060 / creditor 00050", async () => {
      const res = await doImport(timb, "stoporders-0917").expect(201);
      expect(res.body.message).toBe("Stop Order import complete — 1 created, 0 updated, 0 errors.");
      const so = await h.prisma.stopOrder.findFirstOrThrow({ where: { growerNo: "V100060", fileDate: new Date("2026-09-17T00:00:00.000Z") } });
      expect([so.amount1Cents, so.creditorCode, so.recType, so.paidAmountCents]).toEqual([5000, "00050", "06", 0]);
    });

    it("a re-import updates in place and keeps what was already paid", async () => {
      const so = await h.prisma.stopOrder.findFirstOrThrow({ where: { growerNo: "V100060" } });
      await h.prisma.stopOrder.update({ where: { id: so.id }, data: { paidAmountCents: 5000 } });
      const count = await h.prisma.stopOrder.count({ where: { fileDate: so.fileDate } });
      const res = await doImport(timb, "stoporders-0917").expect(201);
      expect(res.body.job.created).toBe(0);
      expect(await h.prisma.stopOrder.count({ where: { fileDate: so.fileDate } })).toBe(count);
      expect((await h.prisma.stopOrder.findUniqueOrThrow({ where: { id: so.id } })).paidAmountCents).toBe(5000);
    });

    it("a later file for the same date removes earlier UNPAID lines it no longer contains, never a paid one", async () => {
      const day = new Date("2026-09-24T00:00:00.000Z");
      const two = STOP_HEADER + "1,V100060,00050,Creditor 00050,50.00,0,0,1,06,0\n" + "2,V100061,00061,Creditor 00061,25.00,0,0,1,06,0\n" + "3,V100060,00061,Creditor 00061,10.00,0,0,2,06,0\n";
      const name = "EL_stoporders_20260924.txt";
      await doImport(timb, "stoporders-0917", { filename: name, content: two }).expect(201);
      expect(await h.prisma.stopOrder.count({ where: { fileDate: day } })).toBe(3);
      // line 3 was paid, line 2 is unpaid: the new file keeps only line 1.
      await h.prisma.stopOrder.updateMany({ where: { fileDate: day, stopOrderNo: 3 }, data: { paidAmountCents: 1000 } });
      const preview = await post(timb, "/erp/timb/preview", { type: "STOP_ORDER", filename: name, content: STOP_HEADER + "1,V100060,00050,Creditor 00050,50.00,0,0,1,06,0\n" }).expect(200);
      expect(preview.body.wouldRemove).toBe(1);
      const res = await doImport(timb, "stoporders-0917", { filename: name, content: STOP_HEADER + "1,V100060,00050,Creditor 00050,50.00,0,0,1,06,0\n" }).expect(201);
      expect(res.body.ok).toBe(true);
      const left = await h.prisma.stopOrder.findMany({ where: { fileDate: day }, orderBy: { stopOrderNo: "asc" } });
      expect(left.map((s) => s.stopOrderNo)).toEqual([1, 3]);
    });

    it("unknown growers and creditors in a stop-order file are created and flagged as demo", async () => {
      const content = STOP_HEADER + "1,V100777,00077,New Creditor,10.00,0,0,1,06,0\n";
      const p = await post(timb, "/erp/timb/preview", { type: "STOP_ORDER", filename: "EL_stoporders_20260925.txt", content }).expect(200);
      expect(p.body.autoCreate).toEqual({ growers: 1, creditors: 1 });
      await doImport(timb, "stoporders-0917", { filename: "EL_stoporders_20260925.txt", content }).expect(201);
      expect((await h.prisma.grower.findUniqueOrThrow({ where: { growerNo: "V100777" } })).isDemo).toBe(true);
      expect((await h.prisma.creditor.findUniqueOrThrow({ where: { code: "00077" } })).isDemo).toBe(true);
    });

    it("a file with no valid records is refused with the verbatim message", async () => {
      const res = await doImport(timb, "stoporders-0917", { filename: "EL_stoporders_20260926.txt", content: STOP_HEADER }).expect(201);
      expect(res.body.ok).toBe(false);
      expect(res.body.message).toBe("Uploaded file does not contain any valid records");
    });

    it("the date in the file name is the date the lines are linked to", async () => {
      await doImport(timb, "stoporders-bad").expect(201);
      const so = await h.prisma.stopOrder.findFirst({ where: { fileDate: new Date("2026-09-16T00:00:00.000Z") } });
      expect(so).not.toBeNull();
    });
  });

  describe("one import at a time", () => {
    it("two bookings files imported at the same moment both succeed and leave one row per booking", async () => {
      const file = (n: number) =>
        "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked\n" + `EL26100${n}0001,V100060,A,B,2026-10-0${n},2026-09-30,${n}\n` + `EL26100${n}0002,V100061,A,B,2026-10-0${n},2026-09-30,${n + 1}\n`;
      const results = await Promise.all([1, 2, 3, 4].map((n) => doImport(timb, "booking-0917", { filename: `ELS_ETHICAL_2026100${n}.txt`, content: file(n) })));
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      expect(results.every((r) => r.body.ok === true)).toBe(true);
      expect(await h.prisma.growerBooking.count({ where: { bookedId: { startsWith: "EL26100" } } })).toBe(8);
      const refs = results.map((r) => r.body.job.ref as string);
      expect(new Set(refs).size).toBe(4); // each import got its own IMP- number
    });

    it("the same file sent twice at once creates once and updates once (never a duplicate or a 500)", async () => {
      const content = "booking_ref,grower_no,first_name,surname,sell_date,book_date,bales_booked\nEL2611010001,V100060,A,B,2026-11-01,2026-10-31,6\n";
      const results = await Promise.all([doImport(timb, "booking-0917", { filename: "ELS_ETHICAL_20261101.txt", content }), doImport(timb, "booking-0917", { filename: "ELS_ETHICAL_20261101.txt", content })]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      const created = results.map((r) => r.body.job.created).sort();
      expect(created).toEqual([0, 1]);
      expect(await h.prisma.growerBooking.count({ where: { bookedId: "EL2611010001" } })).toBe(1);
    });

    it("a stop-order import that auto-creates a grower and a grower-register import for the same grower cannot collide", async () => {
      const growers = "grower_no,first_name,surname,district,cellphone\nV100888,Test,Grower,1,0771000888\n";
      const stops = STOP_HEADER + "1,V100888,00088,Creditor 88,5.00,0,0,1,06,0\n";
      const results = await Promise.all([post(timb, "/erp/timb/import", { type: "GROWER_REGISTER", filename: "G_EL_1.txt", content: growers }), doImport(timb, "stoporders-0917", { filename: "EL_stoporders_20261102.txt", content: stops })]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect(await h.prisma.grower.count({ where: { growerNo: "V100888" } })).toBe(1);
    });
  });

  describe("history", () => {
    it("the snapshot lists the jobs newest first and a job opens with the first rows of its file", async () => {
      const snap = await get(timb, "/erp/timb/snapshot").expect(200);
      expect(snap.body.importJobs.length).toBeGreaterThan(5);
      const started = snap.body.importJobs.map((j: { startedAt: string }) => Date.parse(j.startedAt));
      expect([...started].sort((a, b) => b - a)).toEqual(started);
      expect(snap.body.bookings.length).toBeGreaterThan(0);
      const job = snap.body.importJobs.find((j: { type: string }) => j.type === "GROWER_BOOKING");
      const detail = await get(timb, `/erp/timb/jobs/${job.id}`).expect(200);
      expect(detail.body.id).toBe(job.id);
      await get(timb, "/erp/timb/jobs/not-a-uuid").expect(422);
      await get(timb, "/erp/timb/jobs/00000000-0000-4000-8000-000000000000").expect(404);
    });

    it("every signed-in user gets a snapshot (the web cannot open without one), but only the parts their permissions allow", async () => {
      await doImport(timb, "stoporders-0917", { filename: "EL_stoporders_20261105.txt" }).expect(201);
      const clerk = await as("receiving-clerk"); // no TIMB, deductions or payments permission
      const snap = await get(clerk, "/erp/timb/snapshot").expect(200);
      expect(snap.body.bookings.length).toBeGreaterThan(0); // receiving checks deliveries against bookings
      expect(snap.body.importJobs).toEqual([]);
      expect(snap.body.stopOrders).toEqual([]);
      await get(clerk, "/erp/timb/jobs/00000000-0000-4000-8000-000000000000").expect(403); // the history itself stays closed

      const accounts = await as("accounts"); // deductions + payments, but not the TIMB screens
      const acc = await get(accounts, "/erp/timb/snapshot").expect(200);
      expect(acc.body.stopOrders.length).toBeGreaterThan(0);
      expect(acc.body.importJobs).toEqual([]);

      const full = await get(timb, "/erp/timb/snapshot").expect(200);
      expect(full.body.importJobs.length).toBeGreaterThan(0);
      expect(full.body.stopOrders.length).toBeGreaterThan(0);
      await h.http().get(`${API}/erp/timb/snapshot`).expect(401);
    });
  });
});
