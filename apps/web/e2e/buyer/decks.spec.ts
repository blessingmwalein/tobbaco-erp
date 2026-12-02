import { expect, test } from "@playwright/test";
import { ACCOUNTS, navLabels, signInBuyer } from "./helpers";

/**
 * Dry Stock decks in the browser: the warehouse manager sets up a bay and a deck (capacity, grade set aside, pallet label); everyone who can
 * see warehouses sees the deck board; a viewer gets no buttons to change it. Runs against the REAL API on a database that was reset first
 * (`pnpm e2e:buyer`). Arranging received bales is covered end to end by the API specs (`decks.e2e-spec.ts`).
 */
const tag = String(Date.now()).slice(-5);

test.describe.configure({ mode: "serial" });

test.describe("Buyer Portal — decks and pallets (real API)", () => {
  test("the sidebar offers Decks & Pallets and Dry Stock Management", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    const labels = await navLabels(page);
    expect(labels).toContain("Decks & Pallets");
    expect(labels).toContain("Dry Stock Management");
  });

  test("a warehouse manager adds a bay and a deck with a capacity, a grade and a pallet label", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/warehouses/decks");
    await expect(page.getByTestId("deck-summary")).toBeVisible();

    await page.getByTestId("add-bay").click();
    await page.getByLabel("Bay code").fill(`T${tag}`);
    await page.getByTestId("save-bay").click();
    await expect(page.getByRole("region", { name: `Bay T${tag}` })).toBeVisible();

    await page.getByTestId("add-deck").click();
    await page.getByRole("combobox", { name: "Bay" }).click();
    await page.getByRole("option", { name: new RegExp(`T${tag}`) }).click();
    await page.getByLabel("Deck code").fill(`D${tag}`);
    await page.getByLabel("Deck capacity").fill("40");
    await page.getByLabel("Deck grade").fill("L4OMA");
    await page.getByLabel("Pallet label").fill("P1");
    await page.getByTestId("save-deck").click();

    const card = page.getByTestId(`deck-D${tag}`);
    await expect(card).toBeVisible();
    await expect(card).toContainText("pallet P1");
    await expect(card).toContainText("L4OMA");
    await expect(card).toContainText("0 of 40");
  });

  test("a bad capacity is explained and nothing is saved", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.warehouse);
    await page.goto("/buyer/warehouses/decks");
    await page.getByTestId("add-deck").click();
    await page.getByLabel("Deck code").fill(`X${tag}`);
    await page.getByLabel("Deck capacity").fill("0");
    await page.getByTestId("save-deck").click();
    await expect(page.getByText(/Capacity must be at least 1/)).toBeVisible();
    await expect(page.getByTestId(`deck-X${tag}`)).toHaveCount(0);
  });

  test("a viewer sees the decks but cannot change them", async ({ page }) => {
    await signInBuyer(page, ACCOUNTS.viewer);
    await page.goto("/buyer/warehouses/decks");
    await expect(page.getByTestId("deck-summary")).toBeVisible();
    await expect(page.getByTestId("add-bay")).toHaveCount(0);
    await expect(page.getByTestId("add-deck")).toHaveCount(0);
  });
});
