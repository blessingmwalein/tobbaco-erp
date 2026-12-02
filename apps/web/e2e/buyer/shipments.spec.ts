import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, API_URL, BUYER_PASSWORD, navLabels, signInBuyer } from "./helpers";

/**
 * The dispatch clerk creates a shipment in the system, scans bales onto the truck until it is full, dispatches it, exports the file and
 * starts the next shipment for the bales left on the purchase. Runs against the REAL API and a database that was reset first
 * (`pnpm e2e:buyer`); the purchase comes from a sample Flow Disk imported through the API, so its bale barcodes are valid.
 */
const SAMPLE = path.join(__dirname, "../../../api/samples/flowdisk/MZ_20260604_test_15.csv");
const BALES = 15;
const CAPACITY = 4;

let purchaseId = "";
let barcodes: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: `${API_URL}/` });
  const login = await api.post("auth/buyer/login", { data: { email: ACCOUNTS.admin, password: BUYER_PASSWORD } });
  const token = (await login.json()).accessToken as string;
  const headers = { Authorization: `Bearer ${token}` };
  const staged = await api.post("buyer/flowdisk/imports", { headers, data: { filename: path.basename(SAMPLE), content: readFileSync(SAMPLE, "utf8") } });
  if (staged.ok()) await api.post(`buyer/flowdisk/imports/${(await staged.json()).id}/confirm`, { headers, data: {} });
  const list = (await (await api.get("buyer/purchases?page=1&pageSize=100", { headers })).json()).items as Array<{ id: string; totalBales: number; notYetDispatchedBales: number }>;
  const purchase = list.find((p) => p.totalBales === BALES && p.notYetDispatchedBales === BALES);
  if (!purchase) throw new Error("The sample purchase is not available (was the database reset?)");
  purchaseId = purchase.id;
  const detail = await (await api.get(`buyer/purchases/${purchaseId}`, { headers })).json();
  barcodes = (detail.bales as Array<{ barcode: string }>).map((b) => b.barcode);
  expect(barcodes).toHaveLength(BALES);
  await api.dispose();
});

async function scan(page: Page, barcode: string) {
  const input = page.getByTestId("scanner-input");
  await input.fill(barcode);
  await input.press("Enter");
}

test.describe("Buyer Portal — shipments created by the dispatch clerk (real API)", () => {
  test("the clerk's menu has shipments but no imports, users or money", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.dispatch);
    const labels = await navLabels(page);
    expect(labels).toContain("Dispatch To Warehouse");
    expect(labels).not.toContain("Invoices Import");
    expect(labels).not.toContain("Buyer Users");
  });

  test("a viewer sees no New shipment button, and the form is closed to them", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.viewer);
    await page.goto("/buyer/shipments");
    await expect(page.getByRole("button", { name: "New shipment" })).toHaveCount(0);
    await page.goto("/buyer/shipments/new");
    await expect(page.getByTestId("shipment-form")).toHaveCount(0);
  });

  test("create → scan to capacity → refusals → dispatch → export → next shipment for the rest", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.dispatch);

    // ── the driver and truck form ──
    await page.goto(`/buyer/shipments/new?purchaseId=${purchaseId}`);
    await expect(page.getByTestId("shipment-form")).toBeVisible();
    await page.getByRole("combobox", { name: "Destination warehouse" }).click();
    await page.getByRole("option", { name: /MAIN/ }).click();
    await page.getByLabel(/Truck registration/).fill("ABC 1234");
    await page.getByLabel(/Truck capacity/).fill(String(CAPACITY));
    await page.getByLabel(/Driver name/).fill("T. Moyo");
    await page.getByLabel(/Driver national ID/).fill("63-123456 A 12");
    await page.getByRole("button", { name: /Create shipment/ }).click();
    await expect(page).toHaveURL(/\/buyer\/shipments\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: /Shipment SHP-MZ-/ })).toBeVisible();
    await expect(page.getByTestId("shipment-status")).toHaveText(/loading/i);
    await expect(page.getByTestId("tally-card")).toContainText("0 of 4");
    const shipmentUrl = page.url();

    // ── a bad scan is refused with a clear reason ──
    const good = barcodes[0]!;
    const wrongCheck = good.slice(0, 9) + (good.endsWith("A") ? "B" : "A");
    await scan(page, wrongCheck);
    await expect(page.getByTestId("scan-feedback")).toContainText(/check character/i);

    // ── scan the truck full ──
    for (const code of barcodes.slice(0, CAPACITY)) {
      await scan(page, code);
      await expect(page.getByTestId("scan-feedback").locator("[data-result='ok']")).toBeVisible();
    }
    await expect(page.getByTestId("tally-card")).toContainText("4 of 4");
    await expect(page.getByText("The truck is full", { exact: false }).first()).toBeVisible();
    await expect(page.getByTestId("scanner-input")).toBeDisabled();
    await expect(page.getByTestId("remaining-on-purchase")).toContainText(String(BALES - CAPACITY));

    // ── dispatch ──
    await page.getByTestId("dispatch-truck").click();
    await page.getByRole("button", { name: "Dispatch truck" }).last().click();
    await expect(page.getByTestId("shipment-status")).toHaveText(/in transit/i);
    await expect(page.getByTestId("scanner-input")).toHaveCount(0);

    // ── export both files ──
    const [csv] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-csv").click()]);
    expect(csv.suggestedFilename()).toMatch(/^shipment_SHP-MZ-.*\.csv$/);
    const csvText = readFileSync((await csv.path())!, "utf8").replace(/^﻿/, "");
    expect(csvText.split("\r\n").filter(Boolean)).toHaveLength(CAPACITY + 1);
    expect(csvText).toContain("ABC1234");
    const [json] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-json").click()]);
    const doc = JSON.parse(readFileSync((await json.path())!, "utf8"));
    expect(doc).toMatchObject({ format: "leaflogix-shipment", shipment: { vehicle: "ABC1234", bale_count: CAPACITY } });

    // ── the rest goes on another shipment ──
    await page.getByTestId("next-shipment").click();
    await expect(page).toHaveURL(/\/buyer\/shipments\/new\?from=/);
    await expect(page.getByRole("combobox", { name: "Destination warehouse" })).toContainText(/MAIN/);
    await page.getByLabel(/Truck registration/).fill("XYZ 9876");
    await page.getByLabel(/Truck capacity/).fill(String(BALES - CAPACITY));
    await page.getByLabel(/Driver name/).fill("P. Ncube");
    await page.getByLabel(/Driver national ID/).fill("70-654321 B 34");
    await page.getByRole("button", { name: /Create shipment/ }).click();
    await expect(page.getByTestId("tally-card")).toContainText(`0 of ${BALES - CAPACITY}`);
    // a bale already dispatched on the first truck is refused here
    await scan(page, barcodes[0]!);
    await expect(page.getByTestId("scan-feedback")).toContainText(/already on shipment SHP-MZ-/);

    // the first shipment is still in the list, now alongside the second (still loading)
    await page.goto("/buyer/shipments");
    await expect(page.getByRole("link", { name: /SHP-MZ-/ })).toHaveCount(2);
    expect(shipmentUrl).toContain("/buyer/shipments/");
  });
});
