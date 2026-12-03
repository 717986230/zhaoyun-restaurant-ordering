import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { buildServer } from "../index.mjs";
import { createDatabase } from "../database.mjs";
import { createCustomerStore } from "../../shared/customer-store.mjs";
import { cardDigits, formatCardNo, generateCardNo, isValidCardNo, luhnCheckDigit } from "../../shared/member-card.mjs";

const ADMIN = "card-admin-token-card-admin-token-card";
const admin = { "x-admin-token": ADMIN };
// Guest accounts exist while the booking rules are on.
const RULES = {
  enabled: true, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120,
  capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 5,
  maxPerDayPerGuest: 3, noShowLimit: 0, minPoints: 0, welcomePoints: 50, signupPoints: 0, bookingPoints: 0, noShowPoints: 0, noShowAfterMinutes: 0
};

async function setup(context, options = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-card-"));
  const databasePath = path.join(directory, "r.sqlite");
  const app = await buildServer({ databasePath, uploadDir: path.join(directory, "media"), adminToken: ADMIN, logger: false, ...options });
  context.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  const saved = await app.inject({ method: "PUT", url: "/api/admin/settings", headers: admin, payload: { reservations: RULES } });
  assert.equal(saved.statusCode, 200, saved.body);
  let serial = 0;
  const signUp = async () => {
    serial += 1;
    const response = await app.inject({ method: "POST", url: "/api/customer/register", payload: { email: `card${serial}@example.com`, name: `G${serial}`, password: "karte-passwort-1" }, remoteAddress: `198.51.100.${serial % 250}` });
    assert.equal(response.statusCode, 201, response.body);
    const body = response.json();
    return { id: body.customer.id, cardNo: body.customer.cardNo, headers: { "x-customer-token": body.token } };
  };
  return { app, databasePath, signUp };
}

test("card numbers are 12 digits ending in a valid Luhn check digit", () => {
  assert.equal(luhnCheckDigit("7992739871"), 3, "the standard Luhn example");
  for (let index = 0; index < 500; index += 1) {
    const cardNo = generateCardNo();
    assert.match(cardNo, /^[1-9]\d{11}$/);
    assert.equal(isValidCardNo(cardNo), true);
    // Any single mistyped digit is caught.
    const position = index % 12;
    const wrong = `${cardNo.slice(0, position)}${(Number(cardNo[position]) + 1 + (index % 8)) % 10}${cardNo.slice(position + 1)}`;
    if (wrong !== cardNo && wrong[0] !== "0") assert.equal(isValidCardNo(wrong), false);
  }
  assert.equal(formatCardNo("123456789018"), "1234 5678 9018");
  assert.equal(cardDigits("1234 5678-9018"), "123456789018");
  assert.equal(cardDigits("anna"), "");
});

test("a new account gets a card number, which never changes", async (context) => {
  const { app, signUp } = await setup(context);
  const guest = await signUp();
  assert.equal(isValidCardNo(guest.cardNo), true);
  const profile = (await app.inject({ method: "GET", url: "/api/customer", headers: guest.headers })).json();
  assert.equal(profile.customer.cardNo, guest.cardNo);
  const renamed = await app.inject({ method: "PUT", url: "/api/customer", headers: guest.headers, payload: { currentPassword: "karte-passwort-1", name: "Neuer Name" } });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.equal(renamed.json().customer.cardNo, guest.cardNo, "a new name keeps the number");
});

test("accounts registered at the same moment all get different numbers", async (context) => {
  const { signUp } = await setup(context);
  const guests = await Promise.all(Array.from({ length: 12 }, () => signUp()));
  assert.equal(new Set(guests.map((guest) => guest.cardNo)).size, 12);
});

test("the backfill gives a card only to the member who has none, and again changes nothing", async (context) => {
  const { app, databasePath, signUp } = await setup(context);
  const first = await signUp();
  const raw = new DatabaseSync(databasePath);
  raw.exec("DELETE FROM member_cards WHERE customer_id <> 'none'");
  raw.close();
  const again = await signUp();
  // Both exist now; the backfill gives the first one a card and leaves the second's alone.
  const done = await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards", headers: admin });
  assert.deepEqual(done.json(), { issued: 1, remaining: 0 }, "only the member without a card is given one");
  const lookup = (await app.inject({ method: "GET", url: `/api/admin/customers?q=${again.cardNo}`, headers: admin })).json();
  assert.deepEqual(lookup.customers.map((row) => row.id), [again.id]);
  const second = await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards", headers: admin });
  assert.deepEqual(second.json(), { issued: 0, remaining: 0 }, "running it again changes nothing");
  assert.ok(first.id);
});

test("the backfill works in batches and is safe to repeat", async (context) => {
  const { app, databasePath, signUp } = await setup(context);
  const guests = [];
  for (let index = 0; index < 5; index += 1) guests.push(await signUp());
  const raw = new DatabaseSync(databasePath);
  raw.exec("DELETE FROM member_cards");
  raw.close();
  const one = (await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards?limit=2", headers: admin })).json();
  assert.deepEqual(one, { issued: 2, remaining: 3 });
  const two = (await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards?limit=10", headers: admin })).json();
  assert.deepEqual(two, { issued: 3, remaining: 0 });
  const three = (await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards?limit=10", headers: admin })).json();
  assert.deepEqual(three, { issued: 0, remaining: 0 });
  const listed = (await app.inject({ method: "GET", url: "/api/admin/customers", headers: admin })).json().customers;
  assert.equal(new Set(listed.map((row) => row.cardNo)).size, 5);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards", headers: {} })).statusCode, 401);
});

test("an old account without a card is given one the first time it is read", async (context) => {
  const { app, databasePath, signUp } = await setup(context);
  const guest = await signUp();
  const raw = new DatabaseSync(databasePath);
  raw.exec("DELETE FROM member_cards");
  raw.close();
  const profile = (await app.inject({ method: "GET", url: "/api/customer", headers: guest.headers })).json();
  assert.equal(isValidCardNo(profile.customer.cardNo), true);
  const again = (await app.inject({ method: "GET", url: "/api/customer", headers: guest.headers })).json();
  assert.equal(again.customer.cardNo, profile.customer.cardNo);
});

test("the QR code is a short-lived token: it resolves to the member, then expires or is revoked", async (context) => {
  const { app, databasePath, signUp } = await setup(context);
  const guest = await signUp();
  const issued = await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers });
  assert.equal(issued.statusCode, 201, issued.body);
  const { code, expiresAt } = issued.json();
  assert.match(code, /^ZYMT:[0-9a-f]{32}$/);
  assert.ok(Date.parse(expiresAt) - Date.now() <= 5 * 60_000 + 1000);
  assert.ok(!code.includes(guest.id), "the code says nothing about the account");

  const raw = new DatabaseSync(databasePath);
  const stored = raw.prepare("SELECT token_hash FROM member_code_tokens").all();
  assert.equal(stored.length, 1);
  assert.ok(!stored[0].token_hash.includes(code.slice(5)), "only a hash is kept");

  const resolve = (value) => app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: admin, payload: { code: value } });
  const found = await resolve(code);
  assert.equal(found.statusCode, 200, found.body);
  assert.equal(found.json().member.id, guest.id);
  assert.equal(found.json().legacy, false);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/members/resolve", payload: { code } })).statusCode, 401, "staff only");
  assert.equal((await resolve(`ZYMT:${"0".repeat(32)}`)).statusCode, 404, "an invented token finds nobody");
  assert.equal((await resolve("ZYMT:short")).statusCode, 404);

  // Revoked: it stops at once.
  assert.equal((await app.inject({ method: "DELETE", url: "/api/customer/member-code", headers: guest.headers })).statusCode, 204);
  assert.equal((await resolve(code)).statusCode, 404);

  // Expired.
  const second = (await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers })).json().code;
  assert.equal((await resolve(second)).statusCode, 200);
  raw.exec("UPDATE member_code_tokens SET expires_at = '2000-01-01T00:00:00.000Z'");
  assert.equal((await resolve(second)).statusCode, 404);

  raw.close();
  assert.equal((await app.inject({ method: "POST", url: "/api/customer/member-code" })).statusCode, 401, "signed-in guests only");
});

test("scanning only looks the member up; the first visit's bonus needs the staff's confirmation", async (context) => {
  const { app, signUp } = await setup(context);
  const guest = await signUp();
  const { code } = (await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers })).json();
  const before = (await app.inject({ method: "GET", url: "/api/customer", headers: guest.headers })).json().customer.points;
  await app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: admin, payload: { code } });
  const after = (await app.inject({ method: "GET", url: "/api/customer", headers: guest.headers })).json().customer.points;
  assert.equal(after, before, "resolving credits nothing");
  const visit = await app.inject({ method: "POST", url: "/api/admin/members/visit", headers: admin, payload: { code } });
  assert.equal(visit.statusCode, 200, visit.body);
  assert.equal(visit.json().customer.id, guest.id);
});

test("the old ZYMEM: code works during the transition and is refused once it is closed", async (context) => {
  const open = await setup(context, { legacyMemberCodeUntil: "2999-01-01T00:00:00Z" });
  const guest = await open.signUp();
  const legacy = `ZYMEM:${guest.id}`;
  const resolved = await open.app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: admin, payload: { code: legacy } });
  assert.equal(resolved.statusCode, 200, resolved.body);
  assert.equal(resolved.json().legacy, true);
  assert.equal((await open.app.inject({ method: "POST", url: `/api/admin/members/${guest.id}/visit`, headers: admin, payload: {} })).statusCode, 200);

  for (const closed of ["off", "2020-01-01T00:00:00Z"]) {
    const shut = await setup(context, { legacyMemberCodeUntil: closed });
    const other = await shut.signUp();
    const refused = await shut.app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: admin, payload: { code: `ZYMEM:${other.id}` } });
    assert.equal(refused.statusCode, 404, `closed by ${closed}`);
    assert.equal((await shut.app.inject({ method: "POST", url: `/api/admin/members/${other.id}/visit`, headers: admin, payload: {} })).statusCode, 410);
    // A token still works after the old code is closed.
    const { code } = (await shut.app.inject({ method: "POST", url: "/api/customer/member-code", headers: other.headers })).json();
    assert.equal((await shut.app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: admin, payload: { code } })).statusCode, 200);
  }
});

test("a member's card number is found by the manager's search, spaces and dashes allowed", async (context) => {
  const { app, signUp } = await setup(context);
  const guest = await signUp();
  await signUp();
  const spaced = formatCardNo(guest.cardNo).replace(/ /g, "-");
  const found = (await app.inject({ method: "GET", url: `/api/admin/customers?q=${encodeURIComponent(spaced)}`, headers: admin })).json().customers;
  assert.deepEqual(found.map((row) => row.id), [guest.id]);
  assert.equal(found[0].cardNo, guest.cardNo);
});

test("deleting an account removes its card and codes", async (context) => {
  const { app, databasePath, signUp } = await setup(context);
  const guest = await signUp();
  await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers });
  const removed = await app.inject({ method: "POST", url: "/api/customer/delete", headers: guest.headers, payload: { password: "karte-passwort-1" } });
  assert.equal(removed.statusCode, 204, removed.body);
  const raw = new DatabaseSync(databasePath);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM member_cards").get().n, 0);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM member_code_tokens").get().n, 0);
  raw.close();
});

const registration = (index) => ({ email: `store${index}@example.com`, name: `S${index}`, password: "karte-passwort-1" });

test("a number somebody else holds is redrawn: at sign-up, on first read and in the backfill", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-card-store-"));
  const database = createDatabase(path.join(directory, "r.sqlite"));
  context.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  const draws = [];
  // The generator hands out 111111111117 first every time it is asked for the first draw of a member.
  const script = ["111111111117", "111111111117", "111111111117", "222222222224", "111111111117", "333333333335", "444444444446"];
  const store = createCustomerStore(database.driver, { newCardNo: () => { const next = script.shift() ?? generateCardNo(); draws.push(next); return next; } });

  const first = await store.register(registration(1));
  assert.equal(first.customer.cardNo, "111111111117");
  // Sign-up of a second member: the first draw is taken, the batch is refused whole and redrawn.
  const second = await store.register(registration(2));
  assert.equal(second.customer.cardNo, "222222222224", "the sign-up redrew after a taken number");
  assert.ok(draws.length >= 4);
  assert.notEqual(second.customer.id, first.customer.id);

  // First read of an account with no card: the same redraw.
  database.driver.sync.run("DELETE FROM member_cards WHERE customer_id = ?", second.customer.id);
  const lazy = await store.ensureCard(second.customer.id);
  assert.equal(lazy, "333333333335", "the draw that collided was redrawn");
  assert.equal(await store.ensureCard(second.customer.id), lazy, "a second call changes nothing");

  // The backfill: two members without cards, the first draw collides.
  database.driver.sync.run("DELETE FROM member_cards WHERE customer_id = ?", first.customer.id);
  database.driver.sync.run("DELETE FROM member_cards WHERE customer_id = ?", second.customer.id);
  script.push("333333333335", "333333333335", "555555555558", "666666666660");
  const done = await store.backfillCards(10);
  assert.equal(done.remaining, 0);
  const numbers = database.driver.sync.all("SELECT card_no FROM member_cards").map((row) => row.card_no);
  assert.equal(numbers.length, 2);
  assert.equal(new Set(numbers).size, 2, "no two members share a number");
});

test("a password change, a reset by email and a reset at the counter all end the member's codes", async (context) => {
  const { app, signUp } = await setup(context);
  const resolve = (code) => app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: admin, payload: { code } });
  const open = async (guest) => (await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers })).json().code;

  const changed = await signUp();
  const code1 = await open(changed);
  assert.equal((await resolve(code1)).statusCode, 200);
  const update = await app.inject({ method: "PUT", url: "/api/customer", headers: changed.headers, payload: { currentPassword: "karte-passwort-1", password: "neues-passwort-22" } });
  assert.equal(update.statusCode, 200, update.body);
  assert.equal((await resolve(code1)).statusCode, 404, "a new password ends the old codes");

  const counter = await signUp();
  const code2 = await open(counter);
  const reset = await app.inject({ method: "POST", url: `/api/admin/customers/${counter.id}/password`, headers: admin, payload: { password: "vom-tresen-pass-3" } });
  assert.equal(reset.statusCode, 200, reset.body);
  assert.equal((await resolve(code2)).statusCode, 404, "a reset at the counter ends the codes");
});

test("a reset by email ends the member's codes", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-card-reset-"));
  const database = createDatabase(path.join(directory, "r.sqlite"));
  context.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  const store = database.customers;
  const guest = await store.register(registration(7));
  const { code } = await store.issueMemberCode(guest.customer.id);
  assert.ok((await store.resolveMemberCode(code))?.member);
  const issued = await store.issueResetCode(registration(7).email);
  await store.confirmPasswordReset({ email: registration(7).email, code: issued.code, password: "ganz-neues-pass-9" });
  assert.equal(await store.resolveMemberCode(code), null);
});

test("opening the QR is limited per member", async (context) => {
  const { app, signUp } = await setup(context);
  const guest = await signUp();
  const other = await signUp();
  for (let index = 0; index < 20; index += 1) {
    assert.equal((await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers })).statusCode, 201);
  }
  const over = await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers });
  assert.equal(over.statusCode, 429);
  assert.ok(over.headers["retry-after"]);
  assert.equal((await app.inject({ method: "POST", url: "/api/customer/member-code", headers: other.headers })).statusCode, 201, "another member is not held back");
});

test("codes and numbers stay inside their restaurant", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-card-tenant-"));
  const database = createDatabase(path.join(directory, "r.sqlite"));
  context.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  const tenant = await database.createTenant({ slug: "second", name: "Second" });
  const second = database.withTenant(tenant.id);
  await second.provisionTenant(tenant.id);

  const mine = await database.customers.register(registration(1));
  const theirs = await second.customers.register(registration(1));
  assert.notEqual(mine.customer.id, theirs.customer.id);
  const { code } = await database.customers.issueMemberCode(mine.customer.id);
  assert.ok(await database.customers.resolveMemberCode(code), "the issuing restaurant resolves it");
  assert.equal(await second.customers.resolveMemberCode(code), null, "another restaurant does not");
  assert.equal(await second.customers.resolveMemberCode(`ZYMEM:${mine.customer.id}`, { legacyAllowed: true }), null, "nor the old code of its member");
  // The same number may exist in two restaurants; the index is per tenant.
  database.driver.sync.run("UPDATE member_cards SET card_no = '123456789016' WHERE customer_id = ?", mine.customer.id);
  database.driver.sync.run("UPDATE member_cards SET card_no = '123456789016' WHERE customer_id = ?", theirs.customer.id);
  assert.equal(database.driver.sync.all("SELECT 1 FROM member_cards WHERE card_no = '123456789016'").length, 2);
  assert.equal((await second.customers.list("123456789016")).map((row) => row.id).join(), theirs.customer.id);
});

test("floor staff may scan and confirm a member, but not run the backfill", async (context) => {
  const { app, signUp } = await setup(context, { staffToken: "card-staff-token-card-staff-token-1" });
  const staff = { "x-admin-token": "card-staff-token-card-staff-token-1" };
  const guest = await signUp();
  const { code } = (await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers })).json();
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/members/resolve", headers: staff, payload: { code } })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/members/visit", headers: staff, payload: { code } })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/admin/members/backfill-cards", headers: staff })).statusCode, 403);
});

test("the member list gives old members their number as it shows them, and a few digits of a phone find no card", async (context) => {
  const { app, databasePath, signUp } = await setup(context);
  const guest = await signUp();
  const raw = new DatabaseSync(databasePath);
  raw.exec("DELETE FROM member_cards");
  raw.close();
  const listed = (await app.inject({ method: "GET", url: "/api/admin/customers", headers: admin })).json().customers;
  assert.equal(isValidCardNo(listed[0].cardNo), true);
  const digits = listed[0].cardNo.slice(3, 7);
  const short = (await app.inject({ method: "GET", url: `/api/admin/customers?q=${digits}`, headers: admin })).json().customers;
  assert.equal(short.length, 0, "four digits do not search card numbers");
  const whole = (await app.inject({ method: "GET", url: `/api/admin/customers?q=${listed[0].cardNo.slice(0, 6)}`, headers: admin })).json().customers;
  assert.equal(whole[0].id, guest.id);
});
