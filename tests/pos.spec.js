import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "./support/test.js";

/**
 * The POS against the real Node server, not stubs: pairing, a waiter's PIN,
 * ordering by dish number, the kitchen, paying separately and then together,
 * the table lock between two devices, a takeaway with its discount, and the
 * waiter's settlement. One project runs it; the rest of the matrix is the
 * other specs' job, and one server on the API port is all there can be.
 */
const PROJECT = "android-tablet-landscape";
const API = "http://127.0.0.1:8787";
const ADMIN = "pos-e2e-admin-token";
const LOGIN = "zhaoyun";
const PASSWORD = "chef-password";

test.describe.configure({ mode: "serial" });
test.use({ locale: "zh-CN" });

let server;
let directory;
const admin = (request, method, url, data) => request[method](`${API}${url}`, { headers: { "x-admin-token": ADMIN }, ...(data ? { data } : {}) });

test.beforeAll(async ({ request }, testInfo) => {
  if (testInfo.project.name !== PROJECT) return;
  directory = mkdtempSync(path.join(tmpdir(), "zy-pos-e2e-"));
  server = spawn(process.execPath, ["server/index.mjs"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: "8787", ADMIN_TOKEN: ADMIN, DATABASE_PATH: path.join(directory, "db.sqlite"), UPLOAD_DIR: path.join(directory, "media"), NODE_ENV: "test" },
    stdio: "ignore"
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { if ((await request.get(`${API}/api/health`)).ok()) break; } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect((await request.post(`${API}/api/account/register`, { data: { login: LOGIN, name: "Chef", password: PASSWORD } })).status()).toBe(201);
  for (const [name, pin, role] of [["Li", "1234", "staff"], ["Wang", "9876", "manager"]]) {
    expect((await admin(request, "post", "/api/admin/staff", { name, pin, role })).ok()).toBe(true);
  }
  // Bookings checked in by hand here: none goes missed by itself while the tests run late in the day.
  expect((await admin(request, "put", "/api/admin/settings", { takeawayDiscountPercent: 10, showOrdering: true, reservations: { noShowAfterMinutes: 0 } })).ok()).toBe(true);
});

test.afterAll(() => {
  server?.kill();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

/** A dish with options opens the options first; "加入" takes it as it comes. */
async function confirmOptions(page) {
  const dialog = page.getByRole("dialog", { name: "请选择" });
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "加入" }).click();
}

async function pairAndSignIn(page, device, name, pin) {
  await page.goto("/pos.html");
  await page.getByLabel("账户名").fill(LOGIN);
  await page.getByLabel("账户密码").fill(PASSWORD);
  if (device) {
    await page.getByText("高级设置", { exact: true }).click();
    await page.getByLabel(/设备名称/).fill(device);
  }
  await page.getByRole("button", { name: "配对" }).click();
  await page.getByLabel("用户名").fill(name);
  const pinInput = page.locator('input[name="pin"]');
  if (await pinInput.isVisible()) {
    await pinInput.fill(String(pin ?? ""));
  }
  await page.getByRole("button", { name: "OK" }).click();
  await expect(page.locator(".pos-who")).toContainText(name);
}

test("a waiter orders by number, the kitchen gets it, and the table pays separately, then together", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const products = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => !product.bundleItems?.length);
  const [first, second] = products.filter((product) => product.kind === "food");

  await pairAndSignIn(page, "Tablet counter", "Li", "1234");
  await page.getByLabel("打开桌号").fill("5");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await expect(page.locator(".pos-ticket h1")).toHaveText("桌 5");

  // By number, the way the menu is read out; and by tapping.
  await page.getByLabel("菜号 ×份数 / 搜索").fill(first.sku.toLowerCase());
  await page.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(page);
  await page.getByLabel("菜号 ×份数 / 搜索").fill(first.sku);
  await page.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(page);
  await page.locator(`.pos-dishes button[data-sku="${second.sku}"]`).click();
  await confirmOptions(page);
  await expect(page.locator(".pos-lines.new li")).toHaveCount(2);
  await expect(page.locator(".pos-lines.new li").first()).toContainText("2");
  // 已点份数: the dish shows a red count badge for the unsent order, before 送厨.
  await expect(page.locator(`.pos-dishes button[data-sku="${first.sku}"] .pos-dish-count`)).toHaveText("2");
  await expect(page.locator(`.pos-dishes button[data-sku="${second.sku}"] .pos-dish-count`)).toHaveText("1");
  await page.getByPlaceholder(/备注/).fill("少辣");
  await page.getByRole("button", { name: "送厨" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已送厨：3 道菜");
  await expect(page.locator(".pos-lines.sent li")).toHaveCount(2);
  // Once sent, the order empties and the badges clear.
  await expect(page.locator(".pos-dish-count")).toHaveCount(0);

  const jobs = (await (await admin(request, "get", "/api/admin/print-jobs?status=queued&limit=50")).json()).jobs;
  const ticket = jobs.find((job) => job.payload.table === "5");
  expect(ticket.payload.staffName).toBe("Li");
  expect(ticket.payload.note).toBe("少辣");
  expect(JSON.stringify(ticket.payload)).not.toContain("price");

  // Separately: the first guest pays one bowl in cash, with a 50 note.
  await page.getByRole("button", { name: "结账" }).click();
  await page.getByRole("button", { name: "分开结" }).click();
  await page.locator(".pos-lines.pay li", { hasText: first.names.zh }).getByRole("button", { name: "+" }).click();
  await expect(page.locator(".pos-total b")).toHaveText(new RegExp(first.price.toFixed(2).replace(".", "\\.")));
  await page.getByRole("button", { name: "+ 现金" }).click();
  await page.getByLabel("收到现金").fill("50");
  await expect(page.locator(".pos-change")).toContainText(`找零 €${(50 - first.price).toFixed(2)}`);
  await page.getByRole("button", { name: "收款并开小票" }).click();
  await expect(page.locator(".pos-toast")).toContainText(`找零 €${(50 - first.price).toFixed(2)}`);
  await expect(page.locator(".pos-lines.pay li", { hasText: first.names.zh })).toContainText("0/1");

  // Together: the rest by card; the table is paid and the floor shows it free.
  await page.getByRole("button", { name: "一起结" }).click();
  const rest = first.price + second.price;
  await expect(page.locator(".pos-total b")).toHaveText(new RegExp(rest.toFixed(2).replace(".", "\\.")));
  await page.getByRole("button", { name: "+ 银行卡" }).click();
  await page.getByRole("button", { name: "收款并开小票" }).click();
  await expect(page.locator(".pos-toast")).toContainText("桌 5 已结清");
  await expect(page.locator(".pos-floor")).toBeVisible();

  const receipts = (await (await admin(request, "get", "/api/admin/receipts?limit=10")).json()).receipts;
  expect(receipts.map((receipt) => receipt.staffName)).toEqual(["Li", "Li"]);
  expect(receipts[1].payments[0]).toMatchObject({ type: "cash", tenderedCents: 5000 });
});

test("a table moves to a free table, then merges onto an occupied one — each step tapped, not typed", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const products = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => !product.bundleItems?.length);
  const [first, second] = products.filter((product) => product.kind === "food");
  const bill = async (table) => (await (await admin(request, "get", `/api/admin/tables/${table}/bill`)).json()).bill;

  await pairAndSignIn(page, "Tablet move", "Li", "1234");
  const orderOn = async (table, dish) => {
    await page.getByLabel("打开桌号").fill(table);
    await page.getByRole("button", { name: "打开", exact: true }).click();
    await expect(page.locator(".pos-ticket h1")).toHaveText(`桌 ${table}`);
    await page.getByLabel("菜号 ×份数 / 搜索").fill(dish.sku);
    await page.getByLabel("菜号 ×份数 / 搜索").press("Enter");
    await confirmOptions(page);
    await page.getByRole("button", { name: "送厨" }).click();
    await expect(page.locator(".pos-toast")).toContainText("已送厨：1 道菜");
  };
  const backToFloor = async () => {
    await page.getByRole("button", { name: "← 返回" }).click();
    await expect(page.locator(".pos-floor")).toBeVisible();
  };

  // Two tables, each with its own bill.
  await orderOn("21", first);
  await backToFloor();
  await orderOn("22", second);
  expect((await bill("21")).items).toHaveLength(1);
  expect((await bill("22")).items).toHaveLength(1);

  // 换桌: table 22 moves to free table 1, tapped in the grid.
  await page.getByRole("button", { name: "转桌" }).click();
  const move = page.getByRole("dialog", { name: /桌 22 转到哪张桌/ });
  await expect(move).toBeVisible();
  await move.getByRole("button", { name: "1", exact: true }).click();
  await expect(page.locator(".pos-toast")).toContainText("已转到桌 1");
  await expect(page.locator(".pos-floor")).toBeVisible();
  expect((await bill("1")).items).toHaveLength(1);
  expect((await bill("22")).items).toHaveLength(0);

  // 并台: table 1 merges onto occupied table 21 — tapped, then confirmed.
  await page.getByLabel("打开桌号").fill("1");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await page.getByRole("button", { name: "转桌" }).click();
  const merge = page.getByRole("dialog", { name: /桌 1 转到哪张桌/ });
  await expect(merge.locator("h3", { hasText: "并台" })).toBeVisible();
  await merge.locator(".pos-move-grid").last().getByRole("button", { name: /^21/ }).click();
  await expect(merge.locator(".pos-merge-confirm")).toContainText(
    "并到桌 21？两桌账单会合并到一起。",
  );
  await merge.getByRole("button", { name: "确认并台" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已并到桌 21");
  await expect(page.locator(".pos-floor")).toBeVisible();
  expect((await bill("21")).items).toHaveLength(2);
  expect((await bill("1")).items).toHaveLength(0);

  // A typed number onto an occupied table is a merge too: it waits for the
  // same confirm instead of folding the bills together unasked.
  await orderOn("24", first);
  await page.getByRole("button", { name: "转桌" }).click();
  const typed = page.getByRole("dialog", { name: /桌 24 转到哪张桌/ });
  await typed.locator(".pos-move-other input").fill("21");
  await typed.getByRole("button", { name: "转桌", exact: true }).click();
  await expect(typed.locator(".pos-merge-confirm")).toContainText(
    "并到桌 21？两桌账单会合并到一起。",
  );
  await typed.locator(".pos-merge-confirm").getByRole("button", { name: "取消" }).click();
  await expect(typed.locator(".pos-merge-confirm")).toHaveCount(0);
  await typed.getByRole("button", { name: "取消" }).click();
  await expect(typed).toHaveCount(0);
  expect((await bill("24")).items).toHaveLength(1);
  expect((await bill("21")).items).toHaveLength(2);

  // Leave table 24 so its claim is released: the shared server carries state
  // between tests, and a table left locked here shows up as still open under
  // its waiter in the live-board test that follows.
  await backToFloor();
});

test("a merge onto a table another waiter holds is shown blocked, not offered", async ({ browser, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const products = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => !product.bundleItems?.length);
  const [first] = products.filter((product) => product.kind === "food");

  const wang = await browser.newPage({ locale: "zh-CN" });
  await pairAndSignIn(wang, "Tablet wang", "Wang", "9876");
  await wang.getByLabel("打开桌号").fill("27");
  await wang.getByRole("button", { name: "打开", exact: true }).click();
  await wang.getByLabel("菜号 ×份数 / 搜索").fill(first.sku);
  await wang.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(wang);
  await wang.getByRole("button", { name: "送厨" }).click();
  await expect(wang.locator(".pos-toast")).toContainText("已送厨");

  const li = await browser.newPage({ locale: "zh-CN" });
  await pairAndSignIn(li, "Tablet li", "Li", "1234");
  await li.getByLabel("打开桌号").fill("26");
  await li.getByRole("button", { name: "打开", exact: true }).click();
  await li.getByLabel("菜号 ×份数 / 搜索").fill(first.sku);
  await li.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(li);
  await li.getByRole("button", { name: "送厨" }).click();
  await expect(li.locator(".pos-toast")).toContainText("已送厨");

  await li.getByRole("button", { name: "转桌" }).click();
  const move = li.getByRole("dialog", { name: /桌 26 转到哪张桌/ });
  await expect(move.locator("h3", { hasText: "并台" })).toBeVisible();
  const target = move.getByRole("button", { name: /27/ });
  await expect(target).toBeDisabled();
  await expect(target).toContainText("Wang 正在操作");

  // Leave both tables so their claims are released: the shared server carries
  // state between tests, and a table left locked here would show up as still
  // open under its waiter in the live-board test that follows.
  await move.getByRole("button", { name: "取消" }).click();
  await li.getByRole("button", { name: "← 返回" }).click();
  await wang.getByRole("button", { name: "← 返回" }).click();
  await Promise.all([li.close(), wang.close()]);
});

test("点菜一次点多份：菜号×份数，规格弹窗带份数", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const products = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => !product.bundleItems?.length);
  const [first] = products.filter((product) => product.kind === "food");

  // The unsent-order guard asks to confirm leaving; accept it at the end.
  await page.addLocatorHandler(page.getByRole("alertdialog"), async (box) => { await box.getByRole("button").last().click(); });
  await pairAndSignIn(page, "Tablet qty", "Li", "1234");
  await page.getByLabel("打开桌号").fill("6");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await expect(page.locator(".pos-ticket h1")).toHaveText("桌 6");

  // 菜号×份数：一次点 3 份，不用点三次。规格弹窗里份数也带过去。
  // (Client-side only: no 送厨/结账, so the shared server's receipt journal
  // that a later test checks is left exactly as it was.)
  await page.getByLabel("菜号 ×份数 / 搜索").fill(`${first.sku}*3`);
  await page.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(page);
  await expect(page.locator(".pos-lines.new li")).toHaveCount(1);
  await expect(page.locator(".pos-lines.new li").first().locator(".pos-stepper b")).toHaveText("3");
  await expect(page.locator(`.pos-dishes button[data-sku="${first.sku}"] .pos-dish-count`)).toHaveText("3");

  // Leave the table so its claim is released and no order is left on the server.
  await page.getByRole("button", { name: "← 返回" }).click();
  await expect(page.locator(".pos-floor")).toBeVisible();
});

test("逐菜备注：给单道菜写备注，备注跟着这一行", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const products = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => !product.bundleItems?.length);
  const [first] = products.filter((product) => product.kind === "food");

  await page.addLocatorHandler(page.getByRole("alertdialog"), async (box) => { await box.getByRole("button").last().click(); });
  await pairAndSignIn(page, "Tablet note", "Li", "1234");
  await page.getByLabel("打开桌号").fill("7");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await expect(page.locator(".pos-ticket h1")).toHaveText("桌 7");

  // Client-side only: add a dish, write its note, never 送厨 — the shared
  // server's receipt journal a later test checks stays as it was.
  await page.getByLabel("菜号 ×份数 / 搜索").fill(first.sku);
  await page.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(page);
  const line = page.locator(".pos-lines.new li").first();
  await line.getByRole("button", { name: "这道菜的备注" }).click();
  await line.getByPlaceholder(/这道菜备注/).fill("少盐 免辣");
  await expect(line.locator(".pos-line-note")).toContainText("少盐 免辣");

  await page.getByRole("button", { name: "← 返回" }).click();
  await expect(page.locator(".pos-floor")).toBeVisible();
});

test("等叫：点菜时把一道菜标成等叫", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const products = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => !product.bundleItems?.length);
  const [first] = products.filter((product) => product.kind === "food");

  await page.addLocatorHandler(page.getByRole("alertdialog"), async (box) => { await box.getByRole("button").last().click(); });
  await pairAndSignIn(page, "Tablet hold", "Li", "1234");
  await page.getByLabel("打开桌号").fill("10");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await expect(page.locator(".pos-ticket h1")).toHaveText("桌 10");

  // Client-side only: add a dish, mark it 等叫, never 送厨 — the shared server's
  // receipt journal and the live-ordering test stay untouched.
  await page.getByLabel("菜号 ×份数 / 搜索").fill(first.sku);
  await page.getByLabel("菜号 ×份数 / 搜索").press("Enter");
  await confirmOptions(page);
  const line = page.locator(".pos-lines.new li").first();
  await line.getByRole("button", { name: "等叫" }).click();
  await expect(line.locator(".pos-line-hold")).toContainText("等叫");
  // Tapping again clears it.
  await line.getByRole("button", { name: "等叫" }).click();
  await expect(line.locator(".pos-line-hold")).toHaveCount(0);

  await page.getByRole("button", { name: "← 返回" }).click();
  await expect(page.locator(".pos-floor")).toBeVisible();
});

test("a table open on one device is locked to it; the manager may take it over", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const counterCtx = await browser.newContext({ locale: "zh-CN" });
  const phoneCtx = await browser.newContext({ locale: "zh-CN" });
  const counter = await counterCtx.newPage();
  const phone = await phoneCtx.newPage();
  await pairAndSignIn(counter, "Tablet A", "Li", "1234");
  await pairAndSignIn(phone, "Phone B", "Wang", "9876");

  await counter.getByLabel("打开桌号").fill("8");
  await counter.getByRole("button", { name: "打开", exact: true }).click();
  await expect(counter.locator(".pos-ticket h1")).toHaveText("桌 8");

  // Wang is the manager: asked first, and refusing leaves Li's table alone.
  const forceBox = phone.getByRole("alertdialog");
  const answerForce = async (accept) => { await expect(forceBox).toBeVisible(); await forceBox.getByRole("button").nth(accept ? 1 : 0).click(); };
  await phone.getByLabel("打开桌号").fill("8");
  await phone.getByRole("button", { name: "打开", exact: true }).click();
  await answerForce(false);
  await expect(phone.locator(".pos-toast")).toContainText("Li");
  await expect(phone.locator(".pos-floor")).toBeVisible();

  await phone.getByRole("button", { name: "打开", exact: true }).click();
  await answerForce(true);
  await expect(phone.locator(".pos-ticket h1")).toHaveText("桌 8");
  await counterCtx.close();
  await phoneCtx.close();
});

test("a waiter signing in on a second device replaces the old session and releases their table lock", async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const tabletCtx = await browser.newContext({ locale: "zh-CN" });
  const phoneCtx = await browser.newContext({ locale: "zh-CN" });
  const tablet = await tabletCtx.newPage();
  const phone = await phoneCtx.newPage();
  await pairAndSignIn(tablet, "Tablet L", "Li", "1234");
  await tablet.getByLabel("打开桌号").fill("5");
  await tablet.getByRole("button", { name: "打开", exact: true }).click();
  await expect(tablet.locator(".pos-ticket h1")).toHaveText("桌 5");

  // Li signs in on the phone: the old tablet session is kicked and table 5 is freed for the phone.
  await pairAndSignIn(phone, "Phone L", "Li", "1234");
  const five = phone.locator(".pos-table[data-table='5']");
  await expect(five).not.toHaveClass(/claimed/);
  await five.click();
  await expect(phone.locator(".pos-ticket h1")).toHaveText("桌 5");
  // The displaced tablet gets 401 either in the background or on its next action and returns to sign-in.
  if (!(await tablet.locator(".pos-signin").isVisible())) {
    await Promise.race([
      tablet.getByRole("button", { name: "← 返回" }).click().catch(() => {}),
      tablet.locator(".pos-signin").waitFor({ state: "visible" }),
    ]);
  }
  await expect(tablet.locator(".pos-signin")).toBeVisible({ timeout: 10_000 });
  await phone.getByRole("button", { name: "← 返回" }).click();
  await expect(phone.locator(".pos-floor")).toBeVisible();
  await tabletCtx.close();
  await phoneCtx.close();
});

test("a guest's call is on the waiter's floor at once, and gone once they deal with it", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  await pairAndSignIn(page, "Tablet call", "Li", "1234");
  const call = await request.post(`${API}/api/service-requests`, { data: { table: "6", type: "water" } });
  expect(call.status()).toBe(201);

  await expect(page.locator(".pos-calls")).toHaveCount(0); // not on the table page
  await expect(page.locator(".pos-tab-count")).toHaveText("1");
  await page.locator("#posTabTasks").click();
  const calls = page.locator(".pos-calls");
  await expect(calls).toContainText("桌 6");
  await expect(calls).toContainText("加水");
  // The table number jumps to that table.
  await calls.getByRole("button", { name: "桌 6" }).click();
  await expect(page.locator("#posTabTasks")).toHaveCount(0);
  await page.getByRole("button", { name: /返回/ }).first().click();
  await expect(page.locator("#posTabTasks")).toBeVisible();
  // The table page itself carries no task lists.
  await expect(page.locator(".pos-calls, .pos-bookings")).toHaveCount(0);
  await page.locator("#posTabTasks").click();
  await calls.getByRole("button", { name: "已处理" }).click();
  await expect(calls).toHaveCount(0);
});

test("a booking is checked in at the door by its number: seated at its table, or at the one the waiter gives", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const { today } = await (await admin(request, "get", "/api/admin/reservations")).json();
  const book = async (data) => (await (await admin(request, "post", "/api/admin/reservations", { date: today, party: 2, phone: "0660 1112233", ...data })).json()).reservation;
  const gruber = await book({ time: "23:00", name: "Fam. Gruber", party: 4, table: "7" });
  const novak = await book({ time: "23:30", name: "Novak" });

  await pairAndSignIn(page, "Tablet door", "Li", "1234");
  await page.locator("#posTabTasks").click();
  const bookings = page.locator(".pos-bookings");
  await expect(bookings).toContainText("Fam. Gruber");
  const toast = page.locator(".pos-toast");

  // The QR code holds "ZYRES:" and the number; typed, the number alone does.
  await page.locator("#posScanBooking").click();
  const scanner = page.getByRole("dialog", { name: "扫码核销" });
  await expect(scanner).toBeVisible();
  await scanner.locator("#posScanReference").fill(gruber.reference.toLowerCase());
  await scanner.getByRole("button", { name: "核销", exact: true }).click();
  await expect(scanner).toHaveCount(0);
  await expect(toast).toHaveText(`已核销：Fam. Gruber · 4 位 · 桌 7`);
  await expect(bookings.locator(`[data-booking="${gruber.reference}"]`)).toHaveAttribute("data-status", "seated");

  // Twice is said, not done again; a number that is not today's is said too.
  await page.locator("#posScanBooking").click();
  await scanner.locator("#posScanReference").fill(gruber.reference);
  await scanner.locator("#posScanReference").press("Enter");
  await expect(toast).toHaveText("Fam. Gruber 已经入座了");
  await page.locator("#posScanBooking").click();
  await scanner.locator("#posScanReference").fill("ZZZZ99");
  await scanner.locator("#posScanReference").press("Enter");
  await expect(toast).toHaveText("今天没有这个预约：ZZZZ99");

  // No table booked: the waiter is shown the free tables (or types one) to seat them at.
  await page.locator("#posScanBooking").click();
  await scanner.locator("#posScanReference").fill(`ZYRES:${novak.reference}`);
  await scanner.locator("#posScanReference").press("Enter");
  const seat = page.getByRole("dialog", { name: /入座到哪张桌/ });
  await expect(seat).toBeVisible();
  await seat.locator(".pos-move-other input").fill("8");
  await seat.getByRole("button", { name: "入座", exact: true }).click();
  await expect(toast).toHaveText("已核销：Novak · 2 位 · 桌 8");
  await expect(bookings.locator(`[data-booking="${novak.reference}"]`)).toHaveAttribute("data-status", "seated");

  // Escape closes it without a word.
  await page.locator("#posScanBooking").click();
  await expect(scanner).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(scanner).toHaveCount(0);
});

test("an order sent on one tablet shows at once on the other and on the admin board", async ({ browser, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const [dish] = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => product.kind === "food" && !product.bundleItems?.length);
  const counter = await browser.newPage({ locale: "zh-CN" });
  const phone = await browser.newPage({ locale: "zh-CN" });
  const office = await browser.newPage({ locale: "zh-CN" });
  await pairAndSignIn(counter, "Tablet live A", "Li", "1234");
  await pairAndSignIn(phone, "Phone live B", "Wang", "9876");
  const { token } = await (await request.post(`${API}/api/account/sign-in`, { data: { login: LOGIN, password: PASSWORD } })).json();
  await office.addInitScript((session) => sessionStorage.setItem("zy_admin_token", session), token);
  await office.goto("/admin.html");
  await office.getByRole("navigation", { name: "管理模块" }).getByRole("button", { name: "订单", exact: true }).click();
  await expect(phone.locator(".pos-live.on")).toBeVisible();
  await expect(office.locator(".admin-status.live")).toBeVisible();

  // Faster than any poll (8 s without the channel, 30 s with it): pushed.
  const LIVE = { timeout: 3000 };
  await counter.getByLabel("打开桌号").fill("9");
  await counter.getByRole("button", { name: "打开", exact: true }).click();
  await counter.locator(`.pos-dishes button[data-sku="${dish.sku}"]`).click();
  await confirmOptions(counter);
  await counter.getByRole("button", { name: "送厨" }).click();
  await expect(counter.locator(".pos-lines.sent li")).toHaveCount(1);

  await expect(phone.locator('.pos-table[data-table="9"]')).toContainText(dish.price.toFixed(2), LIVE);
  await expect(phone.locator('.pos-table[data-table="9"]')).toContainText("Li", LIVE);
  await expect(office.locator(".board-card", { hasText: "桌 9" })).toContainText(dish.names.zh, LIVE);
  await expect(office.locator(".board-card", { hasText: "桌 9" })).toContainText("· Li");

  // The room, as the manager sees it: who has table 9 open, and each waiter now.
  await office.getByRole("navigation", { name: "管理模块" }).getByRole("button", { name: "桌位", exact: true }).click();
  await expect(office.locator(".table-tile", { hasText: "桌 9" }).locator(".table-open-on")).toHaveText("🔒 Li 正在 POS 上操作");
  const li = office.locator('.staff-live-card[data-staff="Li"]');
  await expect(li).toHaveClass(/online/);
  await expect(li).toContainText("Tablet live A");
  await expect(li).toContainText("开着：9");
  // Li leaves the table: the manager's view follows without a reload.
  await counter.getByRole("button", { name: "← 返回" }).click();
  await expect(li).toContainText("没有开着的桌", LIVE);
  await Promise.all([counter.close(), phone.close(), office.close()]);
});

test("a takeaway gets a pickup number, its discount and a tip; the waiter settles; the drawer is counted", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const [dish] = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => product.kind === "food" && !product.bundleItems?.length);
  await pairAndSignIn(page, "Tablet takeaway", "Li", "1234");

  // The shift starts with the drawer opened on its float.
  await page.getByRole("button", { name: "记录与结算" }).click();
  const drawer = page.locator(".pos-drawer");
  await expect(drawer).toContainText("钱箱还没开班");
  await drawer.getByLabel("备用金").fill("150");
  await drawer.getByRole("button", { name: "开班" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已开班");
  await expect(drawer.locator('[data-figure="expected"]')).toContainText("150.00");
  await page.getByRole("button", { name: "← 返回" }).click();

  await page.getByRole("button", { name: "+ 外带自取" }).click();
  await expect(page.locator(".pos-ticket h1")).toHaveText(/取餐号 \d+/);
  await page.locator(`.pos-dishes button[data-sku="${dish.sku}"]`).click();
  await confirmOptions(page);
  await page.getByRole("button", { name: "送厨" }).click();
  await expect(page.locator(".pos-lines.sent li")).toHaveCount(1);
  const job = (await (await admin(request, "get", "/api/admin/print-jobs?status=queued&limit=100")).json()).jobs.find((entry) => /^TA-/.test(entry.payload.table ?? ""));
  expect(job.payload.pickupNo).toBeGreaterThan(0);

  await page.getByRole("button", { name: "结账" }).click();
  await expect(page.getByLabel("折扣 %")).toHaveValue("10");
  const cents = Math.round(dish.price * 100);
  const due = cents - Math.round(cents * 0.1);
  await expect(page.locator(".pos-total b")).toHaveText(new RegExp((due / 100).toFixed(2).replace(".", "\\.")));
  await page.getByRole("button", { name: "+ 现金" }).click();
  // "Mach es rund": the tip that brings it to the next whole euro, beside the total.
  await page.getByRole("button", { name: "凑整" }).click();
  const tip = 100 - (due % 100 || 100);
  await expect(page.locator(".pos-payments").getByLabel("小费")).toHaveValue((tip / 100).toFixed(2));
  if (tip) await expect(page.locator(".pos-tip-total")).toContainText("小费不计入小票合计");
  await page.getByRole("button", { name: "收款并开小票" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已结清");

  // The shift's end: the cash Li took, handed in.
  await page.getByRole("button", { name: "记录与结算" }).click();
  await expect(page.locator(".pos-records")).toContainText("应交现金");
  await page.getByRole("button", { name: "结算并打印" }).click();
  await expect(page.locator(".pos-toast")).toContainText("Li 已结算");
  await expect(page.locator(".pos-records")).toContainText("上次结算以后没有小票");
  const receipt = (await (await admin(request, "get", "/api/admin/receipts?limit=1")).json()).receipts[0];
  expect(receipt.lines.find((line) => line.kind === "discount").totalCents).toBe(-(cents - due));
  expect(receipt.totalCents).toBe(due);
  expect(receipt.payments[0].tipCents ?? 0).toBe(tip);

  // Ten euros out for vegetables, then the count: the sum alone, and it adds up.
  await drawer.getByLabel("金额").fill("10");
  await drawer.getByLabel("用途").fill("买菜");
  await drawer.getByRole("button", { name: "记一笔" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已记取出");
  await expect(drawer.locator(".pos-movements")).toContainText("买菜");
  const expected = 15000 + due - 1000;
  await expect(drawer.locator('[data-figure="expected"]')).toContainText((expected / 100).toFixed(2));
  await drawer.getByRole("button", { name: "点钞交班" }).click();
  await drawer.getByLabel("或直接填总数").fill((expected / 100).toFixed(2));
  await expect(drawer.locator('[data-figure="difference"]')).toHaveClass(/pos-even/);
  await drawer.getByRole("button", { name: "确认交班" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已交班");
  await expect(drawer).toContainText("钱箱还没开班");
});

test("the manager cancels a receipt with a reason, closes the day, and exports a journal that checks out", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  await pairAndSignIn(page, "Tablet office", "Wang", "9876");
  await page.getByRole("button", { name: "记录与结算" }).click();
  const records = page.locator(".pos-records");

  // The takeaway's receipt (the third today), cancelled by a storno of its own.
  await records.locator('.pos-receipts li[data-receipt="3"]').getByRole("button", { name: "冲销" }).click();
  const reasonBox = page.getByRole("alertdialog");
  await reasonBox.getByRole("textbox").fill("wrong order");
  await reasonBox.getByRole("button").last().click();
  await expect(page.locator(".pos-toast")).toContainText("小票 3 已冲销");
  await expect(records.locator('.pos-receipts li[data-receipt="4"]')).toContainText("冲销小票 3 · wrong order");
  await expect(records.locator('.pos-receipts li[data-receipt="3"]')).toContainText("已冲销");

  await expect(records).toContainText("3 笔销售、1 笔冲销，小票 1–4");
  await page.getByRole("button", { name: "日结并打印" }).click();
  await page.getByRole("alertdialog").getByRole("button").last().click();
  await expect(page.locator(".pos-toast")).toContainText("日结 Z 1 已完成");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/^journal-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
  await expect(records.locator(".pos-journal")).toHaveText(/^已校验 \d+ 条，链条完整$/);
});

test("a sent dish is voided with a reason, a dish sold out and back, and a receipt printed again", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const [dish, other] = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => product.kind === "food" && !product.bundleItems?.length);
  await pairAndSignIn(page, "Tablet void", "Li", "1234");
  await page.getByLabel("打开桌号").fill("12");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  for (let n = 0; n < 2; n += 1) {
    await page.locator(`.pos-dishes button[data-sku="${dish.sku}"]`).click();
    await confirmOptions(page);
  }
  await page.getByRole("button", { name: "送厨" }).click();
  await expect(page.locator(".pos-lines.sent li")).toContainText("2 ×");

  // 退菜: one of the two, with a reason; the kitchen gets a void ticket.
  await page.getByRole("button", { name: `退菜：${dish.names.zh}` }).click();
  const dialog = page.getByRole("dialog", { name: "退菜" });
  await expect(dialog.getByRole("button", { name: "确认退菜" })).toBeDisabled();
  await dialog.getByRole("button", { name: "客人取消" }).click();
  await dialog.getByRole("button", { name: "确认退菜" }).click();
  await expect(page.locator(".pos-toast")).toContainText(`已退 1 份 ${dish.names.zh}`);
  await expect(page.locator(".pos-lines.sent li")).toContainText("1 ×");
  const jobs = (await (await admin(request, "get", "/api/admin/print-jobs?status=queued&limit=200")).json()).jobs;
  expect(jobs.some((job) => job.payload.kind === "void" && job.payload.table === "12" && job.payload.reason === "客人取消")).toBe(true);

  // 沽清: the other dish off, the guests' menu without it, then back on.
  await page.getByRole("button", { name: "沽清 / 恢复" }).click();
  await page.locator(`.pos-dishes button[data-sku="${other.sku}"]`).click();
  await expect(page.locator(".pos-toast")).toContainText(`${other.names.zh} 已沽清`);
  await expect(page.locator(`.pos-dishes button[data-sku="${other.sku}"]`)).toHaveClass(/soldout/);
  expect((await (await request.get(`${API}/api/catalog`)).json()).products.some((product) => product.id === other.id)).toBe(false);
  await page.locator(`.pos-dishes button[data-sku="${other.sku}"]`).click();
  await expect(page.locator(`.pos-dishes button[data-sku="${other.sku}"]`)).not.toHaveClass(/soldout/);
  await page.getByRole("button", { name: /完成/ }).click();

  // Paid, and the receipt printed again for the guest as a copy.
  await page.getByRole("button", { name: "结账" }).click();
  await page.getByRole("button", { name: "+ 银行卡" }).click();
  await page.getByRole("button", { name: "收款并开小票" }).click();
  await expect(page.locator(".pos-toast")).toContainText("桌 12 已结清");
  await page.getByRole("button", { name: "记录与结算" }).click();
  await page.locator(".pos-receipts li").first().getByRole("button", { name: "补打" }).click();
  await expect(page.locator(".pos-toast")).toContainText("已补打");
  await expect(page.locator(".pos-voids")).toContainText("退菜 1 份");
});

test("a ticket that did not print is on the floor for every waiter, with why, and is sent again from there", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  let failed = [{
    id: "job-9", orderId: "o-9", printerRole: "kitchen", status: "failed", attempts: 5, error: "Küche: paper-out", nextAttemptAt: null,
    payload: { orderNo: "A-9", table: "7", items: [] }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
  }];
  let retried = null;
  await page.route("**/api/admin/print-jobs?status=failed*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobs: failed }) }));
  await page.route("**/api/admin/print-jobs/*/retry", (route) => {
    retried = route.request().url();
    failed = [];
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, id: "job-9" }) });
  });
  await pairAndSignIn(page, "Tablet print", "Li", "1234");
  const banner = page.locator(".pos-print-failed");
  await expect(banner).toContainText("1 张单没打出来");
  await expect(banner).toContainText("厨房 · 7");
  await expect(banner).toContainText("缺纸");
  await banner.getByRole("button", { name: "重打" }).click();
  await expect.poll(() => retried).toMatch(/\/api\/admin\/print-jobs\/job-9\/retry$/);
  await expect(banner).toHaveCount(0);
});

test("scanning a member's QR token at the bill fills in their level's discount, and an expired code says so", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const [dish] = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => product.kind === "food" && !product.bundleItems?.length);
  expect((await admin(request, "put", "/api/admin/settings", { customerAccounts: true, memberTiers: { enabled: true, tiers: [{ name: "Silber", thresholdCents: 100, discountPercent: 15 }] } })).ok()).toBe(true);
  const registered = await request.post(`${API}/api/customer/register`, { data: { email: "+43 660 5550101", name: "Scan Gast", password: "scan-member-1" } });
  expect(registered.status()).toBe(201);
  const member = (await registered.json()).customer;
  expect((await admin(request, "post", `/api/admin/customers/${member.id}/balance`, { amount: 10, note: "tier" })).ok()).toBe(true);
  const { token } = await (await request.post(`${API}/api/customer/sign-in`, { data: { email: "+43 660 5550101", password: "scan-member-1" } })).json();
  const issued = await request.post(`${API}/api/customer/member-code`, { headers: { "x-customer-token": token }, data: {} });
  expect(issued.status()).toBe(201);
  const { code } = await issued.json();
  expect(code).toMatch(/^ZYMT:[0-9a-f]{32}$/);

  await pairAndSignIn(page, "Tablet scan", "Li", "1234");
  await page.getByLabel("打开桌号").fill("9");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await page.locator(`.pos-dishes button[data-sku="${dish.sku}"]`).click();
  await confirmOptions(page);
  await page.getByRole("button", { name: "送厨" }).click();
  await expect(page.locator(".pos-lines.sent li")).toHaveCount(1);
  await page.getByRole("button", { name: "结账" }).click();
  await expect(page.getByLabel("折扣 %")).toHaveCount(0);

  // A code nobody issued: refused, nothing filled in.
  await page.getByRole("button", { name: /扫会员码/ }).click();
  await page.locator("#posScanReference").fill(`ZYMT:${"0".repeat(32)}`);
  await page.locator("#posScanReference").press("Enter");
  await expect(page.locator(".pos-toast")).toContainText("会员码已过期");
  await expect(page.getByLabel("折扣 %")).toHaveCount(0);

  // The member's own code: their level's 15% goes straight in.
  await page.getByRole("button", { name: /扫会员码/ }).click();
  await page.locator("#posScanReference").fill(code);
  await page.locator("#posScanReference").press("Enter");
  await expect(page.getByLabel("折扣 %")).toHaveValue("15");
  // Only the discount: their stored value is not drawn until the cashier taps for it.
  await expect(page.locator(".pos-member-strip")).toContainText("Scan Gast");
  await expect(page.locator(".pos-payments li")).toHaveCount(0);
  await expect(page.locator(".pos-member-strip")).toContainText("会员折扣 15%");
  await page.locator(".pos-member-strip").getByRole("button", { name: /用储值支付/ }).click();
  await expect(page.locator(".pos-payments li")).toHaveCount(1);
  // Less balance (10.00) than due (10.62): all of the balance, no more.
  await expect(page.locator(".pos-payments li").first().getByLabel("金额")).toHaveValue("10.00");
  await expect(page.locator(".pos-payments li.pos-pay-new")).toHaveCount(1);
  // The tap is gone once used; scanned again, still one stored-value payment.
  await expect(page.locator(".pos-member-strip").getByRole("button", { name: /用储值支付/ })).toHaveCount(0);
  await page.getByRole("button", { name: /扫会员码/ }).click();
  await page.locator("#posScanReference").fill(code);
  await page.locator("#posScanReference").press("Enter");
  await expect(page.locator(".pos-toast")).toContainText("Scan Gast");
  await expect(page.locator(".pos-payments li")).toHaveCount(1);
  // A bigger discount the waiter already keyed in is never pushed down by the member's 15%.
  await page.getByLabel("折扣 %").fill("30");
  await page.getByRole("button", { name: /扫会员码/ }).click();
  await page.locator("#posScanReference").fill(code);
  await page.locator("#posScanReference").press("Enter");
  await expect(page.locator(".pos-toast")).toContainText("Scan Gast");
  await expect(page.getByLabel("折扣 %")).toHaveValue("30");
  await admin(request, "put", "/api/admin/settings", { memberTiers: { enabled: false, tiers: [] } });
});

test("with more balance than is due, the stored-value tap covers exactly what is due and no more", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== PROJECT, "one server, one project");
  const [dish] = (await (await request.get(`${API}/api/catalog`)).json()).products.filter((product) => product.kind === "food" && !product.bundleItems?.length);
  expect((await admin(request, "put", "/api/admin/settings", { customerAccounts: true, memberTiers: { enabled: true, tiers: [{ name: "Silber", thresholdCents: 100, discountPercent: 15 }] } })).ok()).toBe(true);
  const registered = await request.post(`${API}/api/customer/register`, { data: { email: "+43 660 5550102", name: "Maximilian-Alexander Hochwohlgeboren-Mu", password: "scan-member-2" } });
  expect(registered.status()).toBe(201);
  const member = (await registered.json()).customer;
  expect((await admin(request, "post", `/api/admin/customers/${member.id}/balance`, { amount: 50, note: "tier" })).ok()).toBe(true);
  const { token } = await (await request.post(`${API}/api/customer/sign-in`, { data: { email: "+43 660 5550102", password: "scan-member-2" } })).json();
  const { code } = await (await request.post(`${API}/api/customer/member-code`, { headers: { "x-customer-token": token }, data: {} })).json();

  await pairAndSignIn(page, "Tablet balance", "Li", "1234");
  await page.getByLabel("打开桌号").fill("10");
  await page.getByRole("button", { name: "打开", exact: true }).click();
  await page.locator(`.pos-dishes button[data-sku="${dish.sku}"]`).click();
  await confirmOptions(page);
  await page.getByRole("button", { name: "送厨" }).click();
  await expect(page.locator(".pos-lines.sent li")).toHaveCount(1);
  await page.getByRole("button", { name: "结账" }).click();
  await page.getByRole("button", { name: /扫会员码/ }).click();
  await page.locator("#posScanReference").fill(code);
  await page.locator("#posScanReference").press("Enter");
  await expect(page.getByLabel("折扣 %")).toHaveValue("15");
  const due = Math.round(dish.price * 100) - Math.round(Math.round(dish.price * 100) * 0.15);
  await page.locator(".pos-member-strip").getByRole("button", { name: /用储值支付/ }).click();
  await expect(page.locator(".pos-payments li").first().getByLabel("金额")).toHaveValue((due / 100).toFixed(2));
  await expect(page.locator(".pos-member-strip").getByRole("button", { name: /用储值支付/ })).toHaveCount(0);
  await admin(request, "put", "/api/admin/settings", { memberTiers: { enabled: false, tiers: [] } });
});
