import { expect, test, type Page } from "@playwright/test";
import { apiGet, sessionFor } from "./helpers";

/**
 * Internal ERP with `admin`, `registers`, `setup` and `timb` on the REAL API. Run against an isolated stack whose database was reset
 * first (see playwright.config.ts and `pnpm e2e:erp-api`). The preview step still runs in the browser against the bridged copy of the
 * server's data; the import itself, its result message and the history come from the server.
 */
interface Snapshot {
  importJobs: Array<{ id: string; ref: string; type: string; status: string; filename: string; created: number; updated: number; errorCount: number }>;
  bookings: Array<{ bookedId: string; growerNo: string; balesBooked: number }>;
  stopOrders: Array<{ growerNo: string; creditorCode: string; amount1Cents: number; fileDate: string }>;
}

async function pickSample(page: Page, type: string, sampleKey: string) {
  await page.goto(`/timb/imports/new?type=${type}`);
  await page.getByTestId(`sample-${sampleKey}`).click();
  await expect(page.getByTestId("validation-checks")).toBeVisible();
}

async function confirmImport(page: Page) {
  await page.getByTestId("validate-continue").click();
  await page.getByTestId("import-confirm-open").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Import records" }).click();
}

test.describe("internal ERP on the real API — TIMB imports", () => {
  test("bookings: the server imports the sample file and says so; the list and the API hold them; the same file again updates and is flagged as already imported", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "timb-clerk");

    await pickSample(page, "GROWER_BOOKING", "booking-0917");
    await expect(page.getByText("File accepted")).toBeVisible();
    await page.getByTestId("validate-continue").click();
    await expect(page.getByTestId("count-will-create")).toContainText("2"); // the preview ran against the server's growers and bookings
    await page.getByTestId("import-confirm-open").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Import records" }).click();
    await expect(page.getByTestId("import-result-message")).toHaveText("Grower Booking Import complete: 2 created, 0 updated, 0 errors.");

    const snap = await apiGet<Snapshot>(page, "/erp/timb/snapshot");
    expect(snap.bookings.map((b) => b.bookedId)).toEqual(expect.arrayContaining(["EL2609170001", "EL2609170002"]));
    expect(snap.importJobs[0]).toMatchObject({ type: "GROWER_BOOKING", status: "COMPLETED", filename: "ELS_ETHICAL_20260917.txt", created: 2 });

    await page.getByTestId("view-results").click();
    await expect(page.getByTestId("bookings-table").getByText("EL2609170001")).toBeVisible();
    await page.reload(); // survives a reload: it was read back from the server, not kept in the browser
    await expect(page.getByTestId("bookings-table").getByText("EL2609170002")).toBeVisible();

    await pickSample(page, "GROWER_BOOKING", "booking-0917");
    await page.getByTestId("validate-continue").click();
    await expect(page.getByText("This exact file was already imported")).toBeVisible(); // the server's fingerprint check, merged into the preview
    await page.getByTestId("import-confirm-open").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Import records" }).click();
    await expect(page.getByTestId("import-result-message")).toHaveText("Grower Booking Import complete: 0 created, 2 updated, 0 errors.");
    expect((await apiGet<Snapshot>(page, "/erp/timb/snapshot")).bookings.filter((b) => b.bookedId.startsWith("EL26091700"))).toHaveLength(2);
    await close();
  });

  test("a renamed booking file is stopped at the validation step with the manual's message", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "timb-clerk");
    await pickSample(page, "GROWER_BOOKING", "booking-renamed");
    await expect(page.getByTestId("validation-error")).toContainText("Booking Decryption Keys for boo is missing. Check filename of file");
    await expect(page.getByTestId("validate-continue")).toBeDisabled();

    await page.getByTestId("record-failed").click(); // the server records the refused attempt as a FAILED job
    await expect(page.getByTestId("import-result-message")).toHaveText("Booking Decryption Keys for boo is missing. Check filename of file");
    const snap = await apiGet<Snapshot>(page, "/erp/timb/snapshot");
    expect(snap.importJobs.some((j) => j.status === "FAILED" && j.type === "GROWER_BOOKING")).toBe(true);
    await close();
  });

  test("stop orders: the data processing supervisor imports the documented $50.00 line; the history detail shows the rows the server kept", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "data-processing-supervisor");
    await pickSample(page, "STOP_ORDER", "stoporders-0917");
    await page.getByTestId("validate-continue").click();
    await expect(page.getByText("Linked to the sales of 2026-09-17")).toBeVisible();
    await page.getByTestId("import-confirm-open").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Import records" }).click();
    await expect(page.getByTestId("import-result-message")).toHaveText("Stop Order import complete — 1 created, 0 updated, 0 errors.");

    const snap = await apiGet<Snapshot>(page, "/erp/timb/snapshot");
    expect(snap.stopOrders).toEqual(expect.arrayContaining([expect.objectContaining({ growerNo: "V100060", creditorCode: "00050", amount1Cents: 5000, fileDate: "2026-09-17" })]));

    // The list holds no file contents; the detail page fetches the first rows of this one file from the server.
    await page.goto("/timb/imports");
    await page.getByTestId("imports-table").getByText(/EL_stoporders_20260917/).first().click();
    await expect(page.getByTestId("job-result-message")).toHaveText("Stop Order import complete — 1 created, 0 updated, 0 errors.");
    await expect(page.getByText("As read from the file (development sample format).")).toBeVisible();
    await close();
  });

  test("a receiving clerk has no import: the server refuses even when the page is bypassed", async ({ browser }) => {
    const { page, close } = await sessionFor(browser, "receiving-clerk");
    await page.goto("/timb/imports");
    await expect(page.getByText("You don't have access to this page")).toBeVisible(); // the page guard
    const denied = await page.evaluate(async () => {
      const base = "http://localhost:4000/api/v1";
      const s = await (await fetch(`${base}/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: window.localStorage.getItem("tobacco.staff.refresh") }) })).json();
      window.localStorage.setItem("tobacco.staff.refresh", s.refreshToken);
      const res = await fetch(`${base}/erp/timb/import`, { method: "POST", headers: { Authorization: `Bearer ${s.accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "GROWER_REGISTER", filename: "x.txt", content: "grower_no\nV100001\n" }) });
      return { status: res.status, code: (await res.json()).error.code };
    });
    expect(denied).toEqual({ status: 403, code: "PERMISSION_DENIED" });
    await close();
  });
});
