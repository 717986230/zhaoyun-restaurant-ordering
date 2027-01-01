import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "./support/test.js";
import { answerConfirm, openSettingsCards, openTab } from "./support/admin.js";
import { isolateLive } from "./support/live.js";

const require = createRequire(import.meta.url);

// The board refetches after every mutation, so the stubbed list has to answer
// with the status the stubbed PATCH just accepted. A fixture frozen at "new"
// would make a passing PATCH look like a board that never updates.
let orderStatus;
let requestStatus;
let menuTheme;
let menuLanguages;
let appSettings;
let mainCategory;

// The admin follows the browser's language; these tests read the Chinese copy.
test.use({ locale: "zh-CN" });

test.beforeEach(async ({ page }) => {
  await isolateLive(page);
  orderStatus = "new";
  mainCategory = "MAIN";
  requestStatus = "open";
  menuTheme = "jade";
  menuLanguages = ["en", "de"];
  // Orders, tables and printers are behind the ordering module, which a
  // restaurant turns on once guests can order; these tests run with it on.
  appSettings = { restaurantName: "赵云", menuTitle: "La Carte", menuDefaultScheme: "dark", showTableNumber: true, seasonalTheme: false, showOrdering: true, featuredEnabled: false, featuredTitle: "", featuredProductIds: [] };
  await page.addInitScript(() => sessionStorage.setItem("zy_admin_token", "test-admin"));
  await openSettingsCards(page);
  await page.route("**/api/health", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) }));
  await page.route("**/api/admin/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ role: "manager" }) }));
  await page.route("**/api/admin/settings", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      // As both backends do: either setting may come alone, stored in flag order.
      if (body.menuTheme) menuTheme = body.menuTheme;
      if (body.menuLanguages) menuLanguages = ["zh", "en", "de"].filter((language) => body.menuLanguages.includes(language));
      for (const key of Object.keys(appSettings)) if (key in body) appSettings[key] = body[key];
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ menuTheme, menuLanguages, ...appSettings }) });
  });
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [{
    id: "80", sku: "FOOD-80", kind: "food", category: mainCategory,
    names: { zh: "黑椒牛柳", de: "Rinderfilet", en: "Beef Fillet" }, description: "",
    price: 34.5, allergens: ["F"], details: { ingredients: "Rind", time: "35 min", people: "2", level: "Mittel" },
    appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", media: [], modifiers: [{ id: "spice", names: { zh: "辣度", de: "Scharf", en: "Spice" }, selection: "single", options: [] }]
  }] }) }));
  await page.route("**/api/admin/printers", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ printers: [{ id: "printer-1", name: "厨房打印机", transport: "lan", address: "192.168.1.88", port: 9100, role: "kitchen", enabled: true }] }) }));
  await page.route("**/api/orders?**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ orders: [{
    id: "order-1", clientRequestId: "req-1", no: "260902-001", table: "12", status: orderStatus, note: "少盐", total: 34.5,
    items: [{ id: "80", name: "黑椒牛柳", qty: 2, modifiers: [{ id: "extra-chili", name: "加辣椒", price: 0.5 }] }],
    createdAt: new Date().toISOString()
  }] }) }));
  await page.route("**/api/service-requests?**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [{
    id: "request-1", table: "12", type: "water", status: requestStatus, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  }] }) }));
  await page.route("**/api/admin/print-jobs*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobs: [] }) }));
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [] }) }));
  // The POS's waiters and devices, on the settings page.
  await page.route("**/api/admin/staff", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ staff: [] }) }));
  await page.route("**/api/admin/pos-devices", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ devices: [] }) }));
  await page.route("**/api/admin/staff/activity", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ staff: [] }) }));
  await page.route("**/api/admin/today", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ today: {
    date: "2026-10-10", receipts: 12, grossCents: 48650, averageCents: 4054,
    top: [{ name: "宫保鸡丁", quantity: 9, grossCents: 11610 }, { name: "酸辣汤", quantity: 6, grossCents: 3540 }],
    seatedTables: 2, openCents: 6380,
    bookings: [{ id: "r1", time: "18:30", name: "王先生", party: 4, table: "07", status: "confirmed", reference: "AB12" }],
    bookedGuests: 4
  } }) }));
  await page.route("**/api/admin/app-icons", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ icons: { menu: null, pos: null, admin: null } }) }));
  await page.goto("/admin.html");
});

test("orders board renders server orders and advances their status", async ({ page }) => {
  let patched;
  await page.route("**/api/orders/order-1/status", async (route) => {
    patched = route.request().postDataJSON();
    orderStatus = patched.status;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ order: {
      id: "order-1", clientRequestId: "req-1", no: "260902-001", table: "12", status: patched.status, note: "少盐", total: 34.5,
      items: [{ id: "80", name: "黑椒牛柳", qty: 2 }], createdAt: new Date().toISOString()
    } }) });
  });
  await openTab(page, "订单");
  const order = page.locator(".board-column").first().locator(".board-card");
  await expect(order).toContainText("桌 12");
  await expect(order).toContainText("黑椒牛柳");
  await expect(order).toContainText("加辣椒");
  await expect(order).toContainText("少盐");

  // The board is the only consumer of the order status machine, so the button
  // it offers has to be the one transition the server will accept.
  await page.getByRole("button", { name: "更新为：制作中" }).click();
  await expect.poll(() => patched?.status).toBe("preparing");
  await expect(order.locator(".status")).toHaveText("制作中");
});

test("service call is acknowledged from the orders board", async ({ page }) => {
  let patched;
  await page.route("**/api/service-requests/request-1/status", async (route) => {
    patched = route.request().postDataJSON();
    requestStatus = patched.status;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ request: {
      id: "request-1", table: "12", type: "water", status: patched.status,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    } }) });
  });
  await openTab(page, "订单");
  // Service calls sit in the floor column; the failed-print cards share the
  // compact card class, so exclude them rather than matching by position.
  const request = page.locator(".board-card.compact:not(.failed)");
  await expect(request).toContainText("桌 12");
  await expect(request).toContainText("加水");
  await page.getByRole("button", { name: "已处理" }).click();
  await expect.poll(() => patched?.status).toBe("completed");
  await expect(request).toHaveCount(0);
});

test("admin workspace loads catalog and printer modules", async ({ page }) => {
  await expect(page.locator(".admin-status.online")).toBeVisible();
  await openTab(page, "菜品");
  await expect(page.locator(".product-list")).toContainText("黑椒牛柳");
  await page.locator(".product-row").click({ force: true });
  // 口味/规格 is now a visual editor: the dish's existing group loads into it,
  // and the hidden field it keeps in sync is what the form still submits.
  await expect(page.locator('input[name="modifiers"]')).toHaveValue(/"spice"/);
  await expect(page.locator(".modifier-group .modifier-names input").first()).toHaveValue("辣度");
  await openTab(page, "打印");
  await expect(page.locator(".printer-list")).toContainText("厨房打印机");
  // Searching the room and test prints need the Android shell; a browser has
  // no radio to search with, so it is not offered a button that cannot work.
  await expect(page.getByRole("button", { name: /搜索周围打印机/ })).toHaveCount(0);
});

test("a manager picks a menu style, and the choice is saved", async ({ page }) => {
  await openTab(page, "设置");
  const picker = page.locator(".theme-picker").first();
  await expect(picker).toBeVisible();
  await expect(picker.locator(".theme-swatch.selected")).toContainText("墨玉");

  await picker.locator(".theme-swatch", { hasText: "赤陶" }).click();
  await expect.poll(() => menuTheme).toBe("terracotta");
  await expect(picker.locator(".theme-swatch.selected")).toContainText("赤陶");

  // Eight festive sets, each button wearing its pattern; one tap puts one on.
  const festive = page.locator(".theme-picker.festive .theme-swatch");
  await expect(festive).toHaveText(["春节", "情人节", "复活节", "开学季", "中秋节", "国庆节", "圣诞节", "万圣节"]);
  for (const swatch of await festive.all()) {
    expect(await swatch.evaluate((node) => getComputedStyle(node).backgroundImage)).toContain("data:image/svg+xml");
  }
  await festive.filter({ hasText: "中秋节" }).click();
  await expect.poll(() => menuTheme).toBe("mid-autumn");
  await expect(page.locator(".theme-swatch.selected")).toHaveText("中秋节");
});

test("a festive style left on past its season is flagged, with one tap to what fits now", async ({ page, context }) => {
  // The console's clock is mid-October: past National Day, before Halloween.
  await context.addInitScript(() => {
    const fixed = new Date("2026-10-12T12:00:00+02:00").getTime();
    const Real = Date;
    class Fixed extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }
    // eslint-disable-next-line no-global-assign
    Date = Fixed;
  });
  menuTheme = "christmas";
  await page.reload();
  await openTab(page, "设置");
  const hint = page.locator("#themeSeasonHint");
  await expect(hint).toContainText("圣诞节");
  await expect(hint).toContainText("季节已经过了");
  // Nothing is in season on 12 Oct, so it offers the everyday default.
  await hint.getByRole("button", { name: "换成「墨玉」" }).click();
  await expect.poll(() => menuTheme).toBe("jade");
  await expect(page.locator("#themeSeasonHint")).toHaveCount(0);
});

test("a festive style shows no reminder while it is in season", async ({ page, context }) => {
  await context.addInitScript(() => {
    const fixed = new Date("2026-12-20T12:00:00+01:00").getTime();
    const Real = Date;
    class Fixed extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }
    // eslint-disable-next-line no-global-assign
    Date = Fixed;
  });
  menuTheme = "christmas";
  await page.reload();
  await openTab(page, "设置");
  await expect(page.locator(".theme-picker.festive")).toBeVisible();
  await expect(page.locator("#themeSeasonHint")).toHaveCount(0);
});

test("a manager has the menu dress for the season on its own, and sees what it wears now", async ({ page, context }) => {
  // Mid-October: past National Day, before Halloween — no festival on now.
  await context.addInitScript(() => {
    const fixed = new Date("2026-10-12T12:00:00+02:00").getTime();
    const Real = Date;
    class Fixed extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }
    // eslint-disable-next-line no-global-assign
    Date = Fixed;
  });
  await page.reload();
  await openTab(page, "设置");
  await expect(page.locator("#themeSeasonNow")).toHaveCount(0);

  await page.getByRole("switch", { name: "按季节自动换装" }).click();
  await expect.poll(() => appSettings.seasonalTheme).toBe(true);
  // Nothing in season on 12 Oct, so it keeps the chosen everyday style.
  await expect(page.locator("#themeSeasonNow")).toContainText("现在不是节日");
  await expect(page.locator("#themeSeasonNow")).toContainText("墨玉");
  // With it on, the out-of-season reminder stands down even on a festive base.
  menuTheme = "christmas";
  await page.reload();
  await openTab(page, "设置");
  await expect(page.locator("#themeSeasonHint")).toHaveCount(0);
});

test("a manager chooses the menu's languages, and cannot switch off the last one", async ({ page }) => {
  await openTab(page, "设置");
  const languages = page.getByRole("group", { name: "菜单语言" });
  const toggle = (name) => languages.getByRole("button", { name });
  // English and German are on out of the box; Chinese is one tap away.
  await expect(toggle("English")).toHaveAttribute("aria-pressed", "true");
  await expect(toggle("Deutsch")).toHaveAttribute("aria-pressed", "true");
  await expect(toggle("中文")).toHaveAttribute("aria-pressed", "false");

  await toggle("中文").click();
  await expect.poll(() => menuLanguages).toEqual(["zh", "en", "de"]);
  await expect(toggle("中文")).toHaveAttribute("aria-pressed", "true");

  // Two taps in a row while the first save is still on its way — on a slow
  // phone the server answers after the second tap, which is how this failed
  // in CI. Each tap must be worked out from what the one before left on
  // screen, not from the list the page had before it.
  await page.route("**/api/admin/settings", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await new Promise((resolve) => setTimeout(resolve, 400));
    return route.fallback();
  });
  await toggle("English").click();
  await toggle("中文").click();
  await expect.poll(() => menuLanguages).toEqual(["de"]);
  await expect(toggle("English")).toHaveAttribute("aria-pressed", "false");
  await expect(toggle("中文")).toHaveAttribute("aria-pressed", "false");
  // A menu has to be in some language.
  await expect(toggle("Deutsch")).toBeDisabled();
  // The style was never part of these saves.
  expect(menuTheme).toBe("jade");
});

test("a combo is built by packaging existing dishes into a new entry", async ({ page }) => {
  await page.unroute("**/api/admin/products");
  let posted;
  await page.route("**/api/admin/products", async (route) => {
    if (route.request().method() !== "POST") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [
        {
          id: "80", sku: "FOOD-80", kind: "food", category: "MAIN",
          names: { zh: "黑椒牛柳", de: "Rinderfilet", en: "Beef Fillet" }, description: "",
          price: 34.5, allergens: ["F"], details: { ingredients: "Rind", time: "35 min", people: "2", level: "Mittel" },
          appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", media: [], modifiers: []
        },
        {
          id: "81", sku: "DRINK-81", kind: "drink", category: "WINE",
          names: { zh: "红酒", de: "Rotwein", en: "Red Wine" }, description: "",
          price: 8, allergens: [], details: { ingredients: "", time: "", people: "", level: "" },
          appearance: { art: "#333", pattern: "dots" }, available: true, published: true, printStation: "bar", media: [], modifiers: []
        }
      ] }) });
    }
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ product: {
      id: "combo-1", sku: "SET-1", kind: posted.kind, category: posted.category, names: posted.names,
      description: posted.description, price: posted.price, allergens: posted.allergens,
      details: posted.details, appearance: { art: "", pattern: "lines" }, available: true, published: true,
      printStation: posted.printStation, media: [], modifiers: [], bundleItems: posted.bundleItems
    } }) });
  });

  await openTab(page, "菜品");
  await expect(page.locator(".product-list")).toContainText("黑椒牛柳");
  // "套餐" lists the dishes that package others — none yet.
  await page.locator(".filter-tabs").getByRole("button", { name: "套餐" }).click();
  await expect(page.locator(".product-row")).toHaveCount(0);
  await page.locator(".filter-tabs").getByRole("button", { name: "全部" }).click();
  // On a phone the list and the form take turns; the button opens a blank one.
  await page.getByRole("button", { name: "＋ 新增菜品" }).click();

  await page.locator('select[name="category"]').selectOption("__new__");
  await page.locator('input[name="category"]').fill("SET");
  // The menu prints in two places and SET is new, so where it prints is asked.
  const printsAt = page.locator('select[name="printTarget"]');
  await expect(printsAt).toHaveValue("");
  await printsAt.selectOption("station:kitchen");
  await page.locator('input[name="nameZh"]').fill("双人套餐");
  await page.locator('input[name="price"]').fill("39.90");

  // Dishes go in by search and a tap; each one then shows with its quantity.
  const picker = page.locator(".bundle-picker");
  await expect(picker.locator(".bundle-chosen")).toHaveCount(0);
  await picker.locator(".bundle-search").fill("黑椒");
  await expect(picker.locator(".bundle-option")).toHaveCount(1);
  await picker.locator(".bundle-option", { hasText: "黑椒牛柳" }).click();
  await picker.locator(".bundle-search").fill("");
  await picker.locator(".bundle-option", { hasText: "红酒" }).click();
  const chosen = picker.locator(".bundle-chosen li");
  await expect(chosen).toHaveCount(2);
  await expect(picker.locator(".bundle-option")).toHaveCount(0);
  await chosen.filter({ hasText: "红酒" }).locator('input[type="number"]').fill("2");
  // Taken out and put back: still one line per dish.
  await chosen.filter({ hasText: "红酒" }).getByRole("button", { name: "从套餐移除" }).click();
  await expect(chosen).toHaveCount(1);
  await picker.locator(".bundle-option", { hasText: "红酒" }).click();
  await chosen.filter({ hasText: "红酒" }).locator('input[type="number"]').fill("2");

  await page.getByRole("button", { name: "创建菜品" }).click({ force: true });
  await expect.poll(() => posted?.bundleItems).toEqual([
    { productId: "80", quantity: 1 },
    { productId: "81", quantity: 2 }
  ]);
  expect(posted.printStation).toBe("kitchen");
});

test("admin controls remain usable in the responsive matrix", async ({ page }) => {
  await expect(page.getByRole("navigation", { name: "管理模块" })).toBeInViewport();
  await openTab(page, "设置");
  // Only a separately installed tablet needs a server address, so the form
  // stays folded until someone asks for it.
  await page.getByText("服务器连接").click();
  await expect(page.getByRole("button", { name: "测试并保存" })).toBeVisible();
});

test("a waiter tablet only gets the board, never the catalog", async ({ page }) => {
  await page.unroute("**/api/admin/session");
  await page.route("**/api/admin/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ role: "staff" }) }));
  await page.route("**/api/orders*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ orders: [] }) }));
  await page.route("**/api/service-requests*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ requests: [] }) }));
  await page.route("**/api/admin/print-jobs*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobs: [] }) }));
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [] }) }));
  await page.goto("/admin.html");

  await expect(page.getByText("服务员")).toBeVisible();
  // A waiter runs the floor, so the board and the room are theirs; the menu,
  // the printers and the table tokens are not. Taking payment is the POS's.
  await expect(page.getByRole("navigation", { name: "管理模块" })).toHaveText("桌位预约订单外卖跳转");
  await expect(page.getByRole("button", { name: "菜品", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打印", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "设置", exact: true })).toHaveCount(0);
  await expect(page.locator("#boardPanel")).toBeVisible();
});

test("a kitchen screen sees orders without billing or service calls", async ({ page }) => {
  await page.unroute("**/api/admin/session");
  await page.route("**/api/admin/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ role: "kitchen" }) }));
  await page.route("**/api/orders*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ orders: [{
    id: "order-1", clientRequestId: "c1", no: "260817-001", table: "07", status: "new", note: "",
    total: 12.5, items: [{ id: "photo-r1", name: "蔬菜拉面", qty: 1 }], createdAt: new Date().toISOString()
  }] }) }));
  await page.goto("/admin.html");

  await expect(page.getByText("厨房")).toBeVisible();
  await expect(page.locator(".board-card")).toContainText("蔬菜拉面");
  await expect(page.getByRole("button", { name: /更新为：制作中/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "取消订单" })).toHaveCount(0);
  await expect(page.getByText("结账")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "桌位", exact: true })).toHaveCount(0);
});

test("a table card carries the entry link a guest phone will scan", async ({ page }) => {
  // The panel loads tables and the audit log together, so a missing audit stub
  // takes the table list down with it.
  await page.route("**/api/admin/audit*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [] }) }));
  await page.route("**/api/admin/tables", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [
    { table: "12", label: "窗边", token: "tok-12-secret", enabled: true },
    { table: "07", label: "", token: "tok-07-secret", enabled: true }
  ] }) }));
  await page.goto("/admin.html");
  // The cards live on the tables page now, not under settings.
  await openTab(page, "桌位");
  await page.getByText("桌位设置").click();
  await page.getByRole("button", { name: /生成桌卡/ }).click();

  const cards = page.locator(".table-card");
  await expect(cards).toHaveCount(2);
  // The card speaks the menu's languages (English and German here), not the
  // language the admin happens to be reading in.
  await expect(cards.first()).toContainText("Table · Tisch 12");
  await expect(cards.first()).toContainText("Scan for the menu · Speisekarte scannen");
  await expect(cards.first()).toContainText("窗边");

  // The picture has to encode the link, not merely exist. Decoding a QR in a
  // test is more machinery than it is worth; the module that draws it is given
  // the URL, so assert on what it was given and that something was drawn.
  await expect(cards.first().locator("svg")).toBeVisible();
  // On paper too: a print rule once hid the whole app, cards included.
  await page.emulateMedia({ media: "print" });
  await expect(cards.first()).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  const modules = await cards.first().locator("svg rect, svg path").count();
  expect(modules, "an empty svg would render as a blank card on every table").toBeGreaterThan(0);
});

test("the table page shows what is on each table, and locking stops it ordering", async ({ page }) => {
  const overview = [
    {
      table: "07", label: "窗边", enabled: true, locked: false, lockedAt: null, registered: true,
      state: "seated", total: 27.4, since: new Date().toISOString(),
      orders: [{
        id: "order-1", clientRequestId: "c1", no: "260902-001", table: "07", status: "preparing",
        note: "少盐", total: 27.4, createdAt: new Date().toISOString(),
        items: [{ id: "photo-r1", name: "蔬菜拉面", qty: 2, modifiers: [{ name: "加面" }] }]
      }]
    },
    { table: "08", label: "", enabled: true, locked: false, lockedAt: null, registered: true, state: "free", total: 0, since: null, orders: [] },
    { table: "09", label: "", enabled: true, locked: true, lockedAt: new Date().toISOString(), registered: true, state: "locked", total: 9.9, since: new Date().toISOString(), orders: [] }
  ];
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: overview }) }));
  let lockedWith = null;
  await page.route("**/api/admin/tables/07/lock", (route) => {
    lockedWith = route.request().postDataJSON();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ table: { table: "07", label: "窗边", token: "t", enabled: true, locked: true, lockedAt: new Date().toISOString() } }) });
  });
  await page.goto("/admin.html");
  await openTab(page, "桌位");

  const seven = page.locator(".table-tile", { hasText: "桌 07" });
  // Compact square tiles show state & total outside; clicking opens the ordered dishes.
  await expect(seven.locator(".status").first()).toHaveText("用餐中");
  await expect(seven).toContainText("€27.40");
  await seven.click();
  const detail = page.getByRole("dialog", { name: "桌 07" });
  await expect(detail).toContainText("蔬菜拉面");
  await expect(detail).toContainText("加面");
  await detail.getByRole("button", { name: "关闭" }).click();
  await expect(page.locator(".table-tile", { hasText: "桌 08" }).locator(".status").first()).toHaveText("空闲");
  await expect(page.locator(".table-tile", { hasText: "桌 09" }).locator(".status").first()).toHaveText("已锁定");
  // A table already locked offers the way back, not a second lock.
  await expect(page.locator(".table-tile", { hasText: "桌 09" }).getByRole("button", { name: "解除锁定" })).toBeVisible();

  await seven.getByRole("button", { name: "锁定", exact: true }).click();
  await expect.poll(() => lockedWith).toEqual({ locked: true });
});

test("a table's details open in a drawer: beside the list on a wide screen, a sheet to tap away on a phone", async ({ page }) => {
  const free = (table) => ({ table, label: "", enabled: true, locked: false, lockedAt: null, registered: true, state: "free", total: 0, since: null, orders: [] });
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [free("07"), free("08")] }) }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin.html");
  await openTab(page, "桌位");
  const drawer = page.locator(".drawer");
  await page.locator(".table-tile[data-table='07'] .table-tile-head").click();
  await expect(drawer).toHaveAttribute("aria-label", "桌 07");
  // The list stays in use: the next table takes the place of the first.
  await page.locator(".table-tile[data-table='08'] .table-tile-head").click();
  await expect(drawer).toHaveCount(1);
  await expect(drawer).toHaveAttribute("aria-label", "桌 08");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".table-tile[data-table='07'] .table-tile-head").click();
  await expect(drawer).toBeVisible();
  // The dimmed page above the sheet.
  await page.mouse.click(195, 30);
  await expect(drawer).toHaveCount(0);
});

test("a table's bill prints for the guest, and payment is taken at the POS", async ({ page }) => {
  const table = {
    table: "07", label: "", enabled: true, locked: true, lockedAt: new Date().toISOString(), registered: true,
    state: "locked", total: 12.5, since: new Date().toISOString(),
    orders: [{
      id: "order-1", clientRequestId: "c1", no: "260902-001", table: "07", status: "ready", note: "",
      total: 12.5, createdAt: new Date().toISOString(), items: [{ id: "photo-r1", name: "蔬菜拉面", qty: 1 }]
    }]
  };
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [table] }) }));
  await page.route("**/api/admin/tables/07/bill", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ bill: {
    table: "07", orderNos: ["260902-001"], orderIds: ["order-1"],
    items: [{ orderItemId: "item-1", orderNo: "260902-001", name: "蔬菜拉面", qty: 1, unitPrice: 12.5, lineTotal: 12.5, vatPercent: 10 }],
    vatBreakdown: [{ percent: 10, gross: 12.5, net: 11.36, vat: 1.14 }],
    total: 12.5, issuedAt: new Date().toISOString(), fiscalReceipt: false
  } }) }));
  let printed = false;
  await page.route("**/api/admin/tables/07/bill/print", (route) => {
    printed = true;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ bill: { table: "07", orderNos: [], orderIds: [], items: [], vatBreakdown: [], total: 12.5, issuedAt: new Date().toISOString(), fiscalReceipt: false, printJobId: "job-1" } }) });
  });
  await page.goto("/admin.html");
  await openTab(page, "桌位");
  await page.locator(".table-tile", { hasText: "桌 07" }).getByRole("button", { name: "结账" }).click();

  // The bill is for the guest to read; printing it pays nothing.
  const bill = page.getByRole("dialog", { name: "账单" });
  await expect(bill).toContainText("€12.50");
  await expect(bill).toContainText("不是收据");
  await bill.getByRole("button", { name: "打印账单" }).click();
  await expect.poll(() => printed).toBe(true);

  // Paying is at the POS, where the receipt is issued.
  await expect(bill.getByRole("link", { name: "去收银" })).toHaveAttribute("href", "pos.html");
});

test("the tables page filters by state, and its cards print from the room", async ({ page }) => {
  const overview = [
    {
      table: "07", label: "窗边", enabled: true, locked: false, lockedAt: null, registered: true,
      state: "seated", total: 27.4, since: new Date().toISOString(),
      orders: [{
        id: "order-1", clientRequestId: "c1", no: "260902-001", table: "07", status: "preparing",
        note: "", total: 27.4, createdAt: new Date().toISOString(),
        items: [{ id: "photo-r1", name: "蔬菜拉面", qty: 2 }]
      }]
    },
    { table: "08", label: "", enabled: true, locked: false, lockedAt: null, registered: true, state: "free", total: 0, since: null, orders: [] },
    { table: "09", label: "", enabled: true, locked: true, lockedAt: new Date().toISOString(), registered: true, state: "locked", total: 9.9, since: new Date().toISOString(), orders: [] }
  ];
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: overview }) }));
  await page.route("**/api/admin/audit*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [] }) }));
  await page.route("**/api/admin/tables", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [
    { table: "12", label: "窗边", token: "tok-12-secret", enabled: true },
    { table: "07", label: "", token: "tok-07-secret", enabled: true }
  ] }) }));
  await page.goto("/admin.html");
  await openTab(page, "桌位");

  // The counts are on the chips; the room is one tap away from one state.
  await expect(page.getByRole("button", { name: "空闲 · 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "用餐中 · 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "已锁定 · 1" })).toBeVisible();
  await page.getByRole("button", { name: "用餐中 · 1" }).click();
  await expect(page.locator(".table-tile")).toHaveCount(1);
  await expect(page.locator(".table-tile")).toContainText("桌 07");
  await page.getByRole("button", { name: "全部 · 3" }).click();
  await expect(page.locator(".table-tile")).toHaveCount(3);

  // The cards live here now, not under settings.
  await page.getByText("桌位设置").click();
  await page.getByRole("button", { name: /生成桌卡/ }).click();
  await expect(page.locator(".table-card")).toHaveCount(2);
  await expect(page.locator(".table-card").first()).toContainText("Table · Tisch 12");
});

test("a dish's category is picked from the menu's categories, not typed", async ({ page }) => {
  await openTab(page, "菜品");
  await page.locator(".product-row").first().click({ force: true });
  const category = page.locator('select[name="category"]');
  await expect(category).toBeVisible();
  await expect(category.locator("option")).toHaveText(["选择分类", "MAIN", "＋ 新分类"]);
  await category.selectOption("__new__");
  await expect(page.locator('input[name="category"]')).toBeVisible();
  await expect(page.locator('select[name="category"]')).toHaveCount(0);
  // A name the menu already has, typed any way, is a merge — said before saving.
  const typed = page.locator('input[name="category"]');
  const field = page.locator("label", { has: typed });
  await typed.fill("main");
  await expect(field.locator(".settings-hint")).toHaveText("将并入已有分类 MAIN");
  await typed.fill("alle");
  await expect(field.locator(".settings-hint")).toHaveText("ALLE 是全部菜品页，不能用作分类");
});

test("the console says Admin, and switches its own language without touching the menu's", async ({ page }) => {
  const head = page.locator(".admin-head");
  await expect(head).toContainText("赵云");
  await expect(head).not.toContainText("经理");
  // The whole menu is on screen on a wide window; a phone keeps four in its bar.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("navigation", { name: "管理模块" })).toHaveText("今日会员桌位预约订单外卖菜品库存打印报表账单营销设置跳转");

  const picker = page.getByRole("group", { name: "界面语言" });
  await picker.getByRole("button", { name: "Deutsch" }).click();
  await expect(page.getByRole("navigation", { name: "Bereiche" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Einstellungen", exact: true })).toBeVisible();
  await expect(page).toHaveTitle("赵云 · Admin");

  // A device's choice, kept across reloads; the menu languages are untouched.
  await page.reload();
  await expect(page.getByRole("button", { name: "Einstellungen", exact: true })).toBeVisible();
  expect(menuLanguages).toEqual(["en", "de"]);

  await page.getByRole("group", { name: "Sprache der Oberfläche" }).getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
});

test("the restaurant's name and the menu title are the owner's to change", async ({ page }) => {
  await openTab(page, "设置");
  await page.locator('input[name="restaurantName"]').fill("Goldener Drache");
  await page.locator('input[name="menuTitle"]').fill("Speisekarte");
  await page.locator('input[name="restaurantName"]').press("Enter");
  await expect.poll(() => appSettings.restaurantName).toBe("Goldener Drache");
  expect(appSettings.menuTitle).toBe("Speisekarte");
  await expect(page.locator(".admin-head")).toContainText("Goldener Drache");
  await expect(page).toHaveTitle("Goldener Drache · Admin");

  await page.getByRole("group", { name: "默认明暗" }).getByRole("button", { name: /浅色/ }).click();
  await expect.poll(() => appSettings.menuDefaultScheme).toBe("light");
});

test("orders, tables and printers stay out of the way until ordering is switched on", async ({ page }) => {
  appSettings.showOrdering = false;
  await page.reload();
  await page.setViewportSize({ width: 1280, height: 800 });
  const nav = page.getByRole("navigation", { name: "管理模块" });
  // 报表 (money view) and 桌位 (table status) stay within reach even with the
  // board/printer toggle off — a manager needs them every service.
  await expect(nav).toHaveText("今日会员桌位预约外卖菜品库存报表账单营销设置跳转");

  await openTab(page, "设置");
  await page.getByRole("switch", { name: "显示实时订单看板和打印机" }).click();
  await expect.poll(() => appSettings.showOrdering).toBe(true);
  await expect(nav).toHaveText("今日会员桌位预约订单外卖菜品库存打印报表账单营销设置跳转");
});

test("a dish is copied in one tap, and the copy opens ready to change", async ({ page }) => {
  let duplicated = null;
  await page.route("**/api/admin/products/80/duplicate", (route) => {
    duplicated = true;
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ product: {
      id: "81", sku: "ITEM-81", kind: "food", category: "MAIN",
      names: { zh: "黑椒牛柳（副本）", de: "Rinderfilet (Kopie)", en: "Beef Fillet (copy)" }, description: "",
      price: 34.5, allergens: ["F"], details: { ingredients: "Rind", time: "35 min", people: "2", level: "Mittel" },
      appearance: { art: "#222", pattern: "ring" }, available: true, published: false, printStation: "kitchen", media: [], modifiers: []
    } }) });
  });
  await openTab(page, "菜品");
  await page.locator(".product-row").first().click({ force: true });
  await page.getByRole("button", { name: /复制这个菜品/ }).click();
  await expect.poll(() => duplicated).toBe(true);
  // The copy is what is open now, under names that say so and off the menu.
  await expect(page.locator('input[name="nameZh"]')).toHaveValue("黑椒牛柳（副本）");
  await expect(page.locator('input[name="published"]')).not.toBeChecked();
  await expect(page.getByRole("status")).toContainText("已复制");
});

test("a dish goes onto the promotions page from its editor, and the page is switched on in settings", async ({ page }) => {
  await openTab(page, "菜品");
  await page.locator(".product-row").first().click({ force: true });
  const toggle = page.getByRole("button", { name: /放到活动页/ });
  await toggle.click();
  await expect.poll(() => appSettings.featuredProductIds).toEqual(["80"]);
  await expect(page.getByRole("button", { name: /在活动页上/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".product-row .feature-mark")).toHaveCount(1);

  await openTab(page, "设置");
  const card = page.locator(".settings-card", { has: page.locator("#featured-title") });
  await expect(card.locator(".featured-list li")).toContainText(["黑椒牛柳"]);
  await card.getByRole("switch", { name: "在菜单上显示活动页" }).click();
  await expect.poll(() => appSettings.featuredEnabled).toBe(true);
  await card.locator('input[name="featuredTitle"]').fill("主厨套餐");
  await card.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => appSettings.featuredTitle).toBe("主厨套餐");
  await card.getByRole("button", { name: "移除" }).click();
  await expect.poll(() => appSettings.featuredProductIds).toEqual([]);
});

test("no admin screen is wider than the window, at any common width", async ({ page }) => {
  // Hidden radios once took the page's full width, so the console scrolled
  // sideways into empty space on every screen with the dish editor open.
  // Measured against the width set here, not window.innerWidth: a phone-sized
  // browser widens its layout to fit oversized content, which hides the bug.
  let width = 0;
  const fits = () => page.evaluate((limit) => document.scrollingElement.scrollWidth <= limit + 1, width);
  for (width of [360, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await openTab(page, "菜品");
    expect(await fits(), `dishes at ${width}px`).toBe(true);
    await page.locator(".product-row").first().click({ force: true });
    expect(await fits(), `dish editor at ${width}px`).toBe(true);
    await openTab(page, "设置");
    expect(await fits(), `settings at ${width}px`).toBe(true);
  }
});

test("on a computer the dishes page fits the window, and the long list scrolls inside its own box", async ({ page }) => {
  const dish = (index) => ({
    id: `dish-${index}`, sku: `D${index}`, kind: "food", category: "MAIN",
    names: { zh: `菜品 ${index}`, de: `Gericht ${index}`, en: `Dish ${index}` }, description: "",
    price: 10 + index, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" },
    available: true, published: true, printStation: "kitchen", media: [], modifiers: []
  });
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: Array.from({ length: 120 }, (_, index) => dish(index + 1)) }) }));
  for (const [width, height] of [[1024, 700], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.reload();
  await openTab(page, "菜品");
    await expect(page.locator(".product-row")).toHaveCount(120);
    const measured = await page.evaluate(() => {
      const list = document.querySelector(".product-list");
      const frame = document.querySelector(".catalog-layout").getBoundingClientRect();
      return {
        page: document.scrollingElement.scrollHeight,
        listScrolls: list.scrollHeight > list.clientHeight + 100,
        frameBottom: frame.bottom
      };
    });
    expect(measured.page, `the page at ${width}×${height} is no taller than the window`).toBeLessThanOrEqual(height + 1);
    expect(measured.frameBottom).toBeLessThanOrEqual(height);
    expect(measured.listScrolls, `the list at ${width}px scrolls inside its box`).toBe(true);
    // The last dish is reached by scrolling the list, and opens like any other.
    await page.locator(".product-row").last().click();
    await expect(page.locator("#productForm input").first()).toBeVisible();
  }
});

test("the header and tabs stay on screen, and a long page goes back to its top in one tap", async ({ page }) => {
  const dish = (index) => ({
    id: `dish-${index}`, sku: `D${index}`, kind: "food", category: "MAIN",
    names: { zh: `菜品 ${index}`, de: `Gericht ${index}`, en: `Dish ${index}` }, description: "",
    price: 10 + index, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" },
    available: true, published: true, printStation: "kitchen", media: [], modifiers: []
  });
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: Array.from({ length: 120 }, (_, index) => dish(index + 1)) }) }));
  const toTop = page.getByRole("button", { name: "回到顶部" });
  const tabs = page.getByRole("navigation", { name: "管理模块" });

  // A phone: the whole page scrolls, under the header and the tabs.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await openTab(page, "菜品");
  await expect(page.locator(".product-row")).toHaveCount(120);
  await expect(page.locator(".back-to-top")).not.toHaveClass(/\bon\b/);
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight / 2));
  await expect(toTop).toBeVisible();
  // In the window's bottom-right corner.
  const corner = await toTop.boundingBox();
  expect(corner.x + corner.width).toBeGreaterThan(390 - 70);
  // Above the bottom menu bar.
  expect(corner.y + corner.height).toBeGreaterThan(844 - 150);
  expect((await page.locator(".admin-head").boundingBox()).y).toBe(0);
  await expect(tabs).toBeInViewport();
  await toTop.click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  // A computer: the dish list scrolls in its own box, and the button follows it there.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await openTab(page, "菜品");
  await expect(page.locator(".product-row")).toHaveCount(120);
  const list = page.locator(".product-list");
  await list.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await expect(toTop).toBeVisible();
  await toTop.click();
  await expect.poll(() => list.evaluate((node) => node.scrollTop)).toBe(0);
  await expect(page.locator(".back-to-top")).not.toHaveClass(/\bon\b/);

  // Settings is a long page too; the header stays while it scrolls.
  await tabs.getByRole("button", { name: "设置", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 600 });
  await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight));
  expect((await page.locator(".admin-head").boundingBox()).y).toBe(0);
  await expect(tabs).toBeInViewport();
  await expect(toTop).toBeVisible();
});

test("the menu's QR code downloads as a PNG that a phone can scan", async ({ page }) => {
  await page.route("**/api/admin/audit*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [] }) }));
  await page.route("**/api/admin/tables", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [
    { table: "12", label: "窗边", token: "tok-12-secret", enabled: true }
  ] }) }));
  // The room's overview, with table 12 registered and free.
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tables: [
    { table: "12", label: "窗边", enabled: true, locked: false, lockedAt: null, registered: true, state: "free", total: 0, since: null, orders: [] }
  ] }) }));
  await page.goto("/admin.html");
  await openTab(page, "桌位");

  /** The downloaded file, decoded in the page by a real QR reader. */
  const scan = async (trigger) => {
    const [download] = await Promise.all([page.waitForEvent("download"), trigger()]);
    const bytes = readFileSync(await download.path());
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    const text = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      return window.jsQR(pixels.data, pixels.width, pixels.height)?.data ?? null;
    }, bytes.toString("base64"));
    return { name: download.suggestedFilename(), text };
  };
  // The decoder is the test's, not the page's: evaluated from outside, where the
  // page's Content-Security-Policy (no inline scripts) does not apply.
  await page.evaluate(readFileSync(require.resolve("jsqr/dist/jsQR.js"), "utf8"));

  // The table's entry link, as the console builds it: the menu with its
  // number and code. It is no longer printed as text anywhere — the card
  // carries it as a code — so the expected link is built the same way: the
  // API's base, which on the dev server (port 5173) is the API on 8787
  // (packages/api-client/src/index.ts), not the page's own origin.
  const shown = await page.evaluate(() => {
    const base = location.port === "5173" ? "http://127.0.0.1:8787" : location.origin;
    return `${base}/?table=12&k=tok-12-secret`;
  });

  // A table's code is downloaded from its card, in the room's edit mode.
  await page.getByText("桌位设置").click();
  await page.getByRole("button", { name: "编辑桌台" }).click();
  const tile = page.locator(".table-tile", { hasText: "桌 12" });
  const table = await scan(() => tile.getByRole("button", { name: /二维码/ }).click());
  expect(table.name).toBe("table-12-qr.png");
  expect(table.text).toBe(shown);

  // The menu's own code lives on the links page, and carries the bare menu.
  await openTab(page, "跳转");
  const menu = await scan(() => page.getByRole("button", { name: /下载菜单二维码/ }).click());
  expect(menu.name).toBe("menu-qr.png");
  expect(menu.text).toBe(shown.split("?")[0]);
});

test("a set opened for editing shows its dishes, and saving it keeps them", async ({ page }) => {
  // The console once mapped products without their contents: a set opened
  // empty, and pressing save wiped what it held.
  const beef = {
    id: "80", sku: "FOOD-80", kind: "food", category: "MAIN",
    names: { zh: "黑椒牛柳", de: "Rinderfilet", en: "Beef Fillet" }, description: "",
    price: 34.5, allergens: ["F"], details: { ingredients: "", time: "", people: "", level: "" },
    appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", media: [], modifiers: []
  };
  const set = { ...beef, id: "set-1", sku: "SET-1", category: "SET", names: { zh: "双人套餐", de: "Menü für zwei", en: "Set for Two" }, price: 39, bundleItems: [{ productId: "80", quantity: 2 }] };
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [beef, set] }) }));
  let saved;
  await page.route("**/api/admin/products/set-1", (route) => {
    saved = route.request().postDataJSON();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ product: set }) });
  });
  await page.reload();
  await openTab(page, "菜品");
  // A set's thumbnail is its dishes, and "套餐" lists it.
  await page.locator(".filter-tabs").getByRole("button", { name: "套餐" }).click();
  await expect(page.locator(".product-row")).toHaveCount(1);
  await page.locator(".product-row", { hasText: "双人套餐" }).click({ force: true });
  const chosen = page.locator(".bundle-chosen li");
  await expect(chosen).toHaveCount(1);
  await expect(chosen).toContainText("黑椒牛柳");
  await expect(chosen.locator('input[type="number"]')).toHaveValue("2");
  await page.getByRole("button", { name: "保存修改" }).click({ force: true });
  await expect.poll(() => saved?.bundleItems).toEqual([{ productId: "80", quantity: 2 }]);
});

test("the promotions and set menus pages are given hours in settings, and have them taken away", async ({ page }) => {
  appSettings.featuredSchedule = null;
  appSettings.setsSchedule = null;
  appSettings.timeZone = "Europe/Vienna";
  const saves = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/admin/settings") && request.method() === "PUT") saves.push(request.postDataJSON());
  });
  await page.reload();
  await openTab(page, "设置");
  const card = (title) => page.locator(".settings-card", { has: page.getByRole("heading", { name: title, exact: true }) });

  // The set menus page: weekends, 11:30 to 15:00.
  const sets = card("套餐页");
  await expect(sets.locator(".schedule-days")).toHaveCount(0);
  await sets.getByText("只在设定的时间段显示").click();
  await sets.getByRole("button", { name: "周末" }).click();
  await sets.getByLabel("开始").fill("11:30");
  await sets.getByLabel("结束").fill("15:00");
  await expect(sets.locator(".schedule-status")).toContainText("周末 11:30–15:00");
  await sets.getByRole("button", { name: "保存时间段" }).click();
  await expect.poll(() => saves.at(-1)?.setsSchedule).toEqual({ days: [6, 7], from: "11:30", to: "15:00" });
  await expect(sets.getByRole("button", { name: "已保存" })).toBeDisabled();

  // No day left is caught before anything is saved.
  await sets.getByRole("button", { name: "六", exact: true }).click();
  await sets.getByRole("button", { name: "日", exact: true }).click();
  await expect(sets.locator(".schedule-status")).toHaveText("至少选一天");
  await expect(sets.getByRole("button", { name: "保存时间段" })).toBeDisabled();

  // Switched off, the hours go at once: always on the menu again.
  const count = saves.length;
  await sets.getByText("只在设定的时间段显示").click();
  await expect.poll(() => saves.length).toBe(count + 1);
  expect(saves.at(-1).setsSchedule).toBeNull();

  // The promotions page has its own.
  const featured = card("活动页");
  await featured.getByText("只在设定的时间段显示").click();
  await featured.getByRole("button", { name: "保存时间段" }).click();
  await expect.poll(() => saves.at(-1)?.featuredSchedule).toEqual({ days: [1, 2, 3, 4, 5], from: "11:00", to: "14:30" });
});

test("a settings card opens folded to its title and what is set in it, and stays as it was left", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("zy_admin_opened", "[]"));
  await page.reload();
  await openTab(page, "设置");
  const card = page.locator(".settings-card", { has: page.getByRole("heading", { name: "餐厅", exact: true }) });
  await expect(card.getByLabel("餐厅名称")).toBeHidden();
  await expect(card.locator(".settings-summary")).toHaveText("赵云 · La Carte");
  await card.locator("summary").click();
  await expect(card.getByLabel("餐厅名称")).toBeVisible();
  await page.reload();
  await openTab(page, "设置");
  await expect(card.getByLabel("餐厅名称")).toBeVisible();
  await card.locator("summary").click();
  await expect(card.getByLabel("餐厅名称")).toBeHidden();
  await page.reload();
  await openTab(page, "设置");
  await expect(card.getByLabel("餐厅名称")).toBeHidden();
});

test("on a computer, a long set's editor keeps its save button on screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  const dishes = Array.from({ length: 12 }, (_, index) => ({
    id: `d${index}`, sku: `D${index}`, kind: "food", category: "MAIN", names: { zh: `菜 ${index}`, de: `Gericht ${index}`, en: `Dish ${index}` },
    description: "", price: 10, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", media: [], modifiers: []
  }));
  const set = { ...dishes[0], id: "set", sku: "SET", names: { zh: "大套餐", de: "Großes Menü", en: "Big Set" }, bundleItems: dishes.map((dish) => ({ productId: dish.id, quantity: 1 })) };
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [...dishes, set] }) }));
  await page.reload();
  await openTab(page, "菜品");
  await page.locator(".product-row", { hasText: "大套餐" }).click();
  await expect(page.getByRole("button", { name: "保存修改" })).toBeInViewport();
});

test("the first three tabs are chosen in settings, none fixed, and cannot repeat", async ({ page }) => {
  appSettings.navPinned = [];
  appSettings.featuredEnabled = true;
  appSettings.featuredTitle = "今日推荐";
  const dish = (id, category) => ({ id, sku: id, kind: "food", category, names: { zh: id, de: id, en: id }, description: "", price: 9, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", media: [], modifiers: [] });
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [
    dish("r1", "RAMEN"), dish("s1", "SUSHI"), { ...dish("set", "SET"), bundleItems: [{ productId: "r1", quantity: 1 }] }
  ] }) }));
  await page.reload();
  await openTab(page, "设置");
  const card = page.locator(".settings-card", { has: page.getByRole("heading", { name: "导航标签顺序", exact: true }) });
  const [first, second, third] = [card.getByLabel("第 1 个"), card.getByLabel("第 2 个"), card.getByLabel("第 3 个")];
  // Nothing chosen: the usual order, promotions first.
  await expect(card.locator(".nav-order-preview li")).toHaveText(["✦ 今日推荐", "套餐", "全部", "拉面", "SUSHI"]);
  // Each place opens once the one before it is set.
  await expect(second).toBeDisabled();
  await expect(third).toBeDisabled();
  // Any tab may lead — a category included.
  await first.selectOption("SUSHI");
  await expect.poll(() => appSettings.navPinned).toEqual(["SUSHI"]);
  await expect(second).toBeEnabled();
  await expect(second.locator('option[value="SUSHI"]')).toHaveJSProperty("disabled", true);
  await second.selectOption("__sets__");
  await expect.poll(() => appSettings.navPinned).toEqual(["SUSHI", "__sets__"]);
  await third.selectOption("ALLE");
  await expect.poll(() => appSettings.navPinned).toEqual(["SUSHI", "__sets__", "ALLE"]);
  // What one place holds is greyed out in the other two.
  await expect(first.locator('option[value="ALLE"]')).toHaveJSProperty("disabled", true);
  await expect(third.locator('option[value="__sets__"]')).toHaveJSProperty("disabled", true);
  // The preview is the order a guest gets.
  await expect(card.locator(".nav-order-preview li")).toHaveText(["SUSHI", "套餐", "全部", "✦ 今日推荐", "拉面"]);
  // Back to the usual order for the first: the others move up.
  await first.selectOption("");
  await expect.poll(() => appSettings.navPinned).toEqual(["__sets__", "ALLE"]);
});

test("the tabs are named per menu language, and a category is renamed with its dishes", async ({ page }) => {
  appSettings.navLabels = { ALLE: { de: "Alles" }, MAIN: { zh: "主菜" } };
  let renamed;
  await page.route("**/api/admin/categories/rename", async (route) => {
    renamed = route.request().postDataJSON();
    // As both backends do: the dishes move, and so do the category's names.
    mainCategory = renamed.to;
    appSettings.navLabels = { ...appSettings.navLabels, [renamed.to]: appSettings.navLabels[renamed.from] };
    delete appSettings.navLabels[renamed.from];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ renamed: 1, category: renamed.to, settings: appSettings }) });
  });
  await page.reload();
  await openTab(page, "设置");
  const card = page.locator(".settings-card", { has: page.getByRole("heading", { name: "分类与标签名称", exact: true }) });
  await expect(card.locator(".tab-names li")).toHaveCount(3);
  // One field per language the menu is in (English and German here); an
  // empty one shows the menu's own name.
  await expect(card.locator('input[name="de|ALLE"]')).toHaveValue("Alles");
  await expect(card.locator('input[name="en|ALLE"]')).toHaveAttribute("placeholder", "All");
  await expect(card.locator('input[name="en|MAIN"]')).toHaveAttribute("placeholder", "MAIN");
  await expect(card.locator('input[name="zh|MAIN"]')).toHaveCount(0);
  await card.locator('input[name="de|ALLE"]').fill("");
  await card.locator('input[name="en|MAIN"]').fill("  Mains ");
  await card.getByRole("button", { name: "保存名称" }).click();
  // The Chinese name stays, though Chinese is switched off for now.
  await expect.poll(() => appSettings.navLabels).toEqual({ MAIN: { zh: "主菜", en: "Mains" } });

  const row = card.locator('li[data-tab="MAIN"]');
  await row.getByRole("button", { name: "改名 / 合并" }).click();
  await row.getByLabel("新的分类名").fill("main dishes");
  await expect(row.getByLabel("新的分类名")).toHaveValue("MAIN DISHES");
  await row.getByRole("button", { name: "改名", exact: true }).click();
  await expect.poll(() => renamed).toEqual({ from: "MAIN", to: "MAIN DISHES" });
  await expect(page.locator("#adminToast")).toHaveText("已把 1 道菜移到 MAIN DISHES");
  await expect(card.locator('li[data-tab="MAIN DISHES"] input[name="en|MAIN DISHES"]')).toHaveValue("Mains");
  await expect(card.locator('li[data-tab="MAIN"]')).toHaveCount(0);
});

test("VAT is kept per dish and per category: counts, a mixed category marked, a whole category set at once", async ({ page }) => {
  const dish = (id, category, kind, vatPercent, extra = {}) => ({ id, sku: id, kind, category, names: { zh: id, de: id, en: id }, description: "", price: 9, vatPercent, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", media: [], modifiers: [], ...extra });
  let products = [dish("f1", "MAIN", "food", 10), dish("d1", "DRINKS", "drink", 20), dish("d2", "DRINKS", "drink", 10),
    dish("s1", "SET", "food", 10, { bundleItems: [{ productId: "f1", quantity: 1 }, { productId: "d1", quantity: 1 }] })];
  let sent;
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products }) }));
  await page.route("**/api/admin/categories/vat", async (route) => {
    sent = route.request().postDataJSON();
    products = products.map((product) => (product.category === sent.category && !product.bundleItems ? { ...product, vatPercent: sent.vatPercent } : product));
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ updated: 2, category: sent.category, vatPercent: sent.vatPercent }) });
  });
  await page.reload();
  await openTab(page, "设置");
  const card = page.locator(".settings-card", { has: page.getByRole("heading", { name: "税率（USt）", exact: true }) });
  const drinks = card.locator('li[data-category="DRINKS"]');
  // A drink left at the food rate shows up: the category is mixed.
  await expect(drinks.locator(".vat-badge")).toHaveText(["10% × 1", "20% × 1"]);
  await expect(drinks).toContainText("混合税率");
  // A set menu has no rate of its own and no button to give it one.
  await expect(card.locator('li[data-category="SET"]')).toContainText("1 个套餐 · 按组成拆分");
  await expect(card.locator('li[data-category="SET"] button')).toHaveCount(0);
  // The rate MAIN is already at cannot be pressed again.
  await expect(card.locator('li[data-category="MAIN"]').getByRole("button", { name: "全部 10%" })).toBeDisabled();

  await drinks.getByRole("button", { name: "全部 20%" }).click();
  await answerConfirm(page);
  await expect.poll(() => sent).toEqual({ category: "DRINKS", vatPercent: 20 });
  await expect(page.locator("#adminToast")).toHaveText("DRINKS：2 道菜已设为 20%");
  await expect(drinks.locator(".vat-badge")).toHaveText(["20% × 2"]);
  await expect(drinks).not.toContainText("混合税率");

  // Down the dishes list every dish shows its rate, a set shows it is split.
  await openTab(page, "菜品");
  await expect(page.locator(".product-row", { hasText: "d2" }).locator(".vat-badge")).toHaveText("20%");
  await expect(page.locator(".product-row", { hasText: "s1" }).locator(".vat-badge")).toHaveText("拆分");
  // On one line with the price and the status dot, at any width.
  const row = page.locator(".product-row", { hasText: "d2" });
  const [badge, dot] = [await row.locator(".vat-badge").boundingBox(), await row.locator("i").boundingBox()];
  expect(Math.abs((badge.y + badge.height / 2) - (dot.y + dot.height / 2))).toBeLessThan(12);
  // The rate is on the dish form itself, not folded away.
  await page.locator(".product-row", { hasText: "s1" }).click();
  await expect(page.locator('select[name="vatPercent"]')).toBeVisible();
});

test("the console and the POS each install as their own app, opening straight to themselves, not through the menu", async ({ page, request }) => {
  // The browser's own "install" / "add to home screen" — no button of the console's own for it.
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", /admin\.webmanifest$/);
  for (const [app, name] of [["admin", "Admin"], ["pos", "POS"]]) {
    const manifest = await (await request.get(`/${app}.webmanifest`)).json();
    expect(manifest).toMatchObject({ short_name: name, start_url: `./${app}.html`, scope: `./${app}.html`, display: "standalone" });
    expect((await request.get(`/${manifest.icons[0].src}`)).ok()).toBe(true);
  }
  await openTab(page, "设置");
  await expect(page.getByRole("heading", { name: "桌面版", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /安装/ })).toHaveCount(0);
});

test("the owner gives the installed menu the restaurant's own icon, every size made from one picture, and takes it off again", async ({ page }) => {
  await openSettingsCards(page);
  const sent = [];
  await page.route("**/api/admin/app-icons/menu", async (route) => {
    const request = route.request();
    sent.push({ method: request.method(), body: request.postDataBuffer() });
    const menu = request.method() === "PUT" ? { version: "abc123", updatedAt: new Date().toISOString() } : null;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ icons: { menu, pos: null, admin: null } }) });
  });
  await page.reload();
  await openTab(page, "设置");
  const menu = page.locator('#appIcons li[data-app="menu"]');
  await expect(menu).toContainText("菜单（客人）");
  await expect(menu).toContainText("默认图标");
  await expect(menu.getByRole("button", { name: "恢复默认" })).toHaveCount(0);

  // One picture, made into each size an installed app asks for.
  await menu.locator('input[type="file"]').setInputFiles("public/icons/menu-512.png");
  await expect(menu).toContainText("自定义图标");
  await expect(page.getByText("图标已更换")).toBeVisible();
  const body = sent[0].body;
  expect(sent[0].method).toBe("PUT");
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const widths = [];
  for (let at = body.indexOf(signature); at !== -1; at = body.indexOf(signature, at + 1)) widths.push(body.readUInt32BE(at + 16));
  expect(widths).toEqual([180, 192, 512, 512]);
  for (const field of ["icon180", "icon192", "icon512", "maskable512"]) expect(body.includes(`name="${field}"`)).toBe(true);
  // The picture beside it is the one the app installs with now.
  await expect(menu.locator("img")).toHaveAttribute("src", /\/icons\/menu-192\.png\?v=abc123$/);

  await menu.getByRole("button", { name: "恢复默认" }).click();
  await expect(menu).toContainText("默认图标");
  expect(sent.map((entry) => entry.method)).toEqual(["PUT", "DELETE"]);
});

test("跳转 lists the other apps, each a tap away in a tab of its own", async ({ page }) => {
  await openTab(page, "跳转");
  const links = page.locator("#linksPanel .link-list a");
  await expect(links.locator("strong")).toHaveText(["门店库存", "顾客菜单", "在线预约", "POS 收银"]);
  for (const link of await links.all()) await expect(link).toHaveAttribute("target", "_blank");
  // Served from here, not beside it on workers.dev: the stock project's own page, with how to set it up.
  await expect(page.locator('[data-link="inventory"]')).toHaveAttribute("href", "https://github.com/717986230/restaurant-stock");
  await expect(page.locator('[data-link="pos"]')).toHaveAttribute("href", /\/pos\.html$/);
});

test("the owner chooses the drinks the cart offers, or leaves it to the best sellers, or switches it off", async ({ page }) => {
  appSettings.cartSuggestions = { enabled: true, productIds: [] };
  await openSettingsCards(page);
  await page.reload();
  await openTab(page, "设置");
  const card = page.locator("#suggestDrinks");
  await expect(card).toContainText("自动推荐最近 30 天卖得最好的 3 款饮品");
  await card.getByRole("switch").uncheck();
  await expect.poll(() => appSettings.cartSuggestions.enabled).toBe(false);
  await expect(card.locator("#suggestAdd")).toHaveCount(0);
});

test("the restaurant's time zone is chosen in settings", async ({ page }) => {
  appSettings.timeZone = "Europe/Vienna";
  await page.reload();
  await openTab(page, "设置");
  const zone = page.getByLabel("时区");
  await expect(zone).toHaveValue("Europe/Vienna");
  // The main zones only, by name, not the four hundred the world has.
  expect(await zone.locator("option").allTextContents()).toEqual(["维也纳", "柏林", "苏黎世", "罗马", "巴黎", "伦敦", "北京"]);
  await zone.selectOption("Europe/Berlin");
  await page.locator(".settings-card", { has: page.getByRole("heading", { name: "餐厅", exact: true }) }).getByRole("button", { name: "保存" }).click();
  await expect.poll(() => appSettings.timeZone).toBe("Europe/Berlin");
});

test("the header fits on the narrowest phone, every button inside the screen and drawn", async ({ page }) => {
  // The sign-out icon was a font glyph some Android phones do not have — an
  // empty circle — and the header ran off the right edge of a phone.
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 800 });
    const buttons = page.locator(".admin-head .head-action");
    await expect(buttons).toHaveCount(2);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box.x + box.width, `a header button leaves a ${width}px screen`).toBeLessThanOrEqual(width);
      const icon = await button.locator("svg").boundingBox();
      expect(icon.width).toBeGreaterThan(10);
    }
    const flags = await page.locator(".admin-head .admin-languages").boundingBox();
    expect(flags.x + flags.width).toBeLessThanOrEqual(width);
  }
});

test("the manager adds a waiter with a PIN, switches one off, and unpairs a lost tablet", async ({ page }) => {
  let staff = [{ id: "s-1", name: "Li", role: "staff", active: true }];
  let devices = [{ id: "d-1", name: "Tablet A", createdAt: new Date().toISOString(), lastSeenAt: null }];
  const sent = [];
  await page.route("**/api/admin/staff**", (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ staff }) });
    if (request.method() === "DELETE") {
      const id = new URL(request.url()).pathname.split("/").pop();
      sent.push({ method: "DELETE", url: new URL(request.url()).pathname });
      staff = staff.filter((person) => person.id !== id);
      return route.fulfill({ status: 204 });
    }
    const body = request.postDataJSON();
    sent.push({ method: request.method(), url: new URL(request.url()).pathname, body });
    const person = request.method() === "POST" ? { id: "s-2", active: true, ...body } : { ...staff[0], ...body };
    staff = request.method() === "POST" ? [...staff, { id: person.id, name: person.name, role: person.role, active: true }] : [person, ...staff.slice(1)];
    return route.fulfill({ status: request.method() === "POST" ? 201 : 200, contentType: "application/json", body: JSON.stringify({ staff: person }) });
  });
  await page.route("**/api/admin/pos-devices**", (route) => {
    if (route.request().method() === "DELETE") devices = [];
    return route.request().method() === "DELETE" ? route.fulfill({ status: 204 }) : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ devices }) });
  });
  await openTab(page, "设置");
  const card = page.locator(".staff-card");
  await expect(card.locator('li[data-staff="Li"]')).toBeVisible();

  await card.getByLabel("姓名").fill("Wang");
  await card.getByLabel(/^PIN/).fill("9876");
  await card.locator(".staff-add").getByLabel("角色").selectOption("manager");
  await card.getByRole("button", { name: "添加跑堂" }).click();
  await expect(page.locator("#adminToast")).toHaveText("已添加 Wang");
  expect(sent[0]).toEqual({ method: "POST", url: "/api/admin/staff", body: { name: "Wang", pin: "9876", role: "manager" } });
  await expect(card.locator('li[data-staff="Wang"]')).toBeVisible();

  await card.locator('li[data-staff="Li"]').getByRole("button", { name: "停用" }).click();
  await expect.poll(() => sent[1]).toEqual({ method: "PUT", url: "/api/admin/staff/s-1", body: { active: false } });
  await expect(card.locator('li[data-staff="Li"]')).toContainText("已停用");

  await card.locator('li[data-staff="Wang"]').getByRole("button", { name: "删除" }).click();
  await answerConfirm(page);
  await expect.poll(() => sent[2]).toEqual({ method: "DELETE", url: "/api/admin/staff/s-2" });
  await expect(page.locator("#adminToast")).toHaveText("已删除 Wang");
  await expect(card.locator('li[data-staff="Wang"]')).toHaveCount(0);

  await card.getByRole("button", { name: "取消配对" }).click();
  await answerConfirm(page);
  await expect(card).toContainText("还没有配对的设备");
});

test("printers: the bridge and each printer's state, pairing a bridge, a test page, and a printer's options saved", async ({ page }) => {
  const now = new Date().toISOString();
  let saved = null;
  let tested = null;
  await page.route("**/api/admin/printers", async (route) => {
    if (route.request().method() === "POST") {
      saved = route.request().postDataJSON();
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ printer: { id: "printer-2", ...saved } }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      printers: [
        { id: "printer-1", name: "厨房打印机", transport: "lan", address: "192.168.1.88", port: 9100, role: "kitchen", enabled: true, capabilities: { printLanguage: "zh", encoding: "gb18030", paperWidth: 80 }, status: { online: true, error: null, checkedAt: now, bridgeId: "b1" } },
        { id: "printer-3", name: "Bar", transport: "lan", address: "192.168.1.89", port: 9100, role: "bar", enabled: true, capabilities: { printLanguage: "de", secondLanguage: "en" }, status: { online: false, error: "connect ETIMEDOUT", checkedAt: now, bridgeId: "b1" } }
      ],
      bridges: [{ id: "b1", name: "Kassen-PC", version: "2", lastSeenAt: now }],
      queue: { waiting: 2, failed: 1 }
    }) });
  });
  await page.route("**/api/admin/printers/*/test", (route) => {
    tested = route.request().url();
    return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ jobId: "job-1" }) });
  });
  await page.route("**/api/admin/pos-devices", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ device: { id: "d1", name: "打印桥", createdAt: now, lastSeenAt: null }, token: "bridge-token-123" }) })
    : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ devices: [] }) }));
  await page.reload();
  await openTab(page, "打印");

  const bridge = page.locator(".print-bridge");
  await expect(bridge).toContainText("在线 · Kassen-PC · 刚刚");
  await expect(bridge).toContainText("等待打印 2 · 失败 1");
  // Every station with dishes has a printer here, so nothing to warn about.
  await expect(page.locator(".print-warning")).toHaveCount(0);
  await expect(page.locator(".printer-entry").nth(0).locator(".printer-status")).toHaveText("在线");
  await expect(page.locator(".printer-entry").nth(1).locator(".printer-status")).toHaveText("离线 · 连不上（检查电源、网线和 IP）");
  await expect(page.locator(".printer-entry").nth(1)).toContainText("Deutsch + English");

  await bridge.locator("summary").click();
  await bridge.getByRole("button", { name: "生成连接命令" }).click();
  await expect(bridge.locator("code")).toHaveText(/^node print-bridge\.mjs --url=\S+ --token=bridge-token-123$/);
  await expect(bridge.getByRole("link", { name: /下载打印桥/ })).toHaveAttribute("href", /print-bridge\.mjs$/);

  await page.locator(".printer-entry").nth(1).getByRole("button", { name: "测试打印" }).click();
  await expect.poll(() => tested).toMatch(/\/api\/admin\/printers\/printer-3\/test$/);

  // A new printer: the bar, German with Chinese under it, 80 mm, two copies, the kitchen's printer as its backup.
  const form = page.locator("#printerForm");
  await form.locator("input[name=name]").fill("吧台 2");
  await form.locator("select[name=role]").selectOption("bar");
  await form.locator("input[name=address]").fill("192.168.1.91");
  await form.locator("select[name=printLanguage]").selectOption("de");
  await form.locator("select[name=secondLanguage]").selectOption("zh");
  await form.locator(".printer-more summary").click();
  await form.locator("select[name=copies]").selectOption("2");
  await form.locator("select[name=backupPrinterId]").selectOption("printer-1");
  await form.locator("input[name=splitItems]").check();
  await form.getByRole("button", { name: "添加打印机" }).click();
  await expect.poll(() => saved?.capabilities).toEqual({
    printLanguage: "de", secondLanguage: "zh", encoding: "auto", paperWidth: 80, copies: 2,
    largeText: false, beep: false, splitItems: true, backupPrinterId: "printer-1"
  });
  expect(saved.role).toBe("bar");
});

test("a station with dishes and no printer is called out, and the setup steps show until a bridge is connected", async ({ page }) => {
  await page.route("**/api/admin/printers", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ printers: [], bridges: [], queue: { waiting: 0, failed: 0 }, discovered: [] }) }));
  await page.reload();
  await openTab(page, "打印");
  await expect(page.locator(".print-warning")).toHaveText("⚠ 厨房（1 道菜）还没有能用的打印机，制作单打不出来。");
  await expect(page.locator(".print-bridge")).toContainText("还没有连接打印桥");
  await expect(page.locator(".bridge-steps > li")).toHaveCount(4);
});

test("tables 1–20 get their QR cards in one go, each with its own code, ready to print", async ({ page }) => {
  const tile = (table) => ({ table, label: "", enabled: true, locked: false, lockedAt: null, registered: false, state: "free", total: 0, since: null, orders: [], openOn: null, orderingUntil: null });
  // The floor before anyone set it up: the default tables 1–20, none registered yet.
  let room = Array.from({ length: 20 }, (_, index) => tile(String(index + 1)));
  let asked = null;
  const reply = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/admin/audit*", (route) => reply(route, { entries: [] }));
  await page.route("**/api/admin/tables", (route) => reply(route, { tables: room.filter((table) => table.registered).map(({ table, label }) => ({ table, label, token: `tok-${table}-secret`, enabled: true })) }));
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => reply(route, { tables: room }));
  await page.route("**/api/admin/tables/numbered", (route) => {
    asked = route.request().postDataJSON();
    room = room.map((table) => ({ ...table, registered: true }));
    return reply(route, { tables: [], created: asked.count }, 201);
  });
  const dialogs = [];

  await page.goto("/admin.html");
  await openTab(page, "桌位");

  // The defaults are set up once, from the Tables page's own edit button —
  // not from settings, where the one-click setup used to live.
  await page.getByText("桌位设置").click();
  await page.getByRole("button", { name: "编辑桌台" }).click();
  dialogs.push(await answerConfirm(page));
  await expect.poll(() => asked).toEqual({ count: 20 });
  expect(dialogs[0]).toContain("1–20");

  // Registered now, the cards open from the same page.
  await page.getByText("桌位设置").click();
  await page.getByRole("button", { name: /生成桌卡/ }).click();
  const cards = page.locator(".table-card");
  await expect(cards).toHaveCount(20);
  await expect(cards.first().locator(".table-card-qr svg")).toBeVisible();
  // One card per table, in order, each with its own code: the feet read
  // 1–20, and the seventh card's QR is not the first card's.
  const feet = await cards.locator(".table-card-foot b").allTextContents();
  expect(feet.map((text) => text.trim().split(" ").pop())).toEqual(Array.from({ length: 20 }, (_, index) => String(index + 1)));
  const firstCode = await cards.first().locator(".table-card-qr svg").innerHTML();
  const seventhCode = await cards.nth(6).locator(".table-card-qr svg").innerHTML();
  expect(seventhCode).not.toEqual(firstCode);
});

test("the manager adds, renumbers and removes tables, and a table open on a POS is locked here", async ({ page }) => {
  const tile = (table, extra = {}) => ({ table, label: "", enabled: true, locked: false, lockedAt: null, registered: false, state: "free", total: 0, since: null, orders: [], openOn: null, orderingUntil: null, ...extra });
  // Tables 1–3 as the floor shows them before anyone set them up; table 2 is open on Sun's tablet.
  let room = [tile("1"), tile("2", { openOn: { staffId: "s1", staffName: "小孙" } }), tile("3")];
  const calls = [];
  const reply = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/admin/audit*", (route) => reply(route, { entries: [] }));
  await page.route("**/api/admin/tables", (route) => {
    if (route.request().method() === "POST") {
      const { table } = route.request().postDataJSON();
      calls.push(["add", table]);
      room = [...room, tile(table, { registered: true })];
      return reply(route, { table: { table, label: "", token: "t", enabled: true } }, 201);
    }
    return reply(route, { tables: room.filter((table) => table.registered).map(({ table, label }) => ({ table, label, token: "t", enabled: true })) });
  });
  await page.route("**/api/admin/tables/*", (route) => {
    const table = decodeURIComponent(route.request().url().split("/").pop());
    if (route.request().method() === "PATCH") {
      const change = route.request().postDataJSON();
      calls.push(["rename", table, change]);
      room = room.map((known) => known.table === table ? { ...known, ...change } : known);
      return reply(route, { table: { table: change.table ?? table, label: "", token: "t", enabled: true } });
    }
    if (route.request().method() === "DELETE") {
      calls.push(["delete", table]);
      room = room.filter((known) => known.table !== table);
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });
  await page.unroute("**/api/admin/tables/overview");
  await page.route("**/api/admin/tables/overview", (route) => reply(route, { tables: room }));
  await page.route("**/api/admin/tables/numbered", (route) => {
    const { count } = route.request().postDataJSON();
    calls.push(["setUp", count]);
    room = room.map((table) => ({ ...table, registered: true }));
    return reply(route, { tables: [], created: count }, 201);
  });
  const dialogs = [];

  await page.goto("/admin.html");
  await openTab(page, "桌位");

  // Open on a POS: locked, whose it is, and nothing here to press.
  const two = page.locator(".table-tile[data-table='2']");
  await expect(two).toHaveClass(/claimed/);
  await expect(two.locator(".table-open-on")).toHaveText("🔒 小孙 正在 POS 上操作");
  await expect(two.getByRole("button", { name: "开台扫码" })).toBeDisabled();

  // The defaults are set up once, then edited.
  await page.getByText("桌位设置").click();
  await page.getByRole("button", { name: "编辑桌台" }).click();
  dialogs.push(await answerConfirm(page));
  await expect.poll(() => calls[0]).toEqual(["setUp", 3]);
  expect(dialogs[0]).toContain("1–3");
  const editor = page.locator(".table-editor");
  await expect(editor.locator("input[name=table]")).toHaveValue("4");
  await editor.getByRole("button", { name: "+ 加桌" }).click();
  await expect(page.locator(".table-tile[data-table='4']")).toBeVisible();

  await page.locator(".table-tile[data-table='1']").getByRole("button", { name: "改桌号" }).click();
  await page.locator(".table-tile[data-table='1'] .table-rename input[name=table]").fill("a1");
  await page.locator(".table-tile[data-table='1'] .table-rename").getByRole("button", { name: "保存" }).click();
  await expect(page.locator(".table-tile[data-table='A1']")).toBeVisible();

  // Someone is at table 2: its number waits.
  await expect(two.getByRole("button", { name: "改桌号" })).toBeDisabled();
  await expect(two.getByRole("button", { name: "删除" })).toBeDisabled();
  await expect(two).toContainText("有人在用，空桌后才能改");

  await page.locator(".table-tile[data-table='4']").getByRole("button", { name: "删除" }).click();
  dialogs.push(await answerConfirm(page));
  await expect(page.locator(".table-tile[data-table='4']")).toHaveCount(0);
  expect(calls).toEqual([["setUp", 3], ["add", "4"], ["rename", "1", { table: "A1" }], ["delete", "4"]]);
  expect(dialogs[1]).toContain("删除桌 4");
});

test("the manager reads the takings for a period: totals, hours, dishes and waiters, and downloads the dishes as CSV", async ({ page, context }) => {
  // A fixed clock, so "today" and the period before it are known days.
  await context.addInitScript(() => {
    const fixed = new Date("2026-10-12T12:00:00+02:00").getTime();
    const Real = Date;
    class Fixed extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }
    // eslint-disable-next-line no-global-assign
    Date = Fixed;
  });
  const asked = [];
  const empty = { cash: 0, card: 0, voucher: 0 };
  await page.route("**/api/admin/reports/sales?*", (route) => {
    const url = new URL(route.request().url());
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    asked.push([from, to]);
    // 12 Oct is this period; anything earlier is the one before, with half the
    // takings, so the ↑ against it is a known 100%.
    const current = to === "2026-10-12";
    const gross = current ? 4900 : 2450;
    const receipts = current ? 2 : 1;
    const days = from === to ? [from] : ["2026-09-01", "2026-09-02"];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ report: {
      from, to, timeZone: "Europe/Vienna",
      totals: { sales: 3, stornos: 1, receipts, averageCents: 2450, firstReceiptNo: 1, lastReceiptNo: 4, grossCents: gross, salesCents: gross, vat: [{ percent: 10, grossCents: gross, netCents: 4455, vatCents: 445 }], payments: { ...empty, cash: 1500, card: 3400 }, vouchersSoldCents: 0, discountCents: 0, cashCents: 1500 },
      days: days.map((date, index) => ({ date, receipts: 1 + index, grossCents: 2000 + index * 900 })),
      hours: Array.from({ length: 24 }, (_, hour) => ({ hour, receipts: hour === 12 ? 2 : 0, grossCents: hour === 12 ? 4900 : 0 })),
      items: [
        { name: "黑椒牛柳", names: { zh: "黑椒牛柳", de: "Rinderfilet", en: "Beef Fillet" }, quantity: 1, grossCents: 3450 },
        { name: "Ramen, \"scharf\"", names: null, quantity: 2, grossCents: 1450 }
      ],
      staff: [{ name: "Li", receipts: 2, grossCents: 4900 }]
    } }) });
  });
  await page.goto("/admin.html");
  await openTab(page, "报表");

  await expect(page.locator("[data-report=gross]")).toHaveText("€49.00");
  await expect(page.locator("[data-report=receipts]")).toHaveText("2");
  // Today is a day of its own; the period before it is yesterday (the 11th).
  expect(asked[0]).toEqual(["2026-10-12", "2026-10-12"]);
  await expect.poll(() => asked.some(([from, to]) => from === "2026-10-11" && to === "2026-10-11")).toBe(true);
  // Takings doubled against the day before, so each tile wears its ↑100%.
  await expect(page.locator(".report-tile", { hasText: "营业额" }).locator(".report-delta.up")).toHaveText("↑100%");
  await expect(page.locator(".report-bar-slot")).toHaveCount(24);
  await expect(page.locator(".report-items tbody tr").first()).toContainText("黑椒牛柳");
  await expect(page.locator(".report-card", { hasText: "跑堂" })).toContainText("Li");

  await page.getByRole("button", { name: "本月" }).click();
  await expect.poll(() => asked.some(([from]) => /^\d{4}-\d{2}-01$/.test(from))).toBe(true);
  await expect(page.locator(".report-card", { hasText: "每日营业额" }).locator(".report-bar-slot")).toHaveCount(2);

  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("[data-action=items-csv]").click()]);
  expect(download.suggestedFilename()).toMatch(/^sales-dishes_.*\.csv$/);
  const text = Buffer.concat(await (await download.createReadStream()).toArray()).toString("utf8");
  expect(text.startsWith("﻿"), "Excel reads it as UTF-8").toBe(true);
  expect(text).toContain('"黑椒牛柳","1","34.50"');
  expect(text).toContain('"Ramen, ""scharf""","2","14.50"');
});

test("the console opens on today: takings, the best sellers, tables still eating and the day's bookings", async ({ page }) => {
  const panel = page.locator("#todayPanel");
  await expect(page.getByRole("button", { name: "今日", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(panel.locator("#todayGross")).toContainText("486.50");
  await expect(panel.locator("#todaySeatedNow")).toHaveText("2");
  await expect(panel).toContainText("未结");
  await expect(panel.locator("#todayTop li").first()).toContainText("宫保鸡丁");
  await expect(panel.locator("#todayTop li")).toHaveCount(2);
  await expect(panel.locator("#todayBookings li")).toContainText(["18:30王先生 · 4 位 · 07 号桌已确认"]);
});

test("a record card opens with its own background and padding, not as loose text on the page", async ({ page }) => {
  const order = { id: "d1", provider: "lieferando", providerName: "Lieferando", externalId: "x", reference: "6GEUT6", status: "accepted", type: "pickup", placedAt: null, dueAt: null, customerName: "Test", customerPhone: "", address: "", notes: "", items: [{ sku: "R2", name: "Ramen", quantity: 2, unitCents: 1450, options: [], note: "" }], totalCents: 2900, deliveryFeeCents: 0, paidOnline: true, test: true, prepMinutes: 20, rejectReason: null, sync: { status: "none", error: null, at: null }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await page.route("**/api/admin/delivery/orders?**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ from: "", to: "", totals: [], orders: [order] }) }));
  await openTab(page, "外卖");
  await page.getByRole("button", { name: "详情" }).click();
  // Every popup's card must be opaque and padded: the dialog's own children are what the guest reads.
  const card = page.locator(".res-dialog > *").first();
  await expect(card).toBeVisible();
  const look = await card.evaluate((el) => { const css = getComputedStyle(el); return { background: css.backgroundColor, padding: parseFloat(css.paddingLeft) }; });
  expect(look.background).not.toMatch(/rgba\(.*, 0\)|transparent/);
  expect(look.padding).toBeGreaterThanOrEqual(12);
  // More than one of a dish: the each-price is named, so the line's sum is not read as the price.
  await expect(card).toContainText("2× Ramen (€14.50)");
});

test("a booking on today opens the bookings page at that booking, in one tap", async ({ page }) => {
  const day = new Date().toISOString().slice(0, 10);
  const row = { id: "r1", reference: "AB12", date: day, time: "18:30", party: 4, name: "王先生", phone: "", email: "", notes: "", diningType: null, status: "confirmed", table: null, source: "online", language: null, customerId: null, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z" };
  await page.route("**/api/admin/reservations?**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ reservations: [row], today: day, from: day, to: day, capacity: 100, durationMinutes: 120 }) }));
  await page.locator("#todayBookings .today-open").click();
  await expect(page).toHaveURL(/#reservations$/);
  await expect(page.locator('.res-row[data-reference="AB12"]')).toHaveClass(/res-flash/);
});

test("the dishes still without a photo are one tap away, and the tap goes once they all have one", async ({ page }) => {
  const dish = (id, media) => ({
    id, sku: `D${id}`, kind: "food", category: "MAIN", names: { zh: `菜 ${id}`, de: `Gericht ${id}`, en: `Dish ${id}` }, description: "",
    price: 10, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", modifiers: [],
    media: media ? [{ type: "image", url: "/media/x.jpg" }] : []
  });
  let products = [dish("1", true), dish("2", false), dish("3", true), dish("4", false)];
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products }) }));
  await page.route("**/media/x.jpg", (route) => route.fulfill({ status: 404 }));
  await page.reload();
  await openTab(page, "菜品");
  await page.locator("#filterNoPhoto").click();
  await expect(page.locator("#filterNoPhoto")).toHaveText("缺照片 2");
  await expect(page.locator(".product-row")).toHaveText([/菜 2/, /菜 4/]);
  // A dish with no picture reads as awaiting one, not a drawn mark.
  await expect(page.locator(".product-row", { hasText: "菜 2" }).locator(".thumb-pending")).toHaveText("待上传");

  products = products.map((product) => dish(product.id, true));
  await page.reload();
  await openTab(page, "菜品");
  await expect(page.locator("#filterNoPhoto")).toHaveCount(0);
});

test("the photo field shows the current picture, the 待上传 gap, and the file just picked", async ({ page }) => {
  const dish = (id, media) => ({
    id, sku: `D${id}`, kind: "food", category: "MAIN", names: { zh: `菜 ${id}`, de: `Gericht ${id}`, en: `Dish ${id}` }, description: "",
    price: 10, allergens: [], details: {}, appearance: { art: "#222", pattern: "ring" }, available: true, published: true, printStation: "kitchen", modifiers: [],
    media: media ? [{ type: "image", url: "/media/have.jpg" }] : []
  });
  await page.unroute("**/api/admin/products");
  await page.route("**/api/admin/products", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ products: [dish("1", true), dish("2", false)] }) }));
  // A 1×1 PNG so the current-photo preview has something real to draw.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  await page.route("**/media/have.jpg", (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));
  await page.reload();
  await openTab(page, "菜品");

  // A dish with a photo shows it, and the field offers to replace it.
  await page.locator(".product-row", { hasText: "菜 1" }).click();
  const field = page.locator(".upload-zone");
  await expect(field.locator(".upload-preview")).toHaveAttribute("src", /\/media\/have\.jpg/);
  await expect(field).toContainText("点此更换照片");

  // A dish with none shows the 待上传 gap; picking a file previews it at once.
  // The way back is there exactly when the form has replaced the list.
  const back = page.locator(".editor-back");
  if (await page.locator(".list-pane").isVisible()) await expect(back).toBeHidden();
  else await back.click();
  await page.locator(".product-row", { hasText: "菜 2" }).click();
  await expect(field.locator(".upload-pending")).toHaveText("待上传");
  await field.locator('input[name="media"]').setInputFiles({ name: "new.png", mimeType: "image/png", buffer: png });
  await expect(field.locator(".upload-preview")).toHaveAttribute("src", /^blob:/);
  await expect(field).toContainText("已选好");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(back).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(back).toBeHidden();
});

// Regression: the 跳转 panel's「在线预约」and「POS 收银」opened a black screen
// when the console runs as a home-screen app on iOS — a standalone web app gets
// no second tab there, so a same-origin target="_blank" link opens a blank.
test("跳转 opens the booking and POS pages in a new tab in a browser", async ({ page }) => {
  await openTab(page, "跳转");
  const booking = page.locator('a[data-link="booking"]');
  const pos = page.locator('a[data-link="pos"]');
  await expect(booking).toHaveAttribute("href", /book\.html$/);
  await expect(pos).toHaveAttribute("href", /pos\.html$/);
  // A browser tab keeps the console open and opens the app beside it.
  await expect(booking).toHaveAttribute("target", "_blank");
  await expect(pos).toHaveAttribute("target", "_blank");
});

test("跳转 navigates in place when installed, so iOS does not open a black screen", async ({ page }) => {
  // The iOS home-screen app sets navigator.standalone; dropping target lets the
  // tap navigate, and iOS hands these out-of-scope pages to Safari.
  await page.addInitScript(() => Object.defineProperty(window.navigator, "standalone", { value: true, configurable: true }));
  await page.reload();
  await openTab(page, "跳转");
  const booking = page.locator('a[data-link="booking"]');
  const pos = page.locator('a[data-link="pos"]');
  await expect(booking).toHaveAttribute("href", /book\.html$/);
  await expect(pos).toHaveAttribute("href", /pos\.html$/);
  await expect(booking).not.toHaveAttribute("target", /.*/);
  await expect(pos).not.toHaveAttribute("target", /.*/);
});

const PERIOD_TABS = { "zh-CN": ["报表", "会员"], "en-US": ["Reports", "Members"], "de-DE": ["Berichte", "Mitglieder"] };
const rowsOf = (list) => list.map((button) => {
  const box = button.getBoundingClientRect();
  return { left: box.left, right: box.right, top: Math.round(box.top), bottom: box.bottom, spill: button.scrollWidth - button.clientWidth };
});

for (const [locale, [reportsTab, membersTab]] of Object.entries(PERIOD_TABS)) for (const width of [360, 390]) {
  test.describe(`period buttons ${locale} ${width}px`, () => {
    test.use({ locale });
    test(`the reports' buttons never overlap or spill; the members' keep one row`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/admin.html");
      await openTab(page, reportsTab);
      const buttons = page.locator(".report-range .report-presets button");
      await expect(buttons).toHaveCount(5);
      const boxes = await buttons.evaluateAll(rowsOf);
      for (const box of boxes) { expect(box.spill).toBeLessThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(width); }
      for (let a = 0; a < boxes.length; a += 1) for (let b = a + 1; b < boxes.length; b += 1) {
        const x = boxes[a].left < boxes[b].right - 1 && boxes[b].left < boxes[a].right - 1;
        const y = boxes[a].top < boxes[b].bottom - 1 && boxes[b].top < boxes[a].bottom - 1;
        expect(x && y, `buttons ${a} and ${b} overlap`).toBe(false);
      }
      console.log(`reports ${locale} ${width}: rows=${new Set(boxes.map((box) => box.top)).size}`);
      // The members' overview keeps its three buttons on one row, as before.
      await openTab(page, membersTab);
      const stats = page.locator(".member-stats .report-presets button");
      await expect(stats).toHaveCount(3);
      const statBoxes = await stats.evaluateAll(rowsOf);
      // The labels stay inside their buttons, in every language.
      for (const box of statBoxes) expect(box.spill).toBeLessThanOrEqual(0);
      const tops = new Set(statBoxes.map((box) => box.top));
      console.log(`members ${locale} ${width}: rows=${tops.size}`);
      if (locale === "zh-CN") expect(tops.size).toBe(1);
    });
  });
}

const BILL_LABELS = { "zh-CN": "账单", "en-US": "Bills", "de-DE": "Belege" };
const bill = (id, no, over = {}) => ({
  id, receiptNo: no, cashRegisterId: "reg", type: "sale", table: "A3",
  lines: [{ kind: "item", name: "汤面", quantity: 2, unitPriceCents: 500, totalCents: 1000, vatSplit: [{ percent: 10, cents: 91 }] }],
  vat: [{ percent: 10, grossCents: 1000, netCents: 909, vatCents: 91 }],
  totalCents: 1000, payments: [{ type: "cash", amountCents: 1000 }],
  refersTo: null, refersToNo: null, reason: null, cancelledBy: null,
  fiscalStatus: "unsigned", staffRole: "manager", staffId: "s1", staffName: "阿花",
  createdAt: new Date().toISOString(), ...over
});

for (const locale of Object.keys(BILL_LABELS)) for (const width of [360, 390, 768, 1024, 1280]) {
  test.describe(`bill list ${locale} ${width}px`, () => {
    test.use({ locale });
    test("Details and Reprint are always reachable without sideways scrolling to find them", async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
      const receipts = [
        bill("r1", 1),
        bill("r2", 2, { staffName: "Maximiliane Schwarzenberger-Kowalczyk von und zu Hohenlohe-Waldenburg-Schillingsfürst der Dritte" }),
        bill("r3", 3, { type: "storno", refersTo: "r1", refersToNo: 1, reason: "x" }),
        bill("r4", 4, { cancelledBy: "r3" })
      ];
      await page.route("**/api/admin/receipts?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ receipts }) }));
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/admin.html");
      await page.getByRole("button", { name: BILL_LABELS[locale], exact: true }).click();
      const rows = page.locator(".orders-table tbody tr");
      await expect(rows).toHaveCount(4);
      const info = await page.evaluate(() => {
        const wrap = document.querySelector(".res-table-wrap");
        const table = document.querySelector(".orders-table");
        const buttons = [...document.querySelectorAll(".orders-table tbody tr:first-child button")].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; });
        const first = [...document.querySelectorAll(".orders-table tbody tr")].map((row) => row.firstElementChild.children.length);
        const edge = wrap.getBoundingClientRect().right;
        return { edge, wrap: wrap.clientWidth, table: table.scrollWidth, buttons, first, page: document.documentElement.scrollWidth <= window.innerWidth };
      });
      console.log(`bills ${locale} ${width}: wrap=${info.wrap} table=${info.table} buttons=${JSON.stringify(info.buttons)}`);
      expect(info.page).toBe(true);
      for (const [, right] of info.buttons) expect(right, "button inside the wrapper").toBeLessThanOrEqual(info.edge + 1);
      // The number and its Storno / cancelled tag are one item, so the card's first line stays aligned.
      for (const count of info.first) expect(count).toBe(1);
    });
  });
}

test("the bill detail names the order numbers its lines came from", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  const receipts = [bill("r1", 1, { orderNos: ["261202-AB12C", "261202-DE34F"] }), bill("r2", 2)];
  await page.route("**/api/admin/receipts?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ receipts }) }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin.html");
  await openTab(page, "账单");
  const rows = page.locator(".orders-table tbody tr");
  await rows.nth(0).getByRole("button", { name: "明细" }).click();
  await expect(page.locator("#ordersRecord .orders-detail-head")).toContainText("订单号 #261202-AB12C, #261202-DE34F");
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await rows.nth(1).getByRole("button", { name: "明细" }).click();
  await expect(page.locator("#ordersRecord .orders-detail-head")).not.toContainText("订单号");
  // Twelve orders, on the narrowest screen: three shown and a count, on a line of their own, no number broken in two.
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await page.setViewportSize({ width: 360, height: 800 });
  const many = Array.from({ length: 12 }, (_, index) => `261202-A${String(index).padStart(4, "0")}`);
  receipts[1].orderNos = many;
  await openTab(page, "账单");
  await page.reload();
  await openTab(page, "账单");
  await rows.nth(1).getByRole("button", { name: "明细" }).click();
  const line = page.locator("#ordersRecord .orders-detail-orders");
  await expect(line).toContainText("等 9 个");
  const shape = await line.evaluate((el) => {
    const parts = [...el.querySelectorAll(".orders-order-no")].map((part) => new Set([...part.getClientRects()].map((r) => Math.round(r.top))).size);
    const small = el.previousElementSibling;
    return { block: getComputedStyle(el).display, parts, below: el.getBoundingClientRect().top >= small.getBoundingClientRect().bottom - 1, lines: Math.round(el.getBoundingClientRect().height / (parseFloat(getComputedStyle(el).fontSize) * 1.4)) };
  });
  expect(shape.block).toBe("block");
  expect(shape.below).toBe(true);
  for (const rects of shape.parts) expect(rects, "an order number is never split over two lines").toBe(1);
  expect(shape.lines).toBeLessThanOrEqual(3);
  // Exactly four are all shown; only more than four fold.
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  receipts[1].orderNos = many.slice(0, 4);
  await page.reload();
  await openTab(page, "账单");
  await rows.nth(1).getByRole("button", { name: "明细" }).click();
  await expect(page.locator("#ordersRecord .orders-detail-orders")).toContainText(`#${many[3]}`);
  await expect(page.locator("#ordersRecord .orders-detail-orders")).not.toContainText("等");
});

const MORE_COPY = { "zh-CN": ["会员", "更多", "导出数据", "删除账户"], "en-US": ["Members", "More", "Export data", "Delete account"], "de-DE": ["Mitglieder", "Mehr", "Daten exportieren", "Konto löschen"] };
for (const [locale, [tab, more, exportName, deleteName]] of Object.entries(MORE_COPY)) {
  test.describe(`member row menu ${locale}`, () => {
    test.use({ locale });
    test("the delete button waits in the row's More menu, behind its typed confirmation", async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
      await page.route("**/api/admin/customers?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ customers: [{ id: "c1", email: "guest@example.at", name: "Gast", points: 12, createdAt: new Date().toISOString(), balanceCents: 500 }] }) }));
      await page.route("**/api/admin/reports/members?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ report: { from: "2026-12-01", to: "2026-12-02", timeZone: "Europe/Vienna", members: { total: 1, new: 0, active: 0 }, balance: { outstandingCents: 500, topUpCents: 0, bonusCents: 0, spentCents: 0 }, points: { outstanding: 12, earned: 0, redeemed: 0 }, repeat: { buyers: 0, repeatBuyers: 0, ratePct: 0 }, topBalance: [], topPoints: [] } }) }));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/admin.html");
      await openTab(page, tab);
      const row = page.locator("[data-customer='guest@example.at']");
      await expect(row).toBeVisible();
      // Not on the row itself any more.
      await expect(row.getByRole("button", { name: deleteName })).toHaveCount(0);
      await row.getByRole("button", { name: new RegExp(`^${more}`) }).click();
      const menu = row.getByRole("menu");
      await expect(menu.getByRole("menuitem", { name: exportName })).toBeVisible();
      const box = await menu.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= 390, "the menu is inside the screen").toBe(true);
      // The menu's first item has the focus; the arrow keys walk the items.
      await expect(menu.getByRole("menuitem", { name: exportName })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem", { name: deleteName })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem", { name: exportName })).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(menu.getByRole("menuitem", { name: deleteName })).toBeFocused();
      // Escape closes it and hands the focus back to the button that opened it.
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(row.getByRole("button", { name: new RegExp(`^${more}`) })).toBeFocused();
      await row.getByRole("button", { name: new RegExp(`^${more}`) }).click();
      // A touch target of 44px, with the button itself no thicker than its neighbours.
      const hit = await row.getByRole("menuitem", { name: deleteName }).evaluate((item) => {
        const strip = getComputedStyle(item, "::after");
        return item.getBoundingClientRect().height + parseFloat(strip.top) * -2;
      });
      expect(hit).toBeGreaterThanOrEqual(43.5);
      // Choosing Export closes the menu and leaves the focus on the button, not at the top of the page.
      await page.route("**/api/admin/customers/c1/export", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ customer: { id: "c1" } }) }));
      await row.getByRole("menuitem", { name: exportName }).click();
      await expect(menu).toHaveCount(0);
      await expect(row.getByRole("button", { name: new RegExp(`^${more}`) })).toBeFocused();
      await row.getByRole("button", { name: new RegExp(`^${more}`) }).click();
      await row.getByRole("menuitem", { name: deleteName }).click();
      // Still behind the typed confirmation: nothing is deleted by this tap.
      const dialog = page.getByRole("dialog", { name: deleteName });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: deleteName })).toBeDisabled();
      await dialog.getByRole("button", { name: /^(取消|Cancel|Abbrechen)$/ }).click();
      await expect(dialog).toHaveCount(0);
    });
  });
}

test("the members page is for the members; their rules are one tap away in the settings", async ({ page }) => {
  await openTab(page, "会员");
  await expect(page.locator("#membersPanel details")).toHaveCount(1);
  await page.getByRole("button", { name: /会员规则设置/ }).click();
  await expect(page.locator("#systemPanel")).toBeVisible();
  await expect(page.locator("#group-members")).toBeInViewport();
  for (const id of ["member-settings", "member-tiers", "member-points", "member-rewards", "member-birthday"]) await expect(page.locator(`#${id}-title`)).toBeVisible();
});

test("a failing members overview is asked for once, not again and again", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  test.setTimeout(60000);
  let asked = 0;
  await page.route("**/api/admin/reports/members?*", (route) => { asked += 1; return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) }); });
  await page.route("**/api/admin/customers?*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ customers: [] }) }));
  await page.goto("/admin.html");
  await openTab(page, "会员");
  await expect.poll(() => asked).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(2500);
  expect(asked).toBeLessThanOrEqual(2);
  // One failure, one notice: the toast is up exactly once and says so.
  await expect(page.locator("#adminToast.error.show")).toHaveCount(1);
  // The failure does not retry by itself (known); picking another period asks again, and once the API is back it loads.
  await page.unroute("**/api/admin/reports/members?*");
  const ok = { report: { from: "2026-12-01", to: "2026-12-02", timeZone: "Europe/Vienna", members: { total: 1, new: 0, active: 0 }, balance: { outstandingCents: 500, topUpCents: 0, bonusCents: 0, spentCents: 0 }, points: { outstanding: 12, earned: 0, redeemed: 0 }, repeat: { buyers: 0, repeatBuyers: 0, ratePct: 0 }, topBalance: [], topPoints: [] } };
  let recovered = 0;
  await page.route("**/api/admin/reports/members?*", (route) => { recovered += 1; return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ok) }); });
  await page.locator("#member-stats-title").click();
  await page.locator(".member-stats .report-presets button").nth(0).click();
  await expect.poll(() => recovered).toBeGreaterThanOrEqual(1);
  await expect(page.locator(".member-stats .report-tile").first()).toBeVisible();
  expect(recovered).toBeLessThanOrEqual(2);
  // The same for the system page, whose staff list loads on open.
  let staff = 0;
  await page.route("**/api/admin/staff", (route) => { staff += 1; return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) }); });
  await openTab(page, "设置");
  await page.waitForTimeout(2500);
  expect(staff).toBeLessThanOrEqual(3);
});

test("出单顺序: a category is given a course on the kitchen ticket and it is saved; none takes it away", async ({ page }) => {
  appSettings.printCourses = {};
  if (process.env.WIDTH) await page.setViewportSize({ width: Number(process.env.WIDTH), height: 800 });
  const saves = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/admin/settings") && request.method() === "PUT") saves.push(request.postDataJSON());
  });
  await page.reload();
  await openTab(page, "设置");
  const card = page.locator(".settings-card", { has: page.getByRole("heading", { name: "出单顺序", exact: true }) });
  const main = card.locator(`li[data-category="${mainCategory}"]`);
  await main.getByRole("button", { name: "第2道" }).click();
  await expect.poll(() => saves.at(-1)).toEqual({ printCourses: { [mainCategory]: 2 } });
  await expect(main.getByRole("button", { name: "第2道" })).toHaveAttribute("aria-pressed", "true");
  await main.getByRole("button", { name: "不设" }).click();
  await expect.poll(() => saves.at(-1)).toEqual({ printCourses: {} });
  if (process.env.SHOTS) {
    await card.scrollIntoViewIfNeeded();
    await card.screenshot({ path: `${process.env.SHOTS}/zh-${page.viewportSize().width}.png` });
    await page.locator(".admin-languages button").nth(2).click({ force: true });
    const deCard = page.locator(".settings-card", { has: page.getByRole("heading", { name: "Bon-Reihenfolge", exact: true }) });
    await deCard.scrollIntoViewIfNeeded();
    await deCard.screenshot({ path: `${process.env.SHOTS}/de-${page.viewportSize().width}.png` });
  }
});

test("scan Wi-Fi printers and add a discovered printer directly to a station queue", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "android-phone-portrait", "one phone is enough");
  let discoverCalls = 0;
  let printers = [];
  let discovered = [];
  const created = [];
  await page.route("**/api/admin/printers/discover", (route) => {
    discoverCalls += 1;
    discovered = [{ bridgeId: "b1", address: "192.168.1.99", port: 9100, escpos: true, foundAt: new Date().toISOString() }];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  await page.route("**/api/admin/printers", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      created.push(body);
      const saved = { id: "printer-99", ...body };
      printers = [...printers, saved];
      discovered = [];
      return route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ printer: saved }) });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        printers,
        bridges: [{ id: "b1", name: "POS-PC", version: "3", lastSeenAt: new Date().toISOString(), printers: [] }],
        queue: { waiting: 0, failed: 0 },
        discovered
      })
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin.html");
  await openTab(page, "打印");

  const scanButton = page.getByRole("button", { name: /扫描 WiFi 打印机/ });
  await expect(scanButton).toBeEnabled();
  await scanButton.click();
  await expect.poll(() => discoverCalls).toBe(1);

  const row = page.locator(".discovered-row", { hasText: "192.168.1.99:9100" });
  await expect(row).toBeVisible();
  await row.locator("select").selectOption("bar");
  await row.getByRole("button", { name: "加入队列", exact: true }).click();

  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({ address: "192.168.1.99", port: 9100, role: "bar", enabled: true, transport: "lan" });
  await expect(page.locator(".printer-row", { hasText: "192.168.1.99:9100" })).toBeVisible();
});

test("the owner's login that is kept to the platform page shows 总控 and nothing of the restaurant", async ({ page }) => {
  const calls = [];
  page.on("request", (request) => { if (request.url().includes("/api/admin/")) calls.push(new URL(request.url()).pathname); });
  await page.unroute("**/api/admin/session");
  await page.route("**/api/admin/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ role: "manager", account: { id: "a1", login: "owner", name: "Owner", role: "owner", tenantId: "t_default", createdAt: "2026-01-01", platformOnly: true } }) }));
  await page.route("**/api/admin/tenants", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tenants: [{ id: "t_default", slug: "default", name: "Chiri Kitchen", status: "active", config: {}, stats: { orders24h: 0, salesCents24h: 0, ordersTotal: 0, lastOrderAt: null, products: 1, accounts: 2, guests: 0 } }] }) }));
  await page.goto("/admin.html");
  await expect(page.locator("#ownerPanel")).toBeVisible();
  await expect(page.locator(".admin-brand strong")).toHaveText("总控");
  // Nothing of the restaurant is asked for: it would all be refused.
  expect(calls.filter((path) => /products|printers|settings|orders|tables/.test(path))).toEqual([]);
  await expect(page.locator("#ownerPanel").getByText("店铺账户").first()).toBeVisible();
});

test("an invite link comes in a field that selects itself, with a copy button", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  await page.unroute("**/api/admin/session");
  await page.route("**/api/admin/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ role: "manager", account: { id: "a1", login: "owner", name: "Owner", role: "owner", tenantId: "t_default", createdAt: "2026-01-01", platformOnly: true } }) }));
  await page.route("**/api/admin/tenants", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tenants: [{ id: "t_default", slug: "default", name: "Chiri Kitchen", status: "active", config: {}, stats: { orders24h: 0, salesCents24h: 0, ordersTotal: 0, lastOrderAt: null, products: 1, accounts: 2, guests: 0 } }] }) }));
  await page.route("**/api/account/invite", (route) => route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ account: { id: "a2" }, inviteUrl: "https://example.test/set-password?token=abc123", token: "abc123" }) }));
  await page.goto("/admin.html");
  await page.locator("#ownerPanel").getByRole("button", { name: "店铺账户" }).first().click();
  await page.locator("#ownerPanel input[name=login]").fill("chiri");
  await page.getByRole("button", { name: "生成邀请链接" }).click();
  const field = page.locator("#ownerPanel input[readonly]").first();
  await expect(field).toHaveValue("https://example.test/set-password?token=abc123");
  await page.getByRole("button", { name: "复制链接" }).first().click();
  await expect(page.locator("#adminToast")).toContainText("已复制");
});

test("the owner resets a restaurant account's password, and can look at what is being typed", async ({ page }) => {
  let sent = null;
  await page.unroute("**/api/admin/session");
  await page.route("**/api/admin/session", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ role: "manager", account: { id: "a1", login: "owner", name: "Owner", role: "owner", tenantId: "t_default", createdAt: "2026-01-01", platformOnly: true } }) }));
  await page.route("**/api/admin/tenants", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ tenants: [{ id: "t_default", slug: "default", name: "Chiri Kitchen", status: "active", config: {}, stats: { orders24h: 0, salesCents24h: 0, ordersTotal: 0, lastOrderAt: null, products: 1, accounts: 2, guests: 0 } }] }) }));
  await page.route("**/api/admin/tenants/t_default/accounts", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ accounts: [
    { id: "a1", login: "owner", name: "Owner", role: "owner", status: "active", email: "", passwordSet: true },
    { id: "a2", login: "ck717", name: "ck717", role: "admin", status: "active", email: "", passwordSet: true }
  ] }) }));
  await page.route("**/api/admin/accounts/a2/password", (route) => { sent = route.request().postDataJSON(); return route.fulfill({ status: 200, contentType: "application/json", body: "{}" }); });
  await page.goto("/admin.html");
  await page.locator("#ownerPanel").getByRole("button", { name: "账户", exact: true }).click();
  await expect(page.getByText("owner", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "重设密码" }).first().click();
  const reset = page.locator("#ownerPanel form:has(h3)");
  const first = reset.locator("input[name=nextPassword]");
  await expect(first).toHaveAttribute("type", "password");
  await first.fill("brand-new-pass-1");
  await reset.locator("input[name=repeatPassword]").fill("brand-new-pass-1");
  await reset.getByRole("button", { name: "显示密码" }).first().click();
  await expect(first).toHaveAttribute("type", "text");
  await reset.getByRole("button", { name: "重设密码" }).click();
  await expect.poll(() => sent).toEqual({ password: "brand-new-pass-1" });
});
