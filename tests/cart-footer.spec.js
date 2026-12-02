import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

/**
 * The cart's total and order button stay in view under the scrolling list, so
 * the last step is never below the fold, however many dishes are in the cart.
 */
test.use({ locale: "zh-CN", viewport: { width: 375, height: 812 } });

const dish = (n) => ({
  id: `d${n}`, sku: `D${n}`, kind: "food", category: "MAIN",
  names: { zh: `菜${n}`, de: `Gericht ${n}`, en: `Dish ${n}` },
  description: "", price: 10 + n,
  allergens: [], details: { time: "", people: "", level: "", ingredients: "" },
  appearance: { art: "#1d2320", pattern: "dots" }, media: []
});

test("the order button is always inside the screen, with a long cart too", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  await isolateLive(page);
  const products = Array.from({ length: 9 }, (_, index) => dish(index + 1));
  const menu = { ordering: { dineIn: true, pickup: true, hours: [], maxItems: 50, maxOrderCents: 30000 } };
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", languages: ["zh"], menu }) }));
  await page.goto("/?table=T1");
  const adds = page.locator(".dish-card .quick-add");
  await expect(adds.first()).toBeVisible();
  for (let index = 0; index < 9; index += 1) await adds.nth(index).click();
  await page.locator("#cartBar").click();
  const order = page.locator("#placeOrder");
  await expect(order).toBeVisible();
  // The sheet slides and scales in; measure once it has settled.
  await expect.poll(async () => { const box = await order.boundingBox(); return box ? Math.round(box.y + box.height) : 9999; }, { message: "the order button ends inside the 812px screen" }).toBeLessThanOrEqual(812);
  // The list above it scrolls instead.
  const body = await page.locator("#cartSheet .sheet-body").evaluate((element) => [element.scrollHeight, element.clientHeight]);
  expect(body[0]).toBeGreaterThan(body[1]);
});
