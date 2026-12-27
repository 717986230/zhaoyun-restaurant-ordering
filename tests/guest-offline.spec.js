import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./support/test.js";

/**
 * A guest ordering at the table when the line fails, against the real Node
 * server: the answer to the order is lost (the server has it, the phone does
 * not), and the guest taps again; and the line drops before the order is
 * sent, the page is reloaded, and the cart is still there. Either way the
 * kitchen gets one order. Port of its own (guest.spec has 8788, the POS 8787 and 8789).
 */
const PROJECT = "android-phone-portrait";
const PORT = "8790";
const API = `http://127.0.0.1:${PORT}`;
const ADMIN = "guest-offline-admin-token";

test.describe.configure({ mode: "serial" });
test.use({ locale: "zh-CN" });

let server;
let directory;
let tableToken = "";
const admin = (request, method, url, data) => request[method](`${API}${url}`, { headers: { "x-admin-token": ADMIN }, ...(data ? { data } : {}) });

test.beforeAll(async ({ request }, testInfo) => {
  if (testInfo.project.name !== PROJECT) return;
  directory = mkdtempSync(path.join(tmpdir(), "zy-guest-offline-"));
  server = spawn(process.execPath, ["server/index.mjs"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT, ADMIN_TOKEN: ADMIN, DATABASE_PATH: path.join(directory, "db.sqlite"), UPLOAD_DIR: path.join(directory, "media"), NODE_ENV: "test" },
    stdio: "ignore"
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await request.get(`${API}/api/health`)).ok()) break; } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect((await admin(request, "put", "/api/admin/settings", {
    menuLanguages: ["zh", "en", "de"],
    customerAccounts: true,
    guestOrdering: { enabled: true, dineIn: true, pickup: false, requireOpenTable: true, minIntervalSeconds: 0 }
  })).ok()).toBe(true);
  tableToken = (await (await admin(request, "post", "/api/admin/tables", { table: "G7" })).json()).table.token;
  expect((await admin(request, "post", "/api/admin/tables/G7/ordering", { open: true })).ok()).toBe(true);
});

test.afterAll(() => {
  server?.kill();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test("a guest's order whose answer was lost is one order when sent again; a reload keeps the cart", async ({ page, context, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one phone is enough against one server");
  await page.addInitScript((base) => {
    localStorage.setItem("zy_api_base", base);
    sessionStorage.setItem("zy_first_look", "1");
  }, API);
  await page.goto(`/?table=G7&k=${tableToken}`);
  await expect(page.locator(".dish-card").first()).toBeVisible();
  await page.locator(".dish-card").first().locator(".quick-add").click();
  await page.locator("#cartBar").click();
  await page.locator("#placeOrder").click();
  const sheet = page.locator("#accountSheet");
  await sheet.getByRole("tab", { name: "注册" }).click();
  await sheet.locator("input[name=email]").fill("offline@example.com");
  await sheet.locator("input[name=password]").fill("dumplings-7");
  await sheet.locator("input[name=password-repeat]").fill("dumplings-7");
  await sheet.locator("button[type=submit]").click();
  await expect(page.locator("#cartSheet .cart-line")).toHaveCount(1);

  // The order reaches the server; the answer never reaches the phone.
  let posts = 0;
  let lose = true;
  await page.route("**/api/guest/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts += 1;
    if (!lose) return route.continue();
    await route.fetch();
    return route.abort("failed");
  });
  await page.locator("#placeOrder").click();
  await expect(page.locator("#cartSheet .cart-error")).toBeVisible();
  // The cart is kept, and says so rather than looking sent.
  await expect(page.locator("#cartSheet .cart-line")).toHaveCount(1);
  await expect(page.locator("#ordersSheet .my-order")).toHaveCount(0);

  // The guest taps again: the same order comes back, not a second.
  lose = false;
  await page.locator("#placeOrder").click();
  await expect(page.locator("#ordersSheet .my-order")).toHaveCount(1);
  expect(posts).toBe(2);
  const orders = async () => (await (await admin(request, "get", "/api/orders")).json()).orders.filter((order) => order.table === "G7");
  expect(await orders()).toHaveLength(1);

  // The line is down before sending: nothing arrives; after a reload the cart is still there.
  await page.locator("#ordersSheet .sheet-close").click();
  await page.locator(".dish-card").nth(1).locator(".quick-add").click();
  await page.locator("#cartBar").click();
  await context.setOffline(true);
  await page.locator("#placeOrder").click();
  await expect(page.locator("#cartSheet .cart-error")).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await expect(page.locator("#cartBar")).toBeVisible();
  await page.locator("#cartBar").click();
  await expect(page.locator("#cartSheet .cart-line")).toHaveCount(1);
  await page.locator("#placeOrder").click();
  await expect(page.locator("#ordersSheet .my-order")).toHaveCount(2);
  expect(await orders()).toHaveLength(2);
});
