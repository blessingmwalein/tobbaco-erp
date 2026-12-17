import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma, PrismaClient } from "@prisma/client";
import { formatMessage, type ErpImportOutcome, type ErpTimbSnapshot, type ImportJob, type ImportRowError, type ImportType } from "@tobacco/shared";
import {
  IMPORT_PERMISSION,
  analyseTimbFile,
  bookingRecords,
  capPreview,
  creditorRecords,
  dateFromStopOrderFilename,
  emptyLookup,
  growerRecords,
  isRealIsoDate,
  parseSampleCsv,
  stopOrderKey,
  stopOrderPlan,
  type ImportFileInput,
  type TimbLookup,
  type TimbPreview,
  type TimbPreviewResponse,
} from "@tobacco/validation";
import type { RequestMeta } from "../../../common/decorators";
import type { StaffPrincipal } from "../../../common/principal";
import { PrismaService } from "../../../database/prisma.service";
import { AuditService } from "../../audit/audit.service";
import { ErpNotificationsService } from "../notifications/erp-notifications.service";
import { fail, failText, notFoundText } from "../common/erp-error";
import { nextErpSequence } from "../common/erp-sequence";
import { mayWorkAt } from "../common/selling-point";
import { dateColumn, toBooking, toImportJob, toStopOrder } from "../erp-dto";
import { ErpSettingsService, type ErpContext } from "../settings/erp-settings.service";

/**
 * TIMB data imports (Manual 02 and Manual 07) — the server side of the mock's `importTimbFile`. The rules live in the pure core
 * (`@tobacco/validation` · erp/timb-import.ts); this service loads what exists, runs the same analysis, and applies the result.
 *
 * - DEV SAMPLE ADAPTER (ADR-0009): plain-text files in the documented column layout; real TIMB decryption is NOT implemented (UQ-13).
 *   Everything created from a sample file is flagged `isDemo`.
 * - Idempotent by business key; partial success (valid rows import, bad rows are reported); a blocked file is RECORDED as a FAILED job
 *   and returned (`ok: false`), not thrown — a thrown error would roll back the very record of the attempt.
 * - One import at a time (advisory lock): imports are rare, and serialising them means two files can never race on the same grower,
 *   creditor or stop-order date.
 */
const IS_SAMPLE = true;
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;
const SNAPSHOT_LIMIT = 20_000;
const RECORDS_ON_DETAIL = 500;
const IN_CHUNK = 5_000; // bind-variable budget for `IN (…)` queries
const WRITE_CHUNK = 2_000; // rows per createMany (columns × rows stays under the driver's bind limit)
const UPDATE_CHUNK = 100;

type Db = Pick<PrismaClient, "grower" | "creditor" | "growerBooking" | "stopOrder" | "erpImportJob">;

const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};
const loadByKeys = async <T>(keys: string[], query: (chunk: string[]) => Promise<T[]>): Promise<T[]> => (await Promise.all(chunks(keys, IN_CHUNK).map(query))).flat();
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const sha256 = (content: string) => `sha256-${createHash("sha256").update(content.replace(/\r/g, "").trim()).digest("hex")}`;
const actionOf = (type: ImportType) => `timb.import-${type.toLowerCase().replace("_", "-")}`;
const completeKey = (type: ImportType) => (type === "GROWER_BOOKING" ? "BOOKING_IMPORT_COMPLETE" : type === "STOP_ORDER" ? "STOP_IMPORT_COMPLETE" : "REGISTER_IMPORT_COMPLETE");

interface ApplyResult {
  removed?: number;
  autoCreated?: { growers: number; creditors: number };
}

@Injectable()
export class ErpTimbService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ErpNotificationsService) private readonly notifications: ErpNotificationsService,
    @Inject(ErpSettingsService) private readonly settings: ErpSettingsService,
  ) {}

  // ── Reads ─────────────────────────────────────────────────────────────
  /**
   * What the web keeps in its store for every signed-in user (the hydration bridge needs it to open the app at all, so it never refuses).
   * Bookings are needed by receiving and the floor, so they go to everyone (at their selling points). Import history is for the TIMB
   * screens, and stop orders (money owed by growers) only for those who may see them: TIMB, deductions or payments.
   */
  async snapshot(principal: StaffPrincipal): Promise<ErpTimbSnapshot> {
    const seesImports = principal.permissions.has("timb.view");
    const seesStopOrders = seesImports || principal.permissions.has("deductions.view") || principal.permissions.has("payments.view");
    const [jobs, bookings, stopOrders] = await Promise.all([
      seesImports ? this.prisma.erpImportJob.findMany({ orderBy: { startedAt: "desc" }, take: 200, omit: { content: true } }) : [],
      this.prisma.growerBooking.findMany({ orderBy: [{ sellDate: "desc" }, { bookedId: "asc" }], take: SNAPSHOT_LIMIT, include: { grower: { select: { firstName: true, surname: true } } } }),
      seesStopOrders ? this.prisma.stopOrder.findMany({ orderBy: [{ fileDate: "desc" }, { stopOrderNo: "asc" }], take: SNAPSHOT_LIMIT }) : [],
    ]);
    return {
      importJobs: jobs.map((j) => toImportJob(j)),
      bookings: bookings.filter((b) => mayWorkAt(principal, b.floor)).map(toBooking),
      stopOrders: stopOrders.map(toStopOrder),
    };
  }

  /** One job with the first rows of its file (the detail page's "what was in it"). */
  async getJob(id: string): Promise<ImportJob> {
    const j = await this.prisma.erpImportJob.findUnique({ where: { id } });
    if (!j) throw notFoundText("Import not found.");
    return toImportJob(j, parseSampleCsv(j.content).rows.slice(0, RECORDS_ON_DETAIL));
  }

  // ── Preview (writes nothing) ──────────────────────────────────────────
  async preview(principal: StaffPrincipal, input: ImportFileInput): Promise<TimbPreviewResponse> {
    this.requireImportPermission(principal, input.type);
    return capPreview(await this.analyse(this.prisma, input));
  }

  // ── Import ────────────────────────────────────────────────────────────
  async importFile(actor: StaffPrincipal, input: ImportFileInput, meta: RequestMeta): Promise<ErpImportOutcome> {
    this.requireImportPermission(actor, input.type);
    const ctx = await this.settings.context(actor);
    if (input.type === "GROWER_BOOKING" && !ctx.sellingPointId) throw failText("No selling point is set up. Add one under Administration → Reference data.");

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('erp-timb-import'))`;
      // Analysed INSIDE the lock: what exists is exactly what this import will see when it writes.
      const lookup = await this.loadLookup(tx, input.type, input.filename, sha256(input.content));
      const preview = this.runAnalysis(lookup, input);
      const sequence = await nextErpSequence(tx, "import");
      const ref = `IMP-${String(sequence).padStart(4, "0")}`;
      const base = { ref, type: input.type, filename: input.filename, sizeBytes: preview.sizeBytes, content: input.content, checksum: preview.checksum, isSample: IS_SAMPLE, userId: actor.id, finishedAt: new Date() };

      // Refused outright: wrong prefix, missing columns, no records. Recorded as FAILED (not thrown).
      if (preview.blockingMessage) {
        const message = preview.blockingMessage;
        const rowErrors: ImportRowError[] = [{ row: 0, value: input.filename.slice(0, 100), message }];
        const job = await tx.erpImportJob.create({ data: { ...base, status: "FAILED", created: 0, updated: 0, errorCount: 1, rowErrors: rowErrors as unknown as Prisma.InputJsonValue, resultMessage: message } });
        await this.audit.record(tx, actor, { action: actionOf(input.type), entityType: "ImportJob", entityId: job.id, entityRef: input.filename, reason: message, next: { status: "FAILED", ref } }, meta);
        await this.notifications.emit(tx, actor, { level: "error", title: `Import failed: ${input.filename}`, body: message, href: `/timb/imports/${job.id}`, audience: "timb.view" });
        return { ok: false, job: toImportJob(job), message };
      }

      const errors = preview.rowErrors.length;
      const message = formatMessage(completeKey(input.type), { created: preview.wouldCreate, updated: preview.wouldUpdate, errors });
      const job = await tx.erpImportJob.create({
        data: { ...base, status: errors > 0 ? "COMPLETED_WITH_ERRORS" : "COMPLETED", created: preview.wouldCreate, updated: preview.wouldUpdate, errorCount: errors, rowErrors: preview.rowErrors as unknown as Prisma.InputJsonValue, resultMessage: message },
      });
      const applied = await this.apply(tx, input.type, preview, lookup, ctx, job.id, input.filename);
      await this.audit.record(
        tx,
        actor,
        { action: actionOf(input.type), entityType: "ImportJob", entityId: job.id, entityRef: input.filename, reason: message, next: { ref, status: job.status, created: preview.wouldCreate, updated: preview.wouldUpdate, errors, ...applied } },
        meta,
      );
      await this.notifications.emit(tx, actor, {
        level: errors > 0 ? "warning" : "success",
        title: errors > 0 ? `Import complete with errors: ${input.filename}` : `Import complete: ${input.filename}`,
        body: message,
        href: `/timb/imports/${job.id}`,
        audience: "timb.view",
      });
      return { ok: true, job: toImportJob(job), message };
    }, TX_OPTIONS);
  }

  // ── Internals ─────────────────────────────────────────────────────────
  private requireImportPermission(principal: StaffPrincipal, type: ImportType): void {
    const permission = IMPORT_PERMISSION[type];
    if (!principal.permissions.has(permission)) throw fail("PERMISSION_DENIED", { permission }, undefined, 403);
  }

  private async analyse(db: Db, input: ImportFileInput): Promise<TimbPreview> {
    return this.runAnalysis(await this.loadLookup(db, input.type, input.filename, sha256(input.content)), input);
  }

  private runAnalysis(lookup: TimbLookup, input: ImportFileInput): TimbPreview {
    return analyseTimbFile(lookup, { type: input.type, filename: input.filename, content: input.content, sizeBytes: Buffer.byteLength(input.content, "utf8"), checksum: sha256(input.content) });
  }

  /** Loads only what this import type consults. */
  private async loadLookup(db: Db, type: ImportType, filename: string, checksum: string): Promise<TimbLookup> {
    const fileDay = type === "STOP_ORDER" ? dateFromStopOrderFilename(filename) : null;
    const [growers, creditors, bookings, stopOrders, duplicate] = await Promise.all([
      type === "CREDITOR_REGISTER" ? [] : db.grower.findMany({ select: { growerNo: true } }),
      type === "CREDITOR_REGISTER" || type === "STOP_ORDER" ? db.creditor.findMany({ select: { code: true } }) : [],
      type === "GROWER_BOOKING" ? db.growerBooking.findMany({ select: { bookedId: true } }) : [],
      fileDay && isRealIsoDate(fileDay)
        ? db.stopOrder.findMany({ where: { fileDate: dateColumn(fileDay) }, select: { fileDate: true, stopOrderNo: true, growerNo: true, creditorCode: true, paidAmountCents: true } })
        : [],
      db.erpImportJob.findFirst({ where: { type, checksum, status: { in: ["COMPLETED", "COMPLETED_WITH_ERRORS"] } }, select: { id: true, ref: true } }),
    ]);
    return {
      ...emptyLookup(),
      growerNos: new Set(growers.map((g) => g.growerNo)),
      creditorCodes: new Set(creditors.map((c) => c.code)),
      bookingIds: new Set(bookings.map((b) => b.bookedId)),
      stopOrders: stopOrders.map((s) => ({ fileDate: isoDay(s.fileDate), stopOrderNo: s.stopOrderNo, growerNo: s.growerNo, creditorCode: s.creditorCode, paid: s.paidAmountCents > 0 })),
      ...(duplicate ? { duplicateOf: duplicate } : {}),
    };
  }

  private async apply(tx: Db, type: ImportType, preview: TimbPreview, lookup: TimbLookup, ctx: ErpContext, jobId: string, filename: string): Promise<ApplyResult> {
    switch (type) {
      case "GROWER_REGISTER":
        await this.applyGrowers(tx, preview, ctx);
        return {};
      case "CREDITOR_REGISTER":
        await this.applyCreditors(tx, preview);
        return {};
      case "GROWER_BOOKING":
        await this.applyBookings(tx, preview, ctx, jobId);
        return {};
      case "STOP_ORDER":
        return this.applyStopOrders(tx, preview, lookup, ctx, jobId, filename);
    }
  }

  private async applyGrowers(tx: Db, preview: TimbPreview, ctx: ErpContext): Promise<void> {
    const records = growerRecords(preview.rows);
    const existing = new Map((await loadByKeys(records.map((r) => r.growerNo), (c) => tx.grower.findMany({ where: { growerNo: { in: c } } }))).map((g) => [g.growerNo, g]));
    const creates: Prisma.GrowerCreateManyInput[] = [];
    const updates: Array<{ growerNo: string; data: Prisma.GrowerUpdateInput }> = [];
    for (const r of records) {
      const cur = existing.get(r.growerNo);
      if (!cur) {
        creates.push({ growerNo: r.growerNo, firstName: r.firstName, surname: r.surname, district: r.district, cellphone: r.cellphone ?? null, active: true, season: ctx.seasonYear, isDemo: IS_SAMPLE });
      } else if (cur.firstName !== r.firstName || cur.surname !== r.surname || cur.district !== r.district || (r.cellphone && cur.cellphone !== r.cellphone)) {
        // A blank phone number in the file never erases a known one (as in the mock).
        updates.push({ growerNo: r.growerNo, data: { firstName: r.firstName, surname: r.surname, district: r.district, ...(r.cellphone ? { cellphone: r.cellphone } : {}) } });
      }
    }
    for (const c of chunks(creates, WRITE_CHUNK)) await tx.grower.createMany({ data: c, skipDuplicates: true });
    for (const u of chunks(updates, UPDATE_CHUNK)) await Promise.all(u.map((x) => tx.grower.update({ where: { growerNo: x.growerNo }, data: x.data })));
  }

  private async applyCreditors(tx: Db, preview: TimbPreview): Promise<void> {
    const records = creditorRecords(preview.rows);
    const existing = new Map((await loadByKeys(records.map((r) => r.code), (c) => tx.creditor.findMany({ where: { code: { in: c } } }))).map((x) => [x.code, x]));
    const creates: Prisma.CreditorCreateManyInput[] = [];
    const updates: Array<{ code: string; data: Prisma.CreditorUpdateInput }> = [];
    for (const r of records) {
      const cur = existing.get(r.code);
      if (!cur) creates.push({ code: r.code, name: r.name, kind: "TIMB_CREDITOR", cellphone: r.cellphone ?? null, isDemo: IS_SAMPLE });
      else if (cur.name !== r.name || (r.cellphone && cur.cellphone !== r.cellphone)) updates.push({ code: r.code, data: { name: r.name, ...(r.cellphone ? { cellphone: r.cellphone } : {}) } });
    }
    for (const c of chunks(creates, WRITE_CHUNK)) await tx.creditor.createMany({ data: c, skipDuplicates: true });
    for (const u of chunks(updates, UPDATE_CHUNK)) await Promise.all(u.map((x) => tx.creditor.update({ where: { code: x.code }, data: x.data })));
  }

  private async applyBookings(tx: Db, preview: TimbPreview, ctx: ErpContext, jobId: string): Promise<void> {
    const records = bookingRecords(preview.rows);
    const existing = new Map((await loadByKeys(records.map((r) => r.bookedId), (c) => tx.growerBooking.findMany({ where: { bookedId: { in: c } } }))).map((b) => [b.bookedId, b]));
    const creates: Prisma.GrowerBookingCreateManyInput[] = [];
    const updates: Array<{ bookedId: string; data: Prisma.GrowerBookingUncheckedUpdateInput }> = [];
    for (const r of records) {
      const cur = existing.get(r.bookedId);
      if (!cur) {
        creates.push({ id: `booking-${r.bookedId}`, bookedId: r.bookedId, sellDate: dateColumn(r.sellDate), season: r.season, growerNo: r.growerNo, bookDate: dateColumn(r.bookDate), balesBooked: r.balesBooked, floor: ctx.sellingPointId, importJobId: jobId });
      } else if (isoDay(cur.sellDate) !== r.sellDate || isoDay(cur.bookDate) !== r.bookDate || cur.balesBooked !== r.balesBooked || cur.growerNo !== r.growerNo) {
        updates.push({ bookedId: r.bookedId, data: { sellDate: dateColumn(r.sellDate), season: r.season, bookDate: dateColumn(r.bookDate), balesBooked: r.balesBooked, growerNo: r.growerNo, importJobId: jobId } });
      }
    }
    for (const c of chunks(creates, WRITE_CHUNK)) await tx.growerBooking.createMany({ data: c });
    for (const u of chunks(updates, UPDATE_CHUNK)) await Promise.all(u.map((x) => tx.growerBooking.update({ where: { bookedId: x.bookedId }, data: x.data })));
  }

  private async applyStopOrders(tx: Db, preview: TimbPreview, lookup: TimbLookup, ctx: ErpContext, jobId: string, filename: string): Promise<ApplyResult> {
    const fileDate = preview.fileDate!; // set whenever the file was importable
    const day = dateColumn(fileDate);
    const plan = stopOrderPlan(preview.rows, fileDate, lookup);

    // "Creditors and growers that aren't in the system yet are created automatically." (Manual 07)
    for (const c of chunks(plan.newGrowers, WRITE_CHUNK)) {
      await tx.grower.createMany({ data: c.map((growerNo) => ({ growerNo, firstName: "(from stop order file)", surname: growerNo, district: 0, active: true, season: ctx.seasonYear, isDemo: true })), skipDuplicates: true });
    }
    for (const c of chunks(plan.newCreditors, WRITE_CHUNK)) {
      await tx.creditor.createMany({ data: c.map((x) => ({ code: x.code, name: x.name, kind: "TIMB_CREDITOR" as const, isDemo: true })), skipDuplicates: true });
    }

    const keyOf = (s: { stopOrderNo: number; growerNo: string; creditorCode: string }) => stopOrderKey(fileDate, s.stopOrderNo, s.growerNo, s.creditorCode);
    const existingRows = await tx.stopOrder.findMany({ where: { fileDate: day } });
    const existing = new Map(existingRows.map((s) => [keyOf(s), s]));
    const inFile = new Set<string>();
    const creates: Prisma.StopOrderCreateManyInput[] = [];
    const updates: Array<{ id: string; data: Prisma.StopOrderUncheckedUpdateInput }> = [];
    for (const o of plan.orders) {
      const key = keyOf(o);
      inFile.add(key);
      const fields = { timbFile: filename, amount1Cents: o.amount1Cents, amount2Cents: o.amount2Cents, amount3Cents: o.amount3Cents, priority: o.priority, recType: o.recType, percent: o.percent };
      const cur = existing.get(key);
      if (!cur) creates.push({ ...fields, fileDate: day, growerNo: o.growerNo, creditorCode: o.creditorCode, stopOrderNo: o.stopOrderNo, season: ctx.seasonYear, importJobId: jobId });
      else if (Object.entries(fields).some(([k, v]) => cur[k as keyof typeof fields] !== v)) updates.push({ id: cur.id, data: { ...fields, importJobId: jobId } });
    }
    for (const c of chunks(creates, WRITE_CHUNK)) await tx.stopOrder.createMany({ data: c });
    for (const u of chunks(updates, UPDATE_CHUNK)) await Promise.all(u.map((x) => tx.stopOrder.update({ where: { id: x.id }, data: x.data })));

    // "Importing a file … replaces that earlier import" (Manual 07; scope unverified, UQ-07): unpaid lines the new file no longer contains go.
    const removeIds = existingRows.filter((s) => s.paidAmountCents === 0 && !inFile.has(keyOf(s))).map((s) => s.id);
    for (const c of chunks(removeIds, IN_CHUNK)) await tx.stopOrder.deleteMany({ where: { id: { in: c } } });
    return { removed: removeIds.length, autoCreated: { growers: plan.newGrowers.length, creditors: plan.newCreditors.length } };
  }
}
