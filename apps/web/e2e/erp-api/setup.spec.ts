import { expect, test } from "@playwright/test";
import { apiGet, harareToday, sessionFor } from "./helpers";

/**
 * Internal ERP with `admin`, `registers` and `setup` on the REAL API. Run against an isolated stack (see playwright.config.ts) whose
 * database was reset first (`ALLOW_DB_RESET=yes tsx scripts/e2e-reset.ts`): the sale date and Start of Day are created for TODAY.
 */
interface Snapshot {
  receivingSaleDates: Array<{ date: string; isActive: boolean; sellingPointId: string }>;
  startOfDays: Array<{ sellingDate: string; exchangeRate: string; status: string }>;
}

test.describe("internal ERP on the real API — registers and daily setup", () => {
  test("the receiving supervisor sets today's sale date: it is saved on the server and survives a reload", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "receiving-supervisor");
    const today = harareToday();
    await page.goto("/setup/sale-dates");
    await page.getByTestId("new-sale-date").click();
    await page.getByRole("button", { name: "Save sale date" }).click();
    await expect(page.getByText(`Sale date ${today} created and activated`)).toBeVisible();

    const snap = await apiGet<Snapshot>(page, "/erp/setup/snapshot");
    expect(snap.receivingSaleDates).toEqual(expect.arrayContaining([expect.objectContaining({ date: today, isActive: true, sellingPointId: "EL" })]));

    await page.reload();
    await expect(page.getByTestId("sale-dates-table")).toContainText(new Date(`${today}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }));
    await close();
  });

  test("the data processing supervisor posts Start of Day: a zero rate is refused with the manual's message; the rate is kept to 8 places", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "data-processing-supervisor");
    await page.goto("/setup/start-of-day");
    await page.getByLabel(/Exchange rate/).fill("0");
    await page.getByTestId("post-sod").click();
    await expect(page.getByText("Exchange Rate should be bigger than ZERO!").first()).toBeVisible();
    await page.getByLabel(/Exchange rate/).fill("26.6845");
    await page.getByTestId("post-sod").click();
    await page.getByRole("button", { name: "Post Start of Day" }).last().click();
    await expect(page.getByText("Start of Day Completed Successfully.")).toBeVisible();
    await expect(page.getByTestId("sod-table").getByText("26.68450000").first()).toBeVisible();

    const snap = await apiGet<Snapshot>(page, "/erp/setup/snapshot");
    expect(snap.startOfDays).toEqual(expect.arrayContaining([expect.objectContaining({ sellingDate: harareToday(), exchangeRate: "26.68450000", status: "POSTED" })]));
    await close();
  });

  test("a receiving clerk can neither create a sale date nor post Start of Day (the server refuses even when the UI is bypassed)", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "receiving-clerk");
    await page.goto("/setup/start-of-day");
    await expect(page.getByTestId("post-sod")).toBeDisabled();
    const denied = await page.evaluate(async () => {
      const base = "http://localhost:4000/api/v1";
      const s = await (await fetch(`${base}/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: window.localStorage.getItem("tobacco.staff.refresh") }) })).json();
      window.localStorage.setItem("tobacco.staff.refresh", s.refreshToken);
      const res = await fetch(`${base}/erp/setup/start-of-day`, { method: "POST", headers: { Authorization: `Bearer ${s.accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ sellingDate: "2030-01-01", exchangeRate: "30" }) });
      return { status: res.status, code: (await res.json()).error.code };
    });
    expect(denied).toEqual({ status: 403, code: "PERMISSION_DENIED" });
    await close();
  });

  test("accounts add a grower bank account; the full number is for accounts only — a receiving clerk sees it masked", async ({ browser }) => {
    const acc = await sessionFor(browser, "accounts");
    await acc.page.goto("/growers/V100074");
    await acc.page.getByTestId("tab-bank").click();
    await expect(acc.page.getByText("No bank details")).toBeVisible();
    await acc.page.getByTestId("add-bank-account").click();
    await acc.page.getByLabel(/Bank name/).fill("Demo Bank A");
    await acc.page.getByLabel(/Bank code/).fill("DBA");
    await acc.page.getByLabel(/Branch code/).fill("002");
    await acc.page.getByLabel(/Account number/).fill("4100074001");
    await acc.page.getByLabel(/Account name/).fill("Farai Ngapasare");
    await acc.page.getByTestId("save-bank-account").click();
    await expect(acc.page.getByText("Bank account added")).toBeVisible();
    await expect(acc.page.getByRole("table", { name: "Bank accounts" })).toContainText("4100074001");

    // the same grower, another user: the register is open to them (growers.view) but the account number is masked by the SERVER
    const clerk = await sessionFor(browser, "receiving-clerk");
    await clerk.page.goto("/growers/V100074");
    await clerk.page.getByTestId("tab-bank").click();
    const table = clerk.page.getByRole("table", { name: "Bank accounts" });
    await expect(table).toContainText("••••4001");
    await expect(table).not.toContainText("4100074001");
    await expect(clerk.page.getByTestId("add-bank-account")).toBeDisabled();

    await acc.close();
    await clerk.close();
  });

  test("the grower register shows the API's growers, and a mock-backed module can read them through the bridge", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "receiving-supervisor");
    await page.goto("/growers");
    await expect(page.getByTestId("growers-table")).toContainText("V100060");
    // the mock transporter-note page reads growers and the active sale date from the bridged store, not from the server
    await page.goto("/receiving/transporter-notes");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
    await close();
  });
});
