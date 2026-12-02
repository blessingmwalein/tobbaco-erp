import { expect, test } from "@playwright/test";
import { ACCOUNTS, navLabels, signInBuyer } from "./helpers";

/**
 * Dispatch to Factory in the browser: the sidebar words, adding a processing company, the blend form's checks, and what a viewer can and
 * cannot do. Runs against the REAL API on a database that was reset first (`pnpm e2e:buyer`). The full journey (approve, reserve oldest,
 * picking instructions, scan, dispatch) needs stock on decks and is covered end to end by the API spec (`blends.e2e-spec.ts`).
 */
const tag = String(Date.now()).slice(-5);

test.describe.configure({ mode: "serial" });

test.describe("Buyer Portal — dispatch to the factory (real API)", () => {
  test("the sidebar offers Dispatch to Factory, Dispatch History and Processing Companies", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    const labels = await navLabels(page);
    for (const label of ["Dispatch to Factory", "Dispatch History", "Processing Companies", "Processed Warehouses"]) expect(labels).toContain(label);
  });

  test("a warehouse manager adds a processing company", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/processing/companies");
    await page.getByTestId("add-company").click();
    await page.getByLabel("Company name").fill(`Delta Processors ${tag}`);
    await page.getByLabel("Contact person").fill("T. Ncube");
    await page.getByTestId("save-company").click();
    await expect(page.getByRole("cell", { name: `Delta Processors ${tag}` })).toBeVisible();
  });

  test("the blend form asks for the factory and a grade before it saves", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    await page.goto("/buyer/processing/blends/new");
    await expect(page.getByTestId("blend-form")).toBeVisible();
    await page.getByLabel("Blend name").fill(`Blend ${tag}`);
    await page.getByTestId("save-draft").click();
    await expect(page.getByText(/Choose|Invalid/i).first()).toBeVisible(); // the factory (and the grade) are missing
    await expect(page).toHaveURL(/\/buyer\/processing\/blends\/new$/);
    await page.getByTestId("add-grade").click();
    await expect(page.getByTestId("blend-line-1")).toBeVisible();
  });

  test("a viewer sees the blends but has no New blend button, and the form is closed to them", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.viewer);
    await page.goto("/buyer/processing/blends");
    await expect(page.getByRole("heading", { name: "Dispatch to Factory" })).toBeVisible();
    await expect(page.getByTestId("new-blend")).toHaveCount(0);
    await page.goto("/buyer/processing/blends/new");
    await expect(page.getByTestId("blend-form")).toHaveCount(0);
  });
});
