import { expect, test } from "./support/test.js";
import { isolateLive } from "./support/live.js";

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

// Most of this file reads the menu in Chinese, so it is a Chinese phone at a
// restaurant that has switched all three languages on. What happens by default
// — English and German only, following the phone — is its own group below.
test.use({ locale: "zh-CN" });

test.beforeEach(async ({ page }) => {
  await isolateLive(page);
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", languages: ["zh", "en", "de"] }) }));
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test("opening the app goes straight to the menu, with nothing to click through first", async ({ page }) => {
  // An NFC tap or a scanned table card used to land on a home screen with
  // four things to choose between. The app takes no orders any more, so
  // there is exactly one guest screen, and it is this one.
  await expect(page.locator("#menu.active")).toBeVisible();
  await expect(page.locator(".dish-card").first()).toBeVisible();
  await expect(page.locator("#home")).toHaveCount(0);
  await expect(page.locator(".cartbar")).toHaveCount(0);
});

test("seven quick taps on the title open the admin console, which asks for the account", async ({ page }) => {
  await page.route("**/api/account", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ registered: true }) }));
  const title = page.locator(".topbar .title");
  // Six is a guest fiddling with the header, not a way in.
  for (let tap = 0; tap < 6; tap += 1) await title.click();
  await expect(page.locator("#menu.active")).toBeVisible();
  await expect(page).not.toHaveURL(/admin\.html/);

  await title.click();
  await expect(page).toHaveURL(/admin\.html/);
  // The taps are not the lock; the sign-in behind them is.
  await expect(page.getByRole("heading", { name: "登录管理台" })).toBeVisible();
  await expect(page.locator("input[name='password']")).toBeVisible();
});

test("taps spread out over more than four seconds do not add up", async ({ page }) => {
  // The fake clock has to be in place before the app's own timers exist.
  await page.clock.install();
  await page.reload();
  const title = page.locator(".topbar .title");
  for (let tap = 0; tap < 4; tap += 1) await title.click();
  await page.clock.fastForward(4500);
  for (let tap = 0; tap < 4; tap += 1) await title.click();
  await expect(page.locator("#menu.active")).toBeVisible();
  await expect(page).not.toHaveURL(/admin\.html/);
});

test("image and video products use the same 3D flip interaction", async ({ page }) => {
  for (const name of ["黑椒牛柳", "火炙三文鱼寿司"]) {
    await page.locator(".dish-card", { hasText: name }).click();
    await expect(page.locator(".detail-front")).toBeVisible();
    await page.locator(".detail-heading").click({ delay: 50 });
    await expect(page.locator(".detail-flip-inner")).toHaveClass(/flipped/);
    await expect(page.getByRole("region", { name: "菜品详细信息" })).toBeVisible();
    if (name === "黑椒牛柳") {
      // Modifiers are read, not picked: there is no cart to attach them to,
      // so the admin's "加面 / 不要香菜 / 加辣椒" configuration shows up as a
      // sentence a guest can ask the waiter about.
      await expect(page.getByText("加面")).toBeVisible();
      await expect(page.getByText("不要香菜")).toBeVisible();
      await expect(page.getByText("加辣椒")).toBeVisible();
    }
    await page.getByRole("button", { name: "返回正面" }).click();
    await page.getByRole("button", { name: "关闭详情" }).click();
  }
});

test("the flags in the top right switch the menu between the languages the restaurant offers", async ({ page }) => {
  // Located by class, not by its label: the label is in the menu's language,
  // which is the thing this test changes.
  const flags = page.locator(".topbar-end .flags");
  await expect(flags).toHaveAttribute("aria-label", "语言");
  await expect(flags.getByRole("button")).toHaveCount(3);
  // A Chinese phone, and Chinese is on: that is where it starts.
  await expect(flags.getByRole("button", { name: "中文" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".dish-card", { hasText: "黑椒牛柳" })).toBeVisible();

  await flags.getByRole("button", { name: "Deutsch" }).click();
  await expect(page.locator(".dish-card", { hasText: "Rinderfilet mit schwarzem Pfeffer" })).toBeVisible();
  await expect(flags.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");

  await flags.getByRole("button", { name: "English" }).click();
  await expect(page.locator(".dish-card", { hasText: "Black Pepper Beef Fillet" })).toBeVisible();

  await flags.getByRole("button", { name: "中文" }).click();
  await expect(page.locator(".dish-card", { hasText: "黑椒牛柳" })).toBeVisible();
});

test("the chosen language survives a reload", async ({ page }) => {
  await page.getByRole("button", { name: "Deutsch" }).click();
  await expect(page.locator(".dish-card", { hasText: "Rinderfilet mit schwarzem Pfeffer" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".dish-card", { hasText: "Rinderfilet mit schwarzem Pfeffer" })).toBeVisible();
});

test("German menu copy replaces the Chinese chrome, all the way into a dish", async ({ page }) => {
  await page.getByRole("button", { name: "Deutsch" }).click();
  await expect(page.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");

  await expect(page.getByRole("button", { name: "Gericht suchen" })).toBeVisible();

  await page.locator(".dish-card", { hasText: "Rinderfilet mit schwarzem Pfeffer" }).click();
  await expect(page.locator(".dish-options-group").first()).toContainText("Extra Nudeln");
  await expect(page.getByRole("button", { name: "Details schließen" })).toBeVisible();

  await page.locator(".detail-heading").click({ delay: 50 });
  await expect(page.getByText("Allergene")).toBeVisible();
});

test.describe("on a 360px phone, the width of most Android phones", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  /** Two boxes that share no pixel. */
  const apart = (a, b) => a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;

  async function rowParts(page, name) {
    const row = page.locator(".dish-card", { hasText: name }).locator(".summary");
    await expect(row).toBeVisible();
    const box = async (selector) => row.locator(selector).first().boundingBox();
    return { picture: await box(".art, .dish-media"), number: await box(".number"), name: await box("h3"), price: await box(".row-price") };
  }

  test("every row shows its picture, then its number over its name, then its price", async ({ page }) => {
    // The narrow-screen rule once declared two columns for a four-part row,
    // so the name wrapped under the picture and was hidden behind it.
    const { picture, number, name, price } = await rowParts(page, "黑椒牛柳");
    expect(picture.x + picture.width).toBeLessThanOrEqual(number.x);
    expect(picture.x + picture.width).toBeLessThanOrEqual(name.x);
    expect(number.y + number.height).toBeLessThanOrEqual(name.y + 1);
    expect(name.x + name.width).toBeLessThanOrEqual(price.x);
  });

  test("a long drink code and a long German name overlap nothing", async ({ page }) => {
    // The codes of the drinks — BEER-NONALC, WINE-WHITE, APEROL-PROSECCO —
    // used to sit in a column sized for R1 and ran through the name.
    const drink = {
      id: "wine-white", sku: "APEROL-PROSECCO", kind: "drink", category: "WINE",
      names: { zh: "白葡萄酒", de: "Weißwein Grüner Veltliner 1/8 aus der Wachau", en: "White Wine Grüner Veltliner 1/8" },
      description: "", price: 4.5, allergens: [], details: { time: "", people: "", level: "", ingredients: "" },
      appearance: { art: "#333", pattern: "dots" }, media: []
    };
    await page.unroute("**/api/catalog");
    await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [...products, drink], theme: "jade", languages: ["zh", "en", "de"] }) }));
    await page.reload();
    await page.getByRole("button", { name: "Deutsch" }).click();
    const parts = await rowParts(page, "APEROL-PROSECCO");
    const names = Object.keys(parts);
    for (const [index, one] of names.entries()) {
      for (const other of names.slice(index + 1)) expect(apart(parts[one], parts[other]), `${one} overlaps ${other}`).toBe(true);
    }
  });

  test("a long restaurant title shrinks to fit between the search button and the flags", async ({ page }) => {
    await page.unroute("**/api/catalog");
    await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      products, theme: "jade", languages: ["zh", "en", "de"], menu: { title: "Chiri Kitchen Mariahilf", restaurantName: "Chiri", defaultScheme: "dark", showTableNumber: true }
    }) }));
    await page.reload();
    const title = page.locator(".topbar .title strong");
    await expect(title).toHaveText("Chiri Kitchen Mariahilf");
    await expect.poll(() => title.evaluate((node) => node.scrollWidth <= node.parentElement.clientWidth)).toBe(true);
    const [search, text, flags, bar] = [await page.locator("#searchBtn").boundingBox(), await title.boundingBox(), await page.locator(".topbar-end").boundingBox(), await page.locator(".topbar").boundingBox()];
    expect(search.x + search.width).toBeLessThanOrEqual(text.x + 0.5);
    expect(text.x + text.width).toBeLessThanOrEqual(flags.x + 0.5);
    // At most two lines, inside the header.
    expect(text.y).toBeGreaterThanOrEqual(bar.y);
    expect(text.y + text.height).toBeLessThanOrEqual(bar.y + bar.height);
    // Still a title, not a footnote.
    expect(Number.parseFloat(await title.evaluate((node) => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  });

  test("the title stays on one line beside three flags", async ({ page }) => {
    const title = await page.locator(".topbar .title strong").boundingBox();
    const flags = await page.locator(".topbar-end").boundingBox();
    expect(title.height).toBeLessThan(40);
    expect(title.x + title.width).toBeLessThanOrEqual(flags.x);
  });
});

test("the sun and moon switch the menu between dark and light, and it stays switched", async ({ page }) => {
  const root = (name) => page.evaluate((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(), name);
  // Dark is the menu as designed, so that is where a guest starts.
  await expect(page.locator(".dish-card").first()).toBeVisible();
  expect(await root("--bg")).toBe("#0f1113");
  expect(await root("--accent")).toBe("#8fb0a3");

  await page.getByRole("button", { name: "切换到浅色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await root("--bg")).toBe("#f3f5f6");
  // The accent darkens with it: the dark menu's pale celadon is unreadable on white.
  expect(await root("--accent")).toBe("#2f6b56");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "切换到深色" }).click();
  expect(await root("--bg")).toBe("#0f1113");
  expect(await root("--accent")).toBe("#8fb0a3");
});

test("the menu style the server picked changes only the accent, at load", async ({ page }) => {
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "terracotta" }) }));
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await expect(page.locator(".dish-card").first()).toBeVisible();
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim());
  expect(accent).toBe("#c98868");
  // The rest of the palette — background, ink — is untouched by a style pick.
  const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  expect(bg).toBe("#0f1113");
});

test("a festive set puts its colour and pattern across the menu, on the dark menu and the light", async ({ page }) => {
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "valentine" }) }));
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator(".dish-card").first()).toBeVisible();
  const root = (name) => page.evaluate((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(), name);
  expect(await root("--accent")).toBe("#ec8fae");
  // The pattern is drawn in the accent, behind everything, over the whole room.
  const pattern = await page.locator(".app-shell").evaluate((node) => getComputedStyle(node).backgroundImage);
  expect(pattern).toContain("data:image/svg+xml");
  expect(pattern).toContain(encodeURIComponent("#ec8fae"));
  // The palette a guest reads by stays the same.
  expect(await root("--bg")).toBe("#0f1113");
  // On the light menu, the darker shade of the same set, in the pattern too.
  await page.locator(".scheme-toggle").click();
  expect(await root("--accent")).toBe("#b02d5c");
  expect(await page.locator(".app-shell").evaluate((node) => getComputedStyle(node).backgroundImage)).toContain(encodeURIComponent("#b02d5c"));
  // Its garland hangs between the categories and the list, over no dish.
  const garland = page.locator(".festive-garland");
  await expect(garland).toBeVisible();
  expect(await garland.evaluate((node) => getComputedStyle(node).backgroundImage)).toContain("data:image/svg+xml");
  const [chips, list] = await Promise.all([page.locator("#chips").boundingBox(), page.locator(".dish-card").first().boundingBox()]);
  const box = await garland.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(chips.y + chips.height - 8);
  expect(box.y + box.height).toBeLessThanOrEqual(list.y + 1);
});

test("an everyday style has no pattern, and no garland taking room", async ({ page }) => {
  await expect(page.locator(".dish-card").first()).toBeVisible();
  const pattern = await page.locator(".app-shell").evaluate((node) => getComputedStyle(node).backgroundImage);
  expect(pattern).not.toContain("data:image/svg+xml");
  await expect(page.locator(".festive-garland")).toBeHidden();
});

test("dressing for the season wears the festive style the day calls for, and the chosen one off-season", async ({ page }) => {
  const serve = (menu) => page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", languages: ["zh", "en", "de"], menu }) }));
  const menuTheme = () => page.evaluate(() => document.documentElement.dataset.menuTheme);
  await page.unroute("**/api/catalog");

  // In Christmas's window, the base is jade but the menu wears christmas.
  await page.addInitScript(() => {
    const fixed = new Date("2026-12-20T12:00:00+01:00").getTime();
    const Real = Date;
    class Fixed extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }
    // eslint-disable-next-line no-global-assign
    Date = Fixed;
  });
  await serve({ title: "La Carte", restaurantName: "Chiri", defaultScheme: "dark", showTableNumber: true, seasonal: true });
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator(".dish-card").first()).toBeVisible();
  await expect.poll(menuTheme).toBe("christmas");
  expect(await page.evaluate(() => document.documentElement.hasAttribute("data-festive"))).toBe(true);

  // With the switch off, the same day leaves the chosen jade in place.
  await page.unroute("**/api/catalog");
  await serve({ title: "La Carte", restaurantName: "Chiri", defaultScheme: "dark", showTableNumber: true });
  await page.reload();
  await expect(page.locator(".dish-card").first()).toBeVisible();
  await expect.poll(menuTheme).toBe("jade");
});

test("the owner's title, table-number choice and default look reach the guest", async ({ page }) => {
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    products, theme: "jade", languages: ["zh", "en", "de"],
    menu: { title: "Speisekarte", restaurantName: "Goldener Drache", defaultScheme: "light", showTableNumber: false }
  }) }));
  await page.goto("/?table=12");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await expect(page.locator(".topbar .title strong")).toHaveText("Speisekarte");
  await expect(page).toHaveTitle("Goldener Drache · Speisekarte");
  // Switched off: the card still carries the table, the header just keeps quiet.
  await expect(page.locator(".topbar .title small")).toHaveCount(0);
  // A guest who never chose sees the restaurant's default …
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  // … and a guest who did keeps their own choice over it.
  await page.getByRole("button", { name: "切换到深色" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("a tablet that has never reached the server shows the menu the app ships with", async ({ page }) => {
  // A freshly installed tablet has no cache and, until someone configures the
  // API address, no server either. It used to invent 15 demo dishes whose ids
  // the server had never issued, so anything ordered from them was rejected for
  // good on reconnect; then it showed nothing at all. It now ships the real
  // seeded catalogue, which is why the SKU below has to be one the server
  // actually serves.
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "offline" }) }));
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  await expect(page.locator(".dish-card").first()).toBeVisible();
  // The rows arrive in batches after the first screenful.
  await expect.poll(() => page.locator(".dish-card").count()).toBeGreaterThan(100);
  await expect(page.locator(".dish-card .number").first()).toHaveText("R1");
  // Having never reached the server, it has not heard that this restaurant
  // switched Chinese on either, so it offers the default two — and a Chinese
  // phone falls back to German, the language of the house.
  await expect(page.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");
  // And no banner about it: the guest cannot do anything with "offline", and
  // the prices shown are the menu's own.
  await expect(page.getByText(/offline/i)).toHaveCount(0);
  await expect(page.getByText("离线菜单")).toHaveCount(0);
});

// The CSS prefers-reduced-motion block cannot reach motion/react's JS-driven
// animations, so the flip has to opt out in JS. The 250ms budget sits well
// inside the 0.42s an animated flip takes, with frames to spare on a slow
// runner. `test.use({ reducedMotion })` does not reach the page under these
// device projects, so the preference is emulated on the page directly.
const flippedTransform = "matrix3d(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1)";

async function flipDetailCard(page) {
  await page.locator(".dish-card", { hasText: "黑椒牛柳" }).click();
  await expect(page.locator(".detail-front")).toBeVisible();
  await page.locator(".detail-heading").click();
}

test("detail flip settles immediately when the device asks for reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await flipDetailCard(page);
  await expect(page.locator(".detail-flip-inner")).toHaveCSS("transform", flippedTransform, { timeout: 250 });
});

test("detail flip is animated when the device does not ask for reduced motion", async ({ page }) => {
  await flipDetailCard(page);
  // Still in flight at the point the reduced-motion run has already settled.
  await expect(page.locator(".detail-flip-inner")).not.toHaveCSS("transform", flippedTransform, { timeout: 120 });
  await expect(page.locator(".detail-flip-inner")).toHaveCSS("transform", flippedTransform, { timeout: 2000 });
});

test("Escape closes an open dish, as it closes a sheet", async ({ page }) => {
  await page.locator(".dish-card").first().click();
  await expect(page.locator("#dishOverlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#dishOverlay")).toHaveCount(0);
  await expect(page.locator("#searchBtn")).toBeEnabled();
});

test("layout keeps the menu's main controls visible", async ({ page }) => {
  await expect(page.locator(".topbar")).toBeInViewport();
  await expect(page.locator("#chips")).toBeInViewport();
  await expect(page.locator(".dish-card").first()).toBeInViewport();
});

test("the platform class is set, and nothing blurs the list behind an open dish", async ({ page }) => {
  // `html.plt-android` rules were written and never applied: the class is
  // Ionic's convention and this app is bare Capacitor, so nothing set it.
  await expect(page.locator("html")).toHaveClass(/\bplt-/);

  await page.locator(".dish-card").first().click();
  const stack = page.locator("#stack");
  await expect(page.locator(".menu.detail-open")).toBeVisible();

  // A blur over the whole list was re-rendered on every frame of the card
  // opening — the stutter on a dish tap, on phones as much as on tablets. The
  // list now only fades and steps back, which the GPU does for free.
  expect(await stack.evaluate((node) => getComputedStyle(node).filter)).toBe("none");
  await page.evaluate(() => document.documentElement.classList.add("plt-android"));
  expect(await stack.evaluate((node) => getComputedStyle(node).filter)).toBe("none");
});

/** A finger on the list, from one height to another, the way a phone reports it. */
async function drag(page, fromY, toY) {
  await page.evaluate(([from, to]) => {
    const list = document.querySelector("#stack");
    const point = (y) => new Touch({ identifier: 1, target: list, clientX: 180, clientY: y });
    const send = (type, y, touches) => list.dispatchEvent(new TouchEvent(type, { touches, changedTouches: [point(y)], bubbles: true, cancelable: true }));
    send("touchstart", from, [point(from)]);
    for (let step = 1; step <= 10; step += 1) {
      const y = from + ((to - from) * step) / 10;
      send("touchmove", y, [point(y)]);
    }
    send("touchend", to, []);
  }, [fromY, toY]);
}

test("a photo that failed from the cached menu still shows once the server names a new one", async ({ page }) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await page.route("**/media/old.jpg", (route) => route.fulfill({ status: 404, body: "" }));
  await page.route("**/media/new.png", (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));
  const withPhoto = (url) => products.map((product) => (product.id === "80" ? { ...product, media: [{ type: "image", url, credit: "Jane Doe · CC BY 4.0 · Wikimedia Commons" }] } : product));
  // Yesterday's menu, kept on the device, pointing at a photo since replaced.
  await page.evaluate((catalog) => localStorage.setItem("zy_catalog_cache_v3", JSON.stringify(catalog)), {
    products: withPhoto("/media/old.jpg").map((product) => ({ ...product, priceCents: Math.round(product.price * 100) })), theme: "jade", languages: ["zh", "en", "de"]
  });
  await page.unroute("**/api/catalog");
  let answer;
  const served = new Promise((resolve) => { answer = resolve; });
  await page.route("**/api/catalog", async (route) => {
    await served;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: withPhoto("/media/new.png"), theme: "jade", languages: ["zh", "en", "de"] }) });
  });
  await page.reload();
  const row = page.locator(".dish-card", { hasText: "黑椒牛柳" });
  // The old one fails first and the row falls back to its artwork …
  await expect(row.locator(".art")).toBeVisible();
  answer();
  // … and the new one is not held to that failure.
  await expect(row.locator("img.dish-media.loaded")).toHaveAttribute("src", /\/media\/new\.png$/);
  await row.click();
  await expect(page.locator(".photo-credit")).toContainText("Jane Doe · CC BY 4.0");
});

test.describe("the promotions page", () => {
  const withFeatured = (featured) => async ({ page }) => {
    await page.unroute("**/api/catalog");
    await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      products, theme: "jade", languages: ["zh", "en", "de"],
      menu: { title: "La Carte", restaurantName: "赵云", defaultScheme: "dark", showTableNumber: true, featured }
    }) }));
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
  };

  test.describe("switched on", () => {
    test.beforeEach(withFeatured({ title: "", productIds: ["combo-1", "80", "gone-from-the-menu"] }));

    test("is the first page a guest sees, in its own design", async ({ page }) => {
      // Its tab leads the row, and the guest lands on it.
      await expect(page.locator(".chip").first()).toHaveText("✦ 精选推荐");
      await expect(page.locator(".chip.on")).toHaveText("✦ 精选推荐");
      await expect(page.locator(".menu.on-featured")).toBeVisible();
      await expect(page.locator(".featured-hero h2")).toHaveText("精选推荐");
      // In the owner's order; a dish no longer on the menu is simply skipped.
      const cards = page.locator(".featured-card");
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(0)).toContainText("双人套餐");
      await expect(cards.nth(0).locator(".featured-caption .featured-number")).toHaveText("01");
      // A set spells out what it holds.
      // One line per dish in the set, each with its own picture.
      const contents = cards.nth(0).locator(".set-list li");
      await expect(contents).toHaveCount(2);
      await expect(contents.nth(0)).toContainText("黑椒牛柳");
      await expect(contents.nth(1)).toHaveText(/2×\s*蔬菜拉面/);
      await expect(contents.nth(1).locator(".set-list-thumb")).toBeVisible();
      // And the set's picture is its dishes, side by side.
      await expect(cards.nth(0).locator(".featured-photo .set-collage > *")).toHaveCount(2);
      await expect(cards.nth(1)).toContainText("黑椒牛柳");
    });

    test("opens a dish like any other page, and turns on to everything", async ({ page }) => {
      await page.locator(".featured-card").nth(1).click();
      await expect(page.locator(".dish-detail-card")).toContainText("黑椒牛柳");
      await page.getByRole("button", { name: "关闭详情" }).click();
      // The promotions come first, the set menus next, then everything else.
      await page.locator(".page-next").click();
      await expect(page.locator(".chip.on")).toHaveText("套餐");
      await page.locator(".page-next").click();
      await expect(page.locator(".chip.on")).toHaveText("全部");
      await expect(page.locator(".menu.on-featured")).toHaveCount(0);
    });

    test("a guest who moved on is not sent back to it on every reload", async ({ page }) => {
      await page.getByRole("button", { name: "拉面", exact: true }).click();
      await page.reload();
      await expect(page.locator(".chip.on")).not.toHaveText("✦ 精选推荐");
    });
  });

  test("takes the owner's title when there is one", async ({ page }) => {
    await withFeatured({ title: "Chef's Table", productIds: ["80"] })({ page });
    await expect(page.locator(".featured-hero h2")).toHaveText("Chef's Table");
    await expect(page.locator(".chip-featured")).toHaveText("✦ Chef's Table");
  });

  test("is not there when switched off, or when none of its dishes are on the menu", async ({ page }) => {
    await withFeatured(null)({ page });
    await expect(page.locator(".chip-featured")).toHaveCount(0);
    await expect(page.locator(".chip.on")).toHaveText("全部");
    await withFeatured({ title: "", productIds: ["gone-from-the-menu"] })({ page });
    await expect(page.locator(".chip-featured")).toHaveCount(0);
    await expect(page.locator(".featured-page")).toHaveCount(0);
  });
});

test.describe("the menu turns its pages", () => {
  const onChip = (page) => page.locator(".chip.on");

  test("the foot of each page names the next one, and a tap turns to it", async ({ page }) => {
    await expect(onChip(page)).toHaveText("全部");
    const next = page.locator(".page-next");
    await expect(next).toContainText("下一页 · MAIN");
    await next.click();
    await expect(onChip(page)).toHaveText("MAIN");
    await expect(page.locator(".dish-card")).toHaveCount(1);
    await expect(page.locator(".dish-card")).toContainText("黑椒牛柳");
    // A new page starts at its top.
    expect(await page.locator("#stack").evaluate((node) => node.scrollTop)).toBe(0);
  });

  test("pulling up past the last dish turns to the next page, pulling down past the first goes back", async ({ page }) => {
    await page.getByRole("button", { name: "MAIN", exact: true }).click();
    // Only a pull that starts at the end turns the page; on a landscape phone
    // even one dish and the next-page bar are taller than the screen.
    await page.locator("#stack").evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await drag(page, 300, 60);
    await expect(onChip(page)).toHaveText("SUSHI");
    await drag(page, 60, 300);
    await expect(onChip(page)).toHaveText("MAIN");
  });

  test("a short pull springs back without turning", async ({ page }) => {
    await page.getByRole("button", { name: "MAIN", exact: true }).click();
    await drag(page, 600, 560);
    await page.waitForTimeout(400);
    await expect(onChip(page)).toHaveText("MAIN");
    // Nothing is left dragged out of place.
    expect(await page.locator(".page-sheet").evaluate((node) => node.style.transform)).toBe("");
  });

  test("the first page cannot be pulled back past, and the last says it is the end", async ({ page }) => {
    // The set menus come before everything else; pulling back from "all" reaches them.
    await drag(page, 300, 600);
    await expect(onChip(page)).toHaveText("套餐");
    await drag(page, 300, 600);
    await expect(onChip(page)).toHaveText("套餐");
    await page.getByRole("button", { name: "拉面", exact: true }).click();
    await expect(page.locator(".page-next")).toHaveCount(0);
    await expect(page.locator(".page-end")).toHaveText("菜单到底了");
    await drag(page, 600, 300);
    await expect(onChip(page)).toHaveText("拉面");
  });

  test("a search is one page, with nothing to turn to", async ({ page }) => {
    await page.locator("#searchBtn").click();
    await page.locator("#searchInput").fill("拉面");
    await expect(page.locator(".dish-card")).toHaveCount(1);
    await expect(page.locator(".page-next")).toHaveCount(0);
    await drag(page, 600, 300);
    await expect(onChip(page)).toHaveText("全部");
  });

  test("the next page's name follows the guest's language", async ({ page }) => {
    await page.getByRole("button", { name: "English" }).click();
    await expect(page.locator(".page-next")).toContainText("Next · MAIN");
  });
});

test("the header shows no table number the guest was never given, and nothing in the wrong language", async ({ page }) => {
  // This phone opened the menu without a table card, so there is no table to
  // show; the placeholder "08" used to appear as if it were real.
  await expect(page.locator(".topbar .title small")).toHaveCount(0);
  await expect(page.getByText(/TISCH/)).toHaveCount(0);
  // The "all" chip speaks the guest's language (the set menus' page comes before it).
  const allChip = page.locator(".chip:not(.chip-sets):not(.chip-featured)").first();
  await expect(allChip).toHaveText("全部");
  await expect(page.locator(".chip-sets")).toHaveText("套餐");
  await page.getByRole("button", { name: "English" }).click();
  await expect(allChip).toHaveText("All");
  await expect(page.locator(".chip-sets")).toHaveText("Set menus");
  await page.locator("#searchBtn").click();
  await expect(page.locator("#searchInput")).toHaveAttribute("placeholder", "Search dish or number");
});

test("a card's table number shows, in the guest's language", async ({ page }) => {
  await page.goto("/?table=12");
  await expect(page.locator(".topbar .title small")).toHaveText("桌 12");
  await page.getByRole("button", { name: "Deutsch" }).click();
  await expect(page.locator(".topbar .title small")).toHaveText("Tisch 12");
});

test("a dish has a second line only in the German menu (its English name, never the same name twice)", async ({ page }) => {
  await page.getByRole("button", { name: "Deutsch" }).click();
  const row = page.locator(".dish-card", { hasText: "Ramen mit Gemüse" });
  // German on top, English below — not German twice.
  await expect(row.locator("h3")).toHaveText("Ramen mit Gemüse");
  await expect(row.locator("p")).toHaveText("Ramen with Vegetables");
  await page.getByRole("button", { name: "English" }).click();
  const english = page.locator(".dish-card", { hasText: "Ramen with Vegetables" });
  // Chinese and English carry no subtitle under the dish.
  await expect(english.locator("p")).toHaveCount(0);
  await page.getByRole("button", { name: "中文" }).click();
  await expect(page.locator(".dish-card", { hasText: "蔬菜拉面" }).locator("p")).toHaveCount(0);
});

test("the list carries a price, so nothing has to be opened to find one", async ({ page }) => {
  const row = page.locator(".dish-card", { hasText: "蔬菜拉面" });
  // Written the way each language writes a price, not "EUR 12.50".
  await expect(row.locator(".row-price")).toHaveText("€12.50");
  await page.getByRole("button", { name: "Deutsch" }).click();
  // Austrian German: the euro sign first, a decimal comma.
  await expect(page.locator(".dish-card", { hasText: "Ramen mit Gemüse" }).locator(".row-price")).toHaveText(/^€\s12,50$/);
  await page.getByRole("button", { name: "中文" }).click();
  // The picture slot is in the row whether or not a photo exists yet, so the
  // layout does not move the day one is uploaded.
  await expect(row.locator(".art, .dish-media")).toHaveCount(1);
});

test("the back of the card takes the dish apart and pins the allergens to its parts", async ({ page }) => {
  await page.locator(".dish-card", { hasText: "蔬菜拉面" }).click();
  await page.locator(".detail-heading").click({ delay: 50 });
  await expect(page.locator(".detail-flip-inner")).toHaveClass(/flipped/);

  const parts = page.locator(".dish-part");
  await expect(parts).toHaveCount(3);
  await expect(parts.nth(0).locator(".part-name b")).toHaveText("拉面");
  await expect(parts.nth(0).locator(".part-allergens")).toHaveText("A");
  await expect(parts.nth(1).locator(".part-allergens")).toHaveCount(0);
  await expect(parts.nth(2).locator(".part-name b")).toHaveText("鸡蛋");
  await expect(parts.nth(2).locator(".part-allergens")).toHaveText("C");

  // Soy is declared but no named ingredient carries it, and saying so is the
  // point: a breakdown that silently dropped it would be shrinking a legal
  // declaration.
  await expect(page.locator(".parts-loose")).toContainText("F");
  await expect(page.locator("dd .allergen-list").first()).toContainText("F 大豆");
});

test("a part never carries an allergen the dish does not declare", async ({ page }) => {
  await page.locator(".dish-card", { hasText: "火炙三文鱼寿司" }).click();
  await page.locator(".detail-heading").click({ delay: 50 });
  // Salmon carries D and the dish declares D; rice carries nothing. Nothing
  // else may appear, whatever the glossary knows about the terms.
  const letters = await page.locator(".dish-part .allergen").allInnerTexts();
  expect(letters).toEqual(["D"]);
});

test("set menus have a page of their own, apart from the dishes", async ({ page }) => {
  // "All" is the dishes; a set is not one of them.
  await expect(page.locator(".chip.on")).toHaveText("全部");
  await expect(page.locator(".dish-card", { hasText: "双人套餐" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "SET", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "套餐", exact: true }).click();
  const set = page.locator(".featured-card", { hasText: "双人套餐" });
  await expect(set).toBeVisible();
  await expect(page.locator(".featured-page")).toHaveAttribute("data-template", "framed");
  await expect(set.locator(".set-list li")).toHaveCount(2);
  await expect(set.locator(".set-collage")).toBeVisible();
  await expect(page.locator(".featured-card")).toHaveCount(1);
  // A search still looks through everything.
  await page.locator("#searchBtn").click();
  await page.locator("#searchInput").fill("套餐");
  await expect(page.locator(".dish-card", { hasText: "双人套餐" })).toBeVisible();
});

test("a combo names the dishes it packages, not just its own price", async ({ page }) => {
  await page.getByRole("button", { name: "套餐", exact: true }).click();
  await page.locator(".featured-card", { hasText: "双人套餐" }).click();
  const bundle = page.locator(".dish-detail-card .detail-front .set-list");
  await expect(bundle).toBeVisible();
  await expect(bundle.locator("li")).toHaveCount(2);
  // Quantities above one are shown; the singular dish is not prefixed with "1×".
  await expect(bundle.locator("li").nth(1)).toHaveText(/2×\s*蔬菜拉面/);
  await expect(bundle.locator("li").nth(0).locator(".set-list-qty")).toHaveCount(0);
  // The detail card's picture is the set's dishes.
  await expect(page.locator(".dish-detail-card .feature-media .set-collage > *")).toHaveCount(2);
});

test.describe("a restaurant that has not switched Chinese on", () => {
  // The default: the catalogue says nothing about languages, which is what a
  // restaurant that never opened 菜单语言 serves.
  const catalogWithout = (extra = {}) => async ({ page }) => {
    await page.unroute("**/api/catalog");
    await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products, theme: "jade", ...extra }) }));
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
  };

  test.describe("on an Austrian phone", () => {
    test.use({ locale: "de-AT" });
    test.beforeEach(catalogWithout());

    test("offers English and German only, and starts in German", async ({ page }) => {
      const flags = page.locator(".topbar-end").getByRole("group");
      await expect(flags.getByRole("button")).toHaveCount(2);
      await expect(flags.getByRole("button", { name: "中文" })).toHaveCount(0);
      await expect(flags.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".dish-card", { hasText: "Rinderfilet mit schwarzem Pfeffer" })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", "de");
    });

    test("a guest who once picked Chinese reads German now that it is off", async ({ page }) => {
      await page.evaluate(() => localStorage.setItem("zy_customer_state_v4", JSON.stringify({ language: "zh", languageChosen: true })));
      await page.reload();
      await expect(page.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".dish-card", { hasText: "黑椒牛柳" })).toHaveCount(0);
    });
  });

  test.describe("on an English phone", () => {
    test.use({ locale: "en-GB" });
    test.beforeEach(catalogWithout());

    test("starts in English", async ({ page }) => {
      await expect(page.getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".dish-card", { hasText: "Black Pepper Beef Fillet" })).toBeVisible();
    });
  });

  test.describe("on a French phone", () => {
    test.use({ locale: "fr-FR" });
    test.beforeEach(catalogWithout());

    test("falls back to German, the language of the house", async ({ page }) => {
      await expect(page.getByRole("button", { name: "Deutsch" })).toHaveAttribute("aria-pressed", "true");
    });
  });

  test.describe("with one language only", () => {
    test.use({ locale: "en-GB" });
    test.beforeEach(catalogWithout({ languages: ["de"] }));

    test("shows no flags, since there is nothing to switch to", async ({ page }) => {
      await expect(page.locator(".dish-card", { hasText: "Rinderfilet mit schwarzem Pfeffer" })).toBeVisible();
      await expect(page.locator(".flags")).toHaveCount(0);
      // The light/dark switch is still there on its own.
      await expect(page.getByRole("button", { name: "Helles Design" })).toBeVisible();
    });
  });
});

test("closing the search ends it, so no page is left filtered by it", async ({ page }) => {
  await page.locator("#searchBtn").click();
  await page.locator("#searchInput").fill("拉面");
  await expect(page.locator(".dish-card")).toHaveCount(1);
  await page.locator("#searchBtn").click();
  // Every category shows its own dishes again, not what the search found.
  await page.getByRole("button", { name: "MAIN", exact: true }).click();
  await expect(page.locator(".dish-card")).toHaveCount(1);
  await expect(page.locator(".dish-card")).toContainText("黑椒牛柳");
  await page.locator("#searchBtn").click();
  await expect(page.locator("#searchInput")).toHaveValue("");
});

test("a search that finds nothing says what was looked for, and one tap goes back to the menu", async ({ page }) => {
  await page.locator("#searchBtn").click();
  await page.locator("#searchInput").fill("xyz");
  await expect(page.locator(".search-empty strong")).toHaveText("没有找到「xyz」");
  await page.getByRole("button", { name: "查看全部" }).click();
  await expect(page.locator("#searchInput")).not.toBeVisible();
  await expect(page.locator(".dish-card").first()).toBeVisible();
});

test("the owner's first three tabs lead, and the rest keep their order", async ({ page }) => {
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    products, theme: "jade", languages: ["zh", "en", "de"],
    menu: { title: "La Carte", restaurantName: "赵云", defaultScheme: "dark", showTableNumber: true,
      featured: { title: "", productIds: ["80"], template: "gallery" },
      // A category since emptied is skipped, and the next one moves up.
      navPinned: ["RAMEN", "GONE", "__sets__", "ALLE"] }
  }) }));
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator(".chip")).toHaveText(["拉面", "套餐", "全部", "✦ 精选推荐", "MAIN", "SUSHI"]);
  // A first visit opens on the owner's first tab, not on the promotions page.
  await expect(page.locator(".chip.on")).toHaveText("拉面");
  // Pages turn in the same order.
  await page.locator(".page-next").click();
  await expect(page.locator(".chip.on")).toHaveText("套餐");
});

test("the owner's names for the tabs are what a guest reads, in the guest's language", async ({ page }) => {
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    products, theme: "jade", languages: ["zh", "en", "de"],
    menu: { title: "La Carte", restaurantName: "赵云", defaultScheme: "dark", showTableNumber: true,
      // A language without a name keeps the menu's own wording.
      navLabels: { MAIN: { zh: "主菜", en: "Mains" }, ALLE: { zh: "全部菜品" }, __sets__: { en: "Combos" }, RAMEN: { zh: "拉面" } } }
  }) }));
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator(".chip")).toHaveText(["套餐", "全部菜品", "主菜", "SUSHI", "拉面"]);
  // The dish card says which page it is on by the same name.
  await page.locator(".dish-card", { hasText: "黑椒牛柳" }).click();
  await expect(page.locator(".detail-front .cat")).toHaveText("主菜");
  await page.locator(".detail-close").click();
  await page.getByRole("button", { name: "English" }).click();
  await expect(page.locator(".chip")).toHaveText(["Combos", "All", "Mains", "SUSHI", "RAMEN"]);
  // A search finds a dish by the name of its tab, too.
  await page.locator("#searchBtn").click();
  await page.locator("#searchInput").fill("mains");
  await expect(page.locator(".dish-card")).toHaveCount(1);
  await expect(page.locator(".dish-card")).toContainText("Black Pepper Beef Fillet");
});

test.describe("the promotions and set menus pages keep their hours", () => {
  // A phone set to Shanghai time at a restaurant in Vienna: the restaurant's
  // clock is the one that counts.
  test.use({ timezoneId: "Asia/Shanghai" });

  async function openAt(page, iso) {
    await page.unroute("**/api/catalog");
    await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      products, theme: "jade", languages: ["zh", "en", "de"],
      menu: {
        title: "La Carte", restaurantName: "赵云", defaultScheme: "dark", showTableNumber: true, timeZone: "Europe/Vienna",
        // Lunch offers: the promotions on weekdays, the set menus every day.
        featured: { title: "今日套餐", productIds: ["80"], template: "gallery", schedule: { days: [1, 2, 3, 4, 5], from: "11:00", to: "14:30" } },
        setsSchedule: { days: [1, 2, 3, 4, 5, 6, 7], from: "11:00", to: "14:30" }
      }
    }) }));
    // Off the app first, so the fake clock is in place before the menu's
    // first line runs and no navigation of the old page is still in flight.
    await page.goto("about:blank");
    await page.evaluate(() => sessionStorage.clear()).catch(() => {});
    await page.clock.install({ time: new Date(iso) });
    await page.goto("/");
  }

  test("at lunch both pages are there; when lunch ends they go, tabs and all, without a reload", async ({ page }) => {
    // Wednesday 14:29 in Vienna (20:29 on the phone's own clock).
    await openAt(page, "2026-09-23T12:29:00Z");
    await expect(page.locator(".chip-featured")).toHaveText("✦ 今日套餐");
    await expect(page.locator(".chip.on")).toHaveText("✦ 今日套餐");
    await expect(page.locator(".chip-sets")).toHaveText("套餐");

    await page.clock.runFor("02:00");
    await expect(page.locator(".chip-featured")).toHaveCount(0);
    await expect(page.locator(".chip-sets")).toHaveCount(0);
    // The guest was on the promotions page; they are on everything now.
    await expect(page.locator(".chip.on")).toHaveText("全部");
    // A set is not found by searching for it either, while its page is shut.
    await page.locator("#searchBtn").click();
    await page.locator("#searchInput").fill("双人套餐");
    await expect(page.locator(".dish-card")).toHaveCount(0);
    // Dishes have no hours.
    await page.locator("#searchInput").fill("黑椒牛柳");
    await expect(page.locator(".dish-card")).toHaveCount(1);
  });

  test("each page keeps its own days", async ({ page }) => {
    // Saturday noon in Vienna: the set menus are on, the weekday promotions are not.
    await openAt(page, "2026-09-26T10:00:00Z");
    await expect(page.locator(".chip-sets")).toHaveText("套餐");
    await expect(page.locator(".chip-featured")).toHaveCount(0);
    await page.locator(".chip-sets").click();
    await expect(page.locator(".featured-card", { hasText: "双人套餐" })).toBeVisible();
  });
});

test.describe("the menu installs as an app", () => {
  const offerInstall = (page) => page.evaluate(() => {
    const offer = new Event("beforeinstallprompt", { cancelable: true });
    window.__prompted = false;
    Object.assign(offer, { prompt: async () => { window.__prompted = true; }, userChoice: Promise.resolve({ outcome: "accepted" }) });
    window.dispatchEvent(offer);
  });

  test("it links a manifest a browser can install from, opening where it was installed from", async ({ page, request }) => {
    const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
    const manifest = await (await request.get(manifestHref)).json();
    expect(manifest.display).toBe("standalone");
    // No start_url: the app opens at the address it was installed from, table and all.
    expect(manifest.start_url).toBeUndefined();
    for (const icon of manifest.icons) {
      const response = await request.get(new URL(icon.src, new URL(manifestHref, "http://127.0.0.1:5173/")).pathname);
      expect(response.status(), icon.src).toBe(200);
    }
    expect(manifest.icons.some((icon) => icon.sizes === "512x512" && icon.purpose === "maskable")).toBe(true);
    const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
    expect((await request.get(touch)).status()).toBe(200);
  });

  test("on a first visit it offers itself, one tap installs, and it does not ask again", async ({ page }) => {
    await offerInstall(page);
    const offer = page.getByRole("dialog", { name: "把菜单装到桌面" });
    await expect(offer).toBeVisible();
    await offer.getByRole("button", { name: "安装" }).click();
    await expect.poll(() => page.evaluate(() => window.__prompted)).toBe(true);
    await expect(offer).toHaveCount(0);
    await page.reload();
    await offerInstall(page);
    await page.waitForTimeout(1600);
    await expect(offer).toHaveCount(0);
  });

  test("closed, it stays closed", async ({ page }) => {
    await offerInstall(page);
    const offer = page.getByRole("dialog", { name: "把菜单装到桌面" });
    await offer.getByRole("button", { name: "以后再说" }).click();
    await expect(offer).toHaveCount(0);
    await page.reload();
    await offerInstall(page);
    await page.waitForTimeout(1600);
    await expect(offer).toHaveCount(0);
  });

  test("with nothing to install from, it asks nothing", async ({ page }) => {
    await page.waitForTimeout(1600);
    await expect(page.locator(".install-offer")).toHaveCount(0);
  });

  test.describe("on an iPhone", () => {
    test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" });

    test("it says how, since Safari cannot ask", async ({ page }) => {
      const offer = page.getByRole("dialog", { name: "把菜单装到桌面" });
      await expect(offer).toContainText("添加到主屏幕");
      await expect(offer.getByRole("button", { name: "安装" })).toHaveCount(0);
      await offer.getByRole("button", { name: "以后再说" }).click();
      await expect(offer).toHaveCount(0);
    });
  });
});

test("every drink is on one drinks page, whatever category it is kept in", async ({ page }) => {
  const drink = (id, sku, category, zh, de) => ({
    id, sku, kind: "drink", category, names: { zh, de, en: de }, description: "", price: 3.5, allergens: [],
    details: { time: "", people: "", level: "", ingredients: "" }, appearance: { art: "#333", pattern: "dots" }, media: []
  });
  const drinks = [drink("d-coffee", "K1", "COFFEE", "咖啡", "Kaffee"), drink("d-tea", "K2", "TEA", "绿茶", "Grüner Tee"), drink("d-beer", "B1", "BEER", "啤酒", "Bier")];
  await page.unroute("**/api/catalog");
  await page.route("**/api/catalog", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [...products, ...drinks], theme: "jade", languages: ["zh", "en", "de"] }) }));
  await page.reload();

  // One tab for them all; the drinks' own categories are no tabs of their own.
  const chips = page.locator("#chips .chip");
  await expect(chips.filter({ hasText: "酒水" })).toHaveCount(1);
  for (const category of ["COFFEE", "TEA", "BEER"]) await expect(chips.filter({ hasText: new RegExp(`^${category}$`) })).toHaveCount(0);

  await page.getByRole("button", { name: "酒水", exact: true }).click();
  await expect(page.locator(".chip.on")).toHaveText("酒水");
  for (const sku of ["K1", "K2", "B1"]) await expect(page.locator(".dish-card", { hasText: sku }).first()).toBeVisible();
  // Nothing from the kitchen on it.
  await expect(page.locator(".dish-card", { hasText: "黑椒牛柳" })).toHaveCount(0);

  // Named in the guest's language.
  await page.getByRole("button", { name: "Deutsch" }).click();
  await expect(page.locator(".chip.on")).toHaveText("Getränke");
});
