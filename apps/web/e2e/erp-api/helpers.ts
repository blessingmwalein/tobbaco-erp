import { expect, type Browser, type Page } from "@playwright/test";

/** Seeded demo staff (apps/api/prisma/erp-foundation.ts): `<roleId>@tobacco-erp.test`, `admin@` for the System Administrator. */
export const PASSWORD = process.env.E2E_ERP_PASSWORD ?? "Test-Password-2026";
export const emailOf = (roleId: string) => (roleId === "system-admin" ? "admin@tobacco-erp.test" : `${roleId}@tobacco-erp.test`);
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";

export async function openLogin(page: Page) {
  await page.goto("/login");
  await page.locator('main[data-hydrated="true"]').waitFor();
}

/** Sign in through the real form (never the demo picker). */
export async function signIn(page: Page, email: string, password = PASSWORD) {
  await openLogin(page);
  await page.getByTestId("erp-email").fill(email);
  await page.getByTestId("erp-password").fill(password);
  await page.getByTestId("erp-sign-in").click();
}

/** A fresh, signed-in browser session for a role (separate storage, so several users can act in one test). */
export async function sessionFor(browser: Browser, roleId: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, emailOf(roleId));
  await expect(page.getByTestId("user-menu")).toBeVisible();
  return { page, close: () => ctx.close() };
}

/** Today in Africa/Harare as yyyy-mm-dd — the day the API (and, through the bridge, the mock modules) treat as "today". */
export const harareToday = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** Read something from the real API as the signed-in user of `page` (refreshes the stored session to get an access token). */
export async function apiGet<T>(page: Page, path: string): Promise<T> {
  return page.evaluate(
    async ({ base, path }) => {
      const refresh = window.localStorage.getItem("tobacco.staff.refresh");
      const s = await (await fetch(`${base}/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: refresh }) })).json();
      // The rotated refresh token must be stored back, or the app's own session would be treated as stolen.
      window.localStorage.setItem("tobacco.staff.refresh", s.refreshToken);
      return (await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${s.accessToken}` } })).json();
    },
    { base: API_URL, path },
  );
}
