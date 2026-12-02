import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

/**
 * With the cart (or any sheet) open, the cart bar, the call-the-waiter pill
 * and back-to-top step out of sight instead of showing through the glass.
 */
test.use({ locale: "zh-CN", viewport: { width: 375, height: 812 } });

const dish = (n) => ({
  id: `d${n}`, sku: `D${n}`, kind: "food", category: "MAIN",
  names: { zh: `菜${n}`, de: `Gericht ${n}`, en: `Dish ${n}` },
  description: "", price: 10 + n,
  allergens: [], details: { time: "", people: "", level: "", ingredients: "" },
  appearance: { art: "#1d2320", pattern: "dots" }, media: []
});

test("floating buttons hide while the cart sheet is open and return after", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  await isolateLive(page);
  const products = Array.from({ length: 3 }, (_, index) => dish(index + 1));
  const menu = { ordering: { dineIn: true, pickup: true, hours: [], maxItems: 50, maxOrderCents: 30000 } };
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", languages: ["zh"], menu }) }));
  await page.goto("/?table=T1");
  const adds = page.locator(".dish-card .quick-add");
  await expect(adds.first()).toBeVisible();
  await adds.first().click();
  const floaters = ["#cartBar", "#callBtn"];
  for (const selector of floaters) await expect(page.locator(selector)).toBeVisible();
  await page.locator("#cartBar").click();
  await expect(page.locator("#placeOrder")).toBeVisible();
  for (const selector of floaters) await expect(page.locator(selector)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("#cartSheet")).toBeHidden();
  for (const selector of floaters) await expect(page.locator(selector)).toBeVisible();
});
