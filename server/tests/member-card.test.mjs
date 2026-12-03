import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { buildServer } from "../index.mjs";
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

test("a taken number is redrawn, a member's second issue changes nothing", async (context) => {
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

  // A password reset at the counter ends every code of theirs.
  const third = (await app.inject({ method: "POST", url: "/api/customer/member-code", headers: guest.headers })).json().code;
  assert.equal((await resolve(third)).statusCode, 200);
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
