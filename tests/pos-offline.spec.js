import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./support/test.js";

/**
 * The POS when an answer is lost: the request reaches the real Node server,
 * but the page never hears back (the Wi-Fi dropped at that moment). The order
 * waits in the outbox and goes out again with the same id, so it lands once;
 * a payment tapped again after a lost answer is the same receipt; and the
 * outbox, however many things ask it to flush at once, sends each order once.
 * Runs on its own server port, beside pos.spec.js's.
 */
const PROJECT = "android-tablet-landscape";
const PORT = 8788;
const API = `http://127.0.0.1:${PORT}`;
const ADMIN = "pos-offline-admin-token";
const LOGIN = "zhaoyun";
const PASSWORD = "chef-password";

test.describe.configure({ mode: "serial" });
test.use({ locale: "zh-CN" });

let server;
let directory;
const admin = (request, method, url, data) => request[method](`${API}${url}`, { headers: { "x-admin-token": ADMIN }, ...(data ? { data } : {}) });

test.beforeAll(async ({ request }, testInfo) => {
  if (testInfo.project.name !== PROJECT) return;
  directory = mkdtempSync(path.join(tmpdir(), "zy-pos-offline-"));
  server = spawn(process.execPath, ["server/index.mjs"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(PORT), ADMIN_TOKEN: ADMIN, DATABASE_PATH: path.join(directory, "db.sqlite"), UPLOAD_DIR: path.join(directory, "media"), NODE_ENV: "test" },
    stdio: "ignore"
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await request.get(`${API}/api/health`)).ok()) break; } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect((await request.post(`${API}/api/account/register`, { data: { login: LOGIN, name: "Chef", password: PASSWORD } })).status()).toBe(201);
  expect((await admin(request, "post", "/api/admin/staff", { name: "Li", pin: "1234", role: "staff" })).ok()).toBe(true);
});

test.afterAll(() => {
  server?.kill();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

test("an order whose answer was lost lands once, and a payment tapped again is one receipt", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const dish = (await (await request.get(`${API}/api/catalog`)).json()).products.find((product) => product.kind === "food" && !product.bundleItems?.length);
  await page.addInitScript((base) => localStorage.setItem("zy_api_base", base), API);
  await page.goto("/pos.html");
  await page.getByLabel("账户名").fill(LOGIN);
  await page.getByLabel("账户密码").fill(PASSWORD);
  await page.getByRole("button", { name: "配对" }).click();
  await page.getByLabel("用户名").fill("Li");
  const pin = page.locator('input[name="pin"]');
  if (await pin.isVisible()) await pin.fill("1234");
  await page.getByRole("button", { name: "OK" }).click();
  await expect(page.locator(".pos-who")).toContainText("Li");
  await page.getByLabel("打开桌号").fill("9");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await expect(page.locator(".pos-ticket h1")).toHaveText("桌 9");

  // The answer to the order is lost: the server has it, the page does not know.
  let orderPosts = 0;
  let loseAnswers = true;
  await page.route("**/api/pos/orders", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    orderPosts += 1;
    if (!loseAnswers) return route.continue();
    await route.fetch();
    return route.abort("failed");
  });
  await page.locator(`.pos-dishes button[data-sku="${dish.sku}"]`).click();
  const options = page.getByRole("dialog", { name: "请选择" });
  if (await options.isVisible()) await options.getByRole("button", { name: "加入" }).click();
  await page.getByRole("button", { name: "送厨" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已离线保存");
  const billOf = async () => (await (await admin(request, "get", "/api/admin/tables/9/bill")).json()).bill;
  const quantity = (bill) => bill.items.reduce((sum, item) => sum + item.qty, 0);
  expect(quantity(await billOf())).toBe(1);

  // Back online, and everything that can ask the outbox to flush does so at once.
  loseAnswers = false;
  orderPosts = 0;
  await page.evaluate(() => { for (let i = 0; i < 5; i += 1) window.dispatchEvent(new Event("online")); });
  await expect(page.locator(".pos-toast")).toContainText("已补发");
  expect(orderPosts).toBe(1);
  expect(quantity(await billOf())).toBe(1);

  // Paying: the answer is lost, the cashier taps again — one receipt.
  let checkoutPosts = 0;
  let loseReceipt = true;
  await page.route("**/api/admin/checkout", async (route) => {
    checkoutPosts += 1;
    if (!loseReceipt) return route.continue();
    loseReceipt = false;
    await route.fetch();
    return route.abort("failed");
  });
  await page.getByRole("button", { name: "结账" }).click();
  await page.getByRole("button", { name: "+ 银行卡" }).click();
  await page.getByRole("button", { name: "收款并开小票" }).click();
  await expect(page.locator(".pos-toast")).toContainText("断网");
  await page.getByRole("button", { name: "收款并开小票" }).click().catch(() => undefined);
  await expect.poll(async () => (await (await admin(request, "get", "/api/admin/receipts?limit=10")).json()).receipts.length).toBe(1);
  expect(checkoutPosts).toBeGreaterThanOrEqual(1);
});
