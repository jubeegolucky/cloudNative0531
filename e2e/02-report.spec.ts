import { test, expect } from "@playwright/test";
import { login, logout } from "./helpers";

test.describe("Employee report flow", () => {
  test.beforeEach(async ({ page }) => {
    await logout(page);
  });

  test("submits SAFE and shows confirmation", async ({ page }) => {
    await login(page, "be1@demo.local");
    await page.locator(".report-btn.safe").click();
    // After submit the card flips into "已回報" state and hides the buttons
    await expect(page.getByText(/已回報|Reported|報告済み/).first()).toBeVisible();
  });

  test("submits INJURED with location + message", async ({ page }) => {
    await login(page, "be2@demo.local");
    await page
      .locator(
        'input[placeholder*="位置"], input[placeholder*="Location"], input[placeholder*="現在地"]',
      )
      .first()
      .fill("3F 會議室 B");
    await page.locator("textarea").first().fill("需要醫護");
    await page.locator(".report-btn.injured").click();
    await expect(page.getByText(/已回報|Reported|報告済み/).first()).toBeVisible();
  });

  test("employee cannot see dashboard tab", async ({ page }) => {
    await login(page, "be1@demo.local");
    await expect(page.getByRole("button", { name: /儀表板|Dashboard|ダッシュボード/ })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: /管理|Admin/ })).toHaveCount(0);
  });
});
