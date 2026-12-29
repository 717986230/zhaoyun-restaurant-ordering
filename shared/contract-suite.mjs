/**
 * One set of assertions, run against both backends.
 *
 * The Node server and the Worker are separate implementations of the same API,
 * and the two apps are typed against one contract, so a tablet cannot tell
 * which one answered — and must not be able to. Duplicated backends drift; this
 * is what makes the drift fail a test rather than a dinner service.
 *
 * `call(method, path, { body, admin })` is whatever each runner provides:
 * `app.inject` for Fastify, `fetch` for the Worker. It returns
 * `{ status, json }`.
 */
import { wallClock } from "../src/schedule.js";
import { signJwt } from "./delivery.mjs";

/** The platforms' webhook secrets the test deployments are given (server/tests/contract.test.mjs, scripts/worker-test.mjs). */
export const DELIVERY_TEST_SECRETS = {
  lieferando: "contract-lieferando-webhook-secret-0123456789",
  foodora: "contract-foodora-webhook-secret-0123456789abc"
};

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const addDaysTo = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * A guest proves their email before booking (shared/email-verify.mjs): a
 * code asked for, read from the outbox the tests run with (MAIL_OUTBOX), and
 * typed back. Returns the six digits.
 */
async function verifyEmail(call, assert, customerToken) {
  const { customer } = (await call("GET", "/api/customer", { customerToken })).json;
  const asked = await call("POST", "/api/customer/email-code", { customerToken, body: { language: "de" } });
  assert.equal(asked.status, 201, JSON.stringify(asked.json));
  const message = (await call("GET", "/api/admin/mail/outbox?limit=50", { admin: true })).json.messages.find((entry) => entry.to === customer.email);
  const code = message.text.match(/\b(\d{6})\b/)[1];
  const verified = await call("POST", "/api/customer/email-verify", { customerToken, body: { code } });
  assert.equal(verified.status, 200, JSON.stringify(verified.json));
  assert.equal(verified.json.customer.emailVerified, true);
  return code;
}
const clockTime = (minute) => {
  const wrapped = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
};

/**
 * A socket on the live channel that hands its messages out one at a time:
 * `next()` resolves with the next one, or fails after `ms` without one.
 */
function listen(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const queue = [];
    const waiting = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      const deliver = waiting.shift();
      if (deliver) deliver(message); else queue.push(message);
    });
    socket.addEventListener("error", () => reject(new Error(`could not open ${url}`)));
    socket.addEventListener("open", () => resolve({
      next(ms = 5000) {
        if (queue.length) return Promise.resolve(queue.shift());
        return new Promise((done, fail) => {
          const timer = setTimeout(() => fail(new Error("no live event")), ms);
          waiting.push((message) => { clearTimeout(timer); done(message); });
        });
      },
      close: () => socket.close()
    }));
  });
}

/** Ordering from the menu with its limits out of the way, for the checks that order as guests do. */
const OPEN_ORDERING = { enabled: true, requireOpenTable: false, minIntervalSeconds: 0, maxItems: 200, maxOrderCents: 1_000_000 };

/** `liveBase` is the backend's address as ws://host:port. */
export function contractChecks(rawCall, assert, { liveBase } = {}) {
  // Every guest order belongs to a signed-in member. A check that only needs *an* order
  // placed gets one house member, registered on first use; `customerToken: null` stays anonymous.
  let houseMember = null;
  const call = async (method, url, options = {}) => {
    const isGuestOrder = method === "POST" && (url === "/api/orders" || url === "/api/guest/orders");
    if (!isGuestOrder || "customerToken" in options) {
      return rawCall(method, url, options.customerToken === null ? { ...options, customerToken: undefined } : options);
    }
    if (!houseMember) {
      const was = (await rawCall("GET", "/api/admin/settings", { admin: true })).json.customerAccounts;
      if (!was) await rawCall("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: true } });
      const signup = (await rawCall("GET", "/api/admin/settings", { admin: true })).json.reservations?.signupPoints;
      await rawCall("PUT", "/api/admin/settings", { admin: true, body: { reservations: { signupPoints: 0 } } });
      houseMember = (await rawCall("POST", "/api/customer/register", { body: { email: "+43 660 5550100", name: "Haus Gast", password: "house-member-7q" } })).json.token;
      if (signup !== undefined) await rawCall("PUT", "/api/admin/settings", { admin: true, body: { reservations: { signupPoints: signup } } });
      if (!was) await rawCall("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: false } });
    }
    return rawCall(method, url, { ...options, customerToken: houseMember });
  };
  return [
    ["the floor shows tables 1 to 20 to tap before any is set up, and the manager changes how many", async () => {
      const numbers = async () => (await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables.map((table) => table.table);
      const floor = await numbers();
      for (let n = 1; n <= 20; n += 1) assert.ok(floor.includes(String(n)), `table ${n} is on the floor`);
      assert.equal((await call("GET", "/api/admin/settings", { admin: true })).json.floorTables, 20, "twenty by default");
      const overview = (await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables;
      const untouched = overview.filter((table) => /^\d+$/.test(table.table) && Number(table.table) <= 20 && !table.orders.length);
      assert.ok(untouched.length > 0 && untouched.every((table) => !table.registered && table.state === "free" && table.total === 0), "there to tap, not set up one by one");
      assert.ok(floor.indexOf("2") < floor.indexOf("10"), "counted as a waiter counts: 2 before 10");

      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { floorTables: 500 } })).status, 400);
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { floorTables: 12 } })).json.floorTables, 12);
      const fewer = (await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables;
      assert.ok(fewer.some((table) => table.table === "12"), "twelve now");
      assert.ok(fewer.filter((table) => /^\d+$/.test(table.table) && Number(table.table) > 12).every((table) => table.orders.length || table.registered), "past twelve, only a table someone ordered at or set up stays");
      assert.ok((await call("GET", "/api/pos/floor", { role: "staff" })).status !== 404);
      await call("PUT", "/api/admin/settings", { admin: true, body: { floorTables: 20 } });
    }],

    ["the catalogue is the seeded menu", async () => {
      const denied = await call("GET", "/api/admin/products");
      assert.equal(denied.status, 401, "admin products must require a token");

      const { status, json } = await call("GET", "/api/catalog");
      assert.equal(status, 200);
      assert.equal(json.products.length, 113, "111 dishes and 7 set menus, less the hot pot ones (0068)");
      // Each set declares every allergen of every dish in it, and nothing else.
      const byId = new Map(json.products.map((product) => [product.id, product]));
      const sets = json.products.filter((product) => product.bundleItems?.length);
      assert.equal(sets.length, 6);
      for (const set of sets) {
        const parts = set.bundleItems.map((item) => byId.get(item.productId));
        assert.ok(parts.every(Boolean), `${set.sku} packs a dish that is not on the menu`);
        assert.deepEqual([...set.allergens].sort(), [...new Set(parts.flatMap((dish) => dish.allergens))].sort(), `${set.sku} allergens`);
      }
      const ramen = json.products.find((product) => product.sku === "R1");
      assert.ok(ramen, "R1 is missing from the catalogue");
      assert.equal(ramen.category, "RAMEN");
      assert.equal(ramen.price, 12.5);
      assert.equal(ramen.names.de, "Ramen mit Gemüse");
      assert.ok(json.products.some((product) => product.kind === "sushi" && product.printStation === "sushi"));
      // The category that could not be saved before it was allowed a space.
      assert.ok(json.products.some((product) => product.category === "MAIN DISHES"));
    }],

    ["a dish's photo is served where the catalogue says, and a new one can be uploaded", async () => {
      const { json } = await call("GET", "/api/catalog");
      // The seeded photos, when there are any, come out of the database with
      // their credit, cacheable for good since their URL names their bytes.
      const seeded = json.products.flatMap((product) => product.media).find((media) => media.credit);
      if (seeded) {
        const photo = await call("GET", seeded.url);
        assert.equal(photo.status, 200, `${seeded.url} is in the catalogue but not served`);
        assert.match(String(photo.headers["content-type"]), /^image\/jpeg/);
        assert.match(String(photo.headers["cache-control"]), /immutable/);
        assert.ok(photo.bytes.length > 1000, "a photo is more than a few bytes");
        assert.ok(photo.bytes[0] === 0xff && photo.bytes[1] === 0xd8, "a JPEG starts with FF D8");
      }
      assert.equal((await call("GET", "/media/no-such-picture.jpg")).status, 404);

      // A 1×1 PNG, uploaded the way the admin console does it.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      const boundary = "contract-boundary-7f3a";
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dish.png"\r\nContent-Type: image/png\r\n\r\n`),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`)
      ]);
      const raw = { contentType: `multipart/form-data; boundary=${boundary}`, body };
      assert.equal((await call("POST", "/api/admin/products/photo-d1/media", { raw })).status, 401, "uploading needs a token");
      const uploaded = await call("POST", "/api/admin/products/photo-d1/media", { raw, admin: true });
      assert.equal(uploaded.status, 201);
      const added = uploaded.json.product.media.at(-1);
      assert.equal(added.type, "image");
      const served = await call("GET", added.url);
      assert.equal(served.status, 200);
      assert.ok(Buffer.from(served.bytes).equals(png), "the upload comes back byte for byte");
    }],

    ["the review link: a web address or nothing, and the menu has it only when set", async () => {
      const save = (reviewUrl) => call("PUT", "/api/admin/settings", { admin: true, body: { reviewUrl } });
      assert.equal((await save("not a link")).status, 400);
      assert.equal((await save("http://example.com/review")).status, 400, "https only");
      assert.equal((await save("https://g.page/r/chiri/review")).json.reviewUrl, "https://g.page/r/chiri/review");
      assert.equal((await call("GET", "/api/catalog")).json.menu.reviewUrl, "https://g.page/r/chiri/review");
      assert.equal((await save("")).json.reviewUrl, "");
      assert.equal((await call("GET", "/api/catalog")).json.menu.reviewUrl, undefined, "not set: guests are not asked");
    }],

    ["the installed apps' icons: the owner's own in place of the built ones, and back again", async () => {
      assert.equal((await call("GET", "/api/admin/app-icons")).status, 401);
      assert.deepEqual((await call("GET", "/api/admin/app-icons", { admin: true })).json.icons, { menu: null, pos: null, admin: null });
      // Every size, made by the console from one picture; a 1×1 PNG stands in for each here.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      const boundary = "contract-icon-boundary";
      const multipart = (parts) => ({
        contentType: `multipart/form-data; boundary=${boundary}`,
        body: Buffer.concat([...parts.flatMap(([field, bytes]) => [
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${field}.png"\r\nContent-Type: image/png\r\n\r\n`), bytes, Buffer.from("\r\n")
        ]), Buffer.from(`--${boundary}--\r\n`)])
      });
      const fields = ["icon180", "icon192", "icon512", "maskable512"];
      const upload = (app, parts, auth = { admin: true }) => call("PUT", `/api/admin/app-icons/${app}`, { ...auth, raw: multipart(parts) });
      assert.equal((await upload("menu", fields.map((field) => [field, png]), { role: "staff" })).status, 403, "the owner's, in the console");
      assert.equal((await upload("kitchen", fields.map((field) => [field, png]))).status, 404);
      assert.deepEqual([(await upload("menu", fields.slice(1).map((field) => [field, png]))).json.code], ["ICON_MISSING"]);
      assert.deepEqual([(await upload("menu", fields.map((field) => [field, Buffer.from("<svg/>")]))).json.code], ["ICON_NOT_PNG"]);

      const saved = await upload("menu", fields.map((field) => [field, png]));
      assert.equal(saved.status, 200, JSON.stringify(saved.json));
      const { version } = saved.json.icons.menu;
      assert.ok(version);
      assert.equal(saved.json.icons.pos, null, "each app its own");

      // At the addresses the pages and the manifest already name.
      const manifest = await call("GET", "/menu.webmanifest");
      assert.equal(manifest.status, 200);
      const read = JSON.parse(Buffer.from(manifest.bytes).toString());
      assert.equal(read.short_name, "Menu");
      assert.deepEqual(read.icons.map((entry) => entry.src), [`icons/menu-192.png?v=${version}`, `icons/menu-512.png?v=${version}`, `icons/menu-maskable-512.png?v=${version}`]);
      for (const file of ["180", "192", "512", "maskable-512"]) {
        const served = await call("GET", `/icons/menu-${file}.png`);
        assert.equal(served.status, 200, file);
        assert.ok(Buffer.from(served.bytes).equals(png), `${file}: the owner's picture`);
      }
      const tab = await call("GET", "/icons/menu.svg");
      assert.match(Buffer.from(tab.bytes).toString(), new RegExp(`data:image/png;base64,${png.toString("base64").replace(/[+/]/g, "\\$&")}`), "the tab's icon holds it too");
      const pos = await call("GET", "/icons/pos-192.png");
      assert.ok(!Buffer.from(pos.bytes ?? []).equals(png), "the POS keeps its own");

      // Taken off: the built one again.
      const reset = await call("DELETE", "/api/admin/app-icons/menu", { admin: true });
      assert.equal(reset.json.icons.menu, null);
      assert.ok(!Buffer.from((await call("GET", "/icons/menu-192.png")).bytes ?? []).equals(png));
    }],

    ["a dish is copied whole, off the menu until someone has looked at it", async () => {
      assert.equal((await call("POST", "/api/admin/products/photo-r1/duplicate")).status, 401);
      assert.equal((await call("POST", "/api/admin/products/no-such-dish/duplicate", { admin: true })).status, 404);

      const original = (await call("GET", "/api/admin/products/photo-r1", { admin: true })).json;
      const copied = await call("POST", "/api/admin/products/photo-r1/duplicate", { admin: true });
      assert.equal(copied.status, 201);
      const copy = copied.json.product;
      assert.notEqual(copy.id, original.id);
      assert.notEqual(copy.sku, original.sku, "the copy needs a code of its own");
      assert.equal(copy.names.zh, `${original.names.zh}（副本）`);
      assert.equal(copy.names.de, `${original.names.de} (Kopie)`);
      assert.equal(copy.published, false, "a half-edited twin must not reach a guest");
      for (const field of ["kind", "category", "description", "price", "vatPercent", "printStation"]) {
        assert.deepEqual(copy[field], original[field], `${field} is copied`);
      }
      assert.deepEqual(copy.allergens, original.allergens);
      assert.deepEqual(copy.modifiers, original.modifiers);
      assert.deepEqual(copy.media.map((media) => media.url), original.media.map((media) => media.url), "the photo comes along");

      const catalog = (await call("GET", "/api/catalog")).json.products;
      assert.ok(!catalog.some((product) => product.id === copy.id), "an unpublished copy stays off the menu");
      assert.equal((await call("DELETE", `/api/admin/products/${copy.id}`, { admin: true })).status, 204);
      // Removing the copy leaves the original's photo where it was.
      const after = (await call("GET", "/api/admin/products/photo-r1", { admin: true })).json;
      assert.deepEqual(after.media, original.media);
    }],

    ["the promotions page is off until switched on, and lists what the owner chose", async () => {
      const refusals = [{ featuredEnabled: "yes" }, { featuredTitle: "x".repeat(33) }, { featuredProductIds: Array.from({ length: 41 }, (_, index) => `dish-${index}`) }, { featuredProductIds: [""] }, { featuredTemplate: "neon" }];
      for (const body of refusals) {
        assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body })).status, 400, `${JSON.stringify(body)} must be refused`);
      }
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { featuredProductIds: ["photo-t4", "photo-r1", "photo-t4"], featuredTitle: "  Chef's   Selection " } });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json.featuredProductIds, ["photo-t4", "photo-r1"], "in the owner's order, once each");
      assert.equal(saved.json.featuredTitle, "Chef's Selection");
      assert.equal((await call("GET", "/api/catalog")).json.menu.featured, null, "chosen but not switched on: nothing for a guest");

      await call("PUT", "/api/admin/settings", { admin: true, body: { featuredEnabled: true } });
      assert.deepEqual((await call("GET", "/api/catalog")).json.menu.featured, { title: "Chef's Selection", productIds: ["photo-t4", "photo-r1"], template: "gallery", schedule: null });
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { featuredTemplate: "tasting" } })).json.featuredTemplate, "tasting");
      assert.equal((await call("GET", "/api/catalog")).json.menu.featured.template, "tasting");

      await call("PUT", "/api/admin/settings", { admin: true, body: { featuredEnabled: false, featuredTitle: "", featuredProductIds: [], featuredTemplate: "gallery" } });
      assert.equal((await call("GET", "/api/catalog")).json.menu.featured, null);
    }],

    ["guests order from the menu only once the owner switches it on", async () => {
      const command = { clientRequestId: "contract-guest-off", table: "17", note: "", items: [{ id: "photo-r1", qty: 1 }] };
      const off = await call("POST", "/api/orders", { body: command });
      assert.equal(off.status, 403, "ordering is off until switched on");
      assert.equal(off.json.code, "ORDERING_OFF");
      const menu = (await call("GET", "/api/catalog")).json.menu;
      assert.equal(menu.ordering, null);
      assert.equal(menu.accounts, false);
      assert.equal(menu.loyalty, null);
      for (const guestOrdering of [{ enabled: "yes" }, { maxItems: 0 }, { maxOrderCents: 50 }, { unknown: true }, { hours: [{ days: [], from: "11:00", to: "14:00" }] }, { tableSessionHours: 25 }]) {
        assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { guestOrdering } })).status, 400, `${JSON.stringify(guestOrdering)} must be refused`);
      }
      // The checks below order as guests do, the limits out of their way; the
      // limits have a check of their own further down.
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { guestOrdering: OPEN_ORDERING } });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json.guestOrdering, {
        enabled: true, dineIn: true, pickup: false, hours: [], requireOpenTable: false, tableSessionHours: 4,
        maxItems: 200, maxOrderCents: 1_000_000, minIntervalSeconds: 0, maxOpenPickups: 2
      });
      assert.deepEqual((await call("GET", "/api/catalog")).json.menu.ordering, { dineIn: true, pickup: false, hours: [], maxItems: 200, maxOrderCents: 1_000_000, requireOpenTable: false });
    }],

    ["an order prices its modifiers and routes one job per station", async () => {
      const created = await call("POST", "/api/orders", {
        body: {
          clientRequestId: "contract-order-0001",
          table: "17",
          note: "少盐",
          items: [
            { id: "photo-r1", qty: 2, modifiers: [{ id: "extra-noodles" }] },
            { id: "photo-n1-6", qty: 1 }
          ]
        }
      });
      assert.equal(created.status, 201);
      const order = created.json.order;
      assert.equal(order.table, "17");
      assert.equal(order.status, "new");
      // (12.50 + 2.50) × 2 for the ramen, plus the nigiri.
      assert.equal(order.items.find((item) => item.id === "photo-r1").unitPrice, 15);
      assert.equal(order.items.length, 2);

      const jobs = await call("GET", "/api/admin/print-jobs?status=queued", { admin: true });
      assert.equal(jobs.status, 200);
      const roles = jobs.json.jobs.map((job) => job.printerRole).sort();
      assert.deepEqual(roles, ["kitchen", "sushi"], "a ramen and a nigiri are two stations");
      for (const job of jobs.json.jobs) assert.equal(job.payload.table, "17");
    }],

    ["the same client request id never places a second order", async () => {
      const command = {
        clientRequestId: "contract-order-0001",
        table: "17",
        note: "少盐",
        items: [{ id: "photo-r1", qty: 2, modifiers: [{ id: "extra-noodles" }] }]
      };
      const again = await call("POST", "/api/orders", { body: command });
      assert.equal(again.status, 201);

      const list = await call("GET", "/api/orders", { admin: true });
      assert.equal(list.status, 200);
      const matching = list.json.orders.filter((order) => order.clientRequestId === "contract-order-0001");
      assert.equal(matching.length, 1, "a retried order must not duplicate");
      assert.equal(matching[0].no, again.json.order.no);
    }],

    ["an order refuses a table it was not given", async () => {
      const missing = await call("POST", "/api/orders", { body: { clientRequestId: "contract-no-table", note: "", items: [{ id: "photo-r1", qty: 1 }] } });
      assert.equal(missing.status, 400);

      const unknown = await call("POST", "/api/orders", { body: { clientRequestId: "contract-no-dish", table: "17", note: "", items: [{ id: "not-a-dish", qty: 1 }] } });
      assert.equal(unknown.status, 400);

      const silly = await call("POST", "/api/orders", { body: { clientRequestId: "contract-bad-qty", table: "17", note: "", items: [{ id: "photo-r1", qty: 0 }] } });
      assert.equal(silly.status, 400);
    }],

    ["a modifier that belongs to another dish is refused", async () => {
      const wrong = await call("POST", "/api/orders", {
        body: { clientRequestId: "contract-bad-modifier", table: "17", note: "", items: [{ id: "photo-r1", qty: 1, modifiers: [{ id: "not-an-option" }] }] }
      });
      assert.equal(wrong.status, 400);
    }],

    ["the order status machine only allows its own transitions", async () => {
      const created = await call("POST", "/api/orders", {
        body: { clientRequestId: "contract-order-0002", table: "18", note: "", items: [{ id: "photo-r1", qty: 1 }] }
      });
      const id = created.json.order.id;

      const skipped = await call("PATCH", `/api/orders/${id}/status`, { admin: true, body: { status: "completed" } });
      assert.equal(skipped.status, 400, "new -> completed skips preparing and ready");

      const forward = await call("PATCH", `/api/orders/${id}/status`, { admin: true, body: { status: "preparing" } });
      assert.equal(forward.status, 200);
      assert.equal(forward.json.order.status, "preparing");

      const gone = await call("PATCH", "/api/orders/not-an-order/status", { admin: true, body: { status: "preparing" } });
      assert.equal(gone.status, 404);
    }],

    ["a service request opens and closes", async () => {
      const created = await call("POST", "/api/service-requests", { body: { table: "17", type: "water" } });
      assert.equal(created.status, 201);
      assert.equal(created.json.request.type, "water");
      assert.equal(created.json.request.status, "open");
      assert.equal(created.json.request.table, "17");
      // The row columns must not leak: the app is typed against `table`, not `table_no`.
      assert.equal(created.json.request.table_no, undefined);

      const done = await call("PATCH", `/api/service-requests/${created.json.request.id}/status`, {
        admin: true, body: { status: "completed" }
      });
      assert.equal(done.status, 200);
      assert.equal(done.json.request.status, "completed");

      const listed = await call("GET", "/api/service-requests", { admin: true });
      assert.equal(listed.status, 200);
      assert.ok(listed.json.requests.some((request) => request.id === created.json.request.id));
    }],

    ["a printer round-trips and validates", async () => {
      const created = await call("POST", "/api/admin/printers", {
        admin: true, body: { name: "Küche", transport: "lan", address: "192.168.1.50", port: 9100, role: "kitchen", enabled: true }
      });
      assert.equal(created.status, 201);
      assert.equal(created.json.printer.enabled, true);
      assert.equal(created.json.printer.capabilities_json, undefined, "row columns must not leak");
      assert.equal(created.json.printer.capabilities && typeof created.json.printer.capabilities, "object");

      const badPort = await call("POST", "/api/admin/printers", {
        admin: true, body: { name: "X", transport: "lan", address: "10.0.0.1", port: 99999, role: "kitchen", enabled: true }
      });
      assert.equal(badPort.status, 400);

      const badRole = await call("POST", "/api/admin/printers", {
        admin: true, body: { name: "X", transport: "lan", address: "10.0.0.1", port: 9100, role: "sommelier", enabled: true }
      });
      assert.equal(badRole.status, 400);

      const listed = await call("GET", "/api/admin/printers", { admin: true });
      assert.ok(listed.json.printers.some((printer) => printer.id === created.json.printer.id));
    }],

    ["the menu style is jade until a manager picks another, and the catalogue carries it", async () => {
      const before = await call("GET", "/api/catalog");
      assert.equal(before.json.theme, "jade", "a fresh restaurant ships the default menu style");

      const denied = await call("PUT", "/api/admin/settings", { body: { menuTheme: "teal" } });
      assert.equal(denied.status, 401, "changing the menu style requires a token");

      const badTheme = await call("PUT", "/api/admin/settings", { admin: true, body: { menuTheme: "gold" } });
      assert.equal(badTheme.status, 400, "only the vetted presets may be picked");

      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { menuTheme: "teal" } });
      assert.equal(saved.status, 200);
      assert.equal(saved.json.menuTheme, "teal");

      const after = await call("GET", "/api/catalog");
      assert.equal(after.json.theme, "teal", "the guest menu reads the style a manager just picked");

      const read = await call("GET", "/api/admin/settings", { admin: true });
      assert.equal(read.json.menuTheme, "teal");

      // Leave the fixture as every other test expects it.
      await call("PUT", "/api/admin/settings", { admin: true, body: { menuTheme: "jade" } });
    }],

    ["dressing for the season is off until switched on, and then the catalogue says so", async () => {
      const before = await call("GET", "/api/catalog");
      assert.equal(before.json.menu.seasonal, undefined, "a fresh restaurant does not dress for the season");

      assert.equal((await call("PUT", "/api/admin/settings", { body: { seasonalTheme: true } })).status, 401, "a token is needed");
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { seasonalTheme: "yes" } })).status, 400, "it is a flag");

      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { seasonalTheme: true } });
      assert.equal(saved.status, 200);
      assert.equal(saved.json.seasonalTheme, true);

      // The chosen style is still stored; the menu is what decides which festive
      // one to wear from the day, so the catalogue only carries the switch.
      const after = await call("GET", "/api/catalog");
      assert.equal(after.json.menu.seasonal, true, "the menu is told to dress for the season");
      assert.equal(after.json.theme, "jade", "the chosen style is still carried as the off-season one");

      await call("PUT", "/api/admin/settings", { admin: true, body: { seasonalTheme: false } });
      assert.equal((await call("GET", "/api/catalog")).json.menu.seasonal, undefined, "off again");
    }],

    ["the menu offers English and German until a manager picks otherwise", async () => {
      const before = await call("GET", "/api/catalog");
      assert.deepEqual(before.json.languages, ["en", "de"], "a fresh restaurant offers English and German");

      const denied = await call("PUT", "/api/admin/settings", { body: { menuLanguages: ["zh"] } });
      assert.equal(denied.status, 401, "changing the menu's languages requires a token");

      for (const menuLanguages of [[], ["fr"], ["en", "en"]]) {
        const refused = await call("PUT", "/api/admin/settings", { admin: true, body: { menuLanguages } });
        assert.equal(refused.status, 400, `${JSON.stringify(menuLanguages)} is not a set of menu languages`);
      }
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: {} })).status, 400, "an empty save is a mistake");

      // Picked in any order, stored and served in flag order.
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { menuLanguages: ["de", "zh", "en"] } });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json.menuLanguages, ["zh", "en", "de"]);
      assert.equal(saved.json.menuTheme, "jade", "saving the languages alone leaves the menu style as it was");
      assert.deepEqual((await call("GET", "/api/catalog")).json.languages, ["zh", "en", "de"]);

      // And the other way round: a style change leaves the languages alone.
      await call("PUT", "/api/admin/settings", { admin: true, body: { menuTheme: "teal" } });
      assert.deepEqual((await call("GET", "/api/admin/settings", { admin: true })).json.menuLanguages, ["zh", "en", "de"]);

      await call("PUT", "/api/admin/settings", { admin: true, body: { menuTheme: "jade", menuLanguages: ["en", "de"] } });
    }],

    ["the restaurant's name, the menu's title and its look are the owner's to set", async () => {
      const before = await call("GET", "/api/catalog");
      // Ordering is on here only because the checks above switched it on (OPEN_ORDERING).
      // The cart's drink suggestions are checked on their own further down.
      const { ordering: _ordering, suggestions: _suggestions, ...fresh } = before.json.menu;
      assert.deepEqual(fresh, { title: "La Carte", restaurantName: "赵云", defaultScheme: "dark", showTableNumber: true, timeZone: "Europe/Vienna", setsSchedule: null, navPinned: [], navLabels: {}, featured: null, announcement: null, accounts: false, loyalty: null, reservations: false },
        "a fresh restaurant ships with these");

      assert.equal((await call("PUT", "/api/admin/settings", { body: { restaurantName: "Anyone" } })).status, 401);
      for (const body of [{ restaurantName: "   " }, { menuTitle: "x".repeat(25) }, { menuDefaultScheme: "sepia" }, { showTableNumber: "yes" }]) {
        const refused = await call("PUT", "/api/admin/settings", { admin: true, body });
        assert.equal(refused.status, 400, `${JSON.stringify(body)} must be refused`);
      }

      const saved = await call("PUT", "/api/admin/settings", {
        admin: true,
        body: { restaurantName: "  Goldener   Drache ", menuTitle: "Speisekarte", menuDefaultScheme: "light", showTableNumber: false }
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.json.restaurantName, "Goldener Drache", "names are trimmed and their spaces collapsed");
      const { ordering: _orderingNow, suggestions: _suggestionsNow, ...menu } = (await call("GET", "/api/catalog")).json.menu;
      assert.deepEqual(menu,
        { title: "Speisekarte", restaurantName: "Goldener Drache", defaultScheme: "light", showTableNumber: false, timeZone: "Europe/Vienna", setsSchedule: null, navPinned: [], navLabels: {}, featured: null, announcement: null, accounts: false, loyalty: null, reservations: false });
      assert.equal(saved.json.showOrdering, false, "the ordering sections start hidden while the menu is view-only");
      // A save of one setting leaves the rest where they were.
      assert.equal(saved.json.menuTheme, "jade");
      assert.deepEqual(saved.json.menuLanguages, ["en", "de"]);

      await call("PUT", "/api/admin/settings", {
        admin: true,
        body: { restaurantName: "赵云", menuTitle: "La Carte", menuDefaultScheme: "dark", showTableNumber: true }
      });
    }],

    ["a product with a space in its category saves", async () => {
      const saved = await call("POST", "/api/admin/products", {
        admin: true,
        body: { sku: "CONTRACT-1", kind: "food", category: "MAIN DISHES", names: { zh: "测试", de: "Test", en: "Test" }, price: 9.9, printStation: "kitchen" }
      });
      assert.equal(saved.status, 201, "45 of the seeded dishes have a space in their category");
      assert.equal(saved.json.product.category, "MAIN DISHES");
      assert.equal(saved.json.product.price, 9.9);

      const removed = await call("DELETE", `/api/admin/products/${saved.json.product.id}`, { admin: true });
      assert.equal(removed.status, 204);

      const gone = await call("DELETE", `/api/admin/products/${saved.json.product.id}`, { admin: true });
      assert.equal(gone.status, 404);
    }],

    ["the menu belongs to the manager, and the board does not", async () => {
      // The reason this check exists: the Worker had one token and no roles at
      // all, so a waiter tablet pointed at the Cloudflare deployment could edit
      // the menu, its prices and its allergen declarations. Hiding the tab in
      // the console is not access control; this is.
      for (const role of ["staff", "kitchen"]) {
        const listed = await call("GET", "/api/admin/products", { role });
        assert.equal(listed.status, 403, `${role} must not read the catalogue`);
        const written = await call("POST", "/api/admin/products", {
          role,
          body: { sku: `DENY-${role}`, kind: "food", category: "MAIN", names: { zh: "x", de: "x", en: "x" }, price: 1, printStation: "kitchen" }
        });
        assert.equal(written.status, 403, `${role} must not write the catalogue`);
        const printers = await call("GET", "/api/admin/printers", { role });
        assert.equal(printers.status, 403, `${role} must not read printer profiles`);
      }

      // What each role may do instead. The console asks /session on connect and
      // shows only the tabs that answer, so this is what decides what it shows.
      for (const role of ["manager", "staff", "kitchen"]) {
        const session = await call("GET", "/api/admin/session", { role });
        assert.equal(session.status, 200);
        assert.equal(session.json.role, role, "a token must report its own role");
      }
      assert.equal((await call("GET", "/api/orders", { role: "kitchen" })).status, 200, "the kitchen screen reads orders");
      assert.equal((await call("GET", "/api/service-requests", { role: "kitchen" })).status, 403, "service calls are the floor's, not the kitchen's");
      assert.equal((await call("GET", "/api/service-requests", { role: "staff" })).status, 200);
      assert.equal((await call("GET", "/api/admin/print-jobs?status=queued", { role: "staff" })).status, 200);

      // A valid token used beyond its role is recorded, not just refused.
      const audit = await call("GET", "/api/admin/audit", { admin: true });
      assert.equal(audit.status, 200);
      assert.ok(
        audit.json.entries.some((entry) => entry.status === 403 && entry.route.includes("/api/admin/products")),
        "a refused catalogue read must leave an audit entry"
      );
    }],

    ["the restaurant registers one account, signs in with its name and password, and gets back in with ADMIN_TOKEN", async () => {
      const before = await call("GET", "/api/account");
      assert.equal(before.status, 200, "whether there is an account is answered without one");
      assert.deepEqual(before.json, { registered: false }, "one bit, and only that bit");
      assert.equal((await call("GET", "/api/admin/products")).status, 401);

      assert.equal((await call("POST", "/api/account/register", { body: { login: "wirt", password: "short" } })).status, 400, "the password floor");
      assert.equal((await call("POST", "/api/account/register", { body: { login: "x", password: "kueche-passwort-2026" } })).status, 400, "the account name floor");
      assert.equal((await call("POST", "/api/account/register", { body: { login: "wirt name!", password: "kueche-passwort-2026" } })).status, 400, "the account name's letters");

      const registered = await call("POST", "/api/account/register", { body: { login: " Wirt@Zhaoyun.at ", name: "Frau Li", password: "kueche-passwort-2026" } });
      assert.equal(registered.status, 201);
      assert.ok(registered.json.token, "registering signs in");
      assert.deepEqual({ ...registered.json.account, id: "", createdAt: "" }, { id: "", login: "wirt@zhaoyun.at", name: "Frau Li", tenantId: "t_default", role: "owner", status: "active", email: "", createdAt: "" }, "the name is kept without case or spaces; no hash leaves");
      assert.deepEqual((await call("GET", "/api/account")).json, { registered: true });
      const second = await call("POST", "/api/account/register", { body: { login: "someone", password: "anderes-passwort" } });
      assert.equal(second.status, 409, "one restaurant, one account: registration closes");

      assert.equal((await call("POST", "/api/account/sign-in", { body: { login: "wirt@zhaoyun.at", password: "kueche-passwort-2025" } })).status, 401, "a wrong password");
      assert.equal((await call("POST", "/api/account/sign-in", { body: { login: "nobody", password: "kueche-passwort-2026" } })).status, 401, "an unknown name, the same answer");
      const signedIn = await call("POST", "/api/account/sign-in", { body: { login: "WIRT@zhaoyun.at", password: "kueche-passwort-2026" } });
      assert.equal(signedIn.status, 200, "the name without case");
      const session = signedIn.json.token;
      assert.equal((await call("GET", "/api/admin/products", { token: session })).status, 200, "the account is manager");
      const who = (await call("GET", "/api/admin/session", { token: session })).json;
      assert.equal(who.role, "manager");
      assert.equal(who.account.name, "Frau Li", "and says whose session it is");

      // Every change is made against the password in force.
      assert.equal((await call("PUT", "/api/account", { token: session, body: { currentPassword: "falsch-falsch", name: "X" } })).status, 401);
      const renamed = await call("PUT", "/api/account", { token: session, body: { currentPassword: "kueche-passwort-2026", login: "chef", name: "Chef Li" } });
      assert.equal(renamed.status, 200);
      assert.equal(renamed.json.account.login, "chef");
      assert.equal(renamed.json.token, undefined, "a new name keeps the sessions");
      assert.equal((await call("GET", "/api/admin/products", { token: session })).status, 200);
      const changed = await call("PUT", "/api/account", { token: session, body: { currentPassword: "kueche-passwort-2026", password: "ein-neues-passwort" } });
      assert.equal(changed.status, 200);
      assert.ok(changed.json.token, "a new password hands this device a fresh session");
      assert.equal((await call("GET", "/api/admin/products", { token: session })).status, 401, "and ends the others");
      assert.equal((await call("GET", "/api/admin/products", { token: changed.json.token })).status, 200);
      assert.equal((await call("POST", "/api/account/sign-in", { body: { login: "chef", password: "kueche-passwort-2026" } })).status, 401);

      // ADMIN_TOKEN is the way back in, and it is the token rather than a
      // session that may do this: a stolen tablet must not lock the owner out.
      assert.equal((await call("POST", "/api/account/recover", { token: changed.json.token, body: { password: "wieder-hereingekommen" } })).status, 401);
      const recovered = await call("POST", "/api/account/recover", { admin: true, body: { password: "wieder-hereingekommen" } });
      assert.equal(recovered.status, 200, "ADMIN_TOKEN resets the password without knowing it");
      assert.equal(recovered.json.account.login, "chef");
      assert.equal((await call("GET", "/api/admin/products", { token: changed.json.token })).status, 401, "and ends every session");
      const back = await call("POST", "/api/account/sign-in", { body: { login: "chef", password: "wieder-hereingekommen" } });
      assert.equal(back.status, 200);

      const out = await call("POST", "/api/account/sign-out", { token: back.json.token });
      assert.equal(out.status, 204);
      assert.equal((await call("GET", "/api/admin/products", { token: back.json.token })).status, 401, "a signed-out token is dead");
    }],

    ["a table round-trips with the token its card prints", async () => {
      const created = await call("POST", "/api/admin/tables", { admin: true, body: { table: "c7", label: "Fenster" } });
      assert.equal(created.status, 201);
      assert.equal(created.json.table.table, "C7", "table numbers are upper-cased");
      assert.equal(created.json.table.label, "Fenster");
      assert.equal(created.json.table.enabled, true);
      assert.ok(created.json.table.token, "the entry link needs a token to carry");
      assert.equal(created.json.table.table_no, undefined, "row columns must not leak");

      // A label fix must not invalidate every printed card.
      const relabelled = await call("POST", "/api/admin/tables", { admin: true, body: { table: "C7", label: "Fenster links" } });
      assert.equal(relabelled.json.table.token, created.json.table.token);
      const rotated = await call("POST", "/api/admin/tables", { admin: true, body: { table: "C7", rotateToken: true } });
      assert.notEqual(rotated.json.table.token, created.json.table.token);

      const listed = await call("GET", "/api/admin/tables", { admin: true });
      assert.ok(listed.json.tables.some((table) => table.table === "C7"));
      assert.equal((await call("GET", "/api/admin/tables", { role: "staff" })).status, 403, "table tokens are manager-only");
      assert.equal((await call("GET", "/api/admin/tables/open", { role: "staff" })).status, 200, "but the floor sees which tables are open");

      const nonsense = await call("POST", "/api/admin/tables", { admin: true, body: { table: "no spaces here" } });
      assert.equal(nonsense.status, 400);

      assert.equal((await call("DELETE", "/api/admin/tables/C7", { admin: true })).status, 204);
      assert.equal((await call("DELETE", "/api/admin/tables/C7", { admin: true })).status, 404);
    }],

    ["the by-letter generator makes A1, A2 … in one call and skips what exists", async () => {
      // Two zones of three: A1 A2 A3 B1 B2 B3, in that order so the cards print
      // the way the room was laid out — A2 before A10, never alphabetically.
      const made = await call("POST", "/api/admin/tables/lettered", { admin: true, body: { letters: 2, perLetter: 3 } });
      assert.equal(made.status, 201);
      assert.equal(made.json.created, 6, "all six are new");
      assert.deepEqual(made.json.tables.map((table) => table.table), ["A1", "A2", "A3", "B1", "B2", "B3"]);
      assert.ok(made.json.tables.every((table) => table.token), "each carries a token for its card");
      assert.equal(made.json.tables[0].table_no, undefined, "row columns must not leak");

      // A second run with an overlapping range creates only the missing ones and
      // keeps the existing cards' codes.
      const firstToken = made.json.tables.find((table) => table.table === "A1").token;
      const again = await call("POST", "/api/admin/tables/lettered", { admin: true, body: { letters: 3, perLetter: 3 } });
      assert.equal(again.json.created, 3, "only zone C is new");
      assert.equal(again.json.tables.find((table) => table.table === "A1").token, firstToken, "an existing table keeps its code");
      assert.deepEqual(again.json.tables.map((table) => table.table), ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3"]);

      assert.equal((await call("GET", "/api/admin/tables", { role: "staff" })).status, 403);
      assert.equal((await call("POST", "/api/admin/tables/lettered", { role: "staff", body: { letters: 1, perLetter: 1 } })).status, 403, "generating tables is manager-only");
      assert.equal((await call("POST", "/api/admin/tables/lettered", { admin: true, body: { letters: 0, perLetter: 3 } })).status, 400, "zones must be at least one");
      assert.equal((await call("POST", "/api/admin/tables/lettered", { admin: true, body: { letters: 27, perLetter: 1 } })).status, 400, "no more than 26 zones");

      for (const name of ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3"]) await call("DELETE", `/api/admin/tables/${name}`, { admin: true });
    }],

    ["a locked table stops taking orders, and settling is what frees it", async () => {
      // The lock is service state, not configuration: `enabled` takes a table
      // out of the room, this one stops it adding to a bill that is being
      // settled. An order that lands mid-settle is either missing from the bill
      // the guest just paid or reopens a table that was released, so the refusal
      // is the feature.
      const registered = await call("POST", "/api/admin/tables", { admin: true, body: { table: "L1" } });
      const tableToken = registered.json.table.token;

      // Registering the first table also closes the open mode a fresh install
      // starts in: from here an order has to carry the token printed on the
      // card, or anyone who knows the address can order onto someone's bill.
      const untokened = await call("POST", "/api/orders", {
        body: { clientRequestId: "contract-no-table-token", table: "L1", note: "", items: [{ id: "photo-r1", qty: 1 }] }
      });
      assert.equal(untokened.status, 403, "a registered table needs the token from its card");
      const unknownTable = await call("POST", "/api/orders", {
        tableToken,
        body: { clientRequestId: "contract-unknown-table", table: "ZZ", note: "", items: [{ id: "photo-r1", qty: 1 }] }
      });
      assert.equal(unknownTable.status, 403, "and it has to be a table that exists");

      const seated = await call("POST", "/api/orders", {
        tableToken,
        body: { clientRequestId: "contract-lock-before", table: "L1", note: "", items: [{ id: "photo-r1", qty: 1 }] }
      });
      assert.equal(seated.status, 201);

      const overview = await call("GET", "/api/admin/tables/overview", { role: "staff" });
      assert.equal(overview.status, 200);
      const before = overview.json.tables.find((entry) => entry.table === "L1");
      assert.ok(before, "a table with orders on it must appear in the overview");
      assert.equal(before.state, "seated");
      assert.equal(before.orders.length, 1);
      assert.equal(before.total, 12.5);
      assert.equal(before.orders[0].items[0].name, before.orders[0].items[0].name, "the overview carries what was ordered");
      assert.equal(before.token, undefined, "the entry token is the manager's, not the floor's");

      const locked = await call("POST", "/api/admin/tables/L1/lock", { role: "staff", body: { locked: true } });
      assert.equal(locked.status, 200);
      assert.equal(locked.json.table.locked, true);
      assert.ok(locked.json.table.lockedAt, "a lock records when it was set");

      const refused = await call("POST", "/api/orders", {
        tableToken,
        body: { clientRequestId: "contract-lock-during", table: "L1", note: "", items: [{ id: "photo-r1", qty: 1 }] }
      });
      assert.equal(refused.status, 409, "a locked table refuses new orders, and not as a bad request");

      const whileLocked = await call("GET", "/api/admin/tables/overview", { role: "staff" });
      assert.equal(whileLocked.json.tables.find((entry) => entry.table === "L1").state, "locked");

      const unlocked = await call("POST", "/api/admin/tables/L1/lock", { role: "staff", body: { locked: false } });
      assert.equal(unlocked.json.table.locked, false);
      assert.equal(unlocked.json.table.lockedAt, null);

      const accepted = await call("POST", "/api/orders", {
        tableToken,
        body: { clientRequestId: "contract-lock-after", table: "L1", note: "", items: [{ id: "photo-r1", qty: 1 }] }
      });
      assert.equal(accepted.status, 201, "unlocking lets the table order again");

      const missing = await call("POST", "/api/admin/tables/ZZ/lock", { role: "staff", body: { locked: true } });
      assert.equal(missing.status, 404);

      // The bill, and what settling does to the table.
      const bill = await call("GET", "/api/admin/tables/L1/bill", { role: "staff" });
      assert.equal(bill.status, 200);
      // Two orders survived above, one dish each at 12.50.
      assert.equal(bill.json.bill.total, 25);
      assert.equal(bill.json.bill.orderIds.length, 2);
      assert.equal(bill.json.bill.fiscalReceipt, false, "this is an internal bill, never a Kassenbeleg");
      // Menu prices are gross, so VAT comes out of the price rather than onto
      // it — and the rounding happens once per rate group, not per line.
      assert.deepEqual(bill.json.bill.vatBreakdown, [{ percent: 10, gross: 25, net: 22.73, vat: 2.27 }]);
      assert.equal(bill.json.bill.items.length, 2);
      assert.equal(bill.json.bill.items[0].unitPrice, 12.5);
      assert.ok(bill.json.bill.items[0].names.de, "a guest reads the bill, so the localized names travel with it");

      await call("POST", "/api/admin/tables/L1/lock", { role: "staff", body: { locked: true } });
      // The bill printed for the guest to read is not a payment: it frees nothing.
      const printed = await call("POST", "/api/admin/tables/L1/bill/print", { role: "staff" });
      assert.equal(printed.status, 200);
      assert.equal(printed.json.bill.total, 25);
      assert.ok(printed.json.bill.printJobId, "the bill goes to the front printer as a job");
      assert.equal((await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables.find((entry) => entry.table === "L1").state, "locked");

      // Paying is a receipt.
      const paid = await call("POST", "/api/admin/checkout", {
        role: "staff",
        body: { table: "L1", items: bill.json.bill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "cash", amount: 25 }] }
      });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));

      const afterSettle = await call("GET", "/api/admin/tables/overview", { role: "staff" });
      const freed = afterSettle.json.tables.find((entry) => entry.table === "L1");
      assert.equal(freed.state, "free", "paying is what frees the table");
      assert.equal(freed.locked, false, "and it clears the lock the waiter set");
      assert.equal(freed.orders.length, 0, "paid orders leave the open bill");

      const emptied = await call("GET", "/api/admin/tables/L1/bill", { role: "staff" });
      assert.equal(emptied.json.bill.total, 0);
      assert.equal((await call("POST", "/api/admin/tables/L1/bill/print", { role: "staff" })).status, 409, "nothing left to print");

      // Leave the room as it was found: a registered table changes how every
      // later order is authenticated.
      assert.equal((await call("DELETE", "/api/admin/tables/L1", { admin: true })).status, 204);
    }],

    ["the promotions and set menus pages have hours, by the restaurant's clock", async () => {
      // Built around the moment the test runs: hours that have not begun, and
      // hours that are open now. Two hours either side of a minute boundary.
      const { minute } = wallClock(new Date(), "Europe/Vienna");
      const later = { days: EVERY_DAY, from: clockTime(minute + 120), to: clockTime(minute + 180) };
      const open = { days: EVERY_DAY, from: clockTime(minute - 120), to: clockTime(minute + 120) };
      const settings = (body) => call("PUT", "/api/admin/settings", { admin: true, body });

      const before = await call("GET", "/api/admin/settings", { admin: true });
      assert.equal(before.json.featuredSchedule, null, "no hours: always on");
      assert.equal(before.json.setsSchedule, null);

      const saved = await settings({ featuredEnabled: true, featuredProductIds: ["photo-r1"], featuredSchedule: { ...later, days: [5, 1, 5] }, setsSchedule: later });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json.featuredSchedule, { ...later, days: [1, 5] }, "days are kept in order, once each");
      assert.deepEqual(saved.json.setsSchedule, later);

      // The menu gets the hours and the clock to read them by; hiding is the
      // menu's, so a menu left open all afternoon still changes on time.
      const menu = (await call("GET", "/api/catalog")).json.menu;
      assert.deepEqual(menu.featured.schedule, { ...later, days: [1, 5] });
      assert.deepEqual(menu.setsSchedule, later);
      assert.equal(menu.timeZone, "Europe/Vienna");

      // A set is not served outside the set menus' hours; a dish is, always.
      const order = (clientRequestId, id) => call("POST", "/api/orders", { body: { clientRequestId, table: "19", note: "", items: [{ id, qty: 1 }] } });
      assert.equal((await order("contract-set-before-hours", "set-lunch")).status, 400, "no set before its hours");
      assert.equal((await order("contract-dish-any-time", "photo-r1")).status, 201, "dishes have no hours");
      await settings({ setsSchedule: open });
      assert.equal((await order("contract-set-in-hours", "set-lunch")).status, 201, "sets are served in their hours");

      for (const schedule of [{ days: [], from: "11:00", to: "14:00" }, { days: [8], from: "11:00", to: "14:00" }, { days: [1], from: "25:00", to: "14:00" }, { days: [1], from: "11:00" }]) {
        assert.equal((await settings({ setsSchedule: schedule })).status, 400, JSON.stringify(schedule));
      }

      // The clock is a setting too; a zone no one has heard of is refused.
      assert.equal((await settings({ timeZone: "Mars/Olympus" })).status, 400);
      const moved = await settings({ timeZone: "Asia/Shanghai" });
      assert.equal(moved.json.timeZone, "Asia/Shanghai");
      assert.equal((await call("GET", "/api/catalog")).json.menu.timeZone, "Asia/Shanghai");

      // Leave the room as it was found.
      const reset = await settings({ timeZone: "Europe/Vienna", featuredSchedule: null, setsSchedule: null, featuredEnabled: false, featuredProductIds: [] });
      assert.equal(reset.json.featuredSchedule, null, "null takes the hours away: always on");
      assert.equal(reset.json.setsSchedule, null);
    }],

    ["the owner names the tabs per language, and renames or merges a category with its dishes", async () => {
      const settings = (body) => call("PUT", "/api/admin/settings", { admin: true, body });
      const rename = (from, to) => call("POST", "/api/admin/categories/rename", { admin: true, body: { from, to } });
      assert.deepEqual((await call("GET", "/api/admin/settings", { admin: true })).json.navLabels, {});

      // Names per language, trimmed; a blank one keeps the menu's wording, a tab with none is dropped.
      const named = await settings({ navLabels: { RAMEN: { zh: " 拉面 ", de: "Ramen", en: "" }, ALLE: { zh: "全部菜品" }, SUSHI: { zh: "" } } });
      assert.equal(named.status, 200);
      assert.deepEqual(named.json.navLabels, { RAMEN: { zh: "拉面", de: "Ramen" }, ALLE: { zh: "全部菜品" } });
      assert.deepEqual((await call("GET", "/api/catalog")).json.menu.navLabels, named.json.navLabels, "the menu gets them");
      assert.equal((await settings({ navLabels: { RAMEN: { fr: "Ramen" } } })).status, 400, "zh, en and de only");
      assert.equal((await settings({ navLabels: { RAMEN: { zh: "x".repeat(25) } } })).status, 400, "24 characters at most");

      // A rename moves the dishes, and the category's place and names go with it.
      await settings({ navPinned: ["RAMEN", "ALLE"] });
      const ramenCount = (await call("GET", "/api/admin/products", { admin: true })).json.products.filter((dish) => dish.category === "RAMEN").length;
      assert.equal((await settings({ printCourses: { RAMEN: 2 } })).json.printCourses.RAMEN, 2);
      assert.deepEqual((await call("GET", "/api/admin/settings", { admin: true })).json.printCourses, { RAMEN: 2 });
      assert.equal((await settings({ printCourses: { RAMEN: 9 } })).status, 400);
      const moved = await rename("RAMEN", " noodle  soups ");
      assert.equal(moved.status, 200);
      assert.equal(moved.json.renamed, ramenCount);
      assert.equal(moved.json.category, "NOODLE SOUPS", "stored as dishes store a category");
      assert.deepEqual(moved.json.settings.navPinned, ["NOODLE SOUPS", "ALLE"]);
      assert.deepEqual(moved.json.settings.navLabels.RAMEN, undefined);
      assert.deepEqual(moved.json.settings.printCourses, { "NOODLE SOUPS": 2 }, "出单顺序 follows a renamed category");
      assert.deepEqual(moved.json.settings.navLabels["NOODLE SOUPS"], { zh: "拉面", de: "Ramen" });
      const products = (await call("GET", "/api/catalog")).json.products;
      assert.equal(products.filter((dish) => dish.category === "RAMEN").length, 0);
      assert.equal(products.filter((dish) => dish.category === "NOODLE SOUPS").length, ramenCount);

      // Onto an existing category, the two are one; that one's names stay.
      const merged = await rename("NOODLE SOUPS", "SPECIALS");
      assert.equal(merged.status, 200);
      assert.deepEqual(merged.json.settings.navPinned, ["SPECIALS", "ALLE"]);
      assert.equal(merged.json.settings.navLabels["NOODLE SOUPS"], undefined);

      assert.equal((await rename("NO SUCH CATEGORY", "X")).status, 404, "nothing to move");
      assert.equal((await rename("SPECIALS", "SPECIALS")).status, 400, "the same name");
      assert.equal((await rename("SPECIALS", "ALLE")).status, 400, "not the all-dishes tab's id");
      assert.equal((await rename("SPECIALS", "拉面")).status, 400, "a category code is Latin letters and digits");

      // Leave the room as it was found: split the merged dishes back apart by their codes.
      for (const dish of (await call("GET", "/api/admin/products", { admin: true })).json.products) {
        if (dish.category === "SPECIALS" && /^R\d/.test(dish.sku)) {
          assert.equal((await call("PUT", `/api/admin/products/${dish.id}`, { admin: true, body: { ...dish, category: "RAMEN" } })).status, 200);
        }
      }
      await settings({ navPinned: [], navLabels: {} });
    }],

    ["the owner picks the guest menu's first three tabs, without conflicts", async () => {
      const settings = (body) => call("PUT", "/api/admin/settings", { admin: true, body });
      assert.deepEqual((await call("GET", "/api/admin/settings", { admin: true })).json.navPinned, []);
      assert.deepEqual((await settings({ navPinned: [" RAMEN ", "RAMEN"] })).json.navPinned, ["RAMEN"], "trimmed, once each");
      assert.deepEqual((await settings({ navPinned: ["", "SUSHI"] })).json.navPinned, ["SUSHI"], "a blank place leaves the next to move up");
      const saved = await settings({ navPinned: ["RAMEN", "__featured__", "__sets__"] });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json.navPinned, ["RAMEN", "__featured__", "__sets__"]);
      assert.deepEqual((await call("GET", "/api/catalog")).json.menu.navPinned, ["RAMEN", "__featured__", "__sets__"]);
      assert.equal((await settings({ navPinned: ["RAMEN", "SUSHI", "ALLE", "__sets__"] })).status, 400, "the first three, no more");
      assert.deepEqual((await settings({ navPinned: [] })).json.navPinned, []);
    }],

    ["each dish keeps its VAT rate, a set is split over its dishes' rates, and a category is set at once", async () => {
      const dish = async (body) => {
        const saved = await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: body.sku, de: body.sku, en: body.sku }, published: true, available: true, ...body } });
        assert.equal(saved.status, 201, JSON.stringify(saved.json));
        return saved.json.product;
      };
      // A drink starts at 20%, food at 10%, and a rate the owner picks is kept.
      const soup = await dish({ sku: "VAT-F", kind: "food", category: "VATTEST", price: 10, printStation: "kitchen" });
      const cola = await dish({ sku: "VAT-D", kind: "drink", category: "VATDRINKS", price: 5, printStation: "bar" });
      assert.equal(soup.vatPercent, 10);
      assert.equal(cola.vatPercent, 20);
      const juice = await dish({ sku: "VAT-J", kind: "drink", category: "VATDRINKS", price: 4, printStation: "bar", vatPercent: 13 });
      assert.equal(juice.vatPercent, 13, "the rate the owner sets is the one saved");
      const edited = await call("PUT", `/api/admin/products/${juice.id}`, { admin: true, body: { ...juice, vatPercent: 20 } });
      assert.equal(edited.json.product.vatPercent, 20, "and an edit keeps it too");
      assert.equal((await call("POST", "/api/admin/products", { admin: true, body: { sku: "VAT-X", kind: "food", category: "VATTEST", names: { zh: "x", de: "x", en: "x" }, price: 1, vatPercent: 15 } })).status, 400);

      // A set of the soup and the drink, sold for 12: its price divides in the
      // proportion of 10 to 5, so 8 at 10% and 4 at 20%.
      const set = await dish({ sku: "VAT-S", kind: "food", category: "VATSETS", price: 12, printStation: "kitchen", bundleItems: [{ productId: soup.id, quantity: 1 }, { productId: cola.id, quantity: 1 }] });

      const table = await call("POST", "/api/admin/tables", { admin: true, body: { table: "V1" } });
      const ordered = await call("POST", "/api/orders", {
        tableToken: table.json.table.token,
        body: { clientRequestId: "contract-vat", table: "V1", note: "", items: [{ id: cola.id, qty: 2 }, { id: set.id, qty: 1 }] }
      });
      assert.equal(ordered.status, 201, JSON.stringify(ordered.json));
      const bill = (await call("GET", "/api/admin/tables/V1/bill", { role: "staff" })).json.bill;
      assert.equal(bill.total, 22);
      assert.deepEqual(bill.vatBreakdown, [
        { percent: 10, gross: 8, net: 7.27, vat: 0.73 },
        { percent: 20, gross: 14, net: 11.67, vat: 2.33 }
      ], "two drinks and the set's drink share at 20%, the set's soup share at 10%");
      const setLine = bill.items.find((item) => item.name === "VAT-S");
      assert.deepEqual(setLine.vatSplit, [{ percent: 10, amount: 8 }, { percent: 20, amount: 4 }]);
      assert.equal(bill.items.find((item) => item.name === "VAT-D").vatSplit, undefined, "a dish at one rate is just that rate");

      // What the kitchen and the bar get has no price on it.
      const jobs = (await call("GET", "/api/admin/print-jobs?status=queued&limit=50", { role: "staff" })).json.jobs
        .filter((job) => job.orderId === ordered.json.order.id);
      assert.deepEqual(jobs.map((job) => job.printerRole).sort(), ["bar", "kitchen"]);
      for (const job of jobs) assert.ok(!JSON.stringify(job.payload).includes("price"), `the ${job.printerRole} ticket carries no price`);

      // A whole category at once; set menus keep their split.
      const moved = await call("POST", "/api/admin/categories/vat", { admin: true, body: { category: " vatdrinks ", vatPercent: 13 } });
      assert.equal(moved.status, 200, JSON.stringify(moved.json));
      assert.deepEqual(moved.json, { updated: 2, category: "VATDRINKS", vatPercent: 13 });
      assert.equal((await call("POST", "/api/admin/categories/vat", { admin: true, body: { category: "VATSETS", vatPercent: 20 } })).status, 404, "a category of set menus has nothing to set");
      assert.equal((await call("POST", "/api/admin/categories/vat", { admin: true, body: { category: "NOSUCH", vatPercent: 20 } })).status, 404);
      assert.equal((await call("POST", "/api/admin/categories/vat", { admin: true, body: { category: "VATDRINKS", vatPercent: 7 } })).status, 400);
      assert.equal((await call("POST", "/api/admin/categories/vat", { role: "staff", body: { category: "VATDRINKS", vatPercent: 20 } })).status, 403, "rates are the owner's");
      // The order already written keeps the rates it was written with.
      assert.deepEqual((await call("GET", "/api/admin/tables/V1/bill", { role: "staff" })).json.bill.vatBreakdown.map((group) => group.percent), [10, 20]);

      const open = (await call("GET", "/api/admin/tables/V1/bill", { role: "staff" })).json.bill;
      assert.equal((await call("POST", "/api/admin/checkout", {
        role: "staff", body: { table: "V1", items: open.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "card", amount: open.total }] }
      })).status, 201);
      for (const product of [soup, cola, juice, set]) await call("DELETE", `/api/admin/products/${product.id}`, { admin: true });
      await call("DELETE", "/api/admin/tables/V1", { admin: true });
    }],

    ["a receipt names every order it paid, and an order split over receipts is named on each", async () => {
      const staff = { role: "staff" };
      const dish = async (sku, price) => (await call("POST", "/api/admin/products", { admin: true, body: { sku, names: { zh: sku, de: sku, en: sku }, kind: "food", category: "ORDNOS", price, printStation: "kitchen", published: true, available: true } })).json.product;
      const a = await dish("ON-A", 5);
      const b = await dish("ON-B", 6);
      const token = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "ON1" } })).json.table.token;
      const order = async (id, items) => (await call("POST", "/api/orders", { tableToken: token, body: { clientRequestId: id, table: "ON1", note: "", items } })).json.order;
      const one = await order("ordnos-1", [{ id: a.id, qty: 2 }]);
      const two = await order("ordnos-2", [{ id: b.id, qty: 1 }]);
      const bill = async () => (await call("GET", "/api/admin/tables/ON1/bill", staff)).json.bill.items;
      const pay = async (items, amount) => (await call("POST", "/api/admin/checkout", { ...staff, body: { table: "ON1", items: items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.quantity ?? item.qty })), payments: [{ type: "card", amount }] } })).json.receipt;
      // One bowl of the first order alone: that order only.
      const items = await bill();
      const bowl = items.find((item) => item.name === "ON-A");
      const split = await pay([{ orderItemId: bowl.orderItemId, quantity: 1 }], 5);
      assert.deepEqual(split.orderNos, [one.no]);
      // The rest of both orders in one receipt: both numbers, and the first order is named again.
      const rest = await bill();
      const merged = await pay(rest, 11);
      assert.deepEqual([...merged.orderNos].sort(), [one.no, two.no].sort());
      assert.deepEqual((await call("GET", "/api/admin/receipts?limit=50", staff)).json.receipts.find((entry) => entry.id === merged.id).orderNos.slice().sort(), [one.no, two.no].sort());
      for (const product of [a, b]) await call("DELETE", `/api/admin/products/${product.id}`, { admin: true });
      await call("DELETE", "/api/admin/tables/ON1", { admin: true });
    }],

    ["the register: split receipts, cash change, vouchers, storno, the day's closing and a journal that shows any change", async () => {
      const staff = { role: "staff" };
      const checkout = (body, auth = staff) => call("POST", "/api/admin/checkout", { ...auth, body });
      // Start after a closing, so the day's totals below are this check's alone.
      await call("POST", "/api/admin/day-closings", { admin: true });

      const dish = async (body) => (await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: body.sku, de: body.sku, en: body.sku }, published: true, available: true, ...body } })).json.product;
      const noodles = await dish({ sku: "REG-N", kind: "food", category: "REGTEST", price: 10, printStation: "kitchen" });
      const tea = await dish({ sku: "REG-T", kind: "drink", category: "REGTEST", price: 4, printStation: "bar" });
      const token = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "K1" } })).json.table.token;
      const order = async (clientRequestId, items) => (await call("POST", "/api/orders", { tableToken: token, body: { clientRequestId, table: "K1", note: "", items } })).json.order;
      const placed = await order("contract-register-1", [{ id: noodles.id, qty: 2 }, { id: tea.id, qty: 1 }]);
      const lines = async () => (await call("GET", "/api/admin/tables/K1/bill", staff)).json.bill.items;
      const lineOf = async (sku) => (await lines()).find((item) => item.name === sku);

      // One guest pays one bowl by card: a receipt of that line alone.
      const first = await checkout({ table: "K1", items: [{ orderItemId: (await lineOf("REG-N")).orderItemId, quantity: 1 }], payments: [{ type: "card", amount: 10 }] });
      assert.equal(first.status, 201, JSON.stringify(first.json));
      const a = first.json.receipt;
      assert.equal(a.type, "sale");
      assert.equal(a.totalCents, 1000);
      assert.deepEqual(a.vat, [{ percent: 10, grossCents: 1000, netCents: 909, vatCents: 91 }]);
      assert.equal(a.fiscalStatus, "unsigned", "no signature until fiskaly is connected");
      assert.equal(a.table, "K1");
      assert.deepEqual(a.orderNos, [placed.no], "the receipt names the order the guest was told");
      assert.deepEqual((await call("GET", `/api/admin/receipts/${a.id}`, staff)).json.receipt.orderNos, [placed.no]);
      assert.deepEqual((await call("GET", "/api/admin/receipts?limit=50", staff)).json.receipts.find((entry) => entry.id === a.id).orderNos, [placed.no]);
      assert.equal((await lineOf("REG-N")).qty, 1, "the paid bowl is off the bill");
      assert.equal((await call("GET", "/api/admin/tables/overview", staff)).json.tables.find((entry) => entry.table === "K1").state, "seated", "the table is not paid yet");

      // What does not add up is refused, with a reason a cashier can read.
      const rest = await lines();
      const all = rest.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty }));
      assert.equal((await checkout({ items: [{ orderItemId: all[0].orderItemId, quantity: 5 }], payments: [{ type: "cash", amount: 50 }] })).status, 400, "more than is left");
      const short = await checkout({ items: all, payments: [{ type: "cash", amount: 13 }] });
      assert.equal(short.status, 400);
      assert.match(short.json.error, /13\.00.*14\.00/);
      assert.equal((await checkout({ items: all, payments: [{ type: "cheque", amount: 14 }] })).status, 400);
      assert.equal((await checkout({ items: all, payments: [{ type: "cash", amount: 14, tendered: 10 }] })).status, 400, "less handed over than it pays");
      assert.equal((await checkout({ items: all, payments: [{ type: "cash", amount: 14, tendered: 14.5, tip: 1 }] })).status, 400, "the cash handed over pays the tip too");
      assert.equal((await checkout({ items: all, payments: [{ type: "card", amount: 14, tip: -1 }] })).status, 400, "no negative tip");
      assert.equal((await checkout({ items: all, payments: [{ type: "card", amount: 14, tip: 600 }] })).status, 400, "a tip of 600 is a slip of the finger");
      assert.equal((await checkout({ items: all, payments: [{ type: "voucher", amount: 14, tip: 1, voucherCode: "NOSUCH" }] })).status, 400, "no tip on a voucher");
      assert.equal((await checkout({ items: all, payments: [{ type: "cash", amount: 14 }] }, { role: "kitchen" })).status, 403);

      // The rest in cash, with a 20 note: the change is worked out, the table is free.
      const second = await checkout({ table: "K1", items: all, payments: [{ type: "cash", amount: 14, tendered: 20 }], clientRequestId: "contract-register-b" });
      assert.equal(second.status, 201, JSON.stringify(second.json));
      const b = second.json.receipt;
      assert.equal(b.receiptNo, a.receiptNo + 1, "receipt numbers run on without a gap");
      assert.deepEqual(b.payments, [{ type: "cash", amountCents: 1400, tenderedCents: 2000, changeCents: 600 }]);
      assert.deepEqual(b.vat.map((group) => [group.percent, group.grossCents]), [[10, 1000], [20, 400]]);
      assert.equal((await call("GET", "/api/admin/tables/overview", staff)).json.tables.find((entry) => entry.table === "K1").state, "free");
      const again = await checkout({ table: "K1", items: all, payments: [{ type: "cash", amount: 14 }], clientRequestId: "contract-register-b" });
      assert.equal(again.json.receipt.id, b.id, "a retried checkout is the same receipt, not a second one");
      assert.equal((await checkout({ items: all, payments: [{ type: "cash", amount: 14 }] })).status, 400, "a paid line cannot be paid twice");

      // A value voucher: on the receipt at 0%, its VAT is due when it is spent.
      const sold = await checkout({ vouchers: [{ amount: 30 }], payments: [{ type: "card", amount: 30 }] });
      assert.equal(sold.status, 201, JSON.stringify(sold.json));
      const c = sold.json.receipt;
      assert.deepEqual(c.vat, [{ percent: 0, grossCents: 3000, netCents: 3000, vatCents: 0 }]);
      const code = c.lines[0].code;
      assert.match(code, /^[2-9A-HJ-NP-Z]{5}-[2-9A-HJ-NP-Z]{5}$/);
      assert.equal((await call("GET", `/api/admin/vouchers/${code.toLowerCase().replace("-", "")}`, staff)).json.voucher.balanceCents, 3000, "a code typed without its dash, in small letters, is found");
      assert.equal((await checkout({ vouchers: [{ amount: 10 }], payments: [{ type: "voucher", amount: 10, voucherCode: code }] })).status, 400, "a voucher cannot pay for a voucher");

      // Spent in part on the next order, the rest in cash.
      await order("contract-register-2", [{ id: noodles.id, qty: 2 }]);
      const next = await lines();
      assert.equal((await checkout({ items: next.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "voucher", amount: 20, voucherCode: "NOSUCH" }] })).status, 400);
      const tooMuch = await checkout({ items: next.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "voucher", amount: 31, voucherCode: code }] });
      assert.equal(tooMuch.status, 400);
      const spent = await checkout({ table: "K1", items: next.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "voucher", amount: 12, voucherCode: code }, { type: "cash", amount: 8 }] });
      assert.equal(spent.status, 201, JSON.stringify(spent.json));
      const d = spent.json.receipt;
      assert.equal((await call("GET", `/api/admin/vouchers/${code}`, staff)).json.voucher.balanceCents, 1800);

      // A storno: the manager's, with a reason; the same lines negated, under a number of its own.
      assert.equal((await call("POST", `/api/admin/receipts/${b.id}/storno`, { ...staff, body: { reason: "wrong table" } })).status, 403);
      assert.equal((await call("POST", `/api/admin/receipts/${b.id}/storno`, { admin: true, body: { reason: "" } })).status, 400);
      const cancelled = await call("POST", `/api/admin/receipts/${b.id}/storno`, { admin: true, body: { reason: "wrong table" } });
      assert.equal(cancelled.status, 201, JSON.stringify(cancelled.json));
      const e = cancelled.json.receipt;
      assert.equal(e.type, "storno");
      assert.equal(e.refersTo, b.id);
      assert.equal(e.refersToNo, b.receiptNo);
      assert.equal(e.totalCents, -1400);
      assert.equal(e.reason, "wrong table");
      assert.deepEqual(e.orderNos, [placed.no], "a storno names the order of the receipt it cancels");
      assert.deepEqual(e.lines.map((line) => line.quantity), b.lines.map((line) => -line.quantity));
      assert.equal((await call("GET", `/api/admin/receipts/${b.id}`, staff)).json.receipt.cancelledBy, e.id);
      assert.equal((await call("POST", `/api/admin/receipts/${b.id}/storno`, { admin: true, body: { reason: "twice" } })).status, 409);
      assert.equal((await call("POST", `/api/admin/receipts/${e.id}/storno`, { admin: true, body: { reason: "a storno of a storno" } })).status, 400);
      assert.equal((await call("POST", "/api/admin/receipts/nope/storno", { admin: true, body: { reason: "x" } })).status, 404);
      // Its lines are open again, and the table with them.
      assert.equal((await lines()).reduce((sum, item) => sum + item.qty, 0), 2, "one bowl and the tea, to pay again");
      assert.equal((await call("GET", "/api/admin/tables/overview", staff)).json.tables.find((entry) => entry.table === "K1").state, "seated");
      // An order on a standing receipt cannot just be cancelled.
      assert.equal((await call("PATCH", `/api/orders/${placed.id}/status`, { role: "staff", body: { status: "cancelled" } })).status, 400);

      // A voucher partly spent cannot be taken back; the receipt it paid can, and gives the money back to it.
      assert.equal((await call("POST", `/api/admin/receipts/${c.id}/storno`, { admin: true, body: { reason: "refund" } })).status, 400);
      assert.equal((await call("POST", `/api/admin/receipts/${d.id}/storno`, { admin: true, body: { reason: "refund" } })).status, 201);
      assert.equal((await call("GET", `/api/admin/vouchers/${code}`, staff)).json.voucher.balanceCents, 3000);

      // The day's closing: what the receipts since the last one add up to.
      const preview = (await call("GET", "/api/admin/day-closings/preview", { admin: true })).json.totals;
      assert.equal(preview.sales, 4);
      assert.equal(preview.stornos, 2);
      assert.equal(preview.grossCents, 1000 + 3000, "a cancelled sale adds up to nothing");
      assert.deepEqual(preview.payments, { cash: 0, card: 4000, voucher: 0, balance: 0 });
      assert.equal(preview.vouchersSoldCents, 3000);
      assert.equal((await call("GET", "/api/admin/day-closings/preview", staff)).status, 403);
      const closed = await call("POST", "/api/admin/day-closings", { admin: true });
      assert.equal(closed.status, 201);
      assert.equal(closed.json.closing.totals.lastReceiptNo, preview.lastReceiptNo);
      assert.equal((await call("POST", "/api/admin/day-closings", { admin: true })).status, 409, "nothing since");
      assert.equal((await call("GET", "/api/admin/day-closings", { admin: true })).json.closings[0].closingNo, closed.json.closing.closingNo);

      // The journal: everything above, in order, each entry chained to the one before.
      const today = new Date().toISOString().slice(0, 10);
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const journal = await call("GET", `/api/admin/journal?from=${today}&to=${tomorrow}`, { admin: true });
      assert.equal(journal.status, 200, JSON.stringify(journal.json));
      assert.deepEqual(journal.json.verification, { ok: true, brokenAt: null, reason: null });
      const kinds = journal.json.entries.map((entry) => entry.kind);
      for (const kind of ["order.created", "receipt.issued", "receipt.storno", "day.closed"]) assert.ok(kinds.includes(kind), kind);
      const seqs = journal.json.entries.map((entry) => entry.seq);
      assert.deepEqual(seqs, seqs.map((_, index) => seqs[0] + index), "no gap");
      const issued = journal.json.entries.find((entry) => entry.kind === "receipt.issued" && entry.ref === b.id);
      assert.equal(issued.payload.totalCents, 1400, "the journal keeps the whole receipt");
      assert.equal((await call("GET", `/api/admin/journal?from=${today}`, { admin: true })).status, 400);
      const instants = await call("GET", `/api/admin/journal?from=${encodeURIComponent(`${today}T00:00:00.000Z`)}&to=${encodeURIComponent(`${tomorrow}T00:00:00.000Z`)}`, { admin: true });
      assert.equal(instants.json.entries.length, journal.json.entries.length, "a day as an instant is the same day");
      assert.equal((await call("GET", "/api/admin/journal?from=yesterday&to=today", { admin: true })).status, 400);
      assert.equal((await call("GET", `/api/admin/journal?from=${today}&to=${tomorrow}`, staff)).status, 403);

      await call("PATCH", `/api/orders/${placed.id}/status`, { role: "staff", body: { status: "preparing" } });
      await call("DELETE", "/api/admin/tables/K1", { admin: true });
      for (const product of [noodles, tea]) await call("DELETE", `/api/admin/products/${product.id}`, { admin: true });
    }],

    ["the day's closing is emailed to the owner's address, and only when one is set", async () => {
      const staff = { role: "staff" };
      await call("POST", "/api/admin/day-closings", { admin: true });
      const save = (closingEmail) => call("PUT", "/api/admin/settings", { admin: true, body: { closingEmail } });
      assert.equal((await save("not an address")).status, 400);
      assert.equal((await save("a@x.com, b@x.com")).status, 400, "one address");
      const dish = (await call("POST", "/api/admin/products", { admin: true, body: { sku: "CLM-N", names: { zh: "CLM-N", de: "CLM-N", en: "CLM-N" }, kind: "food", category: "CLMTEST", price: 10, printStation: "kitchen", published: true, available: true } })).json.product;
      const token = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "CL1" } })).json.table.token;
      const sell = async (id) => {
        const placed = await call("POST", "/api/orders", { tableToken: token, body: { clientRequestId: `closing-mail-${id}`, table: "CL1", note: "", items: [{ id: dish.id, qty: 1 }] } });
        assert.equal(placed.status, 201, JSON.stringify(placed.json));
        const line = (await call("GET", "/api/admin/tables/CL1/bill", staff)).json.bill.items[0];
        const paid = await call("POST", "/api/admin/checkout", { ...staff, body: { table: "CL1", items: [{ orderItemId: line.orderItemId, quantity: 1 }], payments: [{ type: "cash", amount: 10 }] } });
        assert.equal(paid.status, 201);
      };
      const mails = async () => (await call("GET", "/api/admin/mail/outbox?limit=100", { admin: true })).json.messages.filter((entry) => entry.to === "owner-closing@example.com");
      const before = (await mails()).length;
      await sell("a");
      assert.equal((await call("POST", "/api/admin/day-closings", { admin: true })).status, 201);
      assert.equal((await mails()).length, before, "no address, no mail");
      assert.equal((await save("owner-closing@example.com")).json.closingEmail, "owner-closing@example.com");
      await sell("b");
      const closed = await call("POST", "/api/admin/day-closings", { admin: true });
      assert.equal(closed.status, 201);
      const sent = (await mails())[0];
      assert.ok(sent, "the closing's summary reached the owner");
      assert.match(sent.subject, new RegExp(`Z-Bon #${closed.json.closing.closingNo}`));
      assert.match(sent.text, /10[.,]00/, "the day's takings");
      assert.equal((await save("")).json.closingEmail, "");
    }],

    ["staff open a member for a guest without a smartphone: no password, no bonus, once per number", async () => {
      const staff = { role: "staff" };
      const open = (body, auth = staff) => call("POST", "/api/admin/members", { ...auth, body });
      await call("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: true } });
      assert.equal((await open({ name: "Oma" })).status, 400, "a number or an email is needed");
      const made = await open({ name: "Oma Huber", phone: "+43 660 5550101" });
      assert.equal(made.status, 201, JSON.stringify(made.json));
      assert.equal(made.json.existed, false);
      assert.equal(made.json.member.phone, "+436605550101");
      assert.equal(made.json.member.name, "Oma Huber");
      assert.equal(made.json.member.points, 0, "no sign-up bonus for an account staff opened");
      assert.ok(made.json.member.cardNo, "the card number is issued as usual");
      const again = await open({ phone: "0043 660 5550101" });
      assert.equal(again.status, 200);
      assert.equal(again.json.existed, true);
      assert.equal(again.json.member.id, made.json.member.id, "the same number opens nothing twice");
      const found = await call("GET", `/api/admin/members?login=${encodeURIComponent("+43 660 5550101")}`, staff);
      assert.equal(found.json.member.id, made.json.member.id, "found at the till afterwards");
      const mailed = await open({ email: "Oma@Example.com" });
      assert.equal(mailed.status, 201);
      assert.equal(mailed.json.member.email, "oma@example.com");
    }],
    ["a category discount on the checkout comes off that category's dishes only, on the real bill, to the cent", async () => {
      const staff = { role: "staff" };
      const dish = async (body) => (await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: body.sku, de: body.sku, en: body.sku }, published: true, available: true, printStation: "kitchen", ...body } })).json.product;
      const wine = await dish({ sku: "CAT-W", kind: "drink", category: "CATDRINK", price: 3.7 });
      const stew = await dish({ sku: "CAT-S", kind: "food", category: "CATFOOD", price: 12.35 });
      const token = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "CD1" } })).json.table.token;
      assert.equal((await call("POST", "/api/orders", { tableToken: token, body: { clientRequestId: "contract-category-1", table: "CD1", note: "", items: [{ id: wine.id, qty: 3 }, { id: stew.id, qty: 1 }] } })).status, 201);
      const items = (await call("GET", "/api/admin/tables/CD1/bill", staff)).json.bill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty }));
      // 3 x 3.70 = 11.10 at 20%; 10% off is 1.11, so the bill is 9.99 + 12.35, not the full 23.45.
      const refused = await call("POST", "/api/admin/checkout", { ...staff, body: { table: "CD1", items, categoryDiscounts: [{ category: "catdrink", percent: 10 }], payments: [{ type: "cash", amount: 23.45 }] } });
      assert.equal(refused.status, 400, "paying the undiscounted total is refused: the discount is on the bill");
      const paid = await call("POST", "/api/admin/checkout", { ...staff, body: { table: "CD1", items, categoryDiscounts: [{ category: "catdrink", percent: 10 }], payments: [{ type: "cash", amount: 22.34 }] } });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      const receipt = paid.json.receipt;
      assert.equal(receipt.totalCents, 2234);
      assert.deepEqual(receipt.lines.filter((line) => line.kind === "discount").map((line) => [line.category, line.totalCents]), [["catdrink", -111]], "one discount line, for the drinks alone");
      assert.deepEqual(receipt.vat, [{ percent: 10, grossCents: 1235, netCents: 1123, vatCents: 112 }, { percent: 20, grossCents: 999, netCents: 833, vatCents: 166 }]);
    }],

    ["members' stored value: top-up with a bonus tier at 0%, balance payment on a bill, storno refunds and reversals, the manager's hand-change", async () => {
      const staff = { role: "staff" };
      const topUp = (body, auth = staff) => call("POST", "/api/admin/topup", { ...auth, body: { reason: "现金充值", ...body } });
      const lookup = (login, auth = staff) => call("GET", `/api/admin/members?login=${encodeURIComponent(login)}`, auth);

      // A member signs up by mobile number — the way they are found at the till.
      await call("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: true } });
      const member = (await call("POST", "/api/customer/register", { body: { email: "+43 660 9988776", name: "Guthaben Gast", password: "stored-value-9" } })).json.customer;
      assert.equal(member.balanceCents, 0);
      assert.equal(member.phone, "+436609988776");

      // Top-up is off until the owner switches it on, and only cash or card pays it.
      assert.equal((await topUp({ memberId: member.id, amount: 50, payments: [{ type: "cash", amount: 50 }] })).status, 400, "top-up off");
      await call("PUT", "/api/admin/settings", { admin: true, body: { membership: { enabled: true, tiers: [{ thresholdCents: 10000, bonusCents: 1000 }] } } });

      // 50 euros, below the tier: no bonus. The receipt is one 0% line (a
      // multi-purpose voucher), not a sale of anything yet.
      const first = await topUp({ memberId: member.id, amount: 50, payments: [{ type: "cash", amount: 50, tendered: 50 }], clientRequestId: "topup-a" });
      assert.equal(first.status, 201, JSON.stringify(first.json));
      assert.equal(first.json.member.balanceCents, 5000);
      assert.equal(first.json.receipt.lines[0].kind, "topup");
      assert.deepEqual(first.json.receipt.orderNos, [], "a top-up belongs to no order");
      assert.deepEqual(first.json.receipt.vat, [{ percent: 0, grossCents: 5000, netCents: 5000, vatCents: 0 }]);
      assert.equal(first.json.receipt.totalCents, 5000);
      assert.equal((await topUp({ memberId: member.id, amount: 50, payments: [{ type: "cash", amount: 50 }], clientRequestId: "topup-a" })).json.receipt.id, first.json.receipt.id, "a retried top-up is the same receipt");
      assert.equal((await topUp({ memberId: "no-such", amount: 50, payments: [{ type: "card", amount: 50 }] })).status, 404, "no such member");
      assert.equal((await topUp({ memberId: member.id, amount: 50, payments: [{ type: "voucher", amount: 50 }] })).status, 400, "a top-up is cash or card");
      assert.equal((await topUp({ memberId: member.id, amount: 50, payments: [{ type: "cash", amount: 40 }] })).status, 400, "the payment must match");
      // The reason a top-up is booked is required (防止绕过): no free credit without a trace.
      assert.equal((await call("POST", "/api/admin/topup", { ...staff, body: { memberId: member.id, amount: 50, payments: [{ type: "cash", amount: 50 }] } })).status, 400, "a top-up needs a reason");
      assert.equal((await topUp({ memberId: member.id, amount: 50, reason: "   ", payments: [{ type: "cash", amount: 50 }] })).status, 400, "a blank reason is no reason");

      // 100 euros reaches the tier: 10 euros on top (充100送10). The bonus is the
      // house's gift — the member paid 100, the balance grows by 110.
      const bonusTopUp = await topUp({ memberId: member.id, amount: 100, payments: [{ type: "card", amount: 100 }] });
      assert.equal(bonusTopUp.status, 201, JSON.stringify(bonusTopUp.json));
      assert.equal(bonusTopUp.json.receipt.totalCents, 10000, "only the money paid is on the receipt");
      assert.equal(bonusTopUp.json.member.balanceCents, 16000);
      assert.equal((await lookup("0660 9988776")).json.member.balanceCents, 16000, "found by the number written any way");

      // A bill paid from the balance (余额支付): booked at its real VAT, settled
      // from stored value like a voucher — and it works in a split.
      const dish = async (body) => (await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: body.sku, de: body.sku, en: body.sku }, published: true, available: true, ...body } })).json.product;
      const noodles = await dish({ sku: "MEM-N", kind: "food", category: "MEMTEST", price: 10, printStation: "kitchen" });
      const token = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "M1" } })).json.table.token;
      const order = async (clientRequestId, qty) => (await call("POST", "/api/orders", { tableToken: token, body: { clientRequestId, table: "M1", note: "", items: [{ id: noodles.id, qty }] } })).json.order;
      const lineOf = async () => (await call("GET", "/api/admin/tables/M1/bill", staff)).json.bill.items[0];

      await order("mem-order-1", 2);
      const billLine = await lineOf();
      assert.equal((await call("POST", "/api/admin/checkout", { ...staff, body: { table: "M1", items: [{ orderItemId: billLine.orderItemId, quantity: 2 }], payments: [{ type: "balance", amount: 200, memberId: member.id }] } })).status, 400, "more than the balance holds? no — more than the bill");
      const paid = await call("POST", "/api/admin/checkout", { ...staff, body: { table: "M1", items: [{ orderItemId: billLine.orderItemId, quantity: 2 }], payments: [{ type: "balance", amount: 20, memberId: member.id }] } });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      const balancePayment = paid.json.receipt.payments[0];
      assert.equal(balancePayment.type, "balance");
      assert.equal(balancePayment.memberId, member.id);
      assert.deepEqual(paid.json.receipt.vat, [{ percent: 10, grossCents: 2000, netCents: 1818, vatCents: 182 }], "the food is taxed, not the tender");
      assert.equal((await lookup("+436609988776")).json.member.balanceCents, 14000, "the bill came off the balance");

      // That bill cancelled: the money goes back to the member.
      assert.equal((await call("POST", `/api/admin/receipts/${paid.json.receipt.id}/storno`, { role: "manager", body: { reason: "wrong member" } })).status, 201);
      assert.equal((await lookup("+436609988776")).json.member.balanceCents, 16000, "the storno gave the balance back");

      // A balance payment names a member the house knows, or it is refused.
      await order("mem-order-2", 2);
      const openLine = await lineOf();
      assert.equal((await call("POST", "/api/admin/checkout", { ...staff, body: { table: "M1", items: [{ orderItemId: openLine.orderItemId, quantity: 2 }], payments: [{ type: "balance", amount: 20, memberId: "no-such" }] } })).status, 400, "no such member for a balance payment");
      // Settle the open bill so the table is free to tidy up.
      assert.equal((await call("POST", "/api/admin/checkout", { ...staff, body: { table: "M1", items: [{ orderItemId: openLine.orderItemId, quantity: 2 }], payments: [{ type: "balance", amount: 20, memberId: member.id }] } })).status, 201);

      // The manager changes a member's balance by hand, with a note; a waiter cannot.
      assert.equal((await call("POST", `/api/admin/customers/${member.id}/balance`, { ...staff, body: { amount: -5, note: "x" } })).status, 403);
      const adjusted = await call("POST", `/api/admin/customers/${member.id}/balance`, { role: "manager", body: { amount: -5, note: "goodwill correction" } });
      assert.equal(adjusted.status, 200, JSON.stringify(adjusted.json));
      assert.equal(adjusted.json.customer.balanceCents, 13500);
      assert.equal((await call("POST", `/api/admin/customers/${member.id}/balance`, { role: "manager", body: { amount: -9999, note: "too much" } })).status, 409, "cannot take more than is there");
      assert.equal((await call("POST", `/api/admin/customers/${member.id}/balance`, { role: "manager", body: { amount: 0, note: "nothing" } })).status, 400);

      // A top-up cancelled: the money and its bonus come back out of the balance.
      const reversible = await topUp({ memberId: member.id, amount: 100, payments: [{ type: "card", amount: 100 }] });
      assert.equal(reversible.json.member.balanceCents, 24500);
      assert.equal((await call("POST", `/api/admin/receipts/${reversible.json.receipt.id}/storno`, { role: "manager", body: { reason: "topped up by mistake" } })).status, 201);
      assert.equal((await lookup("+436609988776")).json.member.balanceCents, 13500, "the top-up and its bonus are taken back");

      // The console sees the balance and its ledger.
      const detail = (await call("GET", `/api/admin/customers/${member.id}`, { role: "manager" })).json;
      assert.equal(detail.customer.balanceCents, 13500);
      assert.ok(detail.balance.some((entry) => entry.reason === "bonus"), "the ledger keeps the bonus");
      assert.ok(detail.balance.some((entry) => entry.reason === "spend"), "and the spend");
      // 会员数据导出: the manager downloads every member as one CSV; a waiter cannot, it is never cached, and each export is audited.
      assert.equal((await call("GET", "/api/admin/members/export", staff)).status, 403, "staff may not export members");
      assert.equal((await call("GET", "/api/admin/members/export", {})).status, 401);
      const exported = await call("GET", "/api/admin/members/export?lang=en", { role: "manager" });
      assert.equal(exported.status, 200);
      assert.match(String(exported.headers["content-type"]), /text\/csv/);
      assert.match(String(exported.headers["content-disposition"]), /attachment; filename="members_\d{4}-\d{2}-\d{2}\.csv"/);
      assert.equal(exported.headers["cache-control"], "no-store");
      const csvText = Buffer.from(exported.bytes).toString("utf8");
      assert.ok(csvText.startsWith("\uFEFFsep=;\r\n"), "BOM and separator hint");
      const csvLines = csvText.trim().split("\r\n");
      assert.equal(csvLines.length - 2, Number(exported.headers["x-member-count"]), "one line per member");
      assert.ok(csvLines.some((line) => line.includes("+436609988776") && line.includes('"135.00"')), "the member's phone and balance 135.00 (English: point)");
      assert.ok(csvLines.slice(2).every((line) => /^="\d{12}";/.test(line)), "every member has a 12-digit card number, old accounts included");
      const memberLine = csvLines.find((line) => line.includes("+436609988776"));
      assert.equal(memberLine.split(";")[6], '"135.00"', "balance column is the live balance");
      assert.ok(csvLines.every((line, i) => i < 2 || /^="\d{12}";/.test(line)), "card numbers are Excel text");
      const german = Buffer.from((await call("GET", "/api/admin/members/export?lang=de", { role: "manager" })).bytes).toString("utf8");
      assert.ok(german.includes('"135,00"'), "German export uses the comma");
      assert.equal(exported.headers["x-cards-pending"], "0");
      assert.match(memberLine.split(";")[5], /^"\d+"$/, "points column is a number");
      const again = Buffer.from((await call("GET", "/api/admin/members/export?lang=en", { role: "manager" })).bytes).toString("utf8").replace(/^\uFEFF/, "");
      assert.equal(again.split("\r\n").map((l) => l.split(";")[0]).join(), csvLines.concat("").map((l) => l.split(";")[0]).join(), "second export: same card numbers, none reissued");
      assert.ok(!/password|hash|salt|token/i.test(csvLines[1]), "no credential column");
      const exportAudit = (await call("GET", "/api/admin/audit", { role: "manager" })).json.entries.find((entry) => entry.route === "/api/admin/members/export");
      assert.ok(exportAudit && exportAudit.detail.exported === "members" && exportAudit.detail.rows === Number(exported.headers["x-member-count"]) && Number.isInteger(exportAudit.detail.cardsIssued), "the export is in the audit log with its row count");

      // Every top-up and hand-adjust carries why and who (会员储值操作记录): the
      // reason booked at the till and the manager who changed the balance.
      assert.ok(detail.balance.some((entry) => entry.reason === "topup" && entry.note === "现金充值"), "a top-up keeps its reason");
      assert.ok(detail.balance.some((entry) => entry.reason === "adjust" && entry.operator === "manager"), "a hand-adjust keeps who made it");

      await call("DELETE", "/api/admin/tables/M1", { admin: true });
      await call("DELETE", `/api/admin/products/${noodles.id}`, { admin: true });
      await call("DELETE", `/api/admin/customers/${member.id}`, { role: "manager" });
      await call("PUT", "/api/admin/settings", { admin: true, body: { membership: { enabled: false, tiers: [] }, customerAccounts: false } });
    }],

    ["a top-up earns no points, a bill paid from the balance earns them in full at 10 euros a point, and a hand-credited member reaching their tier", async () => {
      const staff = { role: "staff" };
      const topUp = (body) => call("POST", "/api/admin/topup", { ...staff, body: { reason: "现金充值", ...body } });
      const pointsOf = async (id) => (await call("GET", `/api/admin/customers/${id}`, { role: "manager" })).json.customer.points;
      await call("PUT", "/api/admin/settings", { admin: true, body: {
        customerAccounts: true,
        membership: { enabled: true, tiers: [] },
        loyalty: { enabled: true, pointsPerEuro: 1, eurosPerPoint: 10, rewards: [], maxRewardsPerOrder: 1 },
        memberTiers: { enabled: true, tiers: [{ name: "Silber", thresholdCents: 10000, discountPercent: 0 }, { name: "Gold", thresholdCents: 1000000, discountPercent: 0 }] }
      } });
      const member = (await call("POST", "/api/customer/register", { body: { email: "+43 660 1234321", name: "Punkte Gast", password: "points-at-ten-1" } })).json.customer;

      // 105 euros put in: a top-up is not a purchase, so it earns nothing.
      const start = await pointsOf(member.id);
      const paidIn = await topUp({ memberId: member.id, amount: 105, payments: [{ type: "cash", amount: 105 }] });
      assert.equal(paidIn.status, 201, JSON.stringify(paidIn.json));
      assert.equal(await pointsOf(member.id), start, "a top-up earns no points");

      // A 50-euro bill paid wholly from that balance earns its 5 points (1 per 10 euros).
      const dish = (await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: "PT", de: "PT", en: "PT" }, sku: "PT-1", kind: "food", category: "PTTEST", price: 50, printStation: "kitchen", published: true, available: true } })).json.product;
      const token = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "P1" } })).json.table.token;
      const memberToken = (await call("POST", "/api/customer/sign-in", { body: { email: "+43 660 1234321", password: "points-at-ten-1" } })).json.token;
      assert.ok(memberToken, "the member signs in");
      const placed = await call("POST", "/api/orders", { tableToken: token, customerToken: memberToken, body: { clientRequestId: "pt-order-1", table: "P1", note: "", items: [{ id: dish.id, qty: 1 }] } });
      assert.equal(placed.status, 201, JSON.stringify(placed.json));
      const line = (await call("GET", "/api/admin/tables/P1/bill", staff)).json.bill.items[0];
      const bill = await call("POST", "/api/admin/checkout", { ...staff, body: { table: "P1", items: [{ orderItemId: line.orderItemId, quantity: 1 }], payments: [{ type: "balance", amount: 50, memberId: member.id }] } });
      assert.equal(bill.status, 201, JSON.stringify(bill.json));
      const ledger = (await call("GET", "/api/customer/points", { customerToken: memberToken })).json.entries;
      assert.ok(ledger.some((entry) => entry.reason === "earn" && entry.ref === bill.json.receipt.id), "paying from the balance earns points like any other payment");
      const settled = await pointsOf(member.id);
      assert.equal(settled, start + 5, "50 euros spent, 5 points");

      // A top-up and its cancellation leave the points alone.
      const again = await topUp({ memberId: member.id, amount: 30, payments: [{ type: "card", amount: 30 }] });
      assert.equal(await pointsOf(member.id), settled);
      assert.equal((await call("POST", `/api/admin/receipts/${again.json.receipt.id}/storno`, { role: "manager", body: { reason: "mistake" } })).status, 201);
      assert.equal(await pointsOf(member.id), settled, "a cancelled top-up changes no points");

      // 成长值 counts what the house credits by hand too: 105 put in, then a big
      // credit at the counter lifts the member to the top tier.
      const before = (await call("GET", `/api/admin/customers/${member.id}`, { role: "manager" })).json.customer.membership;
      assert.equal(before.tierLevel, 1);
      assert.equal(before.tier, "Silber");
      await call("POST", `/api/admin/customers/${member.id}/balance`, { role: "manager", body: { amount: 9999, note: "VIP" } });
      const after = (await call("GET", `/api/admin/customers/${member.id}`, { role: "manager" })).json.customer.membership;
      assert.equal(after.tier, "Gold");
      assert.equal(after.tierLevel, 2);
      assert.equal(after.tierCount, 2);
      // The console's list carries the same level, from one grouped query.
      const listed = (await call("GET", "/api/admin/customers?q=1234321", { role: "manager" })).json.customers.find((row) => row.id === member.id);
      assert.equal(listed?.membership?.tier, "Gold", "the member list shows the level");
      assert.equal(listed?.membership?.tierLevel, 2);
      // Sorting and the level filter run over every guest, not the newest page.
      const top = (await call("GET", "/api/admin/customers?sort=level&limit=1", { role: "manager" })).json.customers;
      assert.equal(top.length, 1);
      assert.equal(top[0].membership.tier, "Gold", "highest level first, beyond the page size");
      const golds = (await call("GET", "/api/admin/customers?tier=Gold", { role: "manager" })).json.customers;
      assert.ok(golds.length > 0 && golds.every((row) => row.membership.tier === "Gold") && golds.some((row) => row.id === member.id));
      const byPoints = (await call("GET", "/api/admin/customers?sort=points", { role: "manager" })).json.customers;
      assert.ok(byPoints.every((row, at) => at === 0 || byPoints[at - 1].points >= row.points), "points, high to low");

      await call("DELETE", "/api/admin/tables/P1", { admin: true });
      await call("DELETE", `/api/admin/products/${dish.id}`, { admin: true });
      await call("DELETE", `/api/admin/customers/${member.id}`, { role: "manager" });
      await call("PUT", "/api/admin/settings", { admin: true, body: { membership: { enabled: false, tiers: [] }, memberTiers: { enabled: false, tiers: [] }, loyalty: { enabled: false, pointsPerEuro: 1, eurosPerPoint: 10, rewards: [], maxRewardsPerOrder: 1 }, customerAccounts: false } });
    }],

    ["the POS: paired devices, waiters' PINs, tables locked to the device that has them open, takeaway, moving a table, settlement", async () => {
      // Only the manager pairs a device; its token is what lets waiters sign in on it.
      assert.equal((await call("POST", "/api/admin/pos-devices", { role: "staff", body: { name: "Tablet A" } })).status, 403);
      assert.equal((await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: " " } })).status, 400);
      const pairA = await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet A" } });
      assert.equal(pairA.status, 201, JSON.stringify(pairA.json));
      const deviceA = pairA.json.token;
      const deviceB = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Phone B" } })).json.token;

      // The waiters, with their PINs; no PIN ever comes back.
      const hire = (body) => call("POST", "/api/admin/staff", { admin: true, body });
      const li = (await hire({ name: "Li", pin: "1234" })).json.staff;
      const wang = (await hire({ name: "Wang", role: "manager", pin: "987654" })).json.staff;
      assert.deepEqual(li, { id: li.id, name: "Li", role: "staff", active: true });
      assert.equal((await hire({ name: "Li", pin: "1111" })).status, 400, "one waiter per name");
      assert.equal((await hire({ name: "Zhao", pin: "12" })).status, 400, "a PIN is 4 to 6 digits");
      assert.equal((await hire({ name: "Zhao" })).status, 400, "a new waiter needs a PIN");
      assert.equal((await hire({ name: "Zhao", role: "owner", pin: "1234" })).status, 400);

      // A device that is not paired gets neither the names nor a sign-in.
      assert.equal((await call("GET", "/api/pos/staff")).status, 401);
      assert.equal((await call("POST", "/api/pos/sign-in", { body: { staffId: li.id, pin: "1234" } })).status, 401);
      const listed = (await call("GET", "/api/pos/staff", { deviceToken: deviceA })).json.staff;
      assert.deepEqual(listed.map((person) => person.name).filter((name) => ["Li", "Wang"].includes(name)).sort(), ["Li", "Wang"]);
      assert.ok(listed.every((person) => !("pin_hash" in person) && !("pinHash" in person)));
      assert.equal((await call("POST", "/api/pos/sign-in", { deviceToken: deviceA, body: { staffId: li.id, pin: "0000" } })).status, 401);
      const liSession = (await call("POST", "/api/pos/sign-in", { deviceToken: deviceA, body: { staffId: li.id, pin: "1234" } })).json;
      assert.ok(liSession.token);
      assert.equal(liSession.staff.name, "Li");
      const wangSession = (await call("POST", "/api/pos/sign-in", { deviceToken: deviceB, body: { staffId: wang.id, pin: "987654" } })).json;
      const asLi = { token: liSession.token };
      const asWang = { token: wangSession.token };

      assert.equal((await call("GET", "/api/pos/floor", asLi)).status, 200);
      assert.equal((await call("GET", "/api/pos/floor", { role: "staff" })).status, 403, "the POS is for a waiter signed in on a device");
      assert.equal((await call("GET", "/api/admin/products", asLi)).status, 403, "a waiter's PIN is not the manager's console");

      // Li opens table P1: it is Li's device's until Li closes it or leaves it alone.
      const claim = await call("POST", "/api/pos/tables/p1/claim", asLi);
      assert.equal(claim.status, 200, JSON.stringify(claim.json));
      assert.equal(claim.json.claim.staffName, "Li");
      const refused = await call("POST", "/api/pos/tables/P1/claim", asWang);
      assert.equal(refused.status, 409);
      assert.match(refused.json.error, /Li/);
      assert.ok((await call("GET", "/api/pos/floor", asWang)).json.claims.some((entry) => entry.table === "P1" && entry.staffName === "Li"));

      // Li orders on it; the ticket says who. Wang cannot add to it meanwhile.
      const dishes = (await call("GET", "/api/catalog")).json.products.filter((product) => !product.bundleItems?.length);
      const [food] = dishes.filter((product) => product.kind === "food");
      const [drink] = dishes.filter((product) => product.kind === "drink");
      const posOrder = (auth, table, clientRequestId, items) => call("POST", "/api/pos/orders", { ...auth, body: { clientRequestId, table, note: "", items } });
      const ordered = await posOrder(asLi, "P1", "contract-pos-1", [{ id: food.id, qty: 2 }, { id: drink.id, qty: 1 }]);
      assert.equal(ordered.status, 201, JSON.stringify(ordered.json));
      const jobs = (await call("GET", "/api/admin/print-jobs?status=queued&limit=200", { role: "staff" })).json.jobs.filter((job) => job.orderId === ordered.json.order.id);
      assert.ok(jobs.length && jobs.every((job) => job.payload.staffName === "Li"), "the kitchen ticket names the waiter");
      assert.equal((await posOrder(asWang, "P1", "contract-pos-2", [{ id: food.id, qty: 1 }])).status, 409);

      // The console sees the floor as it stands: who has P1 open, who took the
      // order, and each waiter — where signed in, which tables, the shift so far.
      const p1Now = (await call("GET", "/api/admin/tables/overview", { admin: true })).json.tables.find((entry) => entry.table === "P1");
      assert.deepEqual(p1Now.openOn, { staffId: li.id, staffName: "Li", shared: false });
      assert.equal(p1Now.orders[0].staffName, "Li");
      assert.equal((await call("GET", "/api/orders?limit=20", { admin: true })).json.orders.find((order) => order.id === ordered.json.order.id).staffName, "Li");
      const liNow = (await call("GET", "/api/admin/staff/activity", { admin: true })).json.staff.find((entry) => entry.id === li.id);
      assert.equal(liNow.online, true);
      assert.equal(liNow.devices.length, 1);
      assert.deepEqual(liNow.tables, ["P1"]);
      assert.equal(liNow.shift.receipts, 0);
      assert.equal((await call("GET", "/api/admin/staff/activity", asLi)).status, 403, "the manager's view");

      // Closed on Li's device, it is anyone's.
      assert.equal((await call("DELETE", "/api/pos/tables/P1/claim", asLi)).status, 204);
      assert.equal((await call("POST", "/api/pos/tables/P1/claim", asWang)).status, 200);

      // Wang takes payment for the food with 10% off; Li cannot pay it from the other device.
      const bill = (await call("GET", "/api/admin/tables/P1/bill", asWang)).json.bill;
      const foodLine = bill.items.find((item) => item.name === ordered.json.order.items[0].name);
      assert.equal((await call("POST", "/api/admin/checkout", { ...asLi, body: { table: "P1", items: [{ orderItemId: foodLine.orderItemId, quantity: 2 }], payments: [{ type: "cash", amount: 1 }] } })).status, 409);
      const foodCents = Math.round(food.price * 100) * 2;
      const off = Math.round(foodCents * 10 / 100);
      const paid = await call("POST", "/api/admin/checkout", {
        ...asWang, body: { table: "P1", items: [{ orderItemId: foodLine.orderItemId, quantity: 2 }], discountPercent: 10, payments: [{ type: "card", amount: (foodCents - off) / 100 }] }
      });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      assert.equal(paid.json.receipt.staffName, "Wang");
      assert.equal(paid.json.receipt.totalCents, foodCents - off);
      const discount = paid.json.receipt.lines.find((line) => line.kind === "discount");
      assert.equal(discount.totalCents, -off);
      assert.deepEqual(paid.json.receipt.vat.map((group) => group.grossCents), [foodCents - off], "the discount comes off the rate it applies to");
      assert.equal(paid.json.receipt.lines[0].names.de, food.names.de, "the receipt keeps the German name for the front printer");
      assert.equal((await call("POST", "/api/admin/checkout", { ...asWang, body: { items: [], discountPercent: 150, vouchers: [{ amount: 5 }], payments: [{ type: "cash", amount: 5 }] } })).status, 400);

      // The guests move to P2; their drink goes with them.
      assert.equal((await call("POST", "/api/pos/tables/P1/move", { ...asWang, body: { to: "P1" } })).status, 400);
      const moved = await call("POST", "/api/pos/tables/P1/move", { ...asWang, body: { to: "P2" } });
      assert.equal(moved.status, 200, JSON.stringify(moved.json));
      assert.deepEqual(moved.json, { from: "P1", to: "P2", moved: 1 });
      const p2 = (await call("GET", "/api/admin/tables/P2/bill", asWang)).json.bill;
      assert.equal(p2.items.length, 1);
      assert.equal((await call("POST", "/api/pos/tables/P1/move", { ...asWang, body: { to: "P3" } })).status, 404, "nothing left on P1");

      // Onto a table with its own open bill, a plain move is refused — only a
      // merge said as one combines the bills.
      assert.equal((await call("POST", "/api/pos/tables/P3/claim", asWang)).status, 200);
      assert.equal((await posOrder(asWang, "P3", "contract-pos-3", [{ id: food.id, qty: 1 }])).status, 201);
      assert.equal((await call("POST", "/api/pos/tables/P4/claim", asWang)).status, 200);
      assert.equal((await posOrder(asWang, "P4", "contract-pos-4", [{ id: food.id, qty: 1 }])).status, 201);
      const refusedMerge = await call("POST", "/api/pos/tables/P3/move", { ...asWang, body: { to: "P4" } });
      assert.equal(refusedMerge.status, 409, JSON.stringify(refusedMerge.json));
      assert.match(refusedMerge.json.error, /P4/);
      assert.equal((await call("GET", "/api/admin/tables/P3/bill", asWang)).json.bill.items.length, 1, "the refused move leaves P3's bill alone");
      const merged = await call("POST", "/api/pos/tables/P3/move", { ...asWang, body: { to: "P4", merge: true } });
      assert.equal(merged.status, 200, JSON.stringify(merged.json));
      assert.deepEqual(merged.json, { from: "P3", to: "P4", moved: 1 });
      assert.equal((await call("GET", "/api/admin/tables/P4/bill", asWang)).json.bill.items.length, 2, "both bills are on P4 after the merge");
      assert.equal((await call("GET", "/api/admin/tables/P3/bill", asWang)).json.bill.items.length, 0);

      // Takeaway: the next pickup number, as a table of its own; the ticket carries it.
      const takeaway = await call("POST", "/api/pos/takeaway", asLi);
      assert.equal(takeaway.status, 201, JSON.stringify(takeaway.json));
      assert.equal(takeaway.json.table, `TA-${takeaway.json.pickupNo}`);
      const second = (await call("POST", "/api/pos/takeaway", asWang)).json;
      assert.equal(second.pickupNo, takeaway.json.pickupNo + 1, "a number another device has open is taken");
      const togo = await posOrder(asLi, takeaway.json.table, "contract-pos-togo", [{ id: food.id, qty: 1 }]);
      assert.equal(togo.status, 201, JSON.stringify(togo.json));
      const togoJob = (await call("GET", "/api/admin/print-jobs?status=queued&limit=200", { role: "staff" })).json.jobs.find((job) => job.orderId === togo.json.order.id);
      assert.equal(togoJob.payload.pickupNo, takeaway.json.pickupNo);
      const togoBill = (await call("GET", `/api/admin/tables/${takeaway.json.table}/bill`, asLi)).json.bill;
      // All but a euro in cash with 50 cents' tip out of a note five over, the euro by card with 2 euros' tip.
      const togoCents = Math.round(togoBill.total * 100);
      const cashCents = togoCents - 100;
      const liPaid = await call("POST", "/api/admin/checkout", {
        ...asLi, body: { table: takeaway.json.table, items: togoBill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [
          { type: "cash", amount: cashCents / 100, tendered: (cashCents + 500) / 100, tip: 0.5 },
          { type: "card", amount: 1, tip: 2 }
        ] }
      });
      assert.equal(liPaid.status, 201, JSON.stringify(liPaid.json));
      assert.equal(liPaid.json.receipt.totalCents, togoCents, "a tip is not in the receipt's total");
      assert.deepEqual(liPaid.json.receipt.payments, [
        { type: "cash", amountCents: cashCents, tipCents: 50, tenderedCents: cashCents + 500, changeCents: 450 },
        { type: "card", amountCents: 100, tipCents: 200 }
      ]);
      const liShift = (await call("GET", "/api/admin/staff/activity", { admin: true })).json.staff.find((entry) => entry.id === li.id).shift;
      assert.equal(liShift.receipts, 1);
      assert.equal(liShift.payments.cash, cashCents, "the cash Li holds");
      assert.deepEqual(liShift.tips, { cash: 50, card: 200 });

      // Settlement: Li hands in the cash Li took, less the card tip Li keeps; Wang's is Wang's.
      const preview = (await call("GET", "/api/pos/settlement", asLi)).json.totals;
      assert.equal(preview.receipts, 1);
      assert.equal(preview.payments.cash, cashCents);
      assert.equal(preview.tipsCents, 250);
      assert.equal(preview.handInCents, cashCents - 200, "the card tip came in on the restaurant's terminal");
      assert.equal((await call("GET", `/api/pos/settlement?staffId=${wang.id}`, asLi)).status, 403, "only the manager looks at another waiter's");
      const settled = await call("POST", "/api/pos/settlement", { ...asLi, body: {} });
      assert.equal(settled.status, 201, JSON.stringify(settled.json));
      assert.equal(settled.json.settlement.staffName, "Li");
      assert.equal((await call("POST", "/api/pos/settlement", { ...asLi, body: {} })).status, 409, "nothing since");
      assert.equal((await call("POST", "/api/pos/settlement", { ...asWang, body: { staffId: li.id } })).status, 409, "the manager may, but there is nothing");
      assert.equal((await call("POST", "/api/pos/settlement", { ...asWang, body: {} })).status, 201);
      assert.ok((await call("GET", "/api/pos/settlements", asWang)).json.settlements.some((entry) => entry.staffName === "Li"));

      // The cash drawer: opened with a float, money in and out with why, counted at the end.
      assert.equal((await call("GET", "/api/pos/drawer", asLi)).json.drawer, null, "no drawer open yet");
      assert.equal((await call("POST", "/api/pos/drawer/movements", { ...asLi, body: { kind: "out", amount: 5, reason: "Gemüse" } })).status, 409, "no drawer to take it from");
      assert.equal((await call("POST", "/api/pos/drawer/close", { ...asLi, body: { amount: 0 } })).status, 409, "nothing to count");
      const opened = await call("POST", "/api/pos/drawer/open", { ...asLi, body: { float: 150 } });
      assert.equal(opened.status, 201, JSON.stringify(opened.json));
      assert.equal(opened.json.drawer.totals.expectedCents, 15000);
      assert.equal(opened.json.drawer.openedBy, "Li");
      assert.equal((await call("POST", "/api/pos/drawer/open", { ...asWang, body: { float: 100 } })).status, 409, "one drawer open at a time");
      assert.equal((await call("POST", "/api/pos/drawer/movements", { ...asLi, body: { kind: "out", amount: 12.4, reason: "Gemüse vom Markt" } })).status, 201);
      assert.equal((await call("POST", "/api/pos/drawer/movements", { ...asWang, body: { kind: "in", amount: 50, reason: "Wechselgeld von der Bank" } })).status, 201);
      assert.equal((await call("POST", "/api/pos/drawer/movements", { ...asLi, body: { kind: "out", amount: 5, reason: "   " } })).status, 400, "money out says why");
      assert.equal((await call("POST", "/api/pos/drawer/movements", { ...asLi, body: { kind: "out", amount: 0, reason: "nichts" } })).status, 400);
      // A sale in cash with a tip the waiter keeps, and a card tip paid out of the till.
      const drawerTa = (await call("POST", "/api/pos/takeaway", asLi)).json;
      assert.equal((await posOrder(asLi, drawerTa.table, "contract-pos-drawer", [{ id: food.id, qty: 2 }])).status, 201);
      const drawerBill = (await call("GET", `/api/admin/tables/${drawerTa.table}/bill`, asLi)).json.bill;
      const drawerCents = Math.round(drawerBill.total * 100);
      assert.equal((await call("POST", "/api/admin/checkout", {
        ...asLi, body: { table: drawerTa.table, items: drawerBill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [
          { type: "cash", amount: (drawerCents - 100) / 100, tip: 1 },
          { type: "card", amount: 1, tip: 3 }
        ] }
      })).status, 201);
      const running = (await call("GET", "/api/pos/drawer", asWang)).json.drawer;
      const expected = 15000 + (drawerCents - 100) + 5000 - 1240 - 300;
      assert.deepEqual(
        { cash: running.totals.cashSalesCents, cardTips: running.totals.cardTipsCents, cashTips: running.totals.cashTipsCents, in: running.totals.inCents, out: running.totals.outCents, expected: running.totals.expectedCents },
        { cash: drawerCents - 100, cardTips: 300, cashTips: 100, in: 5000, out: 1240, expected }
      );
      assert.deepEqual(running.movements.map((movement) => [movement.kind, movement.amountCents, movement.staffName]), [["out", 1240, "Li"], ["in", 5000, "Wang"]]);
      // Counted note by note, fifty cents short.
      assert.equal((await call("POST", "/api/pos/drawer/close", { ...asLi, body: { counts: { 300: 1 } } })).status, 400, "there is no 3 euro note");
      const counts = {};
      let left = expected - 50;
      for (const denomination of [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]) {
        if (left >= denomination) { counts[denomination] = Math.floor(left / denomination); left -= counts[denomination] * denomination; }
      }
      const counted = await call("POST", "/api/pos/drawer/close", { ...asLi, body: { counts, note: "Münzen nachgezählt" } });
      assert.equal(counted.status, 201, JSON.stringify(counted.json));
      assert.equal(counted.json.drawer.open, false);
      assert.equal(counted.json.drawer.totals.countedCents, expected - 50);
      assert.equal(counted.json.drawer.totals.differenceCents, -50, "fifty cents short");
      assert.deepEqual(counted.json.drawer.counts, Object.fromEntries(Object.entries(counts).map(([key, value]) => [String(key), value])));
      assert.equal((await call("GET", "/api/pos/drawer", asLi)).json.drawer, null, "counted is closed");
      const drawerJob = (await call("GET", "/api/admin/print-jobs?status=queued&limit=200", { role: "staff" })).json.jobs.find((job) => job.payload?.kind === "drawer");
      assert.equal(drawerJob?.payload.drawer.totals.differenceCents, -50, "the count goes to the front printer");
      assert.equal((await call("GET", "/api/pos/drawers", asLi)).status, 403, "the history is the manager's");
      assert.equal((await call("GET", "/api/pos/drawers", asWang)).json.drawers[0].totals.countedCents, expected - 50);
      await call("DELETE", `/api/pos/tables/${drawerTa.table}/claim?force=1`, asWang);

      // In the journal: who moved what, who settled.
      const today = new Date().toISOString().slice(0, 10);
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const kinds = (await call("GET", `/api/admin/journal?from=${today}&to=${tomorrow}`, { admin: true })).json.entries.map((entry) => entry.kind);
      for (const kind of ["table.moved", "staff.settled", "drawer.opened", "drawer.out", "drawer.in", "drawer.closed"]) assert.ok(kinds.includes(kind), kind);

      // Waiters with short or spaced names ("y", "y y") sign in by username cleanly, and can be deleted.
      const yStaff = (await hire({ name: "y  y", pin: "1122" })).json.staff;
      const asY = await call("POST", "/api/pos/sign-in", { deviceToken: deviceA, body: { name: "  y   y " } });
      assert.equal(asY.status, 200);
      assert.equal(asY.json.staff.name, "y y");
      assert.equal((await call("DELETE", `/api/admin/staff/${yStaff.id}`, { admin: true })).status, 204);

      // A waiter switched off is signed out at once.
      assert.equal((await call("PUT", `/api/admin/staff/${li.id}`, { admin: true, body: { active: false } })).status, 200);
      assert.equal((await call("GET", "/api/pos/floor", asLi)).status, 401);

      // A waiter can also be deleted (and a second delete returns 404).
      assert.equal((await call("DELETE", `/api/admin/staff/${li.id}`, { admin: true })).status, 204);
      assert.equal((await call("DELETE", `/api/admin/staff/${li.id}`, { admin: true })).status, 404);
      assert.equal((await call("GET", "/api/admin/staff", { admin: true })).json.staff.some((entry) => entry.id === li.id), false);

      // Leave the room as it was found.
      for (const table of ["P1", "P2", "P3", "P4", takeaway.json.table, second.table]) await call("DELETE", `/api/pos/tables/${table}/claim?force=1`, asWang);
      const p2Left = (await call("GET", "/api/admin/tables/P2/bill", asWang)).json.bill;
      await call("POST", "/api/admin/checkout", { ...asWang, body: { table: "P2", items: p2Left.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "card", amount: p2Left.total }] } });
      const p4Left = (await call("GET", "/api/admin/tables/P4/bill", asWang)).json.bill;
      await call("POST", "/api/admin/checkout", { ...asWang, body: { table: "P4", items: p4Left.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "card", amount: p4Left.total }] } });
      await call("PUT", `/api/admin/staff/${wang.id}`, { admin: true, body: { active: false } });
      for (const device of (await call("GET", "/api/admin/pos-devices", { admin: true })).json.devices) {
        assert.equal((await call("DELETE", `/api/admin/pos-devices/${device.id}`, { admin: true })).status, 204);
      }
    }],

    ["a dish sent to the kitchen is voided with a reason, a receipt printed again as a copy", async () => {
      const device = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet V" } })).json.token;
      const zhou = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Zhou", pin: "4321" } })).json.staff;
      const asZhou = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: device, body: { staffId: zhou.id, pin: "4321" } })).json.token };
      const [food] = (await call("GET", "/api/catalog")).json.products.filter((product) => product.kind === "food" && !product.bundleItems?.length);
      const cents = Math.round(food.price * 100);
      assert.equal((await call("POST", "/api/pos/tables/V1/claim", asZhou)).status, 200);
      const order = (await call("POST", "/api/pos/orders", { ...asZhou, body: { clientRequestId: "contract-void-1", table: "V1", note: "", items: [{ id: food.id, qty: 3 }] } })).json.order;
      const line = (await call("GET", "/api/admin/tables/V1/bill", asZhou)).json.bill.items[0];
      // A waiter's order seats the table: its guests may order from their phones too (shared/ordering.mjs).
      assert.ok((await call("GET", "/api/pos/floor", asZhou)).json.tables.find((table) => table.table === "V1").orderingUntil, "a POS order opens the table");

      // 退菜: one of three, with a reason. The order stays as sent; the bill loses one.
      const voidOne = (body) => call("POST", "/api/pos/tables/V1/void", { ...asZhou, body: { orderItemId: line.orderItemId, ...body } });
      assert.equal((await voidOne({ quantity: 1 })).status, 400, "a void says why");
      assert.equal((await voidOne({ quantity: 4, reason: "zu viel" })).status, 400, "no more than is open");
      assert.equal((await call("POST", "/api/pos/tables/V1/void", { ...asZhou, body: { orderItemId: "no-such-line", quantity: 1, reason: "x" } })).status, 404);
      const voided = await voidOne({ quantity: 1, reason: "Gast hat storniert" });
      assert.equal(voided.status, 201, JSON.stringify(voided.json));
      assert.deepEqual({ quantity: voided.json.void.quantity, amountCents: voided.json.void.amountCents, staffName: voided.json.void.staffName }, { quantity: 1, amountCents: cents, staffName: "Zhou" });
      const after = (await call("GET", "/api/admin/tables/V1/bill", asZhou)).json.bill;
      assert.equal(after.items[0].qty, 2);
      assert.equal(Math.round(after.total * 100), cents * 2);
      const listed = (await call("GET", "/api/orders?limit=50", { admin: true })).json.orders.find((entry) => entry.id === order.id);
      assert.equal(listed.items[0].qty, 3, "the order as it was sent");
      assert.equal(listed.items[0].voided, 1);
      assert.equal(Math.round(listed.total * 100), cents * 2, "its total, less the void");
      // The kitchen stops cooking it: a void ticket, without a price.
      const ticket = (await call("GET", "/api/admin/print-jobs?status=queued&limit=200", { role: "staff" })).json.jobs.find((job) => job.payload.kind === "void" && job.orderId === order.id);
      assert.equal(ticket.printerRole, food.printStation ?? "kitchen");
      assert.deepEqual({ reason: ticket.payload.reason, quantity: ticket.payload.items[0].quantity, staffName: ticket.payload.staffName }, { reason: "Gast hat storniert", quantity: 1, staffName: "Zhou" });
      assert.ok(!/price|Cents/i.test(JSON.stringify(ticket.payload)), "no price on a kitchen ticket");
      // In the journal, and on Zhou's shift.
      const day = new Date().toISOString().slice(0, 10);
      const next = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      assert.ok((await call("GET", `/api/admin/journal?from=${day}&to=${next}`, { admin: true })).json.entries.some((entry) => entry.kind === "item.voided" && entry.payload.reason === "Gast hat storniert"));
      assert.deepEqual((await call("GET", "/api/pos/settlement", asZhou)).json.totals.voids, { count: 1, cents });
      // 操作记到人: the void's audit entry names Zhou, not just the role token the whole floor shares.
      const voidAudit = (await call("GET", "/api/admin/audit", { admin: true })).json.entries
        .find((entry) => entry.route === "/api/pos/tables/V1/void" && entry.status === 201);
      assert.ok(voidAudit, "the void leaves an audit entry");
      assert.equal(voidAudit.detail.actor, "Zhou", "the audit entry names who did it");

      // Paid, then printed again for the guest: the same receipt, marked a copy.
      const paid = (await call("POST", "/api/admin/checkout", { ...asZhou, body: { table: "V1", items: [{ orderItemId: line.orderItemId, quantity: 2 }], payments: [{ type: "card", amount: after.total }] } })).json.receipt;
      assert.equal(paid.totalCents, cents * 2);
      assert.equal((await voidOne({ quantity: 1, reason: "zu spät" })).status, 404, "nothing open to void once paid");
      assert.equal((await call("POST", `/api/admin/receipts/${paid.id}/print`, asZhou)).status, 204);
      assert.equal((await call("POST", "/api/admin/receipts/no-such-receipt/print", asZhou)).status, 404);
      const copy = (await call("GET", "/api/admin/print-jobs?status=queued&limit=200", { role: "staff" })).json.jobs.find((job) => job.payload.kind === "receipt" && job.payload.copy && job.payload.receipt.id === paid.id);
      assert.ok(copy, "the copy is on the front printer's queue");

      // The last open dish voided, the rest paid: the table is settled and free.
      await call("POST", "/api/pos/orders", { ...asZhou, body: { clientRequestId: "contract-void-2", table: "V1", note: "", items: [{ id: food.id, qty: 1 }] } });
      const last = (await call("GET", "/api/admin/tables/V1/bill", asZhou)).json.bill.items[0];
      assert.equal((await call("POST", "/api/pos/tables/V1/void", { ...asZhou, body: { orderItemId: last.orderItemId, quantity: 1, reason: "falscher Tisch" } })).status, 201);
      assert.equal((await call("GET", "/api/admin/tables/V1/bill", asZhou)).json.bill.items.length, 0);
      const v1 = (await call("GET", "/api/admin/tables/overview", { admin: true })).json.tables.find((entry) => entry.table === "V1");
      assert.ok(!v1 || v1.state === "free", "nothing left on V1");

      // 沽清 is gone: there is no endpoint, and a dish is always on the menu.
      assert.equal((await call("PUT", `/api/pos/products/${food.id}/availability`, { ...asZhou, body: { available: false } })).status, 404);
      assert.ok((await call("GET", "/api/catalog")).json.products.some((product) => product.id === food.id));

      // Leave the room as it was found.
      await call("DELETE", "/api/pos/tables/V1/claim", asZhou);
      await call("PUT", `/api/admin/staff/${zhou.id}`, { admin: true, body: { active: false } });
      for (const paired of (await call("GET", "/api/admin/pos-devices", { admin: true })).json.devices) await call("DELETE", `/api/admin/pos-devices/${paired.id}`, { admin: true });
    }],

    ["every write tells the console and the POS at once, and the menus only about the dishes", async () => {
      const staff = await listen(`${liveBase}/ws?role=staff`);
      const guest = await listen(`${liveBase}/ws?table=05`);
      try {
        assert.equal((await staff.next()).type, "connected");
        assert.equal((await guest.next()).type, "connected");

        // A signal, never data: the type and the table, and nothing to leak.
        assert.equal((await call("POST", "/api/admin/tables", { admin: true, body: { table: "lv1" } })).status, 201);
        const registered = await staff.next();
        assert.deepEqual({ type: registered.type, table: registered.table }, { type: "floor.changed", table: "LV1" });
        assert.deepEqual(Object.keys(registered).sort(), ["at", "table", "type"]);

        // A refused write and a read say nothing; the next event is the next change.
        assert.equal((await call("POST", "/api/admin/tables", { admin: true, body: { table: "!!" } })).status, 400);
        await call("GET", "/api/admin/tables/overview", { admin: true });
        assert.equal((await call("DELETE", "/api/admin/tables/LV1", { admin: true })).status, 204);
        const removed = await staff.next();
        assert.deepEqual({ type: removed.type, table: removed.table }, { type: "floor.changed", table: "LV1" });

        // The dishes: everybody, the guests included — and the guests heard nothing before it.
        const current = (await call("GET", "/api/admin/settings", { admin: true })).json;
        assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { menuTitle: current.menuTitle } })).status, 200);
        assert.equal((await staff.next()).type, "catalog.changed");
        assert.equal((await guest.next()).type, "catalog.changed", "a guest hears of the dishes, and of nothing on the floor");
      } finally {
        staff.close();
        guest.close();
      }
    }],

    ["guests register with an email, keep favourites, and sign in and out", async () => {
      // Counted from zero: no sign-up bonus here (it has its own check further down).
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { signupPoints: 0 } } })).status, 200);
      const guest = { email: "Mei.Lin@Example.com", name: "Mei", password: "noodles-4-life" };
      const closed = await call("POST", "/api/customer/register", { body: guest });
      assert.equal(closed.status, 403, "no guest accounts until the owner wants them");
      assert.equal(closed.json.code, "ACCOUNTS_OFF");
      await call("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: true } });
      assert.equal((await call("GET", "/api/catalog")).json.menu.accounts, true);

      assert.equal((await call("POST", "/api/customer/register", { body: { ...guest, email: "not-an-email" } })).status, 400);
      assert.equal((await call("POST", "/api/customer/register", { body: { ...guest, password: "short" } })).status, 400);
      const registered = await call("POST", "/api/customer/register", { body: guest });
      assert.equal(registered.status, 201, JSON.stringify(registered.json));
      assert.ok(registered.json.token);
      assert.match(registered.json.customer.cardNo, /^[1-9]\d{11}$/, "a new member is given a 12-digit card number");
      assert.deepEqual({ ...registered.json.customer, id: "", createdAt: "", cardNo: undefined }, { id: "", email: "mei.lin@example.com", name: "Mei", points: 0, balanceCents: 0, createdAt: "", emailVerified: false, cardNo: undefined });
      const again = await call("POST", "/api/customer/register", { body: { ...guest, email: "mei.lin@example.com" } });
      assert.equal(again.status, 409);
      assert.equal(again.json.code, "EMAIL_TAKEN");

      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email: guest.email, password: "wrong-password" } })).status, 401);
      const signedIn = await call("POST", "/api/customer/sign-in", { body: { email: " MEI.LIN@example.com ", password: guest.password } });
      assert.equal(signedIn.status, 200);
      const token = signedIn.json.token;
      // A guest's session opens nothing of the restaurant's.
      assert.equal((await call("GET", "/api/admin/session", { token })).status, 401);
      assert.equal((await call("GET", "/api/customer")).status, 401);
      const me = await call("GET", "/api/customer", { customerToken: token });
      assert.equal(me.status, 200);
      assert.equal(me.json.customer.email, "mei.lin@example.com");
      assert.deepEqual(me.json.favorites, []);

      assert.deepEqual((await call("PUT", "/api/customer/favorites/photo-r1", { customerToken: token })).json.favorites, ["photo-r1"]);
      assert.deepEqual((await call("PUT", "/api/customer/favorites/photo-t4", { customerToken: token })).json.favorites, ["photo-r1", "photo-t4"]);
      assert.deepEqual((await call("PUT", "/api/customer/favorites/photo-r1", { customerToken: token })).json.favorites, ["photo-r1", "photo-t4"], "once each");
      assert.equal((await call("PUT", "/api/customer/favorites/no-such-dish", { customerToken: token })).status, 404);
      assert.deepEqual((await call("DELETE", "/api/customer/favorites/photo-t4", { customerToken: token })).json.favorites, ["photo-r1"]);

      assert.equal((await call("PUT", "/api/customer", { customerToken: token, body: { currentPassword: "wrong-password", name: "M" } })).status, 401);
      const renamed = await call("PUT", "/api/customer", { customerToken: token, body: { currentPassword: guest.password, name: "  Mei   Lin " } });
      assert.equal(renamed.status, 200);
      assert.equal(renamed.json.customer.name, "Mei Lin");

      // Deleting one's own account takes the password, and takes everything that was theirs.
      const other = (await call("POST", "/api/customer/register", { body: { email: "brief@example.com", password: "passing-through" } })).json;
      assert.equal((await call("POST", "/api/customer/delete", { customerToken: other.token, body: { password: "nope-nope" } })).status, 401);
      assert.equal((await call("POST", "/api/customer/delete", { customerToken: other.token, body: { password: "passing-through" } })).status, 204);
      assert.equal((await call("GET", "/api/customer", { customerToken: other.token })).status, 401);
      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email: "brief@example.com", password: "passing-through" } })).status, 401);

      assert.equal((await call("POST", "/api/customer/sign-out", { customerToken: token })).status, 204);
      assert.equal((await call("GET", "/api/customer", { customerToken: token })).status, 401);
    }],

    ["a guest orders at a table a waiter opened, or for pickup, within the owner's limits, straight to the kitchen", async () => {
      // The ordering settings are saved whole: what is left out is its default.
      const limits = { enabled: true, dineIn: true, pickup: true, hours: [], requireOpenTable: true, tableSessionHours: 4, maxItems: 5, maxOrderCents: 5000, minIntervalSeconds: 60, maxOpenPickups: 1 };
      await call("PUT", "/api/admin/settings", { admin: true, body: { guestOrdering: limits } });
      const tableToken = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "G1" } })).json.table.token;
      let n = 0;
      const atTable = (items, extra = {}) => call("POST", "/api/guest/orders", { tableToken, ...extra, body: { clientRequestId: `contract-guest-${++n}`, channel: "dine-in", table: "G1", note: "", items } });
      const ramen = [{ id: "photo-r1", qty: 1 }];

      // The menu asks before the cart is filled: not open yet, and only with the card's token.
      const tableState = (token = tableToken) => call("GET", "/api/guest/tables/g1", { tableToken: token });
      assert.deepEqual((await tableState()).json, { table: "G1", open: false });
      assert.equal((await tableState("wrong-token-000")).status, 403);
      const notOpen = await atTable(ramen);
      assert.equal(notOpen.status, 409, "a table nobody opened takes no orders");
      assert.equal(notOpen.json.code, "TABLE_NOT_OPEN");
      assert.equal((await call("POST", "/api/admin/tables/G1/ordering", { body: { open: true } })).status, 401, "opening a table is the floor's");
      const opened = await call("POST", "/api/admin/tables/G1/ordering", { role: "staff", body: { open: true } });
      assert.equal(opened.status, 200);
      assert.equal(opened.json.session.table, "G1");
      const overview = (await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables.find((table) => table.table === "G1");
      assert.ok(overview.orderingUntil > new Date().toISOString(), "the floor sees the table is open for ordering, and until when");
      assert.equal((await tableState()).json.open, true, "and the menu sees it too");

      assert.equal((await atTable([{ id: "photo-r1", qty: 6 }])).json.code, "ORDER_TOO_LARGE", "more items than an order may have");
      const tooDear = await atTable([{ id: "photo-r1", qty: 5 }]);
      assert.equal(tooDear.status, 400, "62.50 is over the 50.00 an order may cost");
      assert.equal(tooDear.json.code, "ORDER_TOO_LARGE");
      assert.equal((await atTable(ramen, { tableToken: "wrong-token-000" })).status, 403);
      const nobody = await atTable(ramen, { customerToken: null });
      assert.equal(nobody.status, 401, "ordering at the table takes a signed-in member");
      assert.equal(nobody.json.code, "SIGN_IN_REQUIRED");
      const legacy = await call("POST", "/api/orders", { tableToken, customerToken: null, body: { clientRequestId: "contract-guest-legacy", table: "G1", note: "", items: ramen } });
      assert.equal(legacy.status, 401, "the older order route asks the same");

      const placed = await atTable([{ id: "photo-r1", qty: 1, note: "少盐" }]);
      assert.equal(placed.status, 201, JSON.stringify(placed.json));
      assert.equal(placed.json.order.channel, "dine-in");
      assert.equal(placed.json.order.table, "G1");
      const ticket = (await call("GET", "/api/admin/print-jobs?status=queued&limit=500", { admin: true })).json.jobs.find((job) => job.orderId === placed.json.order.id);
      assert.deepEqual(ticket.payload.guest, { channel: "dine-in", name: "Haus Gast" }, "the kitchen ticket says the guest ordered it");
      assert.equal(ticket.payload.items[0].note, "少盐", "a guest's per-dish note reaches the kitchen ticket");
      const soon = await atTable(ramen);
      assert.equal(soon.status, 429, "one order a minute from a table");
      assert.equal(soon.json.code, "TOO_SOON");
      assert.ok(Number(soon.headers["retry-after"]) > 0);
      // The phone that placed it follows it without an account.
      const followed = await call("GET", `/api/guest/orders?ids=${placed.json.order.clientRequestId},not-an-order-id`);
      assert.deepEqual(followed.json.orders.map((order) => [order.id, order.status]), [[placed.json.order.id, "new"]]);

      // Outside the hours the owner set, nobody orders.
      const { day, minute } = wallClock(new Date(), (await call("GET", "/api/admin/settings", { admin: true })).json.timeZone);
      await call("PUT", "/api/admin/settings", { admin: true, body: { guestOrdering: { ...limits, minIntervalSeconds: 0, hours: [{ days: [day], from: clockTime(minute + 120), to: clockTime(minute + 180) }] } } });
      const closed = await atTable(ramen);
      assert.equal(closed.status, 409);
      assert.equal(closed.json.code, "ORDERING_CLOSED");
      await call("PUT", "/api/admin/settings", { admin: true, body: { guestOrdering: { ...limits, minIntervalSeconds: 0, hours: [{ days: EVERY_DAY, from: clockTime(minute - 60), to: clockTime(minute + 60) }] } } });
      assert.equal((await atTable(ramen)).status, 201, "within the hours");

      // Pickup: a signed-in guest's, with a number the POS shares.
      const pickup = (items, customerToken, extra = {}) => call("POST", "/api/guest/orders", { customerToken, body: { clientRequestId: `contract-pickup-${++n}`, channel: "pickup", note: "", items, ...extra } });
      const anonymous = await pickup(ramen);
      assert.equal(anonymous.status, 401);
      assert.equal(anonymous.json.code, "SIGN_IN_REQUIRED");
      const guest = (await call("POST", "/api/customer/register", { body: { email: "pickup@example.com", name: "Tao", password: "takeaway-please" } })).json;
      const collected = await pickup(ramen, guest.token);
      assert.equal(collected.status, 201, JSON.stringify(collected.json));
      const order = collected.json.order;
      assert.equal(order.channel, "pickup");
      assert.match(order.table, /^TA-\d+$/);
      assert.equal(order.pickupNo, Number(order.table.slice(3)));
      const pickupTicket = (await call("GET", "/api/admin/print-jobs?status=queued&limit=500", { admin: true })).json.jobs.find((job) => job.orderId === order.id);
      assert.deepEqual({ pickupNo: pickupTicket.payload.pickupNo, guest: pickupTicket.payload.guest }, { pickupNo: order.pickupNo, guest: { channel: "pickup", name: "Tao" } });
      assert.equal((await pickup(ramen, guest.token)).json.code, "TOO_MANY_PICKUPS", "one pickup at a time");
      assert.equal((await pickup(ramen, guest.token, { payment: "online" })).json.code, "PAYMENT_UNAVAILABLE");
      const mine = await call("GET", "/api/customer/orders", { customerToken: guest.token });
      assert.deepEqual(mine.json.orders.map((entry) => [entry.id, entry.channel, entry.pickupNo]), [[order.id, "pickup", order.pickupNo]]);

      // Paid in full, the table is closed for ordering until a waiter opens it again.
      const staff = { role: "staff" };
      const bill = (await call("GET", "/api/admin/tables/G1/bill", staff)).json.bill;
      const paid = await call("POST", "/api/admin/checkout", { ...staff, body: { table: "G1", items: bill.items.map((line) => ({ orderItemId: line.orderItemId, quantity: line.qty })), payments: [{ type: "cash", amount: bill.total }] } });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      assert.equal((await call("GET", "/api/admin/tables/overview", staff)).json.tables.find((table) => table.table === "G1").orderingUntil, null);
      assert.equal((await atTable(ramen)).json.code, "TABLE_NOT_OPEN");
      await call("POST", "/api/admin/tables/G1/ordering", { ...staff, body: { open: true } });
      assert.equal((await call("POST", "/api/admin/tables/G1/ordering", { ...staff, body: { open: false } })).json.session, null);
      assert.equal((await atTable(ramen)).json.code, "TABLE_NOT_OPEN", "closed by hand");
    }],

    ["a waiter's order at the till earns points for the member the cashier scanned, once; a storno takes them back", async () => {
      const staff = { role: "staff" };
      await call("PUT", "/api/admin/settings", { admin: true, body: {
        customerAccounts: true,
        membership: { enabled: true, tiers: [] },
        loyalty: { enabled: true, pointsPerEuro: 1, eurosPerPoint: 1, rewards: [], maxRewardsPerOrder: 1 }
      } });
      const member = (await call("POST", "/api/customer/register", { body: { email: "till-card@example.com", password: "counter-points-1" } })).json;
      const memberId = (await call("GET", "/api/admin/customers?q=till-card@", { admin: true })).json.customers[0].id;
      const pointsOf = async () => (await call("GET", "/api/customer", { customerToken: member.token })).json.customer.points;
      const dish = (await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: "CP", de: "CP", en: "CP" }, sku: "CP-1", kind: "food", category: "CPTEST", price: 20, printStation: "kitchen", published: true, available: true } })).json.product;
      // The waiter's own order, from a signed-in till: no guest account is in it.
      const till = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet CP" } })).json.token;
      const waiter = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Waiter CP", pin: "6543" } })).json.staff;
      const asWaiter = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: till, body: { staffId: waiter.id, pin: "6543" } })).json.token };
      const bill = async (table, id) => {
        await call("POST", "/api/admin/tables", { admin: true, body: { table } });
        await call("POST", `/api/admin/tables/${table}/ordering`, { ...staff, body: { open: true } });
        const placed = await call("POST", "/api/pos/orders", { ...asWaiter, body: { clientRequestId: id, table, note: "", items: [{ id: dish.id, qty: 1 }] } });
        assert.equal(placed.status, 201, JSON.stringify(placed.json));
        return (await call("GET", `/api/admin/tables/${table}/bill`, staff)).json.bill.items[0];
      };
      const pay = (table, line, extra, requestId) => call("POST", "/api/admin/checkout", { ...staff, body: { clientRequestId: requestId, table, items: [{ orderItemId: line.orderItemId, quantity: 1 }], payments: [{ type: "cash", amount: 20 }], ...extra } });

      const unknown = await pay("CP1", await bill("CP1", "cp-order-1"), { pointsMemberId: "no-such" }, "cp-pay-0001");
      assert.equal(unknown.status, 201, JSON.stringify(unknown.json));
      assert.equal(await pointsOf(), 0, "an unknown member earns nothing");

      // Scanned member, 20.00 cash: 20 points. The same request sent again pays out once.
      const line = await bill("CP2", "cp-order-2");
      const body = { clientRequestId: "cp-pay-0003", table: "CP2", pointsMemberId: memberId, discountPercent: 50, discountReason: "member", items: [{ orderItemId: line.orderItemId, quantity: 1 }], payments: [{ type: "cash", amount: 10 }] };
      const ok = await call("POST", "/api/admin/checkout", { ...staff, body });
      assert.equal(ok.status, 201, JSON.stringify(ok.json));
      assert.equal(await pointsOf(), 10, "points on what was paid after the discount");
      await call("POST", "/api/admin/checkout", { ...staff, body });
      assert.equal(await pointsOf(), 10, "a retried checkout earns once");

      // A storno takes them back.
      assert.equal((await call("POST", `/api/admin/receipts/${ok.json.receipt.id}/storno`, { admin: true, body: { reason: "test" } })).status, 201);
      assert.equal(await pointsOf(), 0, "the storno takes the points back");

      // A dish a signed-in guest ordered stays theirs: the scanned member does not take it.
      const other = (await call("POST", "/api/customer/register", { body: { email: "till-other@example.com", password: "counter-points-2" } })).json;
      const otherPoints = async () => (await call("GET", "/api/customer", { customerToken: other.token })).json.customer.points;
      await call("POST", "/api/admin/tables", { admin: true, body: { table: "CP4" } });
      const tok4 = (await call("GET", "/api/admin/tables", { admin: true })).json.tables.find((t) => t.table === "CP4")?.token;
      await call("POST", "/api/admin/tables/CP4/ordering", { ...staff, body: { open: true } });
      const own = await call("POST", "/api/orders", { tableToken: tok4, customerToken: other.token, body: { clientRequestId: "cp-order-4", table: "CP4", note: "", items: [{ id: dish.id, qty: 1 }] } });
      assert.equal(own.status, 201, JSON.stringify(own.json));
      const ownLine = (await call("GET", "/api/admin/tables/CP4/bill", staff)).json.bill.items[0];
      assert.equal((await pay("CP4", ownLine, { pointsMemberId: memberId }, "cp-pay-0004")).status, 201);
      assert.equal(await otherPoints(), 20, "the guest who ordered it earns it");
      assert.equal(await pointsOf(), 0, "the scanned member does not take another guest's dish");

      // No pointsMemberId, paid from the member's balance: the balance payer earns.
      assert.equal((await call("POST", "/api/admin/topup", { ...staff, body: { memberId, amount: 20, reason: "cash", payments: [{ type: "cash", amount: 20 }] } })).status, 201);
      const balLine = await bill("CP5", "cp-order-5");
      const viaBalance = await call("POST", "/api/admin/checkout", { ...staff, body: { clientRequestId: "cp-pay-0005", table: "CP5", items: [{ orderItemId: balLine.orderItemId, quantity: 1 }], payments: [{ type: "balance", amount: 20, memberId }] } });
      assert.equal(viaBalance.status, 201, JSON.stringify(viaBalance.json));
      assert.equal(await pointsOf(), 20, "the member paying from their balance earns without a scan");

      // Programme off: nothing is booked.
      await call("PUT", "/api/admin/settings", { admin: true, body: { loyalty: { enabled: false, pointsPerEuro: 1, eurosPerPoint: 1, rewards: [], maxRewardsPerOrder: 1 } } });
      assert.equal((await pay("CP6", await bill("CP6", "cp-order-6"), { pointsMemberId: memberId }, "cp-pay-0006")).status, 201);
      assert.equal(await pointsOf(), 20, "no points while the programme is off");
    }],

    ["points follow what is paid after a discount: part from the balance, a 20% cut, and a storno takes the same back", async () => {
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { signupPoints: 0 } } })).status, 200);
      await call("PUT", "/api/admin/settings", { admin: true, body: {
        customerAccounts: true,
        guestOrdering: { ...OPEN_ORDERING, pickup: true, hours: [], maxOpenPickups: 5 },
        membership: { enabled: true, tiers: [] },
        loyalty: { enabled: true, pointsPerEuro: 2, eurosPerPoint: 1, rewards: [], maxRewardsPerOrder: 1 }
      } });
      const guest = (await call("POST", "/api/customer/register", { body: { email: "pay-points@example.com", password: "after-discount-1" } })).json;
      const me = async () => (await call("GET", "/api/customer", { customerToken: guest.token })).json.customer;
      const staff = { role: "staff" };
      let n = 0;
      const pickup = (items) => call("POST", "/api/guest/orders", { customerToken: guest.token, body: { clientRequestId: `contract-paid-points-${++n}`, channel: "pickup", note: "", items } });
      const checkout = async (table, extra, payments) => {
        const bill = (await call("GET", `/api/admin/tables/${table}/bill`, staff)).json.bill;
        return call("POST", "/api/admin/checkout", { ...staff, body: { table, items: bill.items.map((line) => ({ orderItemId: line.orderItemId, quantity: line.qty })), ...extra, payments: payments(bill.total) } });
      };

      // 12.50 with 20% off is 10.00 paid: 20 points at 2 a euro, not the 25 of the list price.
      const first = (await pickup([{ id: "photo-r1", qty: 1 }])).json.order;
      const discounted = await checkout(first.table, { discountPercent: 20, discountReason: "regular" }, (total) => [{ type: "cash", amount: Math.round(total * 0.8 * 100) / 100 }]);
      assert.equal(discounted.status, 201, JSON.stringify(discounted.json));
      assert.equal(discounted.json.receipt.totalCents, 1000);
      assert.equal((await me()).points, 20, "points on the discounted price");

      // The same 12.50 part from the balance, part in cash: points on the whole 12.50.
      const id = (await call("GET", "/api/admin/customers?q=pay-points@", { admin: true })).json.customers[0].id;
      const topped = await call("POST", "/api/admin/topup", { ...staff, body: { memberId: id, amount: 5, reason: "现金充值", payments: [{ type: "cash", amount: 5 }] } });
      assert.equal(topped.status, 201, JSON.stringify(topped.json));
      assert.equal((await me()).points, 20, "the top-up earns none");
      const second = (await pickup([{ id: "photo-r1", qty: 1 }])).json.order;
      const mixed = await checkout(second.table, {}, (total) => [{ type: "balance", amount: 5, memberId: id }, { type: "cash", amount: Math.round((total - 5) * 100) / 100 }]);
      assert.equal(mixed.status, 201, JSON.stringify(mixed.json));
      assert.equal((await me()).points, 45, "5.00 from the balance and 7.50 in cash both count: 25 points");

      // One dish comped, one re-priced, one half price: points follow what is left to pay.
      const extra = (await call("POST", "/api/admin/products", { admin: true, body: { names: { zh: "PS", de: "PS", en: "PS" }, sku: "PS-1", kind: "food", category: "PSTEST", price: 20, printStation: "kitchen", published: true, available: true } })).json.product;
      const pairBill = async (changeOf) => {
        const placed = (await pickup([{ id: "photo-r1", qty: 1 }, { id: extra.id, qty: 1 }])).json.order;
        const bill = (await call("GET", `/api/admin/tables/${placed.table}/bill`, staff)).json.bill;
        const items = bill.items.map((line) => ({ orderItemId: line.orderItemId, quantity: line.qty, ...(line.name === "PS" || line.productId === extra.id ? changeOf : {}) }));
        return { placed, items };
      };
      const before = (await me()).points;
      for (const [change, paidEuros, expected] of [[{ comp: true }, 12.5, 25], [{ overridePriceCents: 500 }, 17.5, 35], [{ discountPercent: 50 }, 22.5, 45]]) {
        const { placed, items } = await pairBill(change);
        const sale = await call("POST", "/api/admin/checkout", { ...staff, body: { table: placed.table, items, discountReason: "test", payments: [{ type: "cash", amount: paidEuros }] } });
        assert.equal(sale.status, 201, JSON.stringify(sale.json));
        assert.equal(sale.json.receipt.totalCents, Math.round(paidEuros * 100));
        assert.equal((await me()).points, before + expected, `${JSON.stringify(change)}: ${expected} points`);
        assert.equal((await call("POST", `/api/admin/receipts/${sale.json.receipt.id}/storno`, { admin: true, body: { reason: "reset" } })).status, 201);
        assert.equal((await me()).points, before, "cancelled again, back to where it was");
      }
      await call("DELETE", `/api/admin/products/${extra.id}`, { admin: true });

      // Cancelled: the same points go back, the discounted one first.
      assert.equal((await call("POST", `/api/admin/receipts/${mixed.json.receipt.id}/storno`, { admin: true, body: { reason: "wrong" } })).status, 201);
      assert.equal((await me()).points, 20);
      assert.equal((await call("POST", `/api/admin/receipts/${discounted.json.receipt.id}/storno`, { admin: true, body: { reason: "wrong" } })).status, 201);
      assert.equal((await me()).points, 0);

      await call("DELETE", `/api/admin/customers/${id}`, { role: "manager" });
      await call("PUT", "/api/admin/settings", { admin: true, body: { membership: { enabled: false, tiers: [] }, loyalty: { enabled: false, pointsPerEuro: 1, eurosPerPoint: 10, rewards: [], maxRewardsPerOrder: 1 }, customerAccounts: false } });
    }],

    ["guests earn points on what they pay and spend them on rewards; a storno and a cancellation undo them", async () => {
      // Counted from zero: no sign-up bonus here (it has its own check further down).
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { signupPoints: 0 } } })).status, 200);
      await call("PUT", "/api/admin/settings", { admin: true, body: { guestOrdering: { ...OPEN_ORDERING, pickup: true, hours: [], maxOpenPickups: 5 } } });
      for (const loyalty of [{ pointsPerEuro: -1 }, { rewards: [{ productId: "photo-n1-6", points: 0 }] }, { rewards: [{ productId: "a", points: 1 }, { productId: "a", points: 2 }] }, { maxRewardsPerOrder: 0 }]) {
        assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { loyalty } })).status, 400, `${JSON.stringify(loyalty)} must be refused`);
      }
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { loyalty: { enabled: true, pointsPerEuro: 2, eurosPerPoint: 1, rewards: [{ productId: "photo-n1-6", points: 5 }], maxRewardsPerOrder: 1 } } });
      assert.equal(saved.status, 200);
      assert.deepEqual((await call("GET", "/api/catalog")).json.menu.loyalty, { pointsPerEuro: 2, eurosPerPoint: 1, rewards: [{ productId: "photo-n1-6", points: 5 }], maxRewardsPerOrder: 1 });

      const guest = (await call("POST", "/api/customer/register", { body: { email: "points@example.com", password: "collect-them-all" } })).json;
      const me = async () => (await call("GET", "/api/customer", { customerToken: guest.token })).json.customer;
      let n = 0;
      const pickup = (items) => call("POST", "/api/guest/orders", { customerToken: guest.token, body: { clientRequestId: `contract-points-${++n}`, channel: "pickup", note: "", items } });
      const staff = { role: "staff" };
      const payAll = async (table) => {
        const bill = (await call("GET", `/api/admin/tables/${table}/bill`, staff)).json.bill;
        const payments = bill.total > 0 ? [{ type: "cash", amount: bill.total }] : [];
        return call("POST", "/api/admin/checkout", { ...staff, body: { table, items: bill.items.map((line) => ({ orderItemId: line.orderItemId, quantity: line.qty })), payments } });
      };

      // 12.50 paid at 2 points a euro: 25 points.
      const ramen = (await pickup([{ id: "photo-r1", qty: 1 }])).json.order;
      const receipt = (await payAll(ramen.table)).json.receipt;
      assert.equal((await me()).points, 25);
      const history = (await call("GET", "/api/customer/points", { customerToken: guest.token })).json.entries;
      assert.deepEqual(history.map((entry) => [entry.reason, entry.delta, entry.ref]), [["earn", 25, receipt.id]]);

      // A reward: the dish for 5 points, nothing to pay.
      assert.equal((await pickup([{ id: "photo-n1-6", qty: 2, reward: true }])).status, 400, "one reward an order");
      assert.equal((await pickup([{ id: "photo-r1", qty: 1, reward: true }])).status, 400, "not a reward");
      const tableToken = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "G2" } })).json.table.token;
      const anonymous = await call("POST", "/api/guest/orders", { tableToken, customerToken: null, body: { clientRequestId: "contract-points-anon", channel: "dine-in", table: "G2", note: "", items: [{ id: "photo-n1-6", qty: 1, reward: true }] } });
      assert.equal(anonymous.status, 401, "a reward needs a signed-in guest");
      const rewarded = await pickup([{ id: "photo-n1-6", qty: 1, reward: true }]);
      assert.equal(rewarded.status, 201, JSON.stringify(rewarded.json));
      assert.equal(rewarded.json.order.total, 0);
      assert.ok(rewarded.json.order.items[0].modifiers.some((modifier) => modifier.id === "reward"), "the ticket and the bill say it is a reward");
      assert.equal((await me()).points, 20);

      // Cancelled before it was paid: the points come back.
      assert.equal((await call("PATCH", `/api/orders/${rewarded.json.order.id}/status`, { admin: true, body: { status: "cancelled" } })).status, 200);
      assert.equal((await me()).points, 25);
      // Not cancelled, it is paid with nothing: a receipt of 0.00.
      const second = (await pickup([{ id: "photo-n1-6", qty: 1, reward: true }])).json.order;
      const nothing = await payAll(second.table);
      assert.equal(nothing.status, 201, JSON.stringify(nothing.json));
      assert.equal(nothing.json.receipt.totalCents, 0);
      assert.equal((await me()).points, 20);

      // Too dear now: refused whole, nothing spent.
      await call("PUT", "/api/admin/settings", { admin: true, body: { loyalty: { enabled: true, pointsPerEuro: 2, eurosPerPoint: 1, rewards: [{ productId: "photo-n1-6", points: 500 }], maxRewardsPerOrder: 1 } } });
      const dear = await pickup([{ id: "photo-n1-6", qty: 1, reward: true }]);
      assert.equal(dear.status, 409);
      assert.equal(dear.json.code, "NOT_ENOUGH_POINTS");
      assert.equal((await me()).points, 20);

      // The ramen's receipt cancelled: its 25 points go, as far as there are any left.
      const storno = await call("POST", `/api/admin/receipts/${receipt.id}/storno`, { admin: true, body: { reason: "wrong table" } });
      assert.equal(storno.status, 201);
      assert.equal((await me()).points, 0);
      const reversed = (await call("GET", "/api/customer/points", { customerToken: guest.token })).json.entries[0];
      assert.deepEqual([reversed.reason, reversed.delta], ["reverse", -20]);

      // The manager: finds the guest, adds points with a reason, cannot take more than there are.
      assert.equal((await call("GET", "/api/admin/customers", { role: "staff" })).status, 403, "the guest list is the manager's");
      const found = (await call("GET", "/api/admin/customers?q=points@", { admin: true })).json.customers;
      assert.deepEqual(found.map((customer) => customer.email), ["points@example.com"]);
      const id = found[0].id;
      assert.equal((await call("POST", `/api/admin/customers/${id}/points`, { admin: true, body: { delta: 10, note: "" } })).status, 400, "a change of points says why");
      assert.equal((await call("POST", `/api/admin/customers/${id}/points`, { admin: true, body: { delta: 10, note: "birthday" } })).json.customer.points, 10);
      const overdrawn = await call("POST", `/api/admin/customers/${id}/points`, { admin: true, body: { delta: -11, note: "typo" } });
      assert.equal(overdrawn.status, 409);
      const detail = (await call("GET", `/api/admin/customers/${id}`, { admin: true })).json;
      assert.deepEqual([detail.customer.points, detail.points[0].reason, detail.points[0].note], [10, "adjust", "birthday"]);
      // Everything kept about them, as they may ask for it (GDPR): from their own account, and by the manager for them.
      assert.equal((await call("GET", "/api/customer/export")).status, 401);
      const own = await call("GET", "/api/customer/export", { customerToken: guest.token });
      assert.equal(own.status, 200);
      assert.equal(own.headers["cache-control"], "no-store");
      assert.equal(own.json.format, "zhaoyun-customer-export/1");
      assert.equal(own.json.account.email, "points@example.com");
      assert.equal(typeof own.json.restaurant.name, "string");
      assert.ok([ramen.id, second.id].every((orderId) => own.json.orders.some((order) => order.id === orderId)), "every order placed with the account");
      assert.deepEqual(own.json.points.map((entry) => entry.reason).sort(), ["adjust", "earn", "redeem", "redeem", "refund", "reverse"].sort());
      assert.ok(!/password|salt|hash/i.test(JSON.stringify(own.json.account)), "never the password's hash");
      assert.equal((await call("GET", `/api/admin/customers/${id}/export`, { role: "staff" })).status, 403);
      assert.equal((await call("GET", "/api/admin/customers/nobody/export", { admin: true })).status, 404);
      assert.deepEqual((await call("GET", `/api/admin/customers/${id}/export`, { admin: true })).json.account, own.json.account);
      // A forgotten password, set anew at the counter; then the account removed on request.
      assert.equal((await call("POST", `/api/admin/customers/${id}/password`, { admin: true, body: { password: "fresh-start-1" } })).status, 200);
      assert.equal((await call("GET", "/api/customer", { customerToken: guest.token })).status, 401, "the old sessions end");
      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email: "points@example.com", password: "fresh-start-1" } })).status, 200);
      assert.equal((await call("DELETE", `/api/admin/customers/${id}`, { admin: true })).status, 204);
      assert.equal((await call("DELETE", `/api/admin/customers/${id}`, { admin: true })).status, 404);
      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email: "points@example.com", password: "fresh-start-1" } })).status, 401);
      // Their orders stay the restaurant's.
      assert.ok((await call("GET", "/api/orders?limit=500", { admin: true })).json.orders.some((entry) => entry.id === ramen.id));
    }],

    ["the print bridge: paired like a POS, reads the printers, takes its stations' tickets, reports each printer", async () => {
      assert.equal((await call("GET", "/api/print-bridge/printers")).status, 401, "the bridge signs in");
      const token = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Print bridge" } })).json.token;

      // A printer's options are checked: paper, copies, a backup that exists and is not itself.
      const add = (body) => call("POST", "/api/admin/printers", { admin: true, body: { name: "Bar", transport: "lan", address: "192.168.1.61", port: 9100, role: "bar", enabled: true, ...body } });
      assert.equal((await add({ capabilities: { paperWidth: 70 } })).status, 400, "paper is 58 or 80 mm");
      assert.equal((await add({ capabilities: { copies: 5 } })).status, 400, "at most three copies");
      assert.equal((await add({ capabilities: { printLanguage: "fr" } })).status, 400);
      assert.equal((await add({ capabilities: { backupPrinterId: "no-such-printer" } })).status, 400, "the backup exists");
      const spare = (await add({ name: "Kitchen spare", address: "192.168.1.62", role: "kitchen" })).json.printer;
      const bar = await add({ capabilities: { printLanguage: "de", secondLanguage: "zh", paperWidth: 80, copies: 2, largeText: true, backupPrinterId: spare.id, model: "TM-T20" } });
      assert.equal(bar.status, 201, JSON.stringify(bar.json));
      assert.deepEqual(bar.json.printer.capabilities, {
        model: "TM-T20", printLanguage: "de", secondLanguage: "zh", encoding: "auto", paperWidth: 80,
        copies: 2, largeText: true, beep: false, splitItems: false, backupPrinterId: spare.id
      }, "the known options checked, a device's own kept");
      const own = await call("PUT", `/api/admin/printers/${spare.id}`, { admin: true, body: { name: "Kitchen spare", transport: "lan", address: "192.168.1.62", port: 9100, role: "kitchen", enabled: true, capabilities: { backupPrinterId: spare.id } } });
      assert.equal(own.status, 400, "a printer is not its own backup");

      const seen = (await call("GET", "/api/print-bridge/printers", { deviceToken: token })).json.printers;
      assert.ok(seen.some((printer) => printer.id === bar.json.printer.id && printer.capabilities.paperWidth === 80));

      // A test page goes through the bridge like any ticket, to that printer.
      assert.equal((await call("POST", `/api/admin/printers/${bar.json.printer.id}/test`, { role: "staff" })).status, 403);
      assert.equal((await call("POST", "/api/admin/printers/no-such-printer/test", { admin: true })).status, 404);
      const queued = await call("POST", `/api/admin/printers/${bar.json.printer.id}/test`, { admin: true });
      assert.equal(queued.status, 201);
      assert.equal((await call("POST", "/api/print-bridge/claim", { deviceToken: token, body: { workerId: "bridge-1", roles: ["sommelier"] } })).status, 400);
      const claimUntil = async (jobId) => {
        for (let round = 0; round < 20; round += 1) {
          const jobs = (await call("POST", "/api/print-bridge/claim", { deviceToken: token, body: { workerId: "bridge-1", roles: ["bar"], max: 20 } })).json.jobs;
          const found = jobs.find((job) => job.id === jobId);
          if (found) return found;
          if (!jobs.length) return null;
        }
        return null;
      };
      const test = await claimUntil(queued.json.jobId);
      assert.ok(test, "the bridge gets the test page");
      assert.deepEqual([test.printerRole, test.payload.kind, test.payload.printerId], ["bar", "test", bar.json.printer.id]);
      assert.equal((await call("POST", `/api/print-bridge/jobs/${test.id}/complete`, { deviceToken: token, body: { workerId: "someone-else" } })).json.ok, false, "only its claimer finishes a job");
      assert.equal((await call("POST", `/api/print-bridge/jobs/${test.id}/complete`, { deviceToken: token, body: { workerId: "bridge-1" } })).json.ok, true);

      // A ticket that would not print waits and is tried again.
      const again = (await call("POST", `/api/admin/printers/${bar.json.printer.id}/test`, { admin: true })).json.jobId;
      const second = await claimUntil(again);
      assert.equal((await call("POST", `/api/print-bridge/jobs/${second.id}/fail`, { deviceToken: token, body: { workerId: "bridge-1", error: "connect ETIMEDOUT" } })).json.ok, true);
      const waiting = (await call("GET", "/api/admin/print-jobs?status=retry-wait&limit=200", { role: "staff" })).json.jobs.find((job) => job.id === second.id);
      assert.equal(waiting.error, "connect ETIMEDOUT");

      // What the bridge found at each printer, on the console; a printer it does not know is ignored.
      assert.equal((await call("POST", "/api/print-bridge/status", { deviceToken: token, body: { printers: [] } })).status, 400, "a bridge names itself");
      const report = await call("POST", "/api/print-bridge/status", {
        deviceToken: token,
        body: {
          bridgeId: "bridge-1", name: "Kasse PC", version: "2",
          printers: [{ id: bar.json.printer.id, ok: false, error: "connect ETIMEDOUT" }, { id: spare.id, ok: true, error: "paper-low" }, { id: "gone", ok: true }],
          // What it found on the network: one of them is the bar printer, already set up.
          discovered: [{ address: "192.168.1.61", port: 9100, escpos: true }, { address: "192.168.1.77", port: 9100, escpos: true }, { address: "192.168.1.20", port: 9100, escpos: false }]
        }
      });
      assert.equal(report.status, 200, JSON.stringify(report.json));
      const console = (await call("GET", "/api/admin/printers", { admin: true })).json;
      const statusOf = (id) => console.printers.find((printer) => printer.id === id).status;
      assert.deepEqual([statusOf(bar.json.printer.id).online, statusOf(bar.json.printer.id).error, statusOf(bar.json.printer.id).bridgeId], [false, "connect ETIMEDOUT", "bridge-1"]);
      assert.deepEqual([statusOf(spare.id).online, statusOf(spare.id).error], [true, "paper-low"], "printing, with a note");
      assert.deepEqual(console.discovered.map((entry) => [entry.address, entry.escpos]), [["192.168.1.77", true], ["192.168.1.20", false]], "found and not set up yet, receipt printers first");
      // A later search replaces what the bridge found before.
      await call("POST", "/api/print-bridge/status", { deviceToken: token, body: { bridgeId: "bridge-1", printers: [], discovered: [] } });
      assert.deepEqual((await call("GET", "/api/admin/printers", { admin: true })).json.discovered, []);
      assert.ok(console.bridges.some((bridge) => bridge.id === "bridge-1" && bridge.name === "Kasse PC" && bridge.version === "2" && bridge.lastSeenAt));
      assert.ok(console.queue.waiting >= 1 && typeof console.queue.failed === "number");

      // A staff token works too; the kitchen's does not.
      assert.equal((await call("GET", "/api/print-bridge/printers", { role: "staff" })).status, 200);
      assert.equal((await call("GET", "/api/print-bridge/printers", { role: "kitchen" })).status, 403);

      for (const printer of [bar.json.printer, spare]) await call("DELETE", `/api/admin/printers/${printer.id}`, { admin: true });
      for (const device of (await call("GET", "/api/admin/pos-devices", { admin: true })).json.devices) await call("DELETE", `/api/admin/pos-devices/${device.id}`, { admin: true });
    }],

    ["tables are added, renumbered and taken away, and one a waiter has open is locked to every other device", async () => {
      const made = await call("POST", "/api/admin/tables", { admin: true, body: { table: "r1", label: "Terrasse" } });
      assert.equal(made.status, 201);
      const floor = (await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables;
      assert.ok(floor.every((table) => table.registered || table.orders.length || table.orderingUntil), "once the room is set up, it is the tables set up");

      // Another number: the card keeps its code, and the old number is gone.
      assert.equal((await call("PATCH", "/api/admin/tables/R1", { role: "staff", body: { table: "R2" } })).status, 403, "the manager's");
      const renamed = await call("PATCH", "/api/admin/tables/r1", { admin: true, body: { table: "r2" } });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
      assert.deepEqual([renamed.json.table.table, renamed.json.table.label, renamed.json.table.token], ["R2", "Terrasse", made.json.table.token]);
      const listed = (await call("GET", "/api/admin/tables", { admin: true })).json.tables.map((table) => table.table);
      assert.ok(listed.includes("R2") && !listed.includes("R1"));
      assert.equal((await call("PATCH", "/api/admin/tables/R2", { admin: true, body: { label: "Garten" } })).json.table.label, "Garten", "a label alone");
      assert.equal((await call("PATCH", "/api/admin/tables/R9", { admin: true, body: { table: "R8" } })).status, 404);
      assert.equal((await call("PATCH", "/api/admin/tables/R2", { admin: true, body: { table: "no spaces" } })).status, 400);
      await call("POST", "/api/admin/tables", { admin: true, body: { table: "R3" } });
      const taken = await call("PATCH", "/api/admin/tables/R2", { admin: true, body: { table: "R3" } });
      assert.deepEqual([taken.status, taken.json.code], [409, "TABLE_EXISTS"], "a number already taken");

      // Guests ordering from their phones hang on the number: it waits.
      assert.equal((await call("POST", "/api/admin/tables/R2/ordering", { role: "staff", body: { open: true } })).status, 200);
      assert.equal((await call("PATCH", "/api/admin/tables/R2", { admin: true, body: { table: "R4" } })).status, 409);
      const seated = await call("DELETE", "/api/admin/tables/R2", { admin: true });
      assert.deepEqual([seated.status, seated.json.code], [409, "TABLE_IN_USE"]);
      await call("POST", "/api/admin/tables/R2/ordering", { role: "staff", body: { open: false } });

      // A waiter has R3 open on their tablet: locked to the console and every other device.
      const tablet = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet R" } })).json.token;
      const phone = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Phone R" } })).json.token;
      const sun = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Sun", pin: "2468" } })).json.staff;
      const other = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Li2", pin: "2469" } })).json.staff;
      const asSun = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: tablet, body: { staffId: sun.id, pin: "2468" } })).json.token };
      const asOtherDevice = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: phone, body: { staffId: other.id, pin: "2469" } })).json.token };
      assert.equal((await call("POST", "/api/pos/tables/R3/claim", asSun)).status, 200);
      const tabletFloor = (await call("GET", "/api/pos/floor", asSun)).json;
      const holder = tabletFloor.claims.find((claim) => claim.table === "R3");
      assert.equal(holder.deviceId, tabletFloor.deviceId, "the floor says which tables are this device's own");
      assert.notEqual((await call("GET", "/api/pos/floor", asOtherDevice)).json.deviceId, holder.deviceId);
      assert.equal((await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables.find((table) => table.table === "R3").openOn.staffName, "Sun");
      assert.equal((await call("POST", "/api/pos/tables/R3/claim", asOtherDevice)).status, 409, "another device cannot claim it");
      const locked = await call("POST", "/api/admin/tables/R3/lock", { role: "staff", body: { locked: true } });
      assert.deepEqual([locked.status, locked.json.code], [409, "TABLE_CLAIMED"], "the console may not touch it");
      assert.equal((await call("POST", "/api/admin/tables/R3/ordering", { role: "staff", body: { open: true } })).status, 409);
      assert.equal((await call("POST", "/api/admin/tables/R3/ordering", { ...asOtherDevice, body: { open: true } })).status, 409);
      assert.equal((await call("PATCH", "/api/admin/tables/R3", { admin: true, body: { table: "R5" } })).status, 409);
      assert.equal((await call("DELETE", "/api/admin/tables/R3", { admin: true })).status, 409);
      assert.equal((await call("POST", "/api/admin/tables/R3/ordering", { ...asSun, body: { open: true } })).status, 200, "the device that has it may");
      await call("POST", "/api/admin/tables/R3/ordering", { ...asSun, body: { open: false } });
      await call("DELETE", "/api/pos/tables/R3/claim", asSun);
      assert.equal((await call("POST", "/api/admin/tables/R3/lock", { role: "staff", body: { locked: true } })).status, 200, "free again once the waiter is done");
      await call("POST", "/api/admin/tables/R3/lock", { role: "staff", body: { locked: false } });

      for (const table of ["R2", "R3"]) assert.equal((await call("DELETE", `/api/admin/tables/${table}`, { admin: true })).status, 204);
      await call("PUT", `/api/admin/staff/${sun.id}`, { admin: true, body: { active: false } });
      await call("PUT", `/api/admin/staff/${other.id}`, { admin: true, body: { active: false } });
      for (const device of (await call("GET", "/api/admin/pos-devices", { admin: true })).json.devices) await call("DELETE", `/api/admin/pos-devices/${device.id}`, { admin: true });
    }],

    ["a guest's call reaches every waiter's floor once, however often they press, until one of them deals with it", async () => {
      const tablet = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet C" } })).json.token;
      const ma = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Ma", pin: "1357" } })).json.staff;
      const asMa = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: tablet, body: { staffId: ma.id, pin: "1357" } })).json.token };
      // Called from the menu of a table with its card, as a guest does.
      const tableToken = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "18" } })).json.table.token;
      const press = (type) => call("POST", "/api/service-requests", { tableToken, body: { table: "18", type } });

      const bill = await press("pay");
      assert.equal(bill.status, 201);
      const again = await press("pay");
      assert.deepEqual([again.status, again.json.repeated, again.json.request.id], [200, true, bill.json.request.id], "pressed twice, one call");
      const water = await press("water");
      assert.equal(water.status, 201);
      assert.notEqual(water.json.request.id, bill.json.request.id, "another kind of call is another call");

      const waiting = async () => (await call("GET", "/api/pos/floor", asMa)).json.requests.filter((request) => request.table === "18").map((request) => request.id).sort();
      assert.deepEqual(await waiting(), [bill.json.request.id, water.json.request.id].sort(), "on the waiter's floor");
      assert.equal((await call("PATCH", `/api/service-requests/${bill.json.request.id}/status`, { ...asMa, body: { status: "completed" } })).status, 200, "dealt with from the POS");
      assert.deepEqual(await waiting(), [water.json.request.id]);
      const later = await press("pay");
      assert.equal(later.status, 201, "asked again once dealt with: a new call");

      for (const id of [water.json.request.id, later.json.request.id]) await call("PATCH", `/api/service-requests/${id}/status`, { ...asMa, body: { status: "completed" } });
      await call("DELETE", "/api/admin/tables/18", { admin: true });
      await call("PUT", `/api/admin/staff/${ma.id}`, { admin: true, body: { active: false } });
      for (const device of (await call("GET", "/api/admin/pos-devices", { admin: true })).json.devices) await call("DELETE", `/api/admin/pos-devices/${device.id}`, { admin: true });
    }],

    ["tables 1 to N set up in one go for their cards, each with its own code, and a table already there keeps its code", async () => {
      const kept = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "2", label: "Fenster" } })).json.table;
      assert.equal((await call("POST", "/api/admin/tables/numbered", { role: "staff", body: { count: 3 } })).status, 403, "the manager's");
      assert.equal((await call("POST", "/api/admin/tables/numbered", { admin: true, body: { count: 0 } })).status, 400);
      assert.equal((await call("POST", "/api/admin/tables/numbered", { admin: true, body: { count: 201 } })).status, 400);
      const made = await call("POST", "/api/admin/tables/numbered", { admin: true, body: { count: 3 } });
      assert.equal(made.status, 201, JSON.stringify(made.json));
      assert.equal(made.json.created, 2, "only the ones not there yet");
      assert.deepEqual(made.json.tables.map((table) => table.table), ["1", "2", "3"]);
      const tokens = made.json.tables.map((table) => table.token);
      assert.equal(new Set(tokens).size, 3, "a code of its own for each table");
      assert.ok(tokens.every((token) => token.length >= 16));
      const two = made.json.tables.find((table) => table.table === "2");
      assert.deepEqual([two.token, two.label], [kept.token, "Fenster"], "the card already on table 2 still works");
      const again = await call("POST", "/api/admin/tables/numbered", { admin: true, body: { count: 3 } });
      assert.equal(again.json.created, 0);
      assert.deepEqual(again.json.tables.map((table) => table.token), tokens, "asking twice changes no card");
      for (const table of ["1", "2", "3"]) await call("DELETE", `/api/admin/tables/${table}`, { admin: true });
    }],

    ["health says which build answers and that its database does; every answer carries a request id and no page may frame it", async () => {
      const health = await call("GET", "/api/health");
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.json.database, "ok");
      assert.ok("version" in health.json, "the build is named, or null when the deploy did not name it");
      const first = health.headers["x-request-id"];
      assert.ok(first, "an id to quote when something goes wrong");
      assert.notEqual((await call("GET", "/api/health")).headers["x-request-id"], first, "one per request");
      assert.equal(health.headers["x-content-type-options"], "nosniff");
      assert.equal(health.headers["x-frame-options"], "DENY");
      assert.match(health.headers["content-security-policy"] ?? "", /(frame-ancestors 'none'|default-src 'none')/);
    }],

    ["the tax adviser's export: manager only, one line per receipt, totals equal the report to the cent, audited and never cached", async () => {
      const { timeZone } = (await call("GET", "/api/admin/settings", { admin: true })).json;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const url = (kind, lang = "de") => `/api/admin/reports/accounting?from=${today}&to=${today}&kind=${kind}&lang=${lang}`;
      assert.equal((await call("GET", url("receipts"), { role: "staff" })).status, 403, "the manager's");
      assert.equal((await call("GET", url("receipts"), {})).status, 401);
      assert.equal((await call("GET", url("nonsense"), { role: "manager" })).status, 400);
      assert.equal((await call("GET", `/api/admin/reports/accounting?from=bad&to=${today}`, { role: "manager" })).status, 400);
      const file = await call("GET", url("receipts"), { role: "manager" });
      assert.equal(file.status, 200);
      assert.match(String(file.headers["content-type"]), /text\/csv/);
      assert.match(String(file.headers["content-disposition"]), /attachment; filename="belegliste_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"/);
      assert.equal(file.headers["cache-control"], "no-store");
      const fileText = Buffer.from(file.bytes).toString("utf8");
      assert.ok(fileText.startsWith("\uFEFFsep=;\r\n"), "BOM and separator hint");
      const lines = fileText.trim().split("\r\n");
      assert.equal(lines.length - 2, Number(file.headers["x-receipt-count"]), "one line per receipt");
      const report = (await call("GET", `/api/admin/reports/sales?from=${today}&to=${today}`, { admin: true })).json.report;
      assert.equal(lines.length - 2, report.totals.sales + report.totals.stornos);
      const days = Buffer.from((await call("GET", url("days", "en"), { role: "manager" })).bytes).toString("utf8").trim().split("\r\n");
      const totalRow = days.at(-1).split(";");
      assert.equal(totalRow[3], `"${(report.totals.grossCents / 100).toFixed(2)}"`, "the Summe line is the day's gross, to the cent");
      const audit = (await call("GET", "/api/admin/audit", { role: "manager" })).json.entries.find((entry) => entry.route === "/api/admin/reports/accounting");
      assert.ok(audit && audit.detail.exported === "accounting", "every export is in the audit log");
    }],

    ["the sales report adds up to the receipts: per day, per hour, per dish and per waiter, in the restaurant's own days", async () => {
      const { timeZone } = (await call("GET", "/api/admin/settings", { admin: true })).json;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
      const report = async (from, to, auth = { admin: true }) => call("GET", `/api/admin/reports/sales?from=${from}&to=${to}`, auth);

      assert.equal((await report(today, today, { role: "staff" })).status, 403, "the manager's");
      for (const [from, to] of [["yesterday", today], [today, weekAgo], ["2025-01-01", "2026-12-31"]]) {
        const refused = await report(from, to);
        assert.deepEqual([refused.status, refused.json.code], [400, "BAD_RANGE"], `${from}..${to}`);
      }

      const week = (await report(weekAgo, today)).json.report;
      assert.equal(week.timeZone, timeZone);
      assert.equal(week.days.length, 7, "every day, sales or not");
      assert.equal(week.hours.length, 24);
      // Everything the suite rang up today, straight from the receipts.
      const receipts = (await call("GET", "/api/admin/receipts?limit=500", { role: "staff" })).json.receipts;
      const localDay = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
      const todays = receipts.filter((receipt) => localDay(receipt.createdAt) === today);
      assert.ok(todays.length > 0, "the suite has rung up sales by now");
      const gross = todays.reduce((sum, receipt) => sum + receipt.totalCents, 0);
      const day = (await report(today, today)).json.report;
      assert.equal(day.totals.grossCents, gross, "to the cent");
      assert.equal(day.totals.sales, todays.filter((receipt) => receipt.type === "sale").length);
      assert.equal(day.totals.stornos, todays.filter((receipt) => receipt.type === "storno").length);
      // Takings split from consumption: a top-up or a sold voucher is money in, not a meal sold
      // (the meal paid on that balance later is), so it is not in 营业额, the meal count or the average.
      const moneyOnly = (line) => line.kind === "topup" || line.kind === "voucher";
      const consumed = gross - todays.flatMap((receipt) => receipt.lines).filter(moneyOnly).reduce((total, line) => total + line.totalCents, 0);
      const meals = todays.filter((receipt) => receipt.lines.some((line) => !moneyOnly(line))).reduce((total, receipt) => total + (receipt.type === "storno" ? -1 : 1), 0);
      assert.equal(day.totals.salesCents, consumed, "营业额 is what was consumed");
      assert.equal(day.totals.receipts, meals, "a top-up alone is not a receipt of a meal");
      assert.equal(day.totals.averageCents, meals > 0 ? Math.round(consumed / meals) : 0);
      assert.equal(week.days.at(-1).grossCents, consumed);
      const sum = (list) => list.reduce((total, entry) => total + entry.grossCents, 0);
      assert.equal(sum(day.days), consumed);
      assert.equal(sum(day.hours), consumed);
      assert.equal(sum(day.staff), consumed);
      const itemGross = todays.flatMap((receipt) => receipt.lines).filter((line) => line.kind === "item").reduce((total, line) => total + line.totalCents, 0);
      assert.equal(sum(day.items), itemGross, "the dishes add up to what they were sold for");
      assert.ok(day.items.every((item, index) => index === 0 || day.items[index - 1].grossCents >= item.grossCents), "best-selling first");
      assert.equal(Object.values(day.totals.payments).reduce((total, cents) => total + cents, 0), gross, "paid as much as sold");
    }],

    ["an app's error reaches the server's log, within limits, and is nobody's live news", async () => {
      const report = (body) => call("POST", "/api/client-errors", { body });
      assert.equal((await report({ app: "menu", message: "TypeError: x is undefined", stack: "at render (app.js:1:2)", path: "/" })).status, 204);
      assert.equal((await report({ app: "admin", message: "boom" })).status, 204, "stack and path are optional");
      assert.equal((await report({ app: "kiosk", message: "boom" })).status, 400, "only the three apps");
      assert.equal((await report({ app: "pos", message: "" })).status, 400);
      assert.equal((await report({ app: "pos", message: "x".repeat(501) })).status, 400, "a message is kept short");
      assert.equal((await report({ app: "pos", message: "boom", password: "hunter2" })).status, 400, "nothing but the error");
    }],

    ["a guest books a table online within the owner's hours and seats, sees and cancels it through their link; the floor manages it", async () => {
      // Every guest here books from one account, with the per-guest limits out of the way (they have a check of their own).
      let guestToken = "";
      const book = (body) => call("POST", "/api/reservations", { body, customerToken: guestToken });
      const guest = { name: "Anna Gast", phone: "+43 660 1234567", email: "anna@example.com" };

      // Off until the owner switches it on.
      assert.equal((await call("GET", "/api/reservations/availability")).json.booking.enabled, false);
      const off = await book({ date: "2030-01-01", time: "18:00", party: 2, ...guest });
      assert.equal(off.status, 403);
      assert.equal(off.json.code, "RESERVATIONS_OFF");

      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120, capacity: 10, maxParty: 6, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], maxActivePerGuest: 20, maxPerDayPerGuest: 10, noShowLimit: 0, minPoints: 0, bookingPoints: 0 };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, hours: [{ days: EVERY_DAY, from: "20:00", to: "12:00" }] } } })).status, 400, "a period ends after it starts");
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, intervalMinutes: 7 } } })).status, 400);
      assert.equal((await call("PUT", "/api/admin/settings", { role: "staff", body: { reservations: rules } })).status, 403, "the owner's rules");
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules } });
      assert.equal(saved.status, 200);
      assert.equal(saved.json.reservations.capacity, 10);
      assert.equal((await call("GET", "/api/catalog")).json.menu.reservations, true, "the menu links to the booking page");
      assert.equal((await call("GET", "/api/catalog")).json.menu.accounts, true, "booking needs an account, so guests can have one");

      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      assert.equal(booking.enabled, true);
      assert.equal(booking.signInRequired, true);
      assert.equal(booking.maxParty, 500, "any party books online: the guest types the number");
      const signedOut = await book({ date: addDaysTo(booking.today, 7), time: "18:00", party: 2, ...guest });
      assert.equal(signedOut.status, 401, "no account, no booking");
      assert.equal(signedOut.json.code, "SIGN_IN_REQUIRED");
      guestToken = (await call("POST", "/api/customer/register", { body: { email: `anna-${Date.now().toString(36)}@example.com`, password: "secret123", name: "Anna" } })).json.token;
      assert.ok(guestToken, "a guest signs up to book");

      // …and proves the email is theirs: a code to it, typed back.
      assert.equal(booking.emailVerification, true, "the page asks for the code where mail goes out");
      assert.equal((await call("GET", "/api/customer", { customerToken: guestToken })).json.customer.emailVerified, false);
      const unverified = await book({ date: addDaysTo(booking.today, 7), time: "18:00", party: 2, ...guest });
      assert.deepEqual([unverified.status, unverified.json.code], [403, "EMAIL_UNVERIFIED"]);
      assert.equal((await call("POST", "/api/customer/email-verify", { customerToken: guestToken, body: { code: "123456" } })).json.code, "CODE_EXPIRED", "nothing sent yet");
      const sent = await call("POST", "/api/customer/email-code", { customerToken: guestToken, body: { language: "zh" } });
      assert.equal(sent.status, 201);
      assert.match(sent.json.sentTo, /^a•+@example\.com$/, "where it went, not the whole address");
      const tooSoon = await call("POST", "/api/customer/email-code", { customerToken: guestToken, body: {} });
      assert.deepEqual([tooSoon.status, tooSoon.json.code], [429, "CODE_TOO_SOON"], "once a minute");
      const mailed = (await call("GET", "/api/admin/mail/outbox", { admin: true })).json.messages[0];
      assert.match(mailed.subject, /验证码/, "in the guest's language");
      const code = mailed.text.match(/\b(\d{6})\b/)[1];
      const wrong = await call("POST", "/api/customer/email-verify", { customerToken: guestToken, body: { code: code === "000000" ? "000001" : "000000" } });
      assert.deepEqual([wrong.status, wrong.json.code, wrong.json.attemptsLeft], [400, "WRONG_CODE", 4]);
      assert.equal((await call("POST", "/api/customer/email-verify", { customerToken: guestToken, body: { code: ` ${code} ` } })).json.customer.emailVerified, true);
      assert.equal((await call("GET", "/api/customer", { customerToken: guestToken })).json.customer.emailVerified, true);
      assert.equal((await call("POST", "/api/customer/email-code", { customerToken: guestToken, body: {} })).json.code, "ALREADY_VERIFIED");
      assert.equal((await call("GET", "/api/admin/mail/outbox", { role: "staff" })).status, 403, "the outbox is the manager's");
      assert.deepEqual((await call("GET", "/api/admin/mail", { admin: true })).json, { configured: true, provider: "outbox", sender: null });
      assert.equal((await call("POST", "/api/admin/mail/test", { admin: true, body: { to: "owner@example.com" } })).json.sent, true);
      assert.equal((await call("GET", "/api/admin/mail/outbox", { admin: true })).json.messages[0].to, "owner@example.com", "the owner's test email");
      assert.equal(booking.capacity, undefined, "how many seats there are is the restaurant's business");
      const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
      const day = addDays(booking.today, 7);
      assert.equal(booking.lastDate, addDays(booking.today, 30));

      const slots = async (party) => (await call("GET", `/api/reservations/availability?date=${day}&party=${party}`)).json.slots;
      const open = await slots(4);
      assert.equal(open.length, 17, "every half hour from 12:00 to 20:00, both included");
      assert.ok(open.every((slot) => slot.available));

      const first = await book({ date: day, time: "18:00", party: 6, ...guest, notes: "Kinderstuhl", language: "de" });
      assert.equal(first.status, 201);
      assert.equal(first.json.reservation.status, "confirmed", "confirmed at once while the owner lets it be");
      assert.match(first.json.reservation.reference, /^[A-Z2-9]{6}$/);
      assert.ok(first.json.token, "the guest's link to their booking");
      assert.equal(first.json.reservation.table, null, "no table until the floor gives one");
      assert.equal(first.json.reservation.source, undefined, "no staff fields for the guest");
      // The guest is emailed the booking, in its language, with its reference and a link that carries the token in the fragment.
      const booked = (await call("GET", "/api/admin/mail/outbox?limit=50", { admin: true })).json.messages.find((entry) => entry.to === "anna@example.com" && /Reservierung/.test(entry.subject));
      assert.ok(booked, "a booking email is sent to the guest");
      assert.match(booked.subject, /bestätigt/, "confirmed at once while the owner lets it be");
      assert.match(booked.text, new RegExp(first.json.reservation.reference), "it carries the reference");
      assert.match(booked.text, /\/book\.html\?r=[^#\s]+#t=/, "and a link to view or cancel it, the token in the fragment");
      const second = await book({ date: day, time: "19:00", party: 4, name: "Ben", phone: "0660 7654321" });
      assert.equal(second.status, 201, "six and four make ten: exactly full at 19:00");

      const full = await book({ date: day, time: "19:30", party: 2, name: "Cara", phone: "0660 1111111" });
      assert.equal(full.status, 409);
      assert.equal(full.json.code, "SLOT_FULL");
      const forOne = Object.fromEntries((await slots(1)).map((slot) => [slot.time, slot.available]));
      assert.equal(forOne["16:00"], true, "gone before the first booking sits down");
      assert.equal(forOne["17:00"], true, "seven at the busiest moment");
      assert.equal(forOne["18:00"], false);
      assert.equal(forOne["19:30"], false);
      assert.equal(forOne["20:00"], true, "the six have left by eight");

      const refused = async (body, status, code) => {
        const response = await book({ date: day, time: "13:00", party: 2, name: "X", phone: "0660 2222222", ...body });
        assert.equal(response.status, status, JSON.stringify(body));
        if (code) assert.equal(response.json.code, code, JSON.stringify(body));
        return response.json;
      };
      await refused({ party: 11 }, 409, "SLOT_FULL");
      await refused({ time: "12:15" }, 409, "SLOT_UNAVAILABLE");
      await refused({ time: "21:00" }, 409, "SLOT_UNAVAILABLE");
      assert.equal((await refused({ date: addDays(booking.today, -1) }, 409, "SLOT_UNAVAILABLE")).reason, "PAST");
      assert.equal((await refused({ date: addDays(booking.today, 31) }, 409, "SLOT_UNAVAILABLE")).reason, "TOO_FAR");
      await refused({ phone: "call me" }, 400, "BAD_PHONE");
      await refused({ phone: "+43 1 5877777" }, 400, "NOT_MOBILE");
      await refused({ phone: "0660 12" }, 400, "BAD_PHONE");
      await refused({ email: "not-an-email" }, 400);
      await refused({ date: "2030-02-30" }, 400);
      // No number: the account's email reaches them — a mobile number or an email, either will do.
      const byEmail = await book({ date: addDays(day, 1), time: "13:00", party: 2, name: "X" });
      assert.equal(byEmail.status, 201, JSON.stringify(byEmail.json));
      assert.match(byEmail.json.reservation.email, /^anna-/);
      assert.equal((await call("GET", `/api/reservations/availability?date=${day}&party=9`)).status, 200, "a larger party is not turned away");

      // The guest's own link.
      const mine = (id, token, method = "GET", suffix = "") => call(method, `/api/reservations/${id}${suffix}`, { headers: token ? { "x-reservation-token": token } : {} });
      const seen = await mine(first.json.reservation.id, first.json.token);
      assert.equal(seen.status, 200);
      assert.equal(seen.json.reservation.notes, "Kinderstuhl");
      assert.equal(seen.json.reservation.cancellable, true);
      assert.equal((await mine(first.json.reservation.id)).status, 404, "no token, no booking");
      assert.equal((await mine(first.json.reservation.id, second.json.token)).status, 404, "another guest's token opens nothing");
      assert.equal((await mine(second.json.reservation.id, "x".repeat(43), "POST", "/cancel")).status, 404);

      // The floor's list: today by default, any run of days by asking.
      assert.equal((await call("GET", `/api/admin/reservations?from=${day}&to=${day}`)).status, 401);
      const listed = (await call("GET", `/api/admin/reservations?from=${day}&to=${day}`, { role: "staff" })).json;
      assert.deepEqual(listed.reservations.map((entry) => entry.time), ["18:00", "19:00"]);
      assert.equal(listed.reservations[0].phone, "+43 660 1234567", "the floor calls back");
      assert.equal(listed.reservations[0].source, "online");
      assert.equal(listed.capacity, 10);
      assert.equal((await call("GET", `/api/admin/reservations?from=${day}&to=${addDays(day, 400)}`, { role: "staff" })).status, 400, "a year at most");

      const seated = await call("PATCH", `/api/admin/reservations/${first.json.reservation.id}`, { role: "staff", body: { table: "5", status: "seated" } });
      assert.equal(seated.status, 200);
      assert.equal(seated.json.reservation.table, "5");
      assert.equal(seated.json.reservation.status, "seated");
      assert.equal((await call("PATCH", `/api/admin/reservations/${first.json.reservation.id}`, { role: "staff", body: { status: "gone" } })).status, 400);
      assert.equal((await call("PATCH", "/api/admin/reservations/nope", { role: "staff", body: { status: "seated" } })).status, 404);
      assert.equal((await mine(first.json.reservation.id, first.json.token)).json.reservation.cancellable, false, "at the table: not the guest's to cancel");
      assert.equal((await mine(first.json.reservation.id, first.json.token, "POST", "/cancel")).json.code, "TOO_LATE");

      // The guest cancels; the seats are free again.
      const cancelled = await mine(second.json.reservation.id, second.json.token, "POST", "/cancel");
      assert.equal(cancelled.status, 200);
      assert.equal(cancelled.json.reservation.status, "cancelled");
      assert.equal((await book({ date: day, time: "19:30", party: 2, name: "Cara", phone: "0660 1111111" })).status, 201);

      // A guest who cancels through their link is emailed the cancellation, once.
      // Keyed on the booking's own reference, since several bookings here share the account's email.
      const reference = byEmail.json.reservation.reference;
      const cancelOutbox = async () => (await call("GET", "/api/admin/mail/outbox?limit=100", { admin: true })).json.messages.filter((entry) => entry.to === byEmail.json.reservation.email && /storniert/.test(entry.subject) && new RegExp(reference).test(entry.text));
      const dropped = await mine(byEmail.json.reservation.id, byEmail.json.token, "POST", "/cancel");
      assert.equal(dropped.json.reservation.status, "cancelled");
      assert.equal(dropped.json.reservation.justCancelled, undefined, "the store's signal never reaches the guest");
      const cancelMail = await cancelOutbox();
      assert.equal(cancelMail.length, 1, "one cancellation email to the guest");
      assert.doesNotMatch(cancelMail[0].text, /#t=/, "and offers no link to a booking that is gone");
      // Clicking cancel again changes nothing and does not email a second time.
      assert.equal((await mine(byEmail.json.reservation.id, byEmail.json.token, "POST", "/cancel")).json.reservation.status, "cancelled");
      assert.equal((await cancelOutbox()).length, 1, "a repeat cancel does not send again");

      // Taken by phone: any time and size, confirmed, and the floor decides where they sit.
      const phoned = await call("POST", "/api/admin/reservations", { role: "staff", body: { date: day, time: "18:15", party: 20, name: "Firma Huber", table: "12" } });
      assert.equal(phoned.status, 201);
      assert.equal(phoned.json.reservation.status, "confirmed");
      assert.equal(phoned.json.reservation.source, "staff");
      assert.equal(phoned.json.reservation.table, "12");
      assert.equal(phoned.json.token, undefined);

      // Long after the day, the guest's details are still there: the restaurant keeps its records.
      const old = addDays(booking.today, -40);
      await call("POST", "/api/admin/reservations", { role: "staff", body: { date: old, time: "19:00", party: 3, name: "Alt", phone: "0660 3333333", email: "alt@example.com" } });
      const kept = (await call("GET", `/api/admin/reservations?from=${old}&to=${old}`, { role: "staff" })).json.reservations[0];
      assert.equal(kept.party, 3);
      assert.deepEqual([kept.name, kept.phone, kept.email], ["Alt", "+43 660 3333333", "alt@example.com"]);

      // Erased for good on request: the manager's.
      assert.equal((await call("DELETE", `/api/admin/reservations/${phoned.json.reservation.id}`, { role: "staff" })).status, 403);
      assert.equal((await call("DELETE", `/api/admin/reservations/${phoned.json.reservation.id}`, { admin: true })).status, 204);
      assert.equal((await call("DELETE", `/api/admin/reservations/${phoned.json.reservation.id}`, { admin: true })).status, 404);

      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
      assert.equal((await call("GET", "/api/catalog")).json.menu.reservations, false);
    }],

    ["the floor runs a walk-in waitlist: a party joins, is notified (emailed that its table is ready), then seated; found in arrival order", async () => {
      // The waitlist is the floor's: a token is needed, a staff PIN enough.
      assert.equal((await call("GET", "/api/admin/waitlist")).status, 401);
      const start = (await call("GET", "/api/admin/waitlist", { role: "staff" })).json;
      assert.ok(Array.isArray(start.entries));
      const before = start.entries.length;

      // Name and size are required; a bad email is refused.
      assert.equal((await call("POST", "/api/admin/waitlist", { role: "staff", body: { party: 2 } })).status, 400);
      assert.equal((await call("POST", "/api/admin/waitlist", { role: "staff", body: { name: "Dana", party: 2, email: "not-an-email" } })).json.code, "INVALID");

      const first = await call("POST", "/api/admin/waitlist", { role: "staff", body: { name: "Dana", party: 4, phone: "0660 1234567", email: "dana@example.com", language: "de" } });
      assert.equal(first.status, 201);
      assert.equal(first.json.entry.status, "waiting");
      assert.equal(first.json.entry.party, 4);
      assert.ok(first.json.entry.phone, "the number is kept");
      const second = await call("POST", "/api/admin/waitlist", { role: "staff", body: { name: "Ben", party: 2 } });
      assert.equal(second.status, 201);

      const queue = (await call("GET", "/api/admin/waitlist", { role: "staff" })).json;
      assert.equal(queue.entries.length, before + 2);
      const dana = queue.entries.find((entry) => entry.id === first.json.entry.id);
      const ben = queue.entries.find((entry) => entry.id === second.json.entry.id);
      assert.ok(dana && ben && dana.position < ben.position, "first in, first in line");
      assert.ok(queue.waiting >= 2);

      // Notified: emailed once, best-effort, in their language; the moment is stamped.
      const notified = await call("PATCH", `/api/admin/waitlist/${first.json.entry.id}`, { role: "staff", body: { status: "notified" } });
      assert.equal(notified.json.entry.status, "notified");
      assert.ok(notified.json.entry.notifiedAt, "the moment is stamped");
      const ready = (await call("GET", "/api/admin/mail/outbox?limit=50", { admin: true })).json.messages.find((message) => message.to === "dana@example.com" && /Tisch/.test(message.subject));
      assert.ok(ready, "the party is emailed that its table is ready");

      // Seated: off the active queue.
      assert.equal((await call("PATCH", `/api/admin/waitlist/${first.json.entry.id}`, { role: "staff", body: { status: "seated" } })).json.entry.status, "seated");
      const afterSeat = (await call("GET", "/api/admin/waitlist", { role: "staff" })).json;
      assert.ok(!afterSeat.entries.some((entry) => entry.id === first.json.entry.id), "a seated party leaves the queue");

      // An unknown status is refused; a party can be cleared out for good.
      assert.equal((await call("PATCH", `/api/admin/waitlist/${ben.id}`, { role: "staff", body: { status: "nope" } })).status, 400);
      assert.equal((await call("DELETE", `/api/admin/waitlist/${ben.id}`, { role: "staff" })).status, 204);
      assert.equal((await call("DELETE", `/api/admin/waitlist/${ben.id}`, { role: "staff" })).status, 404);
    }],

    ["a guest picks their own table online: only a free one big enough, never one already booked for that stay", async () => {
      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120, capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [{ table: "s1", seats: 2 }, { table: "S2", seats: 4 }], maxActivePerGuest: 20, maxPerDayPerGuest: 10, noShowLimit: 0, minPoints: 0, bookingPoints: 0 };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, tables: [{ table: "S1", seats: 2 }, { table: "s1", seats: 4 }] } } })).status, 400, "a table listed twice");
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, tables: [{ table: "S1", seats: 0 }] } } })).status, 400);
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules } });
      assert.deepEqual(saved.json.reservations.tables, [{ table: "S1", seats: 2 }, { table: "S2", seats: 4 }], "numbers as the floor writes them");

      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      assert.equal(booking.seatSelection, true);
      assert.deepEqual(booking.tables, [{ table: "S1", seats: 2 }, { table: "S2", seats: 4 }]);
      const day = new Date(Date.parse(`${booking.today}T00:00:00Z`) + 8 * 86_400_000).toISOString().slice(0, 10);
      const at = async (time, party) => (await call("GET", `/api/reservations/availability?date=${day}&party=${party}&time=${time}`)).json;
      const tables = (answer) => Object.fromEntries(answer.tables.map((table) => [table.table, table.available]));
      assert.deepEqual(tables(await at("19:00", 2)), { S1: true }, "the smallest table that fits is offered first");
      assert.deepEqual(tables(await at("19:00", 3)), { S2: true }, "two seats are not enough for three");
      assert.equal((await call("GET", `/api/reservations/availability?date=${day}&party=2`)).json.tables, undefined, "tables only for a time");

      const customerToken = (await call("POST", "/api/customer/register", { body: { email: `dora-${Date.now().toString(36)}@example.com`, password: "secret123" } })).json.token;
      await verifyEmail(call, assert, customerToken);
      const book = (body) => call("POST", "/api/reservations", { customerToken, body: { date: day, time: "19:00", party: 3, name: "Dora", phone: "0660 4444444", ...body } });
      assert.equal((await book({})).json.code, "TABLE_REQUIRED", "the guest picks one");
      assert.equal((await book({ table: "S1" })).json.code, "TABLE_TOO_SMALL");
      assert.equal((await book({ table: "S9" })).json.code, "TABLE_REQUIRED", "only a bookable table");
      const taken = await book({ table: "s2" });
      assert.equal(taken.status, 201);
      assert.equal(taken.json.reservation.table, "S2", "the guest sees the table they picked");
      assert.equal((await book({ table: "S2", time: "20:00", party: 2 })).json.code, "TABLE_TAKEN", "held for the whole stay");
      assert.deepEqual(tables(await at("20:00", 2)), { S1: true });
      assert.deepEqual(tables(await at("17:00", 2)), { S1: true }, "gone before they sit down");
      const forThree = Object.fromEntries((await call("GET", `/api/reservations/availability?date=${day}&party=3`)).json.slots.map((slot) => [slot.time, slot.available]));
      assert.equal(forThree["19:30"], false, "no table for three left then");
      assert.equal(forThree["17:00"], true);
      assert.equal((await book({ table: "S1", time: "17:00", party: 2 })).status, 201, "a stay that ends as the next begins");

      // Larger than every table: seats, no table to pick — the floor puts tables together. An email reaches them.
      assert.equal((await at("19:00", 6)).tables, undefined, "no table to pick for six");
      const six = await book({ party: 6, time: "13:00", phone: undefined, email: "dora-party@example.com" });
      assert.equal(six.status, 201, JSON.stringify(six.json));
      assert.deepEqual([six.json.reservation.table, six.json.reservation.phone, six.json.reservation.email], [null, "", "dora-party@example.com"]);

      const cancelled = await call("POST", `/api/reservations/${taken.json.reservation.id}/cancel`, { headers: { "x-reservation-token": taken.json.token } });
      assert.equal(cancelled.json.reservation.status, "cancelled");
      assert.equal(tables(await at("19:00", 3)).S2, true, "a cancelled booking frees its table");
      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["a meal kind books only its own tables, smallest size first, and the server refuses any other", async () => {
      const hours = [{ days: EVERY_DAY, from: "12:00", to: "20:00" }];
      const types = [
        { id: "hotpot", enabled: true, names: { zh: "火锅", de: "Hot Pot", en: "Hot pot" } },
        { id: "menu", enabled: true, names: { zh: "点餐", de: "Karte", en: "Menu" } }
      ];
      const rules = { enabled: true, hours, intervalMinutes: 30, durationMinutes: 120, capacity: 100, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], diningTypes: types, maxActivePerGuest: 20, maxPerDayPerGuest: 10, noShowLimit: 0, minPoints: 0, bookingPoints: 0,
        tables: [{ table: "H6", seats: 6, dining: ["hotpot"] }, { table: "H4", seats: 4, dining: ["hotpot"] }, { table: "P4", seats: 4, dining: ["menu"] }, { table: "P2", seats: 2, dining: ["menu"] }] };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, tables: [{ table: "H6", seats: 6, dining: ["BAD ID"] }] } } })).status, 400);
      const saved = await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules } });
      assert.deepEqual(saved.json.reservations.tables[0], { table: "H6", seats: 6, dining: ["hotpot"] });
      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      const day = new Date(Date.parse(`${booking.today}T00:00:00Z`) + 9 * 86_400_000).toISOString().slice(0, 10);
      const at = async (time, party, dining) => (await call("GET", `/api/reservations/availability?date=${day}&party=${party}&time=${time}&dining=${dining}`)).json;
      const names = (answer) => answer.tables.map((table) => `${table.table}:${table.available}`).join();
      assert.equal(names(await at("19:00", 2, "hotpot")), "H4:true", "hot pot sees only hot-pot tables, the smaller one first");
      assert.equal(names(await at("19:00", 2, "menu")), "P2:true");

      const customerToken = (await call("POST", "/api/customer/register", { body: { email: `hana-${Date.now().toString(36)}@example.com`, password: "secret123" } })).json.token;
      await verifyEmail(call, assert, customerToken);
      const book = (body) => call("POST", "/api/reservations", { customerToken, body: { date: day, time: "19:00", party: 2, name: "Hana", phone: "0660 5555555", diningType: "hotpot", ...body } });
      assert.equal((await book({ table: "P2" })).json.code, "TABLE_REQUIRED", "a menu table is not for hot pot");
      assert.equal((await book({ table: "H6" })).json.code, "TABLE_TAKEN", "the round table is not open while a 4-top is free");
      assert.equal((await book({ table: "H4" })).status, 201);
      assert.equal(names(await at("19:00", 2, "hotpot")), "H6:true", "the 4-top is full, so the next size opens");
      assert.equal((await book({ table: "H6" })).status, 201);
      assert.equal((await book({ table: "H6" })).json.code, "TABLE_TAKEN");
      // Five fit a round table, but not a menu table: never quietly taken as seats without a table.
      const five = await book({ party: 5, diningType: "menu", time: "13:00", table: "P4" });
      assert.equal(five.json.code, "SLOT_FULL");
      assert.equal((await at("13:00", 5, "menu")).slots.every((slot) => !slot.available), true);
      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["a guest picks what the booking is for from the owner's enabled dining types, and nothing else is accepted", async () => {
      const hours = [{ days: EVERY_DAY, from: "12:00", to: "20:00" }];
      const rules = { enabled: true, hours, intervalMinutes: 30, durationMinutes: 120, capacity: 100, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 5, maxPerDayPerGuest: 5, noShowLimit: 0, minPoints: 0, bookingPoints: 0 };
      const types = [
        { id: "hotpot", enabled: true, names: { zh: "火锅", de: "Hot Pot", en: "Hot pot" } },
        { id: "buffet", enabled: false, names: { zh: "自助餐", de: "", en: "" } },
        { id: "bbq", enabled: true, names: { zh: "烧烤", de: "BBQ", en: "BBQ" } }
      ];
      const put = (diningTypes) => call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, diningTypes } } });
      assert.equal((await put([{ ...types[0], id: "Bad Id!" }])).status, 400, "an id is lowercase letters, digits, dashes");
      assert.equal((await put([types[0], types[0]])).status, 400, "no id twice");
      assert.equal((await put([{ ...types[0], names: { zh: "", de: "", en: "" } }])).status, 400, "a type needs a name");
      const saved = await put(types);
      assert.equal(saved.status, 200, JSON.stringify(saved.json));
      assert.deepEqual(saved.json.reservations.diningTypes[1].names, { zh: "自助餐", de: "自助餐", en: "自助餐" }, "a blank name takes the first written");

      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      assert.deepEqual(booking.diningTypes.map((type) => type.id), ["hotpot", "bbq"], "only the enabled ones, in the owner's order");
      const day = addDaysTo(booking.today, 3);
      const customerToken = (await call("POST", "/api/customer/register", { body: { email: `dining-${Date.now().toString(36)}@example.com`, password: "secret123" } })).json.token;
      await verifyEmail(call, assert, customerToken);
      const book = (body = {}) => call("POST", "/api/reservations", { customerToken, body: { date: day, time: "18:00", party: 2, name: "Gia", phone: "0660 5551234", ...body } });
      const off = await book({ diningType: "buffet" });
      assert.deepEqual([off.status, off.json.code], [409, "DINING_UNAVAILABLE"], "a switched-off type is refused, and says so");
      assert.equal((await book({ diningType: "sushi" })).json.code, "DINING_UNAVAILABLE", "so is one made up");
      const none = await book();
      assert.equal(none.status, 400, "a guest must choose while any type is on offer");
      assert.equal(none.json.code, "DINING_REQUIRED");
      const picked = await book({ diningType: "hotpot", time: "18:30" });
      assert.equal(picked.status, 201, JSON.stringify(picked.json));
      assert.deepEqual(picked.json.reservation.diningType, { id: "hotpot", names: { zh: "火锅", de: "Hot Pot", en: "Hot pot" } });

      // Renamed or removed later: the booking keeps what the guest saw.
      assert.equal((await put([{ ...types[2], names: { zh: "韩式烧烤", de: "BBQ", en: "BBQ" } }])).status, 200);
      const listed = (await call("GET", `/api/admin/reservations?from=${day}&to=${day}`, { admin: true })).json.reservations;
      assert.equal(listed.find((row) => row.id === picked.json.reservation.id).diningType.names.zh, "火锅");
      const mine = (await call("GET", "/api/customer/reservations", { customerToken })).json;
      assert.equal(JSON.stringify(mine).includes('"hotpot"'), true, "the guest's own list carries it too");

      // None enabled: the booking page has no such choice, and a guest cannot send one.
      assert.equal((await put(types.map((type) => ({ ...type, enabled: false })))).status, 200);
      assert.deepEqual((await call("GET", "/api/reservations/availability")).json.booking.diningTypes, []);
      assert.equal((await book({ diningType: "hotpot", time: "19:00" })).json.code, "DINING_UNAVAILABLE");
      const free = await book({ time: "19:30" });
      assert.equal(free.status, 201, "nothing on offer, nothing to choose");
      assert.equal(free.json.reservation.diningType, null);
      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["online bookings are held to limits per guest and per phone, no-shows stop them, and the floor finds every booking in its records", async () => {
      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120, capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 2, maxPerDayPerGuest: 1, noShowLimit: 1, minPoints: 0, bookingPoints: 0 };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, maxActivePerGuest: 0 } } })).status, 400);
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules } })).status, 200);
      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      assert.deepEqual([booking.maxActivePerGuest, booking.maxPerDayPerGuest], [2, 1]);
      const stamp = Date.now().toString(36);
      const signUp = async (name) => {
        const token = (await call("POST", "/api/customer/register", { body: { email: `${name}-${stamp}@example.com`, password: "secret123", name } })).json.token;
        await verifyEmail(call, assert, token);
        return token;
      };
      const eva = await signUp("eva");
      const day = (offset) => addDaysTo(booking.today, offset);
      const book = (customerToken, date, body = {}) => call("POST", "/api/reservations", { customerToken, body: { date, time: "18:00", party: 2, name: "Eva", ...body } });
      const phone = "+43 699 7777777";

      const first = await book(eva, day(10), { phone });
      assert.equal(first.status, 201);
      assert.equal(first.json.reservation.name, "Eva");
      const sameDay = await book(eva, day(10), { phone, time: "13:00" });
      assert.equal(sameDay.status, 409);
      assert.deepEqual([sameDay.json.code, sameDay.json.limit], ["DAY_LIMIT", 1], "one booking a day");
      assert.equal((await book(eva, day(11), { phone })).status, 201);
      const third = await book(eva, day(12), { phone });
      assert.deepEqual([third.status, third.json.code, third.json.limit], [409, "TOO_MANY_BOOKINGS", 2], "two to come at once");

      // A second account with the same number is the same guest.
      const twin = await signUp("twin");
      assert.equal((await book(twin, day(12), { phone: "0043 699 777 7777" })).json.code, "TOO_MANY_BOOKINGS", "the phone number counts, however written");
      assert.equal((await book(twin, day(12), { phone: "0699 1231231" })).status, 201, "another number is another guest");

      // The guest's own list, and a cancel from the account frees a place.
      const mine = (await call("GET", "/api/customer/reservations", { customerToken: eva })).json.reservations;
      assert.equal(mine.length, 2);
      assert.ok(mine.every((entry) => entry.cancellable && entry.customerId === undefined));
      assert.equal((await call("GET", "/api/customer/reservations")).status, 401);
      assert.equal((await call("POST", `/api/reservations/${first.json.reservation.id}/cancel`, { customerToken: twin })).status, 404, "not another guest's to cancel");
      assert.equal((await call("POST", `/api/reservations/${first.json.reservation.id}/cancel`, { customerToken: eva })).json.reservation.status, "cancelled");
      assert.equal((await book(eva, day(12), { phone })).status, 201);

      // A no-show, and the guest calls from then on.
      const records = async (query) => (await call("GET", `/api/admin/reservations?from=${day(0)}&to=${day(30)}&${query}`, { role: "staff" })).json.reservations;
      const evas = await records(`q=${encodeURIComponent("7777777")}`);
      assert.ok(evas.length >= 3, "found by phone");
      assert.ok(evas.every((entry) => entry.accountEmail === `eva-${stamp}@example.com` || entry.accountEmail === `twin-${stamp}@example.com`));
      assert.equal((await records(`q=${first.json.reservation.reference}`)).length, 1, "found by its number");
      assert.ok((await records("status=cancelled")).some((entry) => entry.id === first.json.reservation.id));
      assert.ok((await records("status=active")).every((entry) => ["pending", "confirmed", "seated"].includes(entry.status)));
      assert.equal((await call("GET", `/api/admin/reservations?from=${day(0)}&to=${day(30)}&status=lost`, { role: "staff" })).status, 400);
      const upcoming = (await records(`q=eva-${stamp}`)).find((entry) => entry.status === "confirmed");
      await call("PATCH", `/api/admin/reservations/${upcoming.id}`, { role: "staff", body: { status: "no_show" } });
      assert.equal((await records(`q=eva-${stamp}`)).find((entry) => entry.id === upcoming.id).guestNoShows, 1, "the floor sees who did not come");
      const blocked = await book(eva, day(20), { phone: "0699 5550000" });
      assert.deepEqual([blocked.status, blocked.json.code], [403, "NO_SHOW_BLOCKED"]);
      // Set right by the floor, and they may book again.
      await call("PATCH", `/api/admin/reservations/${upcoming.id}`, { role: "staff", body: { status: "completed" } });
      assert.equal((await book(eva, day(20), { phone: "0699 5550000" })).status, 201);

      // An account removed on request takes its bookings' details with it; those still to come are cancelled.
      const gone = await signUp("gone");
      const kept = await book(gone, day(15), { phone: "0699 8889999" });
      assert.equal((await call("POST", "/api/customer/delete", { customerToken: gone, body: { password: "secret123" } })).status, 204);
      const after = (await records(`q=${kept.json.reservation.reference}`))[0];
      assert.deepEqual([after.status, after.name, after.phone, after.customerId], ["cancelled", "", "", null]);

      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["booking is for members: 10 points to book, 10 for the first paid visit or at the counter, 5 off for a booking not kept and given back if it was", async () => {
      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120, capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 5, maxPerDayPerGuest: 1, noShowLimit: 0, minPoints: 10, welcomePoints: 10, signupPoints: 0, bookingPoints: 0, noShowPoints: 5, noShowAfterMinutes: 30 };
      for (const bad of [{ minPoints: -1 }, { welcomePoints: 1.5 }, { noShowAfterMinutes: 721 }]) {
        assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, ...bad } } })).status, 400, JSON.stringify(bad));
      }
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules, loyalty: { enabled: false }, guestOrdering: { ...OPEN_ORDERING, pickup: true, hours: [], maxOpenPickups: 5 } } })).status, 200);
      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      assert.deepEqual([booking.minPoints, booking.welcomePoints, booking.noShowPoints], [10, 10, 5], "the page says so before anything is picked");
      const stamp = Date.now().toString(36);
      const signUp = async (name) => {
        const session = (await call("POST", "/api/customer/register", { body: { email: `${name}-${stamp}@example.com`, password: "secret123", name } })).json;
        await verifyEmail(call, assert, session.token);
        return session;
      };
      const day = (offset) => addDaysTo(booking.today, offset);
      const book = (customerToken, date) => call("POST", "/api/reservations", { customerToken, body: { date, time: "18:00", party: 2, name: "Lena", phone: "+43 660 4445566" } });
      const points = async (token) => (await call("GET", "/api/customer", { customerToken: token })).json.customer.points;
      const kinds = async (token) => (await call("GET", "/api/customer/points", { customerToken: token })).json.entries.map((entry) => [entry.kind ?? entry.reason, entry.delta]);

      // New: no points, no booking — said with what it takes.
      const lena = await signUp("lena");
      const refused = await book(lena.token, day(3));
      assert.deepEqual([refused.status, refused.json.code, refused.json.minPoints, refused.json.points], [403, "NOT_ENOUGH_POINTS", 10, 0]);

      // The first visit at the counter: the waiter scans the member code. Once, ever.
      assert.equal((await call("POST", `/api/admin/members/${lena.customer.id}/visit`, {})).status, 401, "the floor's, not anyone's");
      const visit = await call("POST", `/api/admin/members/${lena.customer.id}/visit`, { role: "staff" });
      assert.deepEqual([visit.status, visit.json.granted, visit.json.customer.points], [200, true, 10]);
      const again = await call("POST", `/api/admin/members/${lena.customer.id}/visit`, { role: "staff" });
      assert.deepEqual([again.json.granted, again.json.customer.points], [false, 10], "a second visit brings no second bonus");
      assert.equal((await call("POST", "/api/admin/members/nobody/visit", { role: "staff" })).status, 404);
      const kept = await book(lena.token, day(3));
      assert.equal(kept.status, 201, JSON.stringify(kept.json));

      // Not kept: 5 off, once; marked kept after all, they come back.
      const id = kept.json.reservation.id;
      const mark = (status) => call("PATCH", `/api/admin/reservations/${id}`, { role: "staff", body: { status } });
      assert.equal((await mark("no_show")).status, 200);
      assert.equal(await points(lena.token), 5);
      assert.equal((await book(lena.token, day(4))).json.code, "NOT_ENOUGH_POINTS", "5 is not enough");
      await mark("no_show");
      assert.equal(await points(lena.token), 5, "marked twice, taken once");
      await mark("seated");
      assert.equal(await points(lena.token), 10);
      assert.deepEqual(await kinds(lena.token), [["no_show_back", 5], ["no_show", -5], ["welcome", 10]]);

      // The first paid visit gives the bonus by itself: an order from the account, paid.
      const max = await signUp("max");
      const order = (await call("POST", "/api/guest/orders", { customerToken: max.token, body: { clientRequestId: `contract-member-${stamp}`, channel: "pickup", note: "", items: [{ id: "photo-r1", qty: 1 }] } })).json.order;
      const bill = (await call("GET", `/api/admin/tables/${order.table}/bill`, { role: "staff" })).json.bill;
      const paid = await call("POST", "/api/admin/checkout", { role: "staff", body: { table: order.table, items: bill.items.map((line) => ({ orderItemId: line.orderItemId, quantity: line.qty })), payments: [{ type: "cash", amount: bill.total }] } });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      assert.equal(await points(max.token), 10);
      assert.equal((await call("POST", `/api/admin/members/${max.customer.id}/visit`, { role: "staff" })).json.granted, false, "had it already");
      assert.equal((await book(max.token, day(5))).status, 201);

      // Gone past its time without a check-in: not kept, by itself.
      const late = (await call("POST", "/api/admin/reservations", { role: "staff", body: { date: day(-1), time: "19:00", party: 2, name: "Spät", phone: "01 5550100" } })).json.reservation;
      const yesterday = (await call("GET", `/api/admin/reservations?from=${day(-1)}&to=${day(-1)}`, { role: "staff" })).json.reservations;
      assert.equal(yesterday.find((entry) => entry.id === late.id).status, "no_show");

      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["a guest who forgot their password gets a code by email, sets a new one, and every old session ends", async () => {
      const email = `forgot-${Date.now().toString(36)}@example.com`;
      const first = await call("POST", "/api/customer/register", { body: { email, password: "tisch-9-uhr" } });
      assert.equal(first.status, 201, JSON.stringify(first.json));
      const outbox = async () => (await call("GET", "/api/admin/mail/outbox?limit=50", { admin: true })).json.messages.filter((entry) => entry.to === email && /\b\d{6}\b/.test(entry.text));
      // Unknown and known addresses are answered alike.
      const unknown = await call("POST", "/api/customer/password-reset", { body: { email: `nobody-${Date.now().toString(36)}@example.com` } });
      // A language nobody offered ("valueOf" is a property of every object) must not break the mail.
      const known = await call("POST", "/api/customer/password-reset", { body: { email, language: "valueOf" } });
      assert.deepEqual([unknown.status, known.status], [202, 202]);
      assert.deepEqual(Object.keys(unknown.json).sort(), Object.keys(known.json).sort());
      const mails = await outbox();
      assert.equal(mails.length, 1, "only the real address got a mail");
      const code = mails[0].text.match(/\b(\d{6})\b/)[1];
      // Wrong code, then the right one.
      const wrong = await call("POST", "/api/customer/password-reset/confirm", { body: { email, code: code === "000000" ? "000001" : "000000", password: "blau7Fenster" } });
      assert.deepEqual([wrong.status, wrong.json.code, wrong.json.attemptsLeft], [400, "CODE_INVALID", undefined]);
      // Same answer for an address with no account, and no count of tries left.
      const stranger = await call("POST", "/api/customer/password-reset/confirm", { body: { email: `nobody-${Date.now().toString(36)}@example.com`, code: "123456", password: "blau7Fenster" } });
      assert.deepEqual([stranger.status, stranger.json.code, stranger.json.error], [400, "CODE_INVALID", wrong.json.error]);

      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email, password: "tisch-9-uhr" } })).status, 200, "nothing changed yet");
      const done = await call("POST", "/api/customer/password-reset/confirm", { body: { email, code, password: "blau7Fenster" } });
      assert.equal(done.status, 200, JSON.stringify(done.json));
      assert.equal(await call("POST", "/api/customer/password-reset/confirm", { body: { email, code, password: "gruen8Fenster" } }).then((r) => r.json.code), "CODE_INVALID", "a code is good once");
      assert.equal((await call("GET", "/api/customer", { customerToken: first.json.token })).status, 401, "the old session ended");
      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email, password: "tisch-9-uhr" } })).status, 401, "the old password is gone");
      assert.equal((await call("POST", "/api/customer/sign-in", { body: { email, password: "blau7Fenster" } })).status, 200);
      // A code is good once.

      // A reset code never proves the address for booking, and a verification code never resets.
    }],
    ["a guest signs up with a mobile number instead of an email: checked to be a mobile, no code, the same account however written", async () => {
      const stamp = Date.now().toString().slice(-7);
      const number = `0660 ${stamp}`;
      const signedUp = await call("POST", "/api/customer/register", { body: { email: number, password: "secret123" } });
      assert.equal(signedUp.status, 201, JSON.stringify(signedUp.json));
      assert.equal(signedUp.json.customer.phone, `+43660${stamp}`, "kept as one form, +43…");
      assert.equal(signedUp.json.customer.email, `+43660${stamp}`, "the lists show the number");
      for (const [login, code] of [["01 5877777", "NOT_MOBILE"], ["call me", "BAD_LOGIN"]]) {
        const refused = await call("POST", "/api/customer/register", { body: { email: login, password: "secret123" } });
        assert.deepEqual([refused.status, refused.json.code], [400, code], login);
      }
      const twice = await call("POST", "/api/customer/register", { body: { email: `+43 660 ${stamp}`, password: "secret123" } });
      assert.deepEqual([twice.status, twice.json.code], [409, "EMAIL_TAKEN"], "the same number, written another way");
      const signedIn = await call("POST", "/api/customer/sign-in", { body: { email: `0043660${stamp}`, password: "secret123" } });
      assert.equal(signedIn.status, 200, "signs in however the number is written");
      // No email to send a code to: none is asked for, and none can be.
      assert.equal((await call("POST", "/api/customer/email-code", { customerToken: signedIn.json.token, body: {} })).json.code, "NO_EMAIL");
    }],

    ["separated phone and email: either one required on register/sign-in/update, independent validation", async () => {
      const stamp = Date.now().toString().slice(-6);
      const phone = `0660 8${stamp}`;
      const e164 = `+436608${stamp}`;
      const email = `split-${stamp}@example.com`;
      const neither = await call("POST", "/api/customer/register", { body: { phone: "", email: "", password: "secret123" } });
      assert.deepEqual([neither.status, neither.json.code], [400, "CONTACT_REQUIRED"]);
      const badEmail = await call("POST", "/api/customer/register", { body: { phone, email: "0660123456", password: "secret123" } });
      assert.deepEqual([badEmail.status, badEmail.json.code], [400, "BAD_EMAIL"], "email field strictly checks email when phone field exists");
      const badPhone = await call("POST", "/api/customer/register", { body: { phone: "01 5877777", email, password: "secret123" } });
      assert.deepEqual([badPhone.status, badPhone.json.code], [400, "NOT_MOBILE"], "phone field strictly checks mobile");
      const both = await call("POST", "/api/customer/register", { body: { phone, email, name: "Split", password: "secret123" } });
      assert.equal(both.status, 201, JSON.stringify(both.json));
      assert.equal(both.json.customer.email, email);
      assert.equal(both.json.customer.phone, e164);
      const byPhone = await call("POST", "/api/customer/sign-in", { body: { phone: `+43 660 8${stamp}`, password: "secret123" } });
      assert.equal(byPhone.status, 200);
      const byEmail = await call("POST", "/api/customer/sign-in", { body: { email, password: "secret123" } });
      assert.equal(byEmail.status, 200);
      const dupPhone = await call("POST", "/api/customer/register", { body: { phone, password: "secret123" } });
      assert.deepEqual([dupPhone.status, dupPhone.json.code], [409, "EMAIL_TAKEN"]);
      const updated = await call("PUT", "/api/customer", { customerToken: both.json.token, body: { currentPassword: "secret123", phone: `0699 8${stamp}`, email: "" } });
      assert.equal(updated.status, 200, JSON.stringify(updated.json));
      assert.equal(updated.json.customer.phone, `+436998${stamp}`);
      assert.equal(updated.json.customer.email, `+436998${stamp}`);
      const clearBoth = await call("PUT", "/api/customer", { customerToken: both.json.token, body: { currentPassword: "secret123", phone: "", email: "" } });
      assert.deepEqual([clearBoth.status, clearBoth.json.code], [400, "CONTACT_REQUIRED"]);
    }],

    ["the sign-up bonus of an email account comes when its address is proved, once; a mobile number account has it at once", async () => {
      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120, capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 5, maxPerDayPerGuest: 3, noShowLimit: 0, minPoints: 0, welcomePoints: 0, signupPoints: 20, bookingPoints: 0, noShowPoints: 0, noShowAfterMinutes: 0 };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules } })).status, 200);
      const stamp = Date.now().toString(36);
      const byEmail = await call("POST", "/api/customer/register", { body: { email: `bonus-${stamp}@example.com`, password: "tisch-9-uhr" } });
      assert.equal(byEmail.status, 201, JSON.stringify(byEmail.json));
      assert.deepEqual([byEmail.json.customer.points, byEmail.json.signupBonus, byEmail.json.signupBonusPending], [0, undefined, true], "nothing until the address is proved");
      await verifyEmail(call, assert, byEmail.json.token);
      assert.equal((await call("GET", "/api/customer", { customerToken: byEmail.json.token })).json.customer.points, 20, "the bonus, on proving the address");
      const number = `0660 ${Date.now().toString().slice(-7)}`;
      const byPhone = await call("POST", "/api/customer/register", { body: { email: number, password: "tisch-9-uhr" } });
      assert.deepEqual([byPhone.status, byPhone.json.customer.points, byPhone.json.signupBonus], [201, 20, true], "no address to prove, so at once");
      // Resetting the password by mail proves the address too: the bonus, once, there as well.
      const forgot = `bonus-reset-${stamp}@example.com`;
      assert.equal((await call("POST", "/api/customer/register", { body: { email: forgot, password: "tisch-9-uhr" } })).status, 201);
      assert.equal((await call("POST", "/api/customer/password-reset", { body: { email: forgot } })).status, 202);
      const mailed = (await call("GET", "/api/admin/mail/outbox?limit=50", { admin: true })).json.messages.filter((entry) => entry.to === forgot && /\b\d{6}\b/.test(entry.text));
      const reset = await call("POST", "/api/customer/password-reset/confirm", { body: { email: forgot, code: mailed[0].text.match(/\b(\d{6})\b/)[1], password: "blau7Fenster" } });
      assert.deepEqual([reset.status, reset.json.signupBonus, reset.json.signupBonusPoints], [200, true, 20], JSON.stringify(reset.json));
      const back = await call("POST", "/api/customer/sign-in", { body: { email: forgot, password: "blau7Fenster" } });
      assert.equal(back.json.customer.points, 20);
      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, signupPoints: 0 } } });
    }],
    ["a new account brings 20 points, once; each booking costs 5, back when it is cancelled or declined", async () => {
      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120, capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 5, maxPerDayPerGuest: 3, noShowLimit: 0, minPoints: 0, welcomePoints: 0, signupPoints: 0, bookingPoints: 5, noShowPoints: 5, noShowAfterMinutes: 0 };
      const setRules = async (change) => assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { ...rules, ...change } } })).status, 200);
      // Phone accounts: nothing to verify before booking.
      const stamp = Date.now().toString().slice(-6);
      const signUp = (prefix) => call("POST", "/api/customer/register", { body: { email: `${prefix} ${stamp}`, password: "secret123" } });

      // While the owner gives nothing for signing up: no points, and nothing said.
      await setRules({ signupPoints: 0 });
      const without = (await signUp("0699 3")).json;
      assert.deepEqual([without.customer.points, without.signupBonus], [0, undefined]);

      await setRules({ signupPoints: 20 });
      const { booking } = (await call("GET", "/api/reservations/availability")).json;
      assert.deepEqual([booking.signupPoints, booking.bookingPoints, booking.minPoints], [20, 5, 5], "a booking needs what it costs");
      assert.equal((await call("GET", "/api/catalog")).json.menu.signupPoints, 20, "the menu says it where guests sign up");

      // Signing up: 20 points, wherever it is done — the menu, the booking page, at home.
      const signedUp = await signUp("0699 1");
      assert.deepEqual([signedUp.status, signedUp.json.customer.points, signedUp.json.signupBonus], [201, 20, true]);
      // Once per account: signing in again gives nothing more.
      const again = await call("POST", "/api/customer/sign-in", { body: { email: `0699 1 ${stamp}`, password: "secret123" } });
      assert.deepEqual([again.status, again.json.customer.points], [200, 20]);
      const fromHome = without;

      const day = (offset) => addDaysTo(booking.today, offset);
      const book = (customerToken, date, time = "18:00") => call("POST", "/api/reservations", { customerToken, body: { date, time, party: 2, name: "Nina", phone: "+43 660 7778899" } });
      const points = async (token) => (await call("GET", "/api/customer", { customerToken: token })).json.customer.points;
      const nina = signedUp.json.token;

      // Each booking costs 5.
      const first = await book(nina, day(4));
      assert.equal(first.status, 201, JSON.stringify(first.json));
      assert.equal(await points(nina), 15);
      // Cancelled by the guest: back.
      assert.equal((await call("POST", `/api/reservations/${first.json.reservation.id}/cancel`, { headers: { "x-reservation-token": first.json.token } })).json.reservation.status, "cancelled");
      assert.equal(await points(nina), 20);
      // Declined by the floor: back too.
      const second = (await book(nina, day(5))).json.reservation;
      assert.equal(await points(nina), 15);
      await call("PATCH", `/api/admin/reservations/${second.id}`, { role: "staff", body: { status: "declined" } });
      assert.equal(await points(nina), 20);
      const kinds = (await call("GET", "/api/customer/points", { customerToken: nina })).json.entries.map((entry) => [entry.kind, entry.delta]);
      assert.deepEqual(kinds, [["booking_back", 5], ["booking", -5], ["booking_back", 5], ["booking", -5], ["signup", 20]]);

      // Without points: no booking, said with what it takes.
      const refused = await book(fromHome.token, day(4));
      assert.deepEqual([refused.status, refused.json.code, refused.json.minPoints], [403, "NOT_ENOUGH_POINTS", 5]);

      // A balance never pays for a booking: only points do.
      assert.equal((await call("POST", `/api/admin/customers/${fromHome.customer.id}/balance`, { role: "manager", body: { amount: 7, note: "contract" } })).status, 200);
      const stillRefused = await book(fromHome.token, day(5));
      assert.deepEqual([stillRefused.status, stillRefused.json.code], [403, "NOT_ENOUGH_POINTS"]);

      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["每日限量: a dish counts down with every order, leaves the guests' menu at zero, gets a void back, and takes more when the floor says so", async () => {
      const catalog = (await call("GET", "/api/catalog")).json.products;
      const dish = catalog.filter((product) => product.kind === "food" && !product.bundleItems?.length).at(-1);
      assert.equal(dish.dailyLimit, undefined, "no limit, nothing said");
      const stock = (body, auth = { admin: true }) => call("PUT", `/api/admin/products/${dish.id}/stock`, { ...auth, body });
      assert.equal((await stock({ dailyLimit: 3 }, { role: "staff" })).status, 403, "the owner's, in the console");
      assert.equal((await stock({})).status, 400);
      assert.deepEqual([(await stock({ dailyLimit: 0 })).json.code], ["BAD_STOCK"], "zero a day is sold out, not a limit");
      const set = await stock({ dailyLimit: 3 });
      assert.deepEqual([set.status, set.json.product.dailyLimit, set.json.product.leftToday], [200, 3, 3]);

      const stamp = Date.now().toString(36);
      const device = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet S" } })).json.token;
      const mei = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Mei", pin: "2468" } })).json.staff;
      const asMei = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: device, body: { staffId: mei.id, pin: "2468" } })).json.token };
      assert.equal((await call("POST", "/api/pos/tables/S1/claim", asMei)).status, 200);
      const order = (qty, n) => call("POST", "/api/pos/orders", { ...asMei, body: { clientRequestId: `contract-stock-${stamp}-${n}`, table: "S1", note: "", items: [{ id: dish.id, qty }] } });
      assert.equal((await order(2, 1)).status, 201);
      const left = async () => (await call("GET", "/api/catalog")).json.products.find((product) => product.id === dish.id)?.leftToday;
      assert.equal(await left(), 1, "the guests see what is left");
      const refused = await order(2, 2);
      assert.deepEqual([refused.status, refused.json.code, refused.json.left, refused.json.sku], [409, "SOLD_OUT", 1, dish.sku], "said in words, with how many are left");
      assert.equal((await order(1, 3)).status, 201);
      assert.equal(await left(), undefined, "counted out: off the guests' menu");
      const console = (await call("GET", "/api/admin/products", { admin: true })).json.products.find((product) => product.id === dish.id);
      assert.deepEqual([console.leftToday, console.available], [0, true], "the staff see it counted out, not switched off by hand");
      assert.equal((await order(1, 4)).json.code, "SOLD_OUT");

      // The floor: "five more today", from the POS, and a dish voided comes back.
      const more = await call("PUT", `/api/pos/products/${dish.id}/stock`, { ...asMei, body: { leftToday: 5 } });
      assert.deepEqual([more.status, more.json.product.leftToday, more.json.product.dailyLimit], [200, 5, 3], "today's count, the daily limit as it was");
      assert.equal((await call("PUT", `/api/pos/products/${dish.id}/stock`, { ...asMei, body: { leftToday: -1 } })).status, 400);
      assert.equal((await order(2, 5)).status, 201);
      assert.equal(await left(), 3);
      const line = (await call("GET", "/api/admin/tables/S1/bill", asMei)).json.bill.items.at(-1);
      assert.equal((await call("POST", "/api/pos/tables/S1/void", { ...asMei, body: { orderItemId: line.orderItemId, quantity: 1, reason: "Gast will nicht" } })).status, 201);
      assert.equal(await left(), 4, "not cooked after all: back on the count");

      // No limit again: as many as ordered, and nothing said.
      const cleared = await stock({ dailyLimit: null, leftToday: null });
      assert.equal(cleared.json.product.dailyLimit, undefined);
      assert.equal(await left(), undefined);
      assert.ok((await call("GET", "/api/catalog")).json.products.some((product) => product.id === dish.id), "back on the guests' menu");
      await call("DELETE", `/api/pos/tables/S1/claim`, asMei);
    }],

    ["rush hour: tables order at once, a resent order is one order, the last portions go once, and a table is paid once", async () => {
      const stamp = Date.now().toString(36);
      const catalog = (await call("GET", "/api/catalog")).json.products;
      const dish = catalog.filter((product) => product.kind === "food" && !product.bundleItems?.length).at(-2);
      const device = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Rush" } })).json.token;
      const waiter = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Rush", pin: "8642" } })).json.staff;
      const asWaiter = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: device, body: { staffId: waiter.id, pin: "8642" } })).json.token };
      const tables = ["H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8"];
      for (const table of tables) assert.equal((await call("POST", `/api/pos/tables/${table}/claim`, asWaiter)).status, 200);
      const order = (table, id, qty = 1) => call("POST", "/api/pos/orders", { ...asWaiter, body: { clientRequestId: `rush-${stamp}-${id}`, table, note: "", items: [{ id: dish.id, qty }] } });

      // Eight tables at the same moment: eight orders, eight numbers.
      const placed = await Promise.all(tables.map((table, index) => order(table, `t${index}`)));
      assert.deepEqual(placed.map((response) => response.status), tables.map(() => 201), JSON.stringify(placed.map((response) => response.json)));
      assert.equal(new Set(placed.map((response) => response.json.order.no)).size, tables.length, "no number given twice");

      // The same order sent twice at once (a tap that retried): one order.
      const twice = await Promise.all([order("H1", "same"), order("H1", "same")]);
      assert.ok(twice.every((response) => response.status < 300), JSON.stringify(twice.map((response) => response.json)));
      assert.equal(twice[0].json.order.id, twice[1].json.order.id, "the same order, not a second one");

      // Three portions left, five tables at once: three get one.
      assert.equal((await call("PUT", `/api/admin/products/${dish.id}/stock`, { admin: true, body: { dailyLimit: 3 } })).status, 200);
      const last = await Promise.all(tables.slice(0, 5).map((table, index) => order(table, `l${index}`)));
      assert.deepEqual(last.map((response) => response.status).sort(), [201, 201, 201, 409, 409]);
      await call("PUT", `/api/admin/products/${dish.id}/stock`, { admin: true, body: { dailyLimit: null, leftToday: null } });

      // Two waiters settle the same table at the same moment: it is paid once.
      const bill = (await call("GET", "/api/admin/tables/H2/bill", asWaiter)).json.bill;
      const settle = () => call("POST", "/api/admin/checkout", { ...asWaiter, body: { table: "H2", items: bill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "cash", amount: bill.total }] } });
      const paid = await Promise.all([settle(), settle()]);
      assert.equal(paid.filter((response) => response.status === 201).length, 1, JSON.stringify(paid.map((response) => [response.status, response.json.error])));
    }],

    ["the cart offers drinks: the owner's picks, else the month's best sellers, else the first on the menu; or none when switched off", async () => {
      const drinks = (await call("GET", "/api/catalog")).json.products.filter((product) => product.kind === "drink" && !product.bundleItems?.length);
      assert.ok(drinks.length >= 4, "the seed menu has drinks");
      const menu = async () => (await call("GET", "/api/catalog")).json.menu;
      const save = (cartSuggestions) => call("PUT", "/api/admin/settings", { admin: true, body: { cartSuggestions } });

      // Nothing picked: three, the best sellers first, the menu's own order after them.
      assert.equal((await save({ enabled: true, productIds: [] })).status, 200);
      const before = (await menu()).suggestions;
      assert.equal(before.length, 3);
      assert.ok(before.every((id) => drinks.some((drink) => drink.id === id)), "drinks only");

      // Sold: the best seller leads.
      const best = drinks.at(-1);
      const device = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Bar" } })).json.token;
      const waiter = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Bar", pin: "7531" } })).json.staff;
      const asWaiter = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: device, body: { staffId: waiter.id, pin: "7531" } })).json.token };
      assert.equal((await call("POST", "/api/pos/tables/BR1/claim", asWaiter)).status, 200);
      assert.equal((await call("POST", "/api/pos/orders", { ...asWaiter, body: { clientRequestId: `bar-${Date.now()}`, table: "BR1", note: "", items: [{ id: best.id, qty: 9 }] } })).status, 201);
      assert.equal((await menu()).suggestions[0], best.id, "the month's best seller first");

      // The owner's own picks, in their order; something that is not a drink is left out.
      const dish = (await call("GET", "/api/catalog")).json.products.find((product) => product.kind === "food");
      assert.equal((await save({ enabled: true, productIds: [drinks[1].id, dish.id, drinks[0].id] })).status, 200);
      assert.deepEqual((await menu()).suggestions, [drinks[1].id, drinks[0].id]);
      assert.equal((await save({ enabled: true, productIds: Array.from({ length: 7 }, (_, index) => `x${index}`) })).status, 400, "six at most");

      // Switched off: none.
      await save({ enabled: false, productIds: [] });
      assert.equal((await menu()).suggestions, undefined);
      await save({ enabled: true, productIds: [] });
    }],

    ["今日概况: the day so far for the owner — sales, best sellers, seated tables and what they owe, today's bookings", async () => {
      assert.equal((await call("GET", "/api/admin/today")).status, 401);
      assert.equal((await call("GET", "/api/admin/today", { role: "staff" })).status, 403, "the owner's");
      const before = (await call("GET", "/api/admin/today", { admin: true })).json.today;
      assert.match(before.date, /^\d{4}-\d{2}-\d{2}$/);

      // A table seated and unpaid counts as open; once paid, it is in the day's sales.
      const dish = (await call("GET", "/api/catalog")).json.products.find((product) => product.kind === "food" && !product.bundleItems?.length);
      const device = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Today" } })).json.token;
      const waiter = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Today", pin: "9753" } })).json.staff;
      const staff = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: device, body: { staffId: waiter.id, pin: "9753" } })).json.token };
      assert.equal((await call("POST", "/api/pos/tables/TD1/claim", staff)).status, 200);
      const placed = await call("POST", "/api/pos/orders", { ...staff, body: { clientRequestId: `today-${Date.now()}`, table: "TD1", note: "", items: [{ id: dish.id, qty: 7 }] } });
      assert.equal(placed.status, 201, JSON.stringify(placed.json));
      const seated = (await call("GET", "/api/admin/today", { admin: true })).json.today;
      assert.equal(seated.seatedTables, before.seatedTables + 1);
      assert.equal(seated.openCents - before.openCents, Math.round(placed.json.order.total * 100));

      const bill = (await call("GET", "/api/admin/tables/TD1/bill", staff)).json.bill;
      assert.equal((await call("POST", "/api/admin/checkout", { ...staff, body: { table: "TD1", items: bill.items.map((line) => ({ orderItemId: line.orderItemId, quantity: line.qty })), payments: [{ type: "card", amount: bill.total }] } })).status, 201);
      const after = (await call("GET", "/api/admin/today", { admin: true })).json.today;
      assert.equal(after.receipts, before.receipts + 1);
      assert.equal(after.grossCents - before.grossCents, Math.round(bill.total * 100));
      assert.equal(after.seatedTables, before.seatedTables, "paid: no longer open");
      assert.ok(after.top.length <= 5 && after.top.some((item) => item.quantity >= 7), "the dish sold seven times is among the best sellers");
      assert.ok(Array.isArray(after.bookings));
    }],

    ["delivery platforms: their orders come in by webhook once each, the floor accepts and the kitchen prints, a cancel voids, the report counts them", async () => {
      const stamp = Date.now().toString(36);
      const { timeZone } = (await call("GET", "/api/admin/settings", { admin: true })).json;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const records = async (query = "") => (await call("GET", `/api/admin/delivery/orders?from=${today}&to=${today}${query}`, { role: "staff" })).json;
      const hook = (provider, payload, secret = DELIVERY_TEST_SECRETS[provider], kind = "orders") =>
        call("POST", `/api/delivery/${provider}/${kind}`, { body: payload, headers: secret ? { authorization: `Bearer ${secret}` } : {} });
      const jet = (id, extra = {}) => ({
        OrderId: `jet-${stamp}-${id}`, FriendlyOrderReference: `${id}${stamp.slice(-3)}`.toUpperCase(),
        Fulfilment: { Method: "Delivery", DueDate: new Date(Date.now() + 40 * 60_000).toISOString(), Address: { Lines: ["Kärntner Straße 1"], PostalCode: "1010", City: "Wien" } },
        Customer: { Name: "Anna", PhoneNumber: "+43 660 1234567" },
        Items: [{ Reference: "R1", Name: "Ramen", Quantity: 2, UnitPrice: 12.5, Items: [{ Name: "Extra Ei", Quantity: 1, UnitPrice: 1.5 }] }, { Name: "Mochi", Quantity: 1, UnitPrice: "4,00" }],
        TotalPrice: 33.0, DeliveryCost: 2.5,
        ...extra
      });

      // Who is calling: the platform's secret, or nothing.
      assert.equal((await hook("lieferando", jet("a"), "")).status, 401);
      assert.equal((await hook("lieferando", jet("a"), "wrong-secret")).status, 401);
      assert.equal((await hook("uber", jet("a"))).status, 404);
      // Not switched on: the platform keeps it on its own tablet.
      const off = await hook("lieferando", jet("a"));
      assert.deepEqual([off.status, off.json.code], [409, "DELIVERY_OFF"]);

      const board = { lieferando: { enabled: true, autoAccept: false, prepMinutes: 25, storeId: "" }, foodora: { enabled: true, autoAccept: true, prepMinutes: 15, storeId: "" } };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { delivery: { ...board, foodora: { ...board.foodora, prepMinutes: 2 } } } })).status, 400, "5 to 180 minutes");
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { delivery: board } })).status, 200);
      const status = await call("GET", "/api/admin/delivery/status", { admin: true });
      assert.deepEqual(status.json.providers.map((entry) => [entry.id, entry.enabled, entry.webhook, entry.ordersPath]), [["lieferando", true, true, "/api/delivery/lieferando/orders"], ["foodora", true, true, "/api/delivery/foodora/orders"]]);
      assert.equal((await call("GET", "/api/admin/delivery/status", { role: "staff" })).status, 403, "the manager's");

      // An order that is not one is refused in words.
      assert.deepEqual([(await hook("lieferando", { OrderId: "x", Items: [] })).json.code], ["INVALID"]);

      // In, once: the platform sending it again gets the same order back.
      const first = await hook("lieferando", jet("a"));
      assert.equal(first.status, 201);
      assert.equal(first.json.status, "new", "waiting for the floor");
      const again = await hook("lieferando", jet("a"));
      assert.deepEqual([again.status, again.json.id, again.json.duplicate], [200, first.json.id, true]);
      let order = (await records("&provider=lieferando")).orders.find((entry) => entry.id === first.json.id);
      assert.equal(order.totalCents, 3300);
      assert.equal(order.deliveryFeeCents, 250);
      assert.equal(order.type, "delivery");
      assert.match(order.address, /Kärntner Straße 1, 1010 Wien/);
      assert.deepEqual(order.items.map((item) => [item.name, item.quantity, item.unitCents]), [["Ramen", 2, 1250], ["Mochi", 1, 400]]);
      assert.equal(order.items[0].options[0].name, "Extra Ei");

      const jobsFor = async (reference) => (await call("GET", "/api/admin/print-jobs?status=queued&limit=200", { role: "staff" })).json.jobs.filter((job) => job.payload?.delivery?.reference === reference);
      assert.equal((await jobsFor(order.reference)).length, 0, "nothing is cooked before someone says yes");

      // The floor: accept (the kitchen gets its tickets), then ready, then handed over.
      assert.equal((await call("POST", `/api/admin/delivery/orders/${order.id}/accept`, { role: "staff", body: { prepMinutes: 2 } })).status, 400);
      const accepted = await call("POST", `/api/admin/delivery/orders/${order.id}/accept`, { role: "staff", body: { prepMinutes: 30 } });
      assert.equal(accepted.status, 200);
      assert.deepEqual([accepted.json.order.status, accepted.json.order.prepMinutes, accepted.json.order.sync.status], ["accepted", 30, "none"], "no API access configured: nothing to tell");
      const tickets = await jobsFor(order.reference);
      assert.ok(tickets.length >= 1, "the kitchen has it");
      const ramen = tickets.flatMap((job) => job.payload.items).find((item) => item.sku === "R1");
      assert.ok(ramen, "the platform's PLU names our dish");
      assert.deepEqual(ramen.modifiers.map((modifier) => modifier.name), ["Extra Ei"]);
      assert.equal(tickets[0].payload.delivery.name, "Lieferando");
      const twice = await call("POST", `/api/admin/delivery/orders/${order.id}/accept`, { role: "staff", body: {} });
      assert.deepEqual([twice.status, twice.json.code], [409, "BAD_TRANSITION"]);
      // The kitchen screen sees it, due by the minutes the floor promised, and says when it is ready — and nothing more.
      const cooking = (await call("GET", "/api/admin/delivery/kitchen", { role: "kitchen" })).json.orders.find((entry) => entry.id === order.id);
      assert.ok(Math.abs(Date.parse(cooking.readyBy) - Date.now() - 30 * 60_000) < 5 * 60_000, "ready by: accepted + 30 minutes");
      assert.equal((await call("POST", `/api/admin/delivery/orders/${order.id}/reject`, { role: "kitchen", body: {} })).status, 403);
      assert.equal((await call("GET", `/api/admin/delivery/orders?from=${today}&to=${today}`, { role: "kitchen" })).status, 403);
      assert.equal((await call("POST", `/api/admin/delivery/orders/${order.id}/ready`, { role: "kitchen", body: {} })).json.order.status, "ready");
      assert.equal((await call("POST", `/api/admin/delivery/orders/${order.id}/complete`, { role: "staff", body: {} })).json.order.status, "completed");
      assert.equal((await call("POST", `/api/admin/delivery/orders/${order.id}/fly`, { role: "staff", body: {} })).status, 404);

      // Turned down, with a reason the platform knows.
      const second = await hook("lieferando", jet("b"));
      const rejected = await call("POST", `/api/admin/delivery/orders/${second.json.id}/reject`, { role: "staff", body: { reason: "TOO_BUSY" } });
      assert.deepEqual([rejected.json.order.status, rejected.json.order.rejectReason], ["rejected", "TOO_BUSY"]);
      assert.equal((await call("POST", `/api/admin/delivery/orders/${second.json.id}/reject`, { role: "staff", body: { reason: "BORED" } })).status, 400);

      // foodora signs its calls as a JWT, and this one goes to the kitchen unasked.
      const token = `fd-${stamp}`;
      const signed = await signJwt({ iss: "foodora", exp: Math.floor(Date.now() / 1000) + 300 }, DELIVERY_TEST_SECRETS.foodora);
      const expired = await signJwt({ exp: Math.floor(Date.now() / 1000) - 10 }, DELIVERY_TEST_SECRETS.foodora);
      const foodoraOrder = {
        token, code: `F${stamp.slice(-4)}`, expeditionType: "pickup", createdAt: new Date().toISOString(),
        customer: { firstName: "Max", lastName: "M.", mobilePhone: "+43 699 1" },
        pickup: { pickupTime: new Date(Date.now() + 20 * 60_000).toISOString() },
        products: [{ remoteCode: "R1", name: "Ramen", quantity: "1", unitPrice: "12.50", selectedToppings: [{ name: "Scharf", price: "0.00", quantity: 1 }] }],
        price: { grandTotal: "12.50" }, payment: { status: "paid" }
      };
      assert.equal((await hook("foodora", foodoraOrder, expired)).status, 401, "an expired token is no proof");
      const fd = await hook("foodora", foodoraOrder, signed);
      assert.deepEqual([fd.status, fd.json.status], [201, "accepted"]);
      const fdTickets = await jobsFor(foodoraOrder.code);
      assert.ok(fdTickets.length >= 1, "accepted on arrival: the kitchen has it");
      assert.equal(fdTickets[0].payload.delivery.type, "pickup");

      // The platform cancels it: the kitchen, already cooking, gets a void.
      const unknown = await hook("foodora", { orderToken: "nobody", status: "ORDER_CANCELLED" }, signed, "events");
      assert.deepEqual([unknown.status, unknown.json.ignored], [200, true]);
      const cancelled = await hook("foodora", { orderToken: token, status: "ORDER_CANCELLED", reason: "customer" }, signed, "events");
      assert.deepEqual([cancelled.status, cancelled.json.status], [200, "cancelled"]);
      assert.ok((await jobsFor(foodoraOrder.code)).some((job) => job.payload.kind === "void"), "a void ticket for the kitchen");

      // A made-up order to try the whole path; it counts for nothing.
      const sample = await call("POST", "/api/admin/delivery/test/lieferando", { admin: true });
      assert.deepEqual([sample.status, sample.json.order.test, sample.json.order.status], [201, true, "new"]);
      assert.equal((await call("POST", "/api/admin/delivery/test/lieferando", { role: "staff" })).status, 403);

      // The POS sees what is still to do; the report counts what was cooked.
      const open = (await records("&status=new")).orders.map((entry) => entry.id);
      assert.ok(open.includes(sample.json.order.id));
      const totals = (await records()).totals;
      const lieferando = totals.find((entry) => entry.provider === "lieferando");
      assert.ok(lieferando.orders >= 1 && lieferando.grossCents >= 3300 && lieferando.rejected >= 1);
      assert.ok(totals.find((entry) => entry.provider === "foodora").cancelled >= 1);
      const report = await call("GET", `/api/admin/reports/sales?from=${today}&to=${today}`, { admin: true });
      assert.deepEqual(report.json.report.delivery.map((entry) => entry.provider), ["lieferando", "foodora"], "the platforms beside the register");
      assert.equal((await call("GET", `/api/admin/delivery/orders?from=${today}&to=2099-01-01`, { role: "staff" })).json.code, "BAD_RANGE");

      await call("PUT", "/api/admin/settings", { admin: true, body: { delivery: { lieferando: { enabled: false }, foodora: { enabled: false } } } });
    }],

    ["a booking holds its table: the floor cannot open it, a walk-in scanning it is turned away, and only a manager opens it over the hold", async () => {
      const rules = { enabled: true, hours: [{ days: EVERY_DAY, from: "00:00", to: "23:30" }], intervalMinutes: 30, durationMinutes: 120, capacity: 20, leadMinutes: 60, daysAhead: 30, autoConfirm: true, bookingPoints: 0, noShowAfterMinutes: 180, holdBeforeMinutes: 30, releaseAfterMinutes: 10 };
      assert.equal((await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: rules } })).status, 200);

      // The restaurant's own clock, so the booking's time is "now" — always
      // inside the hold window [now - 30, now + 10].
      const timeZone = (await call("GET", "/api/admin/settings", { admin: true })).json.timeZone;
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((part) => [part.type, part.value]));
      const day = `${parts.year}-${parts.month}-${parts.day}`;
      const time = `${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}`;

      // The table is on the floor, so a guest scanning its code is checked.
      const table = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "HT1", label: "Hold" } })).json.table;
      const booked = await call("POST", "/api/admin/reservations", { role: "staff", body: { date: day, time, party: 2, name: "Reserver", phone: "+43 660 7777777", table: "HT1" } });
      assert.equal(booked.status, 201, JSON.stringify(booked.json));
      assert.equal(booked.json.reservation.table, "HT1");

      // The floor overview shows it held, and the floor may not open it.
      const overview = (await call("GET", "/api/admin/tables/overview", { role: "staff" }));
      assert.ok(overview.json.held.some((entry) => entry.table === "HT1" && entry.time === time), "the overview carries the held tables");
      const refusedOpen = await call("POST", "/api/admin/tables/HT1/ordering", { role: "staff", body: { open: true } });
      assert.equal(refusedOpen.status, 409);
      assert.equal(refusedOpen.json.code, "TABLE_RESERVED");

      // A walk-in scanning the table's code is told it is reserved, and may not order on it.
      const scanned = await call("GET", "/api/guest/tables/HT1", { tableToken: table.token });
      assert.equal(scanned.json.open, false);
      assert.equal(scanned.json.reserved.time, time);
      const walkIn = await call("POST", "/api/orders", { tableToken: table.token, body: { clientRequestId: "contract-hold-walkin", table: "HT1", note: "", items: [{ id: "photo-r1", qty: 1 }] } });
      assert.equal(walkIn.status, 409, JSON.stringify(walkIn.json));
      assert.equal(walkIn.json.code, "TABLE_RESERVED");

      // A manager opens it over the hold: the booked guest is checked in (seated),
      // and the table is no longer held.
      const managerOpen = await call("POST", "/api/admin/tables/HT1/ordering", { role: "manager", body: { open: true } });
      assert.equal(managerOpen.status, 200, JSON.stringify(managerOpen.json));
      assert.ok(managerOpen.json.session, "the table opens for its guests");
      const seatedList = (await call("GET", `/api/admin/reservations?from=${day}&to=${day}&q=Reserver`, { role: "staff" })).json.reservations;
      assert.equal(seatedList.find((entry) => entry.reference === booked.json.reservation.reference)?.status, "seated");
      const afterOpen = (await call("GET", "/api/admin/tables/overview", { role: "staff" }));
      assert.ok(!afterOpen.json.held.some((entry) => entry.table === "HT1"), "a seated booking no longer holds its table");

      await call("PUT", "/api/admin/settings", { admin: true, body: { reservations: { enabled: false } } });
    }],

    ["an unknown API route is a JSON 404, not the web app", async () => {
      const { status, json } = await call("GET", "/api/not-a-route");
      assert.equal(status, 404);
      assert.ok(json.error, "an API 404 answers with an error body");
    }],

    ["a guest's large order waits for a waiter: the same dish over 4 times, or the table over its seats' limit; it is placed once, as sent, when confirmed", async () => {
      await call("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: true, guestOrdering: { ...OPEN_ORDERING, dineIn: true, pickup: true, hours: [] } } });
      const tableToken = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "AP1" } })).json.table.token;
      const member = (await call("POST", "/api/customer/register", { body: { email: "approval@example.com", password: "approval-pass-1" } })).json;
      const otherPhone = (await call("POST", "/api/customer/register", { body: { email: "approval2@example.com", password: "approval-pass-2" } })).json;
      const till = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet AP" } })).json.token;
      const waiter = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Waiter AP", pin: "2468" } })).json.staff;
      const asWaiter = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: till, body: { staffId: waiter.id, pin: "2468" } })).json.token, deviceToken: till };
      let n = 0;
      const send = (items, extra = {}) => call("POST", "/api/guest/orders", { ip: "198.51.100.201", tableToken, customerToken: member.token, body: { clientRequestId: `contract-approval-${++n}`, channel: "dine-in", table: "AP1", note: "", items, ...extra } });
      const jobsFor = async (orderId) => (await call("GET", "/api/admin/print-jobs?status=queued&limit=500", { admin: true })).json.jobs.filter((job) => job.orderId === orderId);
      const waiting = async () => (await call("GET", "/api/pos/floor", asWaiter)).json.approvals;
      const catalog = (await call("GET", "/api/catalog")).json.products;
      const drink = catalog.find((product) => product.kind === "drink" && !product.bundleItems?.length);

      // Four of a dish is an ordinary order; drinks never count, however many.
      assert.equal((await send([{ id: "photo-r1", qty: 4 }])).status, 201);
      assert.equal((await send([{ id: drink.id, qty: 9 }])).status, 201, "drinks are not counted");
      // Five is not an order yet — and splitting it over lines cannot get around that.
      const five = await send([{ id: "photo-r1", qty: 3 }, { id: "photo-r1", qty: 2, note: "no onion" }]);
      assert.equal(five.status, 202, JSON.stringify(five.json));
      assert.equal(five.json.approval.reason, "dish");
      assert.equal(five.json.approval.detail.quantity, 5);
      assert.equal(five.json.approval.status, "pending");
      const again = await call("POST", "/api/guest/orders", { ip: "198.51.100.201", tableToken, customerToken: member.token, body: { clientRequestId: `contract-approval-${n}`, channel: "dine-in", table: "AP1", note: "", items: [{ id: "photo-r1", qty: 3 }, { id: "photo-r1", qty: 2, note: "no onion" }] } });
      assert.equal(again.status, 202);
      assert.equal(again.json.approval.id, five.json.approval.id, "the same request is the same waiting order");
      assert.equal((await waiting()).length, 1);
      // Waiting is not ordering: no kitchen ticket, nothing on the bill, no order on the board.
      const billBefore = (await call("GET", "/api/admin/tables/AP1/bill", { admin: true })).json;
      assert.equal(billBefore.pendingApprovals, 1, "the till is told before it settles the table");
      assert.equal(billBefore.bill.items.filter((line) => line.name?.includes?.("") && line.qty === 5).length, 0);
      const waitingId = five.json.approval.id;
      const followed = (await call("GET", `/api/guest/orders?ids=${five.json.approval.clientRequestId}`)).json;
      assert.deepEqual(followed.approvals.map((entry) => entry.status), ["pending"]);
      assert.equal(followed.orders.length, 0);

      // Two waiters pressing at once place it once.
      const [a, b] = await Promise.all([call("POST", `/api/pos/approvals/${waitingId}/approve`, asWaiter), call("POST", `/api/pos/approvals/${waitingId}/approve`, asWaiter)]);
      assert.equal(a.status, 200, JSON.stringify(a.json));
      assert.equal(b.status, 200, JSON.stringify(b.json));
      assert.equal(a.json.order.id, b.json.order.id, "one order, whoever pressed first");
      assert.equal(a.json.order.items.reduce((sum, item) => sum + item.qty, 0), 5, "placed exactly as sent");
      assert.ok((await jobsFor(a.json.order.id)).length > 0, "the kitchen has it now");
      assert.equal((await waiting()).length, 0);
      assert.equal((await call("POST", `/api/pos/approvals/${waitingId}/reject`, asWaiter)).status, 409, "an order that went out cannot be turned down");
      assert.deepEqual((await call("GET", `/api/guest/orders?ids=${five.json.approval.clientRequestId}`)).json.approvals.map((entry) => entry.status), ["approved"]);

      // Turned down: never an order.
      const six = await send([{ id: "photo-r1", qty: 6 }]);
      assert.equal(six.status, 202);
      const turned = await call("POST", `/api/pos/approvals/${six.json.approval.id}/reject`, asWaiter);
      assert.equal(turned.status, 200);
      assert.equal(turned.json.approval.status, "rejected");
      assert.equal((await call("POST", `/api/pos/approvals/${six.json.approval.id}/approve`, asWaiter)).status, 409);

      // The table's own total: a table with no seats on file is taken as four, over EUR 250.
      const bigItems = [{ id: "photo-r1", qty: 4 }, { id: "photo-r2", qty: 4 }, { id: "photo-r3", qty: 4 }];
      const bigOrder = (id) => call("POST", "/api/guest/orders", { ip: "198.51.100.201", tableToken, customerToken: otherPhone.token, body: { clientRequestId: id, channel: "dine-in", table: "AP1", note: "", items: bigItems } });
      assert.equal((await bigOrder("contract-approval-table-1")).status, 201, "162.00 is within what the table may order");
      const big = await bigOrder("contract-approval-table-2");
      assert.equal(big.status, 202, JSON.stringify(big.json));
      assert.equal(big.json.approval.reason, "table");
      assert.equal(big.json.approval.detail.limitCents, 25_000);
      // A waiter's own order is never held.
      const staffOrder = await call("POST", "/api/pos/orders", { ...asWaiter, body: { clientRequestId: "contract-approval-staff", table: "AP1", note: "", items: [{ id: "photo-r1", qty: 9 }] } });
      assert.equal(staffOrder.status, 201, "a waiter orders what they like");
      // Pickup follows the dish rule too, and needs the same confirmation.
      const pickup = await call("POST", "/api/guest/orders", { ip: "198.51.100.201", customerToken: member.token, body: { clientRequestId: "contract-approval-pickup", channel: "pickup", note: "", items: [{ id: "photo-r1", qty: 5 }] } });
      assert.equal(pickup.status, 202);
      assert.equal(pickup.json.approval.table, "");
    }],

    ["a guest's waiting order follows its bill to another table, and is not placed on a table that was paid off and closed", async () => {
      await call("PUT", "/api/admin/settings", { admin: true, body: { customerAccounts: true, guestOrdering: { ...OPEN_ORDERING, dineIn: true, pickup: true, hours: [], requireOpenTable: true } } });
      const tableToken = (await call("POST", "/api/admin/tables", { admin: true, body: { table: "WM1" } })).json.table.token;
      const member = (await call("POST", "/api/customer/register", { body: { email: "waitmove@example.com", password: "approval-pass-1" } })).json;
      const till = (await call("POST", "/api/admin/pos-devices", { admin: true, body: { name: "Tablet WM" } })).json.token;
      const waiter = (await call("POST", "/api/admin/staff", { admin: true, body: { name: "Waiter WM", pin: "2470" } })).json.staff;
      const asWaiter = { token: (await call("POST", "/api/pos/sign-in", { deviceToken: till, body: { staffId: waiter.id, pin: "2470" } })).json.token, deviceToken: till };
      const send = (id, items) => call("POST", "/api/guest/orders", { ip: "198.51.100.231", tableToken, customerToken: member.token, body: { clientRequestId: id, channel: "dine-in", table: "WM1", note: "", items } });
      const overview = async (table) => (await call("GET", "/api/admin/tables/overview", { role: "staff" })).json.tables.find((entry) => entry.table === table);

      assert.equal((await call("POST", "/api/admin/tables/WM1/ordering", { role: "staff", body: { open: true } })).status, 200);
      assert.equal((await send("waitmove-req-1", [{ id: "photo-r1", qty: 1 }])).status, 201);
      const first = await send("waitmove-req-2", [{ id: "photo-r1", qty: 5 }]);
      assert.equal(first.status, 202);

      // The bill moves to WM2: the waiting order goes with it, so it lands where the guests are.
      const claimed = await Promise.all(["WM1", "WM2"].map((table) => call("POST", `/api/pos/tables/${table}/claim`, asWaiter)));
      assert.deepEqual(claimed.map((entry) => entry.status), [200, 200], JSON.stringify(claimed.map((entry) => entry.json)));
      const moved = await call("POST", "/api/pos/tables/WM1/move", { ...asWaiter, body: { to: "WM2" } });
      assert.equal(moved.status, 200, JSON.stringify(moved.json));
      const floor = (await call("GET", "/api/pos/floor", asWaiter)).json.approvals;
      assert.equal(floor.find((entry) => entry.id === first.json.approval.id)?.table, "WM2");
      const approved = await call("POST", `/api/pos/approvals/${first.json.approval.id}/approve`, asWaiter);
      assert.equal(approved.status, 200, JSON.stringify(approved.json));
      assert.equal(approved.json.order.table, "WM2");
      assert.equal((await overview("WM1"))?.orders?.length ?? 0, 0, "nothing is left on the table the guests left");

      // Paid off and closed while a second one waited: it is not placed on the empty table.
      assert.equal((await send("waitmove-req-3", [{ id: "photo-r1", qty: 1 }])).status, 409, "WM1 is closed for ordering now");
      const stale = await call("POST", "/api/guest/orders", { ip: "198.51.100.231", tableToken: (await call("POST", "/api/admin/tables", { admin: true, body: { table: "WM2" } })).json.table.token, customerToken: member.token, body: { clientRequestId: "waitmove-req-4", channel: "dine-in", table: "WM2", note: "", items: [{ id: "photo-r1", qty: 5 }] } });
      assert.equal(stale.status, 202, JSON.stringify(stale.json));
      const bill = (await call("GET", "/api/admin/tables/WM2/bill", { role: "staff" })).json;
      const paid = await call("POST", "/api/admin/checkout", { ...asWaiter, body: { table: "WM2", items: bill.bill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })), payments: [{ type: "cash", amount: bill.bill.total }] } });
      assert.equal(paid.status, 201, JSON.stringify(paid.json));
      const late = await call("POST", `/api/pos/approvals/${stale.json.approval.id}/approve`, asWaiter);
      assert.equal(late.status, 409, "the table was paid off and closed");
      assert.equal(late.json.code, "TABLE_NOT_OPEN");
      assert.equal((await overview("WM2"))?.orders?.length ?? 0, 0, "no bill opened on the empty table");
      assert.equal((await call("POST", `/api/pos/approvals/${stale.json.approval.id}/reject`, asWaiter)).status, 200, "the waiter can still turn it down");
    }],
  ];
}
