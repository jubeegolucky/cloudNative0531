import { test, expect } from "@playwright/test";
import { login, logout } from "./helpers";

test.describe("Manager dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await logout(page);
  });

  test("manager sees dashboard tab and scoped stats", async ({ page }) => {
    await login(page, "mgr.be@demo.local");
    await page.getByRole("button", { name: /儀表板|Dashboard|ダッシュボード/ }).click();
    // Total bucket exists
    await expect(page.locator(".stat").first()).toBeVisible();
    // Large demo datasets are paginated, so search for specific scoped employees.
    await page.getByRole("searchbox", { name: /搜尋員工|Search/i }).fill("be1@demo.local");
    await expect(page.getByText("be1@demo.local")).toBeVisible();

    await page.getByRole("searchbox", { name: /搜尋員工|Search/i }).fill("fe1@demo.local");
    // Should NOT see frontend employees outside the Backend manager scope.
    await expect(page.getByText("fe1@demo.local")).toHaveCount(0);
  });

  test("report propagates to dashboard within ~3s (polling) or SSE", async ({ browser }) => {
    const ctxEmp = await browser.newContext();
    const ctxMgr = await browser.newContext();
    const empPage = await ctxEmp.newPage();
    const mgrPage = await ctxMgr.newPage();

    await login(empPage, "be3@demo.local");
    await login(mgrPage, "mgr.be@demo.local");
    await mgrPage.getByRole("button", { name: /儀表板|Dashboard|ダッシュボード/ }).click();
    await mgrPage.getByRole("searchbox", { name: /搜尋員工|Search/i }).fill("be3@demo.local");

    await empPage.locator(".report-btn.safe").click();
    await expect(empPage.getByText(/已回報|Reported|報告済み/).first()).toBeVisible();

    // Wait until be3's row shows the safe status on the manager's dashboard.
    const row = mgrPage.locator("tr", { hasText: "be3@demo.local" });
    await expect(row.getByText(/我安全|I'm safe|無事です/)).toBeVisible({ timeout: 6000 });

    await ctxEmp.close();
    await ctxMgr.close();
  });
});
