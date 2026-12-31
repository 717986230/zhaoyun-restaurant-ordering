import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createDatabase } from "../database.mjs";
import { buildServer } from "../index.mjs";

/**
 * The owner routes over HTTP (shared/http.mjs): a tenant is opened and
 * provisioned, its admin is invited and sets their own password, the owner
 * can view and change that password, and nothing crosses tenants — not the
 * catalogue, not the orders, not a status change, not the export or the
 * delete. The store-level isolation is server/tests/tenant-isolation.test.mjs;
 * this is the same proof through the API a client actually calls.
 */

const productInput = (sku) => ({
  sku, kind: "food", category: "RAMEN",
  names: { zh: "隔离测试", de: "", en: "" },
  price: 9.9, printStation: "kitchen", published: true, available: true,
});

async function openServer(context) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-tenant-http-"));
  const databasePath = path.join(directory, "restaurant.sqlite");
  const app = await buildServer({
    databasePath, uploadDir: path.join(directory, "media"),
    adminToken: "tenant-http-admin-token-tenant-http-admin-token",
    mail: { provider: "outbox" }, logger: false,
  });
  context.after(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { app, databasePath, directory };
}

const signIn = (app, login, password) =>
  app.inject({ method: "POST", url: "/api/account/sign-in", payload: { login, password } });

test("the owner opens a restaurant, invites its admin, and the admin sees only their restaurant", async (context) => {
  const { app, databasePath } = await openServer(context);
  const owner = (await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } }));
  assert.equal(owner.statusCode, 201, owner.body);
  const ownerToken = owner.json().token;
  const ownerHeaders = { "x-admin-token": ownerToken };
  assert.equal(owner.json().account.role, "owner");

  // The owner opens a second restaurant; a tenant admin may not.
  const created = await app.inject({ method: "POST", url: "/api/admin/tenants", headers: ownerHeaders, payload: { slug: "nope", name: "Nope" } });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().tenant.id, "t_nope");
  const tenants = (await app.inject({ method: "GET", url: "/api/admin/tenants", headers: ownerHeaders })).json().tenants;
  assert.deepEqual(tenants.map((row) => row.id), ["t_default", "t_nope"]);

  // The invite, by email: no token in the response, the link in the outbox.
  const invited = await app.inject({
    method: "POST", url: "/api/account/invite", headers: ownerHeaders,
    payload: { tenantId: "t_nope", login: "nope-admin", name: "Nope Admin", email: "nope@example.com" },
  });
  assert.equal(invited.statusCode, 201, invited.body);
  assert.equal(invited.json().token, undefined, "an emailed invite keeps its token out of the response");
  assert.match(invited.json().inviteUrl, /\/set-password\?token=/);
  // The invite mail is recorded in the invited tenant's outbox, not the
  // owner's — the outbox is tenant data, like everything else.
  const reader = createDatabase(databasePath);
  const inviteMail = (await reader.withTenant("t_nope").customers.outbox(50)).find((message) => message.to === "nope@example.com");
  reader.close();
  assert.ok(inviteMail, "the invite was emailed");
  const token = inviteMail.text.match(/set-password\?token=(\S+)/)?.[1];
  assert.ok(token, "the link carries the token");

  // The link sets the password, once.
  const set = await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token, password: "nope-pass-1" } });
  assert.equal(set.statusCode, 200, set.body);
  assert.equal(set.json().account.login, "nope-admin");
  assert.equal(set.json().account.role, "admin");
  assert.equal(set.json().account.tenantId, "t_nope");
  const spent = await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token, password: "nope-pass-2" } });
  assert.equal(spent.statusCode, 401, "a link works once");
  const signedIn = await signIn(app, "nope-admin", "nope-pass-1");
  assert.equal(signedIn.statusCode, 200, signedIn.body);
  const adminToken = signedIn.json().token;
  const adminHeaders = { "x-admin-token": adminToken };

  // The admin's session is their tenant: the catalogue is theirs, even when
  // the query names the default restaurant — the session wins over the slug.
  // A new restaurant starts with an empty menu: none of the default restaurant's dishes, prices or photos.
  const empty = (await app.inject({ method: "GET", url: "/api/catalog?restaurant=default", headers: adminHeaders })).json();
  assert.equal(empty.products.length, 0, "a new restaurant's menu is empty");
  const added = await app.inject({ method: "POST", url: "/api/admin/products", headers: adminHeaders, payload: productInput("NOPE-1") });
  assert.equal(added.statusCode < 300, true, added.body);
  const catalog = (await app.inject({ method: "GET", url: "/api/catalog?restaurant=default", headers: adminHeaders })).json();
  assert.equal(catalog.products.length, 1);
  assert.equal(catalog.products[0].id, added.json().product?.id ?? added.json().id, "only the dish this restaurant added");
  // And the public catalogue, without a session, is the default tenant's.
  const publicCatalog = (await app.inject({ method: "GET", url: "/api/catalog" })).json();
  assert.ok(publicCatalog.products.every((product) => !product.id.startsWith("t_nope-")));
  const secondCatalog = (await app.inject({ method: "GET", url: "/api/catalog?restaurant=nope" })).json();
  assert.equal(secondCatalog.products.length, 1, "the slug names the restaurant for guests");

  // Nobody can read a password; the owner can only set a new one.
  const accountId = set.json().account.id;
  const seen = await app.inject({ method: "GET", url: `/api/admin/accounts/${accountId}/password`, headers: ownerHeaders });
  assert.notEqual(seen.statusCode, 200, "nobody, the owner included, can read a password");
  assert.ok(!seen.body.includes("nope-pass-1"));
  const refusedTenant = await app.inject({ method: "POST", url: "/api/admin/tenants", headers: adminHeaders, payload: { slug: "other", name: "Other" } });
  assert.equal(refusedTenant.statusCode, 403, "a tenant admin may not open tenants either");
  const changed = await app.inject({ method: "PUT", url: `/api/admin/accounts/${accountId}/password`, headers: ownerHeaders, payload: { password: "nope-pass-2" } });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal((await signIn(app, "nope-admin", "nope-pass-1")).statusCode, 401, "the old password dies at once");
  assert.equal((await signIn(app, "nope-admin", "nope-pass-2")).statusCode, 200, "the new one works");
  assert.equal((await app.inject({ method: "PUT", url: "/api/admin/accounts/no-such-id/password", headers: ownerHeaders, payload: { password: "nope-pass-3" } })).statusCode, 404);

  // Forgot-password leaks nothing: an unknown login gets the same answer,
  // and the token never rides in the response.
  const forgotten = await app.inject({ method: "POST", url: "/api/account/forgot-password", payload: { login: "nobody" } });
  assert.deepEqual(forgotten.json(), { ok: true });
  const reset = await app.inject({ method: "POST", url: "/api/account/forgot-password", payload: { login: "nope-admin" } });
  assert.deepEqual(reset.json(), { ok: true });
  assert.equal(reset.json().token, undefined);
});

test("one tenant's order cannot be read or changed through the other's session", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-tenant-http-"));
  const databasePath = path.join(directory, "restaurant.sqlite");
  // One order in the default tenant, made before the server starts.
  const database = createDatabase(databasePath);
  const product = await database.saveProduct(productInput("DEFAULT-ONLY"));
  const order = await database.createOrder({
    clientRequestId: "cross-tenant-order", table: "5", note: "",
    items: [{ id: product.id, qty: 1 }],
  });
  const tenant = await database.createTenant({ slug: "second", name: "Second" });
  await database.withTenant(tenant.id).provisionTenant(tenant.id);
  database.close();

  const app = await buildServer({
    databasePath, uploadDir: path.join(directory, "media"),
    adminToken: "tenant-http-admin-token-tenant-http-admin-token",
    mail: { provider: "outbox" }, logger: false,
  });
  context.after(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const owner = (await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } })).json();
  const ownerHeaders = { "x-admin-token": owner.token };
  const invited = (await app.inject({
    method: "POST", url: "/api/account/invite", headers: ownerHeaders,
    payload: { tenantId: "t_second", login: "second-admin" },
  })).json();
  assert.ok(invited.token, "without an email the owner gets the token to hand over");
  await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token: invited.token, password: "second-pass-1" } });
  const adminToken = (await signIn(app, "second-admin", "second-pass-1")).json().token;
  const adminHeaders = { "x-admin-token": adminToken };

  // The second tenant's order list is empty: the default tenant's order is not in it.
  const secondOrders = (await app.inject({ method: "GET", url: "/api/orders", headers: adminHeaders })).json().orders;
  assert.deepEqual(secondOrders, []);
  const defaultOrders = (await app.inject({ method: "GET", url: "/api/orders", headers: ownerHeaders })).json().orders;
  assert.equal(defaultOrders.some((row) => row.id === order.id), true);

  // And the status change the second tenant tries on it is not found there.
  const patched = await app.inject({
    method: "PATCH", url: `/api/orders/${order.id}/status`, headers: adminHeaders,
    payload: { status: "cancelled" },
  });
  assert.equal(patched.statusCode, 404, patched.body);
  const stillThere = (await app.inject({ method: "GET", url: "/api/orders", headers: ownerHeaders })).json().orders;
  assert.equal(stillThere.find((row) => row.id === order.id).status, "new", "untouched");
});

test("a tenant's export holds only its rows, and its delete leaves the others alone", async (context) => {
  const { app } = await openServer(context);
  const owner = (await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } })).json();
  const ownerHeaders = { "x-admin-token": owner.token };
  const created = (await app.inject({ method: "POST", url: "/api/admin/tenants", headers: ownerHeaders, payload: { slug: "gone", name: "Gone" } })).json();
  assert.equal(created.tenant.id, "t_gone");
  assert.equal(created.provisioned, undefined, "a new restaurant is not given a copy of another's menu");

  await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_gone", headers: ownerHeaders, payload: { status: "disabled" } });
  const exported = (await app.inject({ method: "GET", url: "/api/admin/tenants/t_gone/export", headers: ownerHeaders })).json();
  assert.equal(exported.tenant.id, "t_gone");
  assert.equal(exported.tables.products.length, 0);
  assert.ok(Object.values(exported.tables).flat().every((row) => row.tenant_id === "t_gone"), "no other tenant's row in the export");

  // The default tenant cannot be deleted; an unknown one is not found.
  assert.equal((await app.inject({ method: "DELETE", url: "/api/admin/tenants/t_default", headers: ownerHeaders })).statusCode, 400);
  assert.equal((await app.inject({ method: "DELETE", url: "/api/admin/tenants/t_nope", headers: ownerHeaders })).statusCode, 404);

  const deleted = (await app.inject({ method: "DELETE", url: "/api/admin/tenants/t_gone", headers: ownerHeaders })).json();
  assert.equal(deleted.tenant.id, "t_gone");
  assert.equal(deleted.deleted.products, 0);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/tenants", headers: ownerHeaders })).json().tenants.length, 1);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/tenants/t_gone/export", headers: ownerHeaders })).statusCode, 404);
  const catalog = (await app.inject({ method: "GET", url: "/api/catalog" })).json();
  assert.ok(catalog.products.length > 0, "the default tenant's menu is intact");
});

test("the export walks exactly the tables that carry a tenant", async (context) => {
  const { app, databasePath } = await openServer(context);
  const owner = (await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } })).json();
  const exported = (await app.inject({ method: "GET", url: "/api/admin/tenants/t_default/export", headers: { "x-admin-token": owner.token } })).json();

  const raw = new DatabaseSync(databasePath);
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
  const withTenant = tables.filter((name) => raw.prepare(`PRAGMA table_info(${name})`).all().some((column) => column.name === "tenant_id"));
  raw.close();
  assert.deepEqual(Object.keys(exported.tables).sort(), withTenant, "a table added without tenant_id would show up here");
});

test("a guest is only ever a guest of the restaurant they name, and delivery webhooks are the default restaurant's alone", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-tenant-guest-"));
  const databasePath = path.join(directory, "restaurant.sqlite");
  const database = createDatabase(databasePath);
  const tenant = await database.createTenant({ slug: "second", name: "Second" });
  await database.withTenant(tenant.id).provisionTenant(tenant.id);
  await database.withTenant(tenant.id).saveSettings({ customerAccounts: true });
  await database.saveSettings({ customerAccounts: true });
  database.close();
  const secret = "tenant-webhook-secret-0123456789";
  const app = await buildServer({
    databasePath, uploadDir: path.join(directory, "media"),
    adminToken: "tenant-http-admin-token-tenant-http-admin-token",
    delivery: { lieferando: { webhookSecret: secret, apiKey: "k", apiBase: "https://jet.example/" } },
    mail: { provider: "outbox" }, logger: false,
  });
  context.after(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  // A guest who signs up at the second restaurant is its member only.
  const registered = await app.inject({ method: "POST", url: "/api/customer/register", headers: { "x-restaurant": "second" }, payload: { email: "gast@example.com", name: "Gast", password: "gast-passwort-7q" } });
  assert.equal(registered.statusCode, 201, registered.body);
  const there = await app.inject({ method: "POST", url: "/api/customer/sign-in", headers: { "x-restaurant": "second" }, payload: { email: "gast@example.com", password: "gast-passwort-7q" } });
  assert.equal(there.statusCode, 200, "signs in at the restaurant they named");
  const elsewhere = await app.inject({ method: "POST", url: "/api/customer/sign-in", payload: { email: "gast@example.com", password: "gast-passwort-7q" } });
  assert.equal(elsewhere.statusCode, 401, "the default restaurant does not sign them in, nor says they exist elsewhere");

  // The platform secrets belong to the default restaurant: another one's address does not take orders on them.
  const order = { externalId: "x-1", type: "delivery", items: [] };
  const other = await app.inject({ method: "POST", url: "/api/delivery/lieferando/orders?restaurant=second", headers: { authorization: `Bearer ${secret}` }, payload: order });
  assert.equal(other.statusCode, 404, other.body);
});

test("the owner turns a restaurant off and on, sees only its numbers, and exports it only once it has left", async (context) => {
  const { app } = await openServer(context);
  const owner = (await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } })).json();
  const ownerHeaders = { "x-admin-token": owner.token };
  await app.inject({ method: "POST", url: "/api/admin/tenants", headers: ownerHeaders, payload: { slug: "gone-soon", name: "Gone Soon" } });
  const invited = (await app.inject({ method: "POST", url: "/api/account/invite", headers: ownerHeaders, payload: { tenantId: "t_gone-soon", login: "gone-admin" } })).json();
  await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token: invited.token, password: "gone-pass-12" } });
  const adminHeaders = { "x-admin-token": (await signIn(app, "gone-admin", "gone-pass-12")).json().token };

  const listed = (await app.inject({ method: "GET", url: "/api/admin/tenants", headers: ownerHeaders })).json().tenants;
  const row = listed.find((tenant) => tenant.id === "t_gone-soon");
  assert.ok(row.stats.products === 0 && row.stats.accounts === 1, JSON.stringify(row.stats));
  assert.deepEqual(Object.keys(row.stats).sort(), ["accounts", "guests", "lastOrderAt", "orders24h", "ordersTotal", "products", "salesCents24h"]);

  assert.equal((await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_gone-soon", headers: adminHeaders, payload: { status: "disabled" } })).statusCode, 403, "a restaurant's admin cannot turn restaurants off");
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/tenants/t_gone-soon/export", headers: ownerHeaders })).statusCode, 409, "an active restaurant's data is not exported");
  assert.equal((await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_default", headers: ownerHeaders, payload: { status: "disabled" } })).statusCode, 400, "the deployment's own restaurant stays on");

  const off = await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_gone-soon", headers: ownerHeaders, payload: { status: "disabled" } });
  assert.equal(off.statusCode, 200, off.body);
  for (const request of [
    { method: "GET", url: "/api/catalog", headers: { "x-restaurant": "gone-soon" } },
    { method: "GET", url: "/api/orders", headers: adminHeaders },
  ]) {
    const refused = await app.inject(request);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.json().code, "TENANT_DISABLED");
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/catalog" })).statusCode, 200, "the default restaurant is unaffected");
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/tenants/t_gone-soon/export", headers: ownerHeaders })).statusCode, 200, "a restaurant that left can be exported");

  assert.equal((await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_gone-soon", headers: ownerHeaders, payload: { status: "active" } })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/orders", headers: adminHeaders })).statusCode, 200, "turned back on, its admin is back in");
});

test("a live socket hears only its own restaurant, and staff prove it with a ticket", async (context) => {
  const { app } = await openServer(context);
  await app.ready();
  const owner = (await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } })).json();
  const ownerHeaders = { "x-admin-token": owner.token };
  const ticket = async (headers) => (await app.inject({ method: "GET", url: "/api/admin/live-ticket", headers })).json();
  const first = await ticket(ownerHeaders);
  assert.equal(first.restaurant, "default");
  await app.inject({ method: "POST", url: "/api/admin/tenants", headers: ownerHeaders, payload: { slug: "other", name: "Other" } });

  const open = async (query) => {
    const messages = [];
    const socket = await app.injectWS(`/ws?${query}`).catch(() => null);
    if (socket) socket.on("message", (data) => messages.push(JSON.parse(String(data))));
    return { socket, messages };
  };
  const mine = await open(`role=staff&restaurant=${first.restaurant}&ticket=${first.ticket}`);
  const forged = await open(`role=staff&restaurant=other&ticket=${first.ticket}`);
  const legacy = await open("role=staff");
  const unknown = await open("role=staff&restaurant=nowhere");
  assert.ok(mine.socket, "a ticket opens its own restaurant's socket");
  const closed = await new Promise((resolve) => { unknown.socket.on("close", (code) => resolve(code)); setTimeout(() => resolve(null), 500); });
  assert.equal(closed, 1008, "an unknown restaurant has no live channel");
  await new Promise((resolve) => setTimeout(resolve, 50));
  // An order in the default restaurant: the ticketed staff socket hears it; the forged one (other restaurant, default's ticket) and the legacy one (a second restaurant now exists) do not.
  const written = await app.inject({ method: "POST", url: "/api/admin/tables/numbered", headers: ownerHeaders, payload: { count: 2 } });
  assert.equal(written.statusCode < 300, true, written.body);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const floor = (list) => list.messages.filter((message) => message.type === "floor.changed");
  assert.equal(floor(mine).length >= 1, true, "the default restaurant's staff hear its floor");
  assert.equal(floor(forged).length, 0, "another restaurant's socket does not");
  assert.equal(floor(legacy).length, 0, "a ticketless staff socket is demoted once there are two restaurants");
});

test("the owner's login keeps to the platform page once the default restaurant has an account of its own", async (context) => {
  const { app } = await openServer(context);
  const owner = await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } });
  const ownerHeaders = { "x-admin-token": owner.json().token };
  const products = () => app.inject({ method: "GET", url: "/api/admin/products", headers: ownerHeaders });

  // Alone, the owner's account is the way into its own restaurant, and the console is not told otherwise.
  assert.equal((await products()).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/session", headers: ownerHeaders })).json().account.platformOnly, undefined);

  // An invited account that has no password yet changes nothing: the owner must not be locked out.
  const invited = await app.inject({ method: "POST", url: "/api/account/invite", headers: ownerHeaders, payload: { tenantId: "t_default", login: "chiri", name: "Chiri" } });
  assert.equal(invited.statusCode, 201, invited.body);
  assert.equal((await products()).statusCode, 200);

  // The same name again, before it was used, is a fresh link (the old one dies); a taken name stays refused.
  const again = await app.inject({ method: "POST", url: "/api/account/invite", headers: ownerHeaders, payload: { tenantId: "t_default", login: "chiri" } });
  assert.equal(again.statusCode, 201, again.body);
  assert.notEqual(again.json().token, invited.json().token);
  assert.equal((await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token: invited.json().token, password: "chiri-pass-12" } })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/account/invite", headers: ownerHeaders, payload: { tenantId: "t_default", login: "owner" } })).statusCode, 400);
  invited.json = () => again.json();

  // Once the restaurant's own admin has set a password, the owner's login is the platform's alone.
  const set = await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token: invited.json().token, password: "chiri-pass-12" } });
  assert.equal(set.statusCode, 200, set.body);
  const refused = await products();
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().code, "PLATFORM_ONLY");
  const session = await app.inject({ method: "GET", url: "/api/admin/session", headers: ownerHeaders });
  assert.equal(session.json().account.platformOnly, true);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/tenants", headers: ownerHeaders })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/orders", headers: ownerHeaders })).statusCode, 403);
  // A name that has its password is no longer one to send a link for.
  assert.equal((await app.inject({ method: "POST", url: "/api/account/invite", headers: { "x-admin-token": ownerHeaders["x-admin-token"] }, payload: { tenantId: "t_default", login: "chiri" } })).statusCode, 400);

  // The restaurant's own account runs the restaurant and is not the platform owner.
  const shop = await signIn(app, "chiri", "chiri-pass-12");
  assert.equal(shop.statusCode, 200, shop.body);
  const shopHeaders = { "x-admin-token": shop.json().token };
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/products", headers: shopHeaders })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/tenants", headers: shopHeaders })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/session", headers: shopHeaders })).json().account.platformOnly, undefined);
});

test("the owner lists a restaurant's accounts and sets a new password for one, without ever seeing a password", async (context) => {
  const { app } = await openServer(context);
  const owner = await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } });
  const ownerHeaders = { "x-admin-token": owner.json().token };
  await app.inject({ method: "POST", url: "/api/admin/tenants", headers: ownerHeaders, payload: { slug: "pwshop", name: "Pw" } });
  const invited = await app.inject({ method: "POST", url: "/api/account/invite", headers: ownerHeaders, payload: { tenantId: "t_pwshop", login: "pw-admin" } });
  const listed = async (headers = ownerHeaders) => app.inject({ method: "GET", url: "/api/admin/tenants/t_pwshop/accounts", headers });

  const before = (await listed()).json().accounts;
  assert.equal(before.length, 1);
  assert.equal(before[0].passwordSet, false);
  assert.doesNotMatch(JSON.stringify(before), /hash|salt/i);

  await app.inject({ method: "POST", url: "/api/account/set-password", payload: { token: invited.json().token, password: "first-pass-12" } });
  const account = (await listed()).json().accounts[0];
  assert.equal(account.passwordSet, true);

  const shop = await signIn(app, "pw-admin", "first-pass-12");
  assert.equal(shop.statusCode, 200);
  const shopHeaders = { "x-admin-token": shop.json().token };
  // A restaurant's own admin cannot list accounts or reset anyone's password.
  assert.equal((await listed(shopHeaders)).statusCode, 403);
  assert.equal((await app.inject({ method: "PUT", url: `/api/admin/accounts/${account.id}/password`, headers: shopHeaders, payload: { password: "hijack-pass-12" } })).statusCode, 403);

  const reset = await app.inject({ method: "PUT", url: `/api/admin/accounts/${account.id}/password`, headers: ownerHeaders, payload: { password: "second-pass-12" } });
  assert.equal(reset.statusCode, 200, reset.body);
  assert.equal((await signIn(app, "pw-admin", "first-pass-12")).statusCode, 401);
  assert.equal((await signIn(app, "pw-admin", "second-pass-12")).statusCode, 200);
  // The device signed in before the reset is signed out.
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/session", headers: shopHeaders })).statusCode, 401);
});
