import type { Page } from "@playwright/test";

export async function login(page: Page, email: string, password = "password123") {
  await page.goto("/");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.locator("button.btn-primary").click();
  // header renders once we're authenticated
  await page.waitForSelector("header.header");
}

export async function logout(page: Page) {
  // localStorage access requires a real origin — navigate first, then clear.
  await page.goto("/");
  await page.evaluate(() => localStorage.clear()).catch(() => {});
  await page.reload();
}
