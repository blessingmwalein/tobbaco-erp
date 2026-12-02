import { expect, test } from "@playwright/test";
import { ACCOUNTS, navLabels, signInBuyer } from "./helpers";

/**
 * Processed cartons in the browser: the sidebar words, the receive form's checks, the Processing Reconciliation and Processed Warehouses
 * screens, the Processing Reports page, and what a viewer can and cannot do. Runs against the REAL API on a database that was reset first
 * (`pnpm e2e:buyer`). The full journey (receive against a dispatch, print labels, scan onto decks, reconcile, close) needs a dispatched
 * blend and a processed warehouse with decks, and is covered end to end by the API spec (`cartons.e2e-spec.ts`).
 */
test.describe.configure({ mode: "serial" });

test.describe("Buyer Portal — processed cartons (real API)", () => {
  test("the sidebar offers Processed Tobacco Received, Processing Reconciliation, Processed Warehouses and Processing Reports", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    const labels = await navLabels(page);
    for (const label of ["Processed Tobacco Received", "Processing Reconciliation", "Processed Warehouses", "Processing Reports"]) expect(labels).toContain(label);
  });

  test("the receive form asks for the dispatch, the warehouse and a grade before it saves", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    await page.goto("/buyer/processing/receipts/new");
    await expect(page.getByRole("heading", { name: "Receive processed tobacco" })).toBeVisible();
    await page.getByTestId("create-receipt").click();
    await expect(page.getByText(/Choose|Invalid|required/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/buyer\/processing\/receipts\/new$/);
  });

  test("Processed Tobacco Received lists the receipts and offers Receive processed tobacco to the officer", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    await page.goto("/buyer/processing/receipts");
    await expect(page.getByRole("heading", { name: "Processed Tobacco Received" })).toBeVisible();
    await expect(page.getByTestId("new-receipt")).toBeVisible();
  });

  test("Processing Reconciliation shows the sent-against-returned table", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    await page.goto("/buyer/processing/reconciliation");
    await expect(page.getByRole("heading", { name: "Processing Reconciliation" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Processing reconciliation" }).or(page.getByText("Nothing to reconcile yet"))).toBeVisible();
  });

  test("Processed Warehouses explains how to add a processed warehouse when there is none", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/processing/warehouses");
    await expect(page.getByRole("heading", { name: "Processed Warehouses" })).toBeVisible();
    await expect(page.getByTestId("processed-summary").or(page.getByText("No processed warehouse yet"))).toBeVisible();
  });

  test("Decks & Pallets can add a processed warehouse", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/warehouses/decks");
    await expect(page.getByTestId("add-warehouse")).toBeVisible();
  });

  test("Processing Reports opens the two processing reports", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.admin);
    await page.goto("/buyer/reports/processing");
    await expect(page.getByText("Processing Reconciliation").first()).toBeVisible();
    await expect(page.getByText("Processed Stock").first()).toBeVisible();
  });

  test("an old Processing Returns link lands on Processed Tobacco Received", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    await page.goto("/buyer/processing/returns");
    await expect(page).toHaveURL(/\/buyer\/processing\/receipts$/);
  });

  test("a viewer reads the receipts but cannot receive: no button, and the form is closed to them", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.viewer);
    await page.goto("/buyer/processing/receipts");
    await expect(page.getByRole("heading", { name: "Processed Tobacco Received" })).toBeVisible();
    await expect(page.getByTestId("new-receipt")).toHaveCount(0);
    await page.goto("/buyer/processing/receipts/new");
    await expect(page.getByTestId("receipt-form")).toHaveCount(0);
  });
});
