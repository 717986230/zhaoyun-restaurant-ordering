import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

/**
 * A first visit has no saved menu, only the one that ships with the app. It
 * must not be painted and then swapped for the server's (other language,
 * title and chips): the page waits for the answer, and nothing jumps.
 */
test.use({ locale: "zh-CN", viewport: { width: 375, height: 812 } });

const dish = (n) => ({
  id: `d${n}`, sku: `D${n}`, kind: "food", category: "MAIN",
  names: { zh: `菜${n}`, de: `Gericht ${n}`, en: `Dish ${n}` },
  description: "", price: 10 + n,
  allergens: [], details: { time: "", people: "", level: "", ingredients: "" },
  appearance: { art: "#1d2320", pattern: "dots" }, media: []
});

test("a first visit shows nothing of the bundled menu while the server answers, and shifts nothing after", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  await isolateLive(page);
  await page.addInitScript(() => {
    window.__shift = 0;
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__shift += entry.value; }).observe({ type: "layout-shift", buffered: true });
  });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const products = Array.from({ length: 6 }, (_, index) => dish(index + 1));
  await page.route("**/api/catalog", async (route) => {
    await gate;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", languages: ["zh", "en"], menu: { title: "今日菜单", restaurantName: "测试餐厅" } }) });
  });
  await page.goto("/?table=T1");
  // The server has not answered: the shipped menu is not on screen.
  await expect(page.locator(".app-shell")).toHaveClass(/awaiting-menu/);
  await expect(page.locator(".dish-card").first()).toBeHidden();
  release();
  await expect(page.locator(".dish-card").first()).toBeVisible();
  await expect(page.locator(".app-shell")).not.toHaveClass(/awaiting-menu/);
  await expect(page.locator(".dish-card").first()).toContainText("菜1");
  await page.waitForTimeout(1500);
  // Under the layout-shift budget Google calls "good" (0.1); the opening mark's own word may nudge a hair.
  expect(await page.evaluate(() => window.__shift)).toBeLessThan(0.05);
});

test("an unreachable server does not hold the page back for ever", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  await isolateLive(page);
  await page.route("**/api/catalog", (route) => route.abort());
  await page.goto("/?table=T1");
  // The shipped menu is all there is: it shows once the request has failed.
  await expect(page.locator(".dish-card").first()).toBeVisible({ timeout: 8000 });
});
