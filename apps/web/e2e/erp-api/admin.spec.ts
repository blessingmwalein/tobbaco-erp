import { expect, test } from "@playwright/test";
import { PASSWORD, openLogin, signIn } from "./helpers";

/**
 * Internal ERP with the `admin` module on the REAL API + database (NEXT_PUBLIC_ERP_API_MODULES=admin).
 * Runs only against an isolated stack — an API on a disposable database and its own web instance (see playwright.config.ts).
 */
const ADMIN = "admin@tobacco-erp.test";

test.describe("internal ERP on the real API — administration", () => {
  test("signs in with a real account (no demo user picker) and sees the real users", async ({ page }) => {
    await openLogin(page);
    await expect(page.getByTestId("login-as-system-admin")).toHaveCount(0); // the demo picker is gone
    await signIn(page, ADMIN);
    await page.waitForURL(/\/admin\/users/);
    await expect(page.getByTestId("users-table")).toContainText("ERP Administrator");
    await expect(page.getByTestId("users-table")).toContainText("receiving-clerk@tobacco-erp.test");
    await expect(page.getByTestId("user-menu")).toBeVisible();
  });

  test("a wrong password is refused with the server's message; a protected page sends you to sign in", async ({ page }) => {
    await signIn(page, ADMIN, "not-the-password");
    await expect(page.getByText("Incorrect email or password")).toBeVisible();
    await page.goto("/admin/users");
    await page.waitForURL(/\/login\?next=/);
  });

  test("invite → one-time activation link → sign in → only what the role allows", async ({ page, browser }) => {
    const email = `e2e.${Date.now()}@tobacco-erp.test`;
    await signIn(page, ADMIN);
    await page.waitForURL(/\/admin\/users/);

    // ── invite (a new user has no password yet)
    await page.getByTestId("new-user").click();
    await page.locator("#u-name").fill("E2E Receiver");
    await page.locator("#u-email").fill(email);
    await page.getByLabel(/^Receiving Clerk/).click();
    await page.getByTestId("save-user").click();
    const dialog = page.getByTestId("activation-link-dialog");
    await expect(dialog).toBeVisible();
    const link = await page.getByTestId("activation-link").inputValue();
    expect(link).toMatch(/\/activate\?token=/);
    await dialog.getByRole("button", { name: "Done" }).click();
    await page.getByTestId("users-table").getByPlaceholder("Search name or email…").fill(email);
    await expect(page.getByTestId("users-table")).toContainText(email);
    await expect(page.getByTestId("users-table")).toContainText("Invited");

    // ── the invited user activates in a separate browser session
    const ctx = await browser.newContext();
    const other = await ctx.newPage();
    await other.goto(link);
    await other.locator('main[data-hydrated="true"]').waitFor();
    await other.getByLabel("New password").fill("E2e-Receiver-2026!");
    await other.getByLabel("Confirm password").fill("E2e-Receiver-2026!");
    await other.getByRole("button", { name: "Activate account" }).click();
    await expect(other.getByText("Account activated")).toBeVisible();
    await other.getByRole("link", { name: "Go to sign in" }).click();
    await signIn(other, email, "E2e-Receiver-2026!");
    await other.waitForURL(/\/floor\/receiving/); // a receiving clerk lands on the receiving workstation

    // ── the link is single-use
    const reuse = await ctx.newPage();
    await reuse.goto(link);
    await reuse.locator('main[data-hydrated="true"]').waitFor();
    await reuse.getByLabel("New password").fill("Another-Pass-2026!");
    await reuse.getByLabel("Confirm password").fill("Another-Pass-2026!");
    await reuse.getByRole("button", { name: "Activate account" }).click();
    await expect(reuse.getByText(/invalid or has expired|already been used/)).toBeVisible();

    // ── the server and the UI both refuse what the role does not allow
    await other.goto("/admin/users");
    await expect(other.getByText("You don't have access to this page")).toBeVisible();
    const denied = await other.evaluate(async () => {
      const refresh = window.localStorage.getItem("tobacco.staff.refresh");
      const base = "http://localhost:4000/api/v1";
      const s = await (await fetch(`${base}/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: refresh }) })).json();
      const res = await fetch(`${base}/erp/users`, { headers: { Authorization: `Bearer ${s.accessToken}` } });
      return { status: res.status, code: (await res.json()).error.code };
    });
    expect(denied).toEqual({ status: 403, code: "PERMISSION_DENIED" });
    await ctx.close();

    // ── the administrator's audit log shows the invitation
    await page.goto("/admin/audit");
    await expect(page.getByTestId("audit-table")).toContainText("user.create");
  });

  test("settings are saved on the server, survive a reload, and can be reset to the documented defaults", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.waitForURL(/\/admin\/users/);
    await page.goto("/admin/settings");
    await page.locator("#s-currency").fill("zwg");
    await page.getByTestId("save-settings").click();
    await expect(page.getByText("Settings saved").first()).toBeVisible();
    await page.reload();
    await expect(page.locator("#s-currency")).toHaveValue("ZWG");

    await page.getByTestId("reset-settings").click();
    await page.getByRole("button", { name: "Reset settings" }).click();
    await expect(page.locator("#s-currency")).toHaveValue("ZWL");
  });

  test("a mock-backed module still works on top of the bridged API data, and signing out ends the session", async ({ page }) => {
    await signIn(page, ADMIN);
    await page.waitForURL(/\/admin\/users/);
    await page.goto("/receiving/transporter-notes");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(page.getByTestId("user-menu")).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);

    await page.getByTestId("user-menu").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await page.waitForURL(/\/login/);
    await page.goto("/admin/users");
    await page.waitForURL(/\/login\?next=/);
  });
});
