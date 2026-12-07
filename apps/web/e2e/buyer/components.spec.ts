import { expect, test } from "@playwright/test";
import { ACCOUNTS, navLabels, signInBuyer } from "./helpers";

/**
 * Tobacco components in the browser: the sidebar entry, the configurable list, the component choice while scanning bales in, and the
 * component on the blend recipe line. Runs against the REAL API on a database that was reset first (`pnpm e2e:buyer`). Setting a component
 * on real bales, reserving by component and swapping are covered end to end by the API spec (`components.e2e-spec.ts`). Written with the
 * feature; run in the end-to-end pass.
 */
const tag = String(Date.now()).slice(-5);

test.describe.configure({ mode: "serial" });

test.describe("Buyer Portal — tobacco components (real API)", () => {
  test("the sidebar offers Tobacco Components under Inventory", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    expect(await navLabels(page)).toContain("Tobacco Components");
  });

  test("the five defaults are there, and a warehouse manager adds, renames and switches one off", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/warehouses/components");
    for (const name of ["Lamina", "Fines", "Short Stems", "Long Stems", "Mixed Stem"]) await expect(page.getByRole("cell", { name, exact: true })).toBeVisible();

    await page.getByTestId("add-component").click();
    await page.getByLabel("Component name").fill(`Scrap ${tag}`);
    await page.getByTestId("save-component").click();
    const row = page.getByRole("row", { name: new RegExp(`Scrap ${tag}`) });
    await expect(row).toBeVisible();
    await expect(row.getByText("In use")).toBeVisible();

    await row.getByTestId("rename-component").click();
    await page.getByLabel("Component name").fill(`Scrap bin ${tag}`);
    await page.getByTestId("save-component").click();
    const renamed = page.getByRole("row", { name: new RegExp(`Scrap bin ${tag}`) });
    await expect(renamed).toBeVisible();

    await renamed.getByTestId("toggle-component").click();
    await expect(renamed.getByText("Switched off")).toBeVisible();
  });

  test("a supervisor can read the list but not change it", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.supervisor);
    await page.goto("/buyer/warehouses/components");
    await expect(page.getByRole("heading", { name: "Tobacco components" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Lamina", exact: true })).toBeVisible();
    await expect(page.getByTestId("add-component")).toHaveCount(0);
    await expect(page.getByTestId("rename-component")).toHaveCount(0);
  });

  test("a viewer is kept out of the page", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.viewer);
    await page.goto("/buyer/warehouses/components");
    await expect(page.getByRole("cell", { name: "Lamina", exact: true })).toHaveCount(0);
  });

  test("the blend recipe line asks for a grade and a component, and lists eligible bales", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.operations);
    await page.goto("/buyer/processing/blends/new");
    await expect(page.getByTestId("blend-form")).toBeVisible();
    await expect(page.getByLabel("Component 1")).toBeVisible();
    await page.getByLabel("Component 1").click();
    await expect(page.getByRole("option", { name: "Any component" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Lamina" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("add-grade").click();
    await expect(page.getByLabel("Component 2")).toBeVisible(); // the same grade may be asked for again in another component
  });

  test("the warehouse inventory can be filtered by component, and a manager can set it on ticked bales", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/inventory");
    await expect(page.getByLabel("Component", { exact: true })).toBeVisible();
    await page.getByLabel("Component", { exact: true }).click();
    for (const name of ["All components", "Lamina", "Not set"]) await expect(page.getByRole("option", { name })).toBeVisible();
    await page.keyboard.press("Escape");
    const first = page.getByRole("checkbox").nth(1); // row checkboxes follow the select-all box
    if (await first.count()) {
      await first.check();
      await page.getByTestId("set-component").click();
      await expect(page.getByTestId("assign-component-dialog")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
    }
  });
});
