import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

/**
 * The menu's announcement popup shows each notice once. A phone keeps the last
 * catalogue it was given, so on the next visit that copy is on screen before the
 * server answers: if the owner has changed the text since, the old one must not
 * flash up and then be followed by the new one — two popups for one visit.
 */
test.use({ locale: "zh-CN" });

const products = [
  {
    id: "80", sku: "FOOD-80", kind: "food", category: "MAIN",
    names: { zh: "黑椒牛柳", de: "Rinderfilet mit schwarzem Pfeffer", en: "Black Pepper Beef Fillet" },
    description: "Zartes Rinderfilet mit schwarzem Pfeffer.", price: 34.5,
    allergens: ["F", "O"], details: { time: "35 min", people: "2 Personen", level: "Mittel", ingredients: "Rinderfilet, Pfeffer" },
    appearance: { art: "linear-gradient(135deg,#7e1e18,#190f0e 76%)", pattern: "ring" }, media: [],
    modifiers: [{ id: "custom", names: { zh: "口味要求", de: "Sonderwünsche", en: "Preferences" }, selection: "multi", options: [
      { id: "extra-noodles", names: { zh: "加面", de: "Extra Nudeln", en: "Extra noodles" }, priceCents: 250 },
      { id: "no-cilantro", names: { zh: "不要香菜", de: "Ohne Koriander", en: "No cilantro" }, priceCents: 0 },
      { id: "extra-chili", names: { zh: "加辣椒", de: "Extra Chili", en: "Extra chili" }, priceCents: 50 }
    ] }]
  },
  {
    id: "video-1", sku: "SUSHI-01", kind: "sushi", category: "SUSHI",
    names: { zh: "火炙三文鱼寿司", de: "Flambierter Lachs", en: "Torched Salmon Sushi" },
    description: "Flambierter Lachs.", price: 12.8,
    // Sesame is in the ingredients and deliberately not in the declaration:
    // the glossary knows sesame carries N, and the test below is that it
    // still does not put N on the dish. Only the kitchen declares.
    allergens: ["D"], details: { time: "10 min", people: "1 Person", level: "Mild", ingredients: "Lachs, Reis, Sesam" },
    appearance: { art: "#37231d", pattern: "lines" }, media: [{ type: "video", url: "/media/demo.mp4" }]
  },
  {
    // Every term here is in the ingredient glossary, which is what makes the
    // breakdown assertions below about the feature rather than about a
    // fixture nobody translated.
    id: "ramen-1", sku: "R1", kind: "food", category: "RAMEN",
    names: { zh: "蔬菜拉面", de: "Ramen mit Gemüse", en: "Ramen with Vegetables" },
    description: "Ramen, Gemüse, Ei.", price: 12.5,
    allergens: ["A", "C", "F"], details: { time: "20 min", people: "1 Person", level: "Mild", ingredients: "Ramen, Gemüse, Ei" },
    appearance: { art: "#1d2320", pattern: "dots" }, media: []
  },
  {
    // A 套餐: its own entry, its own price and photo, that also names the
    // existing dishes it packages — not a new product kind.
    id: "combo-1", sku: "SET-1", kind: "food", category: "SET",
    names: { zh: "双人套餐", de: "Menü für zwei", en: "Set for Two" },
    description: "Rinderfilet und Ramen zusammen.", price: 42,
    allergens: [], details: { time: "35 min", people: "2 Personen", level: "Mild", ingredients: "" },
    appearance: { art: "#2a2318", pattern: "ring" }, media: [],
    bundleItems: [{ productId: "80", quantity: 1 }, { productId: "ramen-1", quantity: 2 }]
  }
];

const notice = (name) => ({ enabled: true, title: { zh: name }, body: { zh: `正文 ${name}` }, schedule: null });
const catalog = (name) => JSON.stringify({ products: products.slice(0, 1), theme: "jade", languages: ["zh"], menu: { announcement: notice(name) } });

test("an old copy of the notice is not shown before the new one", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  await isolateLive(page);
  // First visit: the server says notice B. It is left unclosed, so the phone has never seen it done.
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: catalog("B") }));
  await page.goto("/");
  await expect(page.locator(".announce-title")).toHaveText("B");

  // Next visit: the phone's copy still says B, and the server, a moment later, says C.
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await route.fulfill({ status: 200, contentType: "application/json", body: catalog("C") });
  });
  const shown = [];
  await page.exposeFunction("zyShown", (title) => { if (!shown.includes(title)) shown.push(title); });
  await page.addInitScript(() => {
    new MutationObserver(() => {
      const title = document.querySelector(".announce-title")?.textContent;
      if (title) window.zyShown(title);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.reload();
  await expect(page.locator(".announce-title")).toHaveText("C");
  await page.waitForTimeout(600);
  expect(shown).toEqual(["C"]);

  // Closed once, it stays closed on the next visit.
  await page.locator(".announce-ok").click();
  await expect(page.locator(".announce-card")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".dish-card").first()).toBeVisible();
  await page.waitForTimeout(1800);
  await expect(page.locator(".announce-card")).toHaveCount(0);
});
