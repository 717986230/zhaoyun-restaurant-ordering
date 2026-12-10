import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

/** 逐菜备注: the guest writes a request on one dish in the cart, and it goes out with that line. */
test.use({ locale: "zh-CN", viewport: { width: 375, height: 812 } });

test("a dish in the cart takes its own note, sent with the order", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  await isolateLive(page);
  const products = [1, 2].map((n) => ({
    id: `d${n}`, sku: `D${n}`, kind: "food", category: "MAIN",
    names: { zh: `菜${n}`, de: `Gericht ${n}`, en: `Dish ${n}` }, description: "", price: 10 + n,
    allergens: [], details: { time: "", people: "", level: "", ingredients: "" },
    appearance: { art: "#1d2320", pattern: "dots" }, media: []
  }));
  const menu = { ordering: { dineIn: true, pickup: true, hours: [], maxItems: 50, maxOrderCents: 30000 } };
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", languages: ["zh"], menu }) }));
  await page.goto("/?table=T1");
  const adds = page.locator(".dish-card .quick-add");
  await adds.nth(0).click();
  await adds.nth(1).click();
  await page.locator("#cartBar").click();
  await page.locator("#cartSheet .cart-line-note").first().click();
  await page.locator("#cartSheet .cart-line-note-input").fill("少盐，不要香菜");
  await page.locator("#cartSheet .cart-line-note-input").press("Enter");
  await expect(page.locator("#cartSheet .cart-line-note").first()).toContainText("少盐，不要香菜");
  if (process.env.NOTE_SHOT) { await page.waitForTimeout(2500); await page.screenshot({ path: process.env.NOTE_SHOT }); }
  let sent = null;
  await page.route("**/api/guest/orders", (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ code: "TABLE_NOT_OPEN", message: "x" }) }); });
  await page.locator("#placeOrder").click();
  await expect.poll(() => sent?.items?.map((item) => item.note ?? null)).toEqual(["少盐，不要香菜", null]);
});
