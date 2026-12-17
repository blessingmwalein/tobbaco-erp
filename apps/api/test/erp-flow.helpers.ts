import { buildTicketBarcode } from "@tobacco/shared";
import { SAMPLE_FILES } from "@tobacco/shared/fixtures";
import { API, bearer, loginStaff, type Harness } from "./helpers";

/**
 * Shared steps of the sale-day chain for the internal-ERP integration specs (tickets, floor summary, capture, sales, deductions,
 * payments, dispatch). Every step goes through the real HTTP API as a real staff role, the same way the floor does it, so a spec
 * starts from a state the application itself could have produced.
 *
 *   receive → complete delivery → allocate + confirm tickets → scan into rows (the last scan lays the delivery and creates the sale)
 *
 * Each helper takes its own grower (capture goes to a grower's OLDEST open delivery, so two tests must never share one).
 */
export const harareToday = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export const yymmdd = (iso: string) => iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10);
export const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
export const TRUCK = { transporterName: "Tendai Moyo", idNumber: "63-123456-A-42", vehicleReg: "AEX 1234", phone: "0772123456" };

export interface Received {
  growerNo: string;
  gdnId: string;
  docNo: string;
  scaleBarcodes: string[];
}

export interface ErpError {
  code?: string;
  message?: string;
  details?: { key?: string; params?: Record<string, unknown>; field?: string; severity?: string };
}

export function erpFlow(h: Harness, options: { growerBase?: number; barcodeBase?: number } = {}) {
  const today = harareToday();
  const tokens = new Map<string, string>();
  /** A signed-in token for a seeded role (`<roleId>@tobacco-erp.test`; `system-admin` is `admin@`). Logged in once and kept. */
  const as = async (roleId: string): Promise<string> => {
    const kept = tokens.get(roleId);
    if (kept) return kept;
    const token = bearer(await loginStaff(h, roleId === "system-admin" ? "admin@tobacco-erp.test" : `${roleId}@tobacco-erp.test`));
    tokens.set(roleId, token);
    return token;
  };
  const get = (t: string, p: string) => h.http().get(`${API}${p}`).set("Authorization", t);
  const post = (t: string, p: string, b?: object) => h.http().post(`${API}${p}`).set("Authorization", t).send(b ?? {});
  const put = (t: string, p: string, b?: object) => h.http().put(`${API}${p}`).set("Authorization", t).send(b ?? {});
  const err = (res: { body: { error?: ErpError } }): ErpError => res.body.error!;

  let growerSeq = options.growerBase ?? 200_000;
  /** A grower nobody else uses. */
  const newGrower = async (): Promise<string> => {
    const growerNo = `V${++growerSeq}`;
    await h.prisma.grower.create({ data: { growerNo, firstName: "Test", surname: growerNo, district: 1, active: true, season: 2026, isDemo: true } });
    return growerNo;
  };

  /** Today's receiving sale date at the demo selling point, active, with floor scanning on or off. Replaces any other. */
  const setSaleDate = async (canScanFloorSummary = true): Promise<void> => {
    await h.prisma.receivingSaleDate.deleteMany({});
    await h.prisma.receivingSaleDate.create({ data: { id: `rsd-${today}`, sellingPointId: "EL", date: new Date(`${today}T00:00:00.000Z`), isActive: true, canScanFloorSummary } });
  };

  /** Receive a truck for one grower: note, grower line, completed note, `bales` weighed and captured (group 1, lots 1..n), delivery closed. */
  const receive = async (opts: { growerNo?: string; bales?: number; location?: string } = {}): Promise<Received> => {
    const clerk = await as("receiving-clerk");
    const growerNo = opts.growerNo ?? (await newGrower());
    const bales = opts.bales ?? 3;
    const note = (await post(clerk, "/erp/receiving/transporter-notes", TRUCK).expect(201)).body as { id: string };
    await post(clerk, `/erp/receiving/transporter-notes/${note.id}/growers`, { growerNo, location: opts.location ?? "A", bales }).expect(201);
    const done = (await post(clerk, `/erp/receiving/transporter-notes/${note.id}/complete`).expect(200)).body as { gdns: Array<{ id: string; docNo: string }> };
    const gdn = done.gdns[0]!;
    const scaleBarcodes: string[] = [];
    for (let i = 0; i < bales; i++) {
      const w = (await post(clerk, "/erp/receiving/scale/weigh").expect(201)).body as { scaleBarcode: string };
      await post(clerk, "/erp/receiving/bales", { scaleBarcode: w.scaleBarcode, growerNo, group: 1, lot: String(i + 1) }).expect(201);
      scaleBarcodes.push(w.scaleBarcode);
    }
    await post(clerk, "/erp/receiving/deliveries/complete", { growerNo }).expect(200);
    return { growerNo, gdnId: gdn.id, docNo: gdn.docNo, scaleBarcodes };
  };

  /** The i-th ticket barcode of the run that starts at `base` (9 digits + check character). */
  const ticketBarcode = (base: number): string => buildTicketBarcode(base);
  let barcodeSeq = options.barcodeBase ?? 100_000_101;
  /** A start barcode no other call of this helper has handed out for `count` tickets (runs never overlap). */
  const freshStart = (count: number): string => {
    const start = ticketBarcode(barcodeSeq);
    barcodeSeq += count + 10;
    return start;
  };

  /** Allocate barcodes from a fresh start, print, and confirm: the delivery is Checked and its tickets are locked. Returns the barcodes in ticket order. */
  const confirmTickets = async (r: Received, count = r.scaleBarcodes.length): Promise<string[]> => {
    const ticket = await as("ticket-clerk");
    await post(ticket, "/erp/tickets/deliveries/start-barcode", { gdnId: r.gdnId, startBarcode: freshStart(count) }).expect(200);
    await post(ticket, "/erp/tickets/deliveries/print", { gdnId: r.gdnId }).expect(200);
    await post(ticket, "/erp/tickets/deliveries/confirm", { gdnId: r.gdnId }).expect(200);
    return ticketBarcodes(r.gdnId);
  };

  /** The live bales' ticket barcodes of a delivery in ticket order (group, then lot). */
  const ticketBarcodes = async (gdnId: string): Promise<string[]> => {
    const bales = await h.prisma.floorBale.findMany({ where: { deliveryNoteId: gdnId, ejected: false }, orderBy: [{ group: "asc" }, { lot: "asc" }] });
    return bales.map((b) => b.ticketBarcode!).filter(Boolean);
  };

  /** Scan every ticket of a delivery into `row`: the last scan lays the delivery and creates the draft sale and price batch. */
  const lay = async (barcodes: string[], row = 1): Promise<{ saleId: string; saleRefNo: number; batchRefNo: number }> => {
    const clerk = await as("floor-summary-clerk");
    let last: { saleId: string; saleRefNo: number; batchRefNo: number } | undefined;
    for (const barcode of barcodes) {
      const res = (await post(clerk, "/erp/floor-summary/scan", { row, barcode }).expect(200)).body;
      if (res.outcome === "COMPLETE") last = res;
    }
    if (!last) throw new Error("The last scan did not complete the delivery");
    return last;
  };

  /** Receive, confirm tickets and lay one delivery: what capture, sales and dispatch start from. */
  const laidDelivery = async (opts: { growerNo?: string; bales?: number; row?: number } = {}) => {
    const r = await receive(opts);
    const barcodes = await confirmTickets(r);
    const sale = await lay(barcodes, opts.row ?? 1);
    return { ...r, ticketBarcodes: barcodes, ...sale };
  };

  /** The documented prices (US cents per kg), used in turn when a spec does not give its own. */
  const DOCUMENTED_PRICES = [212, 198, 185];

  /** Capture classification and buying for every ticket (TIMB grade A10, buyer JM, grade 11OF) as the data clerk. */
  const captureAll = async (barcodes: string[], prices: number[] = DOCUMENTED_PRICES): Promise<void> => {
    const clerk = await as("data-clerk");
    for (const [i, barcode] of barcodes.entries()) {
      await post(clerk, "/erp/data-capture/all-details", { barcode, timbGrade: "A10", buyer: "JM", buyerGrade: "11OF", price: prices[i % prices.length] }).expect(200);
    }
  };

  /** Enter the batch price of every ticket (the second pair of eyes) and post the batch as the data processing supervisor. */
  const postBatch = async (batchRefNo: number, barcodes: string[], prices: number[] = DOCUMENTED_PRICES): Promise<void> => {
    const clerk = await as("data-clerk");
    for (const [i, barcode] of barcodes.entries()) await post(clerk, `/erp/batches/batch-${batchRefNo}/price`, { barcode, price: prices[i % prices.length] }).expect(200);
    await post(await as("data-processing-supervisor"), `/erp/batches/batch-${batchRefNo}/post`).expect(200);
  };

  /** A laid delivery with every detail captured and its batch posted: the Balance button would pass. */
  const readyToBalance = async (opts: { growerNo?: string; bales?: number; row?: number; prices?: number[] } = {}) => {
    const d = await laidDelivery(opts);
    await captureAll(d.ticketBarcodes, opts.prices);
    await postBatch(d.batchRefNo, d.ticketBarcodes, opts.prices);
    return d;
  };

  /** …and balanced. */
  const balancedSale = async (opts: { growerNo?: string; bales?: number; row?: number; prices?: number[] } = {}) => {
    const d = await readyToBalance(opts);
    await post(await as("data-processing-supervisor"), `/erp/sales/${d.saleId}/balance`).expect(200);
    return d;
  };

  /** Start of Day for today (the exchange rate the payment conversion and the deduction run both need). */
  const startOfDay = async (exchangeRate = "26.68450000"): Promise<void> => {
    await post(await as("data-processing-supervisor"), "/erp/setup/start-of-day", { sellingDate: today, exchangeRate }).expect(201);
  };

  /** Set the scale masses of a delivery's bales (lot order) so a sale's value is the documented arithmetic, not a random weight. */
  const setMasses = async (gdnId: string, masses: number[]): Promise<void> => {
    const bales = await h.prisma.floorBale.findMany({ where: { deliveryNoteId: gdnId, ejected: false }, orderBy: [{ group: "asc" }, { lot: "asc" }] });
    for (const [i, b] of bales.entries()) await h.prisma.floorBale.update({ where: { id: b.id }, data: { mass: masses[i]! } });
  };

  /**
   * The documented sale day (Manual 06–07): V100060 sells 3 bales (112 / 98 / 105 kg at 212 / 198 / 185 → gross $625.73) and V100061
   * 2 bales (101 / 96 kg at 205 / 190 → gross $389.45); both sales are Balanced. Needs Start of Day posted first (the run uses its rate).
   */
  const documentedDay = async () => {
    const v60 = await receive({ growerNo: "V100060", bales: 3 });
    await setMasses(v60.gdnId, [112, 98, 105]);
    const t60 = await confirmTickets(v60);
    const s60 = await lay(t60, 1);
    await captureAll(t60, [212, 198, 185]);
    await postBatch(s60.batchRefNo, t60, [212, 198, 185]);

    const v61 = await receive({ growerNo: "V100061", bales: 2 });
    await setMasses(v61.gdnId, [101, 96]);
    const t61 = await confirmTickets(v61);
    const s61 = await lay(t61, 2);
    await captureAll(t61, [205, 190]);
    await postBatch(s61.batchRefNo, t61, [205, 190]);

    const dps = await as("data-processing-supervisor");
    await post(dps, `/erp/sales/${s60.saleId}/balance`).expect(200);
    await post(dps, `/erp/sales/${s61.saleId}/balance`).expect(200);
    return { v60: { ...v60, tickets: t60, ...s60 }, v61: { ...v61, tickets: t61, ...s61 } };
  };

  /** The stop-order file of the manual (V100060, creditor 00050, $50.00), dated for `date` (the file NAME carries the date). */
  const importStopOrder = async (date = today, content?: string) => {
    const sample = SAMPLE_FILES.find((x) => x.key === "stoporders-0917")!;
    return post(await as("data-processing-supervisor"), "/erp/timb/import", { type: sample.importType, filename: `EL_stoporders_${date.replace(/-/g, "")}.txt`, content: content ?? sample.content });
  };

  return { today, h, startOfDay, setMasses, documentedDay, importStopOrder, as, get, post, put, err, newGrower, setSaleDate, receive, ticketBarcode, freshStart, confirmTickets, ticketBarcodes, lay, laidDelivery, DOCUMENTED_PRICES, captureAll, postBatch, readyToBalance, balancedSale };
}
