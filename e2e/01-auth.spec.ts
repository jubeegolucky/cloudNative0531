import { test, expect } from "@playwright/test";
import { login, logout } from "./helpers";

test.describe("Authentication", () => {
  test.beforeEach(async ({ page }) => {
    await logout(page);
  });

  test("shows login form when unauthenticated", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("button.btn-primary")).toBeVisible();
    await expect(page.getByText(/展示帳號|Demo accounts/i)).toBeVisible();
  });

  test("rejects bad credentials", async ({ page }) => {
    await page.goto("/");
    await page.locator('input[type="email"]').fill("be1@demo.local");
    await page.locator('input[type="password"]').fill("wrong-password");
    await page.locator("button.btn-primary").click();
    await expect(page.locator(".err")).toBeVisible();
  });

  test("employee can log in and reach report page", async ({ page }) => {
    await login(page, "be1@demo.local");
    // Employee sees Report tab content: three status buttons
    await expect(page.locator(".report-btn.safe")).toBeVisible();
    await expect(page.locator(".report-btn.help")).toBeVisible();
    await expect(page.locator(".report-btn.injured")).toBeVisible();
  });

  test("logout returns to login form", async ({ page }) => {
    await login(page, "be1@demo.local");
    await page.getByRole("button", { name: "User menu" }).click();
    await page.getByRole("button", { name: /登出|Sign out|ログアウト/ }).click();
    await expect(page.locator("button.btn-primary")).toBeVisible();
  });
});
