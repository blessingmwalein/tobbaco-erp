import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { apiGet, harareToday, sessionFor } from "./helpers";

/**
 * A scripted sale day on the REAL API: receiving -> tickets -> floor summary -> capture -> batch -> balance -> release -> stop-order
 * processing -> payment schedule -> dispatch -> reports, with the mock layer out of the loop (the `floor` block, ADR-0011).
 *
 * STACK (see playwright.config.ts, project `erp-api`, run with `pnpm e2e:erp-api`):
 *  - an API on a DISPOSABLE database, reset and re-seeded first: `ALLOW_DB_RESET=yes tsx apps/api/scripts/e2e-reset.ts`
 *    (the demo growers V100060 with its bank account, buyer JM, warehouse CURVERID, TIMB grade A10 and the staff `<roleId>@tobacco-erp.test`);
 *  - a web instance BUILT with NEXT_PUBLIC_ERP_API_MODULES=admin,registers,setup,timb,floor (the list is a build-time variable,
 *    not part of the `e2e:erp-api` script). Without `floor` the pages run on the mock and these tests fail on purpose.
 *
 * ORDER: files run alphabetically, so on a full run this goes BEFORE setup.spec.ts and both create today's sale date and Start of Day.
 * Run it in its own pass after a reset (`pnpm e2e:erp-api floor.spec.ts`). Its first test only creates what is missing.
 *
 * MONEY: nothing real is ever sent. The CSV download changes no status; the only "pay" control touched is the existing
 * "CloudPay (mock)" one, which records SUBMITTED and sends no instruction anywhere.
 *
 * Not covered: TIMB booking / stop-order imports (timb.spec.ts; bookings are not needed, the default policy only WARNS on unbooked
 * bales), bank confirmation of payment lines, ejecting bales, reversals and approvals, grower sales sheets, a second grower.
 */
const GROWER = "V100060";
const TODAY = harareToday();
const PRICES = [212, 198, 185]; // US cents per kg
const START_BARCODE = "1000001013"; // a valid ticket barcode (9 digits + check character), as in receiving.spec.ts

interface Snapshots {
  setup: { receivingSaleDates: Array<{ date: string; isActive: boolean }>; startOfDays: Array<{ sellingDate: string; status: string }> };
  receiving: { transporterNotes: Array<{ id: string; docNo: string; state: string }>; deliveryNotes: Array<{ id: string; docNo: string; growerNo: string; state: string; transporterNoteId?: string }>; bales: Array<{ gdnId: string; ejected: boolean; ticketBarcode?: string }> };
  floor: { sales: Array<{ id: string; growerNo: string; gdnId: string; status: string; released: boolean; payBatchNo?: number }>; priceBatches: Array<{ id: string; saleId: string; status: string }> };
  payments: { schedules: Array<{ id: string; ref: string; payBatchNo: number }>; lines: Array<{ scheduleId: string; growerNo: string; status: string }> };
  dispatch: { dispatchNotes: Array<{ id: string; ref: string; state: string; totalBales: number }>; shipmentExports: Array<{ dispatchNoteId: string; rowCount: number }> };
  report: { rows: Array<Record<string, string | number | null>> };
}
const snap = <K extends keyof Snapshots>(page: Page, path: string) => apiGet<Snapshots[K]>(page, path);

/** Ids and numbers the later steps need, learned from the server as the day goes on. */
const s = { noteId: "", gdnId: "", gdnDocNo: "", tickets: [] as string[], saleId: "", batchId: "", payBatch: 0, dispatchId: "", dispatchRef: "" };

const dialogButton = (page: Page, name: string | RegExp, exact = false) => page.getByRole("alertdialog").getByRole("button", { name, exact });
const sale = async (page: Page) => (await snap<"floor">(page, "/erp/floor-summary/snapshot")).sales.find((x) => x.id === s.saleId);

async function scan(page: Page, barcode: string) {
  const input = page.getByTestId("scanner-input");
  await input.fill(barcode);
  await input.press("Enter");
}

test.describe.configure({ mode: "serial" });
test.describe("internal ERP on the real API — a scripted sale day (floor block)", () => {
  test("setup: today has an active receiving sale date and a posted Start of Day", async ({ browser }) => {
    const sup = await sessionFor(browser, "receiving-supervisor");
    const before = await snap<"setup">(sup.page, "/erp/setup/snapshot");
    const existing = before.receivingSaleDates.find((d) => d.date === TODAY);
    expect(existing?.isActive ?? true, `a sale date for ${TODAY} exists but is not active; reset the database`).toBe(true);
    if (!existing) {
      await sup.page.goto("/setup/sale-dates");
      await sup.page.getByTestId("new-sale-date").click();
      await sup.page.getByRole("button", { name: "Save sale date" }).click();
      await expect(sup.page.getByText(`Sale date ${TODAY} created and activated`)).toBeVisible();
    }
    await sup.close();

    const dps = await sessionFor(browser, "data-processing-supervisor");
    if (!(await snap<"setup">(dps.page, "/erp/setup/snapshot")).startOfDays.some((d) => d.sellingDate === TODAY && d.status === "POSTED")) {
      await dps.page.goto("/setup/start-of-day");
      await dps.page.getByLabel(/Exchange rate/).fill("26.6845");
      await dps.page.getByTestId("post-sod").click();
      await dps.page.getByRole("button", { name: "Post Start of Day" }).last().click();
      await expect(dps.page.getByText("Start of Day Completed Successfully.")).toBeVisible();
    }
    const after = await snap<"setup">(dps.page, "/erp/setup/snapshot");
    expect(after.receivingSaleDates).toEqual(expect.arrayContaining([expect.objectContaining({ date: TODAY, isActive: true })]));
    expect(after.startOfDays).toEqual(expect.arrayContaining([expect.objectContaining({ sellingDate: TODAY, status: "POSTED" })]));
    await dps.close();
  });

  test("receiving: a truck with three bales of V100060 is captured on the scale simulator and both documents are closed", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "receiving-clerk");
    await page.goto("/floor/receiving");
    await page.getByLabel(/Transporter Name/).fill("Tendai Moyo");
    await page.getByLabel(/ID Number/).fill("63-123456-A-42");
    await page.getByLabel(/Vehicle Reg/).fill("AEX 1234");
    await expect(page.getByText("Saved as AEX1234")).toBeVisible();
    await page.getByLabel(/Phone Number/).fill("0772123456");
    await page.getByTestId("transporter-submit").click();
    await expect(page.getByTestId("note-stats")).toBeVisible();
    await page.getByLabel(/Grower No\./).fill(GROWER.slice(1));
    await page.getByLabel(/Number of Bales/).fill("3");
    await page.getByTestId("add-grower").click();
    await expect(page.getByTestId("note-growers")).toContainText(GROWER);
    await page.getByTestId("complete-delivery").click();
    await page.getByTestId("confirm-delivery-complete").click();
    await expect(page.getByTestId("note-closed")).toBeVisible();

    const rec = await snap<"receiving">(page, "/erp/receiving/snapshot");
    const gdn = rec.deliveryNotes.find((d) => d.growerNo === GROWER && d.state === "OPEN");
    expect(gdn, "completing the truck note should have created an Open delivery note for V100060").toBeTruthy();
    s.gdnId = gdn!.id;
    s.gdnDocNo = gdn!.docNo;
    s.noteId = gdn!.transporterNoteId ?? "";
    expect(rec.transporterNotes.find((n) => n.id === s.noteId)?.state).toBe("COMPLETED");

    await page.goto(`/floor/receiving/${s.gdnId}/bales`);
    await expect(page.getByTestId("tally-card")).toContainText("0 of 3");
    for (const lot of [1, 2, 3]) {
      const [weighed] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/erp/receiving/scale/weigh") && r.request().method() === "POST"),
        page.getByTestId("weigh-next").click(),
      ]);
      const { scaleBarcode } = (await weighed.json()) as { scaleBarcode: string };
      await page.getByTestId("bale-barcode").fill(scaleBarcode); // the grower field is pre-filled from the delivery
      await page.getByTestId("bale-group").fill("1");
      await page.getByTestId("bale-lot").fill(String(lot));
      await page.getByTestId("bale-lot").press("Enter");
      await expect(page.getByTestId("capture-feedback")).toContainText("Bale added");
      await expect(page.getByTestId("tally-card")).toContainText(`${lot} of 3`);
    }
    await expect(page.getByTestId("delivery-balanced")).toBeVisible();
    await page.getByTestId("complete-grower-delivery").click();
    await dialogButton(page, "Complete Delivery").click();
    await expect(page.getByTestId("delivery-closed")).toContainText(`for grower ${GROWER} is closed`);
    await expect(page.getByTestId("delivery-status-bar")).toHaveAttribute("data-state", "TICKETS_PRINTING");

    const after = await snap<"receiving">(page, "/erp/receiving/snapshot");
    expect(after.deliveryNotes.find((d) => d.id === s.gdnId)?.state).toBe("TICKETS_PRINTING");
    expect(after.bales.filter((b) => b.gdnId === s.gdnId && !b.ejected)).toHaveLength(3);
    await page.reload(); // the bales live on the server, not in the browser
    await expect(page.getByTestId("tally-card")).toContainText("3 of 3");
    await close();
  });

  test("tickets: the start barcode allocates three tickets, printing is confirmed and the delivery is Checked", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "ticket-clerk");
    await page.goto(`/floor/tickets/${s.gdnId}`);
    await page.getByTestId("set-start-barcode").click();
    await page.getByTestId("start-barcode-input").fill(START_BARCODE);
    await page.getByTestId("confirm-start-barcode").click();
    await expect(page.getByTestId("ticket-notice")).toContainText("3 barcodes allocated");
    await expect(page.getByTestId("start-barcode")).toHaveText(START_BARCODE);

    await page.evaluate(() => {
      window.print = () => {};
    });
    await page.getByTestId("print-tickets").click();
    await expect(page.getByTestId("bale-ticket")).toHaveCount(3);
    await page.getByTestId("do-print").click();
    await page.getByTestId("confirm-ticket-printing").click();
    await dialogButton(page, "Confirm Ticket Printing").click();
    await expect(page.getByTestId("delivery-status-bar")).toHaveAttribute("data-state", "CHECKED");

    const rec = await snap<"receiving">(page, "/erp/receiving/snapshot");
    expect(rec.deliveryNotes.find((d) => d.id === s.gdnId)?.state).toBe("CHECKED");
    s.tickets = rec.bales.filter((b) => b.gdnId === s.gdnId && !b.ejected).map((b) => b.ticketBarcode ?? "").sort();
    expect(s.tickets, "every live bale should carry a ticket barcode now").toHaveLength(3);
    expect(s.tickets[0]).toBe(START_BARCODE);
    await close();
  });

  test("floor summary: scanning the three tickets lays the delivery and creates the draft sale and price batch", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "floor-summary-clerk");
    await page.goto("/floor/floor-summary");
    await page.getByTestId("select-selling-point-EL").click();
    await page.getByTestId("select-sale-room-A").click();
    await expect(page.getByTestId("floor-row")).toBeVisible();
    for (const [i, barcode] of s.tickets.entries()) {
      await scan(page, barcode);
      await expect(page.getByTestId("scan-feedback")).toContainText(`Scanned ${i + 1} of 3`);
    }
    await expect(page.getByTestId("last-scan")).toContainText(GROWER);
    await expect(page.getByTestId("last-scan")).toContainText("Floor summary complete");

    const fl = await snap<"floor">(page, "/erp/floor-summary/snapshot");
    const created = fl.sales.find((x) => x.gdnId === s.gdnId);
    expect(created, "the last scan should have created the sale").toMatchObject({ growerNo: GROWER, status: "DRAFT", released: false });
    s.saleId = created!.id;
    const batch = fl.priceBatches.find((b) => b.saleId === s.saleId);
    expect(batch, "the last scan should have created the price batch").toMatchObject({ status: "DRAFT" });
    s.batchId = batch!.id;
    expect((await snap<"receiving">(page, "/erp/receiving/snapshot")).deliveryNotes.find((d) => d.id === s.gdnId)?.state).toBe("LAID");
    await close();
  });

  test("capture, batch and balance: details and batch prices are kept, the batch is posted and the sale balances", async ({ browser }) => {
    const clerk = await sessionFor(browser, "data-clerk");
    await clerk.page.goto("/floor/data-capture/all-details");
    for (const [i, barcode] of s.tickets.entries()) {
      await scan(clerk.page, barcode);
      await expect(clerk.page.getByTestId("bale-info")).toContainText(barcode);
      await clerk.page.getByTestId("f-timb").fill("a10");
      await clerk.page.getByTestId("f-buyer").fill("jm");
      await clerk.page.getByTestId("f-bgrade").fill("11of");
      await clerk.page.getByTestId("f-price").fill(String(PRICES[i]));
      await clerk.page.getByTestId("save-details").click();
      await expect(clerk.page.getByTestId("last-bale-details")).toContainText(barcode);
    }
    await clerk.page.goto(`/batches/${s.batchId}`); // the second pair of eyes: the same prices again, blind
    await expect(clerk.page.getByTestId("blind-note")).toBeVisible();
    for (const [i, barcode] of s.tickets.entries()) {
      await clerk.page.getByTestId(`batch-price-${barcode}`).fill(String(PRICES[i]));
      await clerk.page.getByTestId(`batch-price-${barcode}`).press("Enter");
    }
    await expect(clerk.page.getByText("3 of 3 prices")).toBeVisible();
    await clerk.close();

    const dps = await sessionFor(browser, "data-processing-supervisor");
    await dps.page.goto(`/batches/${s.batchId}`);
    await dps.page.getByTestId("post-batch").click();
    await dialogButton(dps.page, "Post Batch").click();
    await expect(dps.page.getByText("Batch has been posted.")).toBeVisible();
    expect((await snap<"floor">(dps.page, "/erp/floor-summary/snapshot")).priceBatches.find((b) => b.id === s.batchId)?.status).toBe("POSTED");

    await dps.page.goto(`/sales/${s.saleId}`);
    await expect(dps.page.getByTestId("balance-preview")).toHaveAttribute("data-can-balance", "true");
    await dps.page.getByTestId("balance-sale").click();
    await dialogButton(dps.page, "Balance Sale").click();
    await expect(dps.page.getByText("Sale has balanced!")).toBeVisible();
    expect((await sale(dps.page))?.status).toBe("BALANCED");
    await dps.page.reload();
    await expect(dps.page.getByTestId("sale-status-bar")).toHaveAttribute("data-status", "BALANCED");
    await dps.close();
  });

  test("release and stop-order processing: the supervisor releases the sale for dispatch and processes it into a pay batch", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "data-processing-supervisor");
    await page.goto(`/sales/${s.saleId}`);
    await page.getByTestId("release-sale").click();
    await dialogButton(page, "Release").click();
    await expect(page.getByText("Sale released for dispatch")).toBeVisible();
    expect((await sale(page))?.released).toBe(true);

    await page.goto("/finance/stop-order-processing");
    await expect(page.getByTestId("run-processing")).toBeEnabled();
    await page.getByTestId("run-processing").click();
    await page.getByRole("button", { name: "Process sales" }).click();
    const text = await page.getByTestId("processing-result").innerText();
    s.payBatch = Number(/Pay batch\s+(\d+)/.exec(text)?.[1]);
    expect(s.payBatch, `the result should name a pay batch: "${text}"`).toBeGreaterThan(0);
    expect(await sale(page)).toMatchObject({ status: "PROCESSED", payBatchNo: s.payBatch, released: true });
    await close();
  });

  test("payments: accounts generate the USD schedule and its CSV (no line is marked paid); the mock CloudPay only records SUBMITTED", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "accounts");
    await page.goto(`/finance/payments/${s.payBatch}`);
    await page.getByTestId("batch-generate").click();
    await page.getByTestId("generate-schedule").click();
    await expect(page.getByTestId("schedule-result")).toContainText(`PSCH-${s.payBatch}-USD`);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("download-csv-dialog").click()]);
    expect(download.suggestedFilename()).toBe(`payment_schedule_${s.payBatch}_USD.csv`);
    const csv = fs.readFileSync((await download.path())!, "utf8").split(/\r?\n/).filter(Boolean);
    expect(csv[0]!.split(",")).toHaveLength(13);
    expect(csv.length, "the CSV should hold the header and V100060's line").toBeGreaterThanOrEqual(2);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(`line-status-${GROWER}`)).toHaveAttribute("data-status", "PENDING"); // downloading marks nobody paid

    // MOCK ONLY: records SUBMITTED and "no payment instruction was sent"; nothing leaves the system.
    await page.getByTestId("cloudpay-USD").click();
    await page.getByRole("button", { name: "Submit (mock)" }).click();
    await expect(page.getByTestId(`line-status-${GROWER}`)).toHaveAttribute("data-status", "SUBMITTED");
    await expect(page.getByTestId("payment-history")).toContainText("MOCK — no payment instruction was sent");

    const pay = await snap<"payments">(page, "/erp/payments/snapshot");
    const schedule = pay.schedules.find((x) => x.ref === `PSCH-${s.payBatch}-USD`);
    expect(schedule, "the schedule should be on the server").toMatchObject({ payBatchNo: s.payBatch });
    expect(pay.lines.filter((l) => l.scheduleId === schedule!.id && l.growerNo === GROWER).map((l) => l.status)).toEqual(["SUBMITTED"]);
    await page.reload();
    await expect(page.getByTestId(`line-status-${GROWER}`)).toHaveAttribute("data-status", "SUBMITTED");
    await close();
  });

  test("dispatch: the clerk loads and posts the three bales; the supervisor generates the shipment file", async ({ browser }) => {
    const clerk = await sessionFor(browser, "dispatch-clerk");
    const { page } = clerk;
    await page.goto("/floor/dispatch");
    await page.locator("#di-warehouse").selectOption("CURVERID"); // buyer JM packs at CURVERID
    await page.locator("#di-transport").fill("Zim Haulage");
    await page.locator("#di-truck").fill("ZAB 1234");
    await page.locator("#di-driver").fill("Moses Phiri");
    await page.locator("#di-driver-id").fill("63-111111-A-11");
    await page.locator("#di-driver-cell").fill("0771111111");
    await page.getByTestId("create-dispatch").click();
    await page.waitForURL(/\/floor\/dispatch\/fldn-\d{6}-\d{4}/); // the API's ids differ from the mock's `dispatch-1`
    s.dispatchId = /fldn-\d{6}-\d{4}/.exec(page.url())![0];
    for (const barcode of s.tickets) {
      await scan(page, barcode);
      await expect(page.getByTestId("scan-feedback")).toContainText(barcode);
    }
    await expect(page.getByTestId("total-bales")).toContainText("3");
    await expect(page.getByTestId("post-dispatch")).toBeDisabled(); // until loading is marked Done
    await page.getByTestId("done-loading").click();
    await expect(page.getByText("Loading complete")).toBeVisible();
    await page.getByTestId("post-dispatch").click();
    await dialogButton(page, "Post", true).click();
    await expect(page.getByText("Dispatch note posted").first()).toBeVisible();
    const note = (await snap<"dispatch">(page, "/erp/dispatch/snapshot")).dispatchNotes.find((n) => n.id === s.dispatchId);
    expect(note).toMatchObject({ state: "POSTED", totalBales: 3 });
    s.dispatchRef = note!.ref;
    await clerk.close();

    const sup = await sessionFor(browser, "dispatch-supervisor");
    await sup.page.goto(`/dispatch/${s.dispatchId}`);
    await sup.page.getByTestId("generate-shipment").click();
    await expect(sup.page.getByText(/Shipment file .*\.csv generated \(3 rows\)/)).toBeVisible();
    await expect(sup.page.getByTestId("note-exports")).toContainText(".csv");
    expect((await snap<"dispatch">(sup.page, "/erp/dispatch/snapshot")).shipmentExports).toEqual(expect.arrayContaining([expect.objectContaining({ dispatchNoteId: s.dispatchId, rowCount: 3 })]));
    await sup.close();
  });

  test("the whole day is on the server: documents closed, sale processed and released, dispatch posted, reports have rows", async ({ browser }) => {
    const dps = await sessionFor(browser, "data-processing-supervisor");
    const rec = await snap<"receiving">(dps.page, "/erp/receiving/snapshot");
    expect(rec.transporterNotes.find((n) => n.id === s.noteId)?.state).toBe("COMPLETED");
    expect(rec.deliveryNotes.find((d) => d.id === s.gdnId)?.state).toBe("LAID");
    expect(await sale(dps.page)).toMatchObject({ status: "PROCESSED", released: true, payBatchNo: s.payBatch });
    expect((await snap<"dispatch">(dps.page, "/erp/dispatch/snapshot")).dispatchNotes.find((n) => n.id === s.dispatchId)?.state).toBe("POSTED");
    const daily = await snap<"report">(dps.page, `/erp/reports/daily-receiving?from=${TODAY}&to=${TODAY}`);
    expect(daily.rows.map((r) => r.gdn), "the daily receiving report should list today's delivery").toContain(s.gdnDocNo);
    await dps.close();

    const sup = await sessionFor(browser, "dispatch-supervisor");
    const dispatched = await snap<"report">(sup.page, `/erp/reports/dispatch?from=${TODAY}&to=${TODAY}`);
    expect(dispatched.rows.map((r) => r.reference), "the dispatch report should list the posted note").toContain(s.dispatchRef);
    await sup.close();
  });

  test("a role outside the floor chain (TIMB clerk) can still sign in and open the app: the snapshots return nothing instead of refusing", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "timb-clerk"); // sessionFor already proves the user menu opened
    expect(await snap<"receiving">(page, "/erp/receiving/snapshot")).toEqual({ transporterNotes: [], deliveryNotes: [], bales: [], scaleReadings: [] });
    expect(await snap<"dispatch">(page, "/erp/dispatch/snapshot")).toEqual({ dispatchNotes: [], shipmentExports: [] });
    await page.goto("/receiving/delivery-notes");
    await expect(page.getByText("You don't have access to this page")).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
    await close();
  });
});
