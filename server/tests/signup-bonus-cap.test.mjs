import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../index.mjs";

const ADMIN = "cap-admin-token-cap-admin-token-cap";
const RULES = {
  enabled: true, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: "12:00", to: "20:00" }], intervalMinutes: 30, durationMinutes: 120,
  capacity: 100, maxParty: 8, leadMinutes: 60, daysAhead: 30, autoConfirm: true, closedDates: [], tables: [], maxActivePerGuest: 5,
  maxPerDayPerGuest: 3, noShowLimit: 0, minPoints: 0, welcomePoints: 0, signupPoints: 20, bookingPoints: 0, noShowPoints: 0, noShowAfterMinutes: 0
};

/** The sign-up points go to a limited number of accounts per device per day; the accounts themselves are not limited by it. */
test("a device earns the sign-up points for a limited number of accounts a day", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-bonus-cap-"));
  const app = await buildServer({ databasePath: path.join(directory, "r.sqlite"), uploadDir: path.join(directory, "media"), adminToken: ADMIN, logger: false });
  context.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  const saved = await app.inject({ method: "PUT", url: "/api/admin/settings", headers: { "x-admin-token": ADMIN }, payload: { reservations: RULES } });
  assert.equal(saved.statusCode, 200, saved.body);

  let serial = 0;
  const register = async (remoteAddress) => {
    serial += 1;
    const response = await app.inject({ method: "POST", url: "/api/customer/register", remoteAddress, payload: { email: `0660 ${String(1000000 + serial)}`, password: "tisch-9-uhr" } });
    const json = response.json();
    return { status: response.statusCode, points: json.customer?.points, limited: json.signupBonusLimited, login: `0660 ${String(1000000 + serial)}` };
  };
  const signIn = async (remoteAddress, login) => {
    const response = await app.inject({ method: "POST", url: "/api/customer/sign-in", remoteAddress, payload: { email: login, password: "tisch-9-uhr" } });
    const json = response.json();
    return { status: response.statusCode, points: json.customer?.points, bonus: json.signupBonus, limited: json.signupBonusLimited };
  };

  const first = [];
  for (let index = 0; index < 20; index += 1) first.push(await register("203.0.113.9"));
  assert.ok(first.every((entry) => entry.status === 201 && entry.points === 20), "the first twenty accounts of a device have their points");
  const over = await register("203.0.113.9");
  assert.deepEqual([over.status, over.points, over.limited], [201, 0, true], "the next one is made, without points, and told why");
  const again = await signIn("203.0.113.9", over.login);
  assert.deepEqual([again.points, again.bonus, again.limited], [0, undefined, true], "still held back on the same device the same day");
  const elsewhere = await signIn("203.0.113.55", over.login);
  assert.deepEqual([elsewhere.points, elsewhere.bonus], [20, true], "the points come on a later sign-in where the device has its share");
  const settled = await signIn("203.0.113.55", over.login);
  assert.deepEqual([settled.points, settled.bonus], [20, undefined], "once");
  // Accounts that have their points never cost a device its share, however often they sign in.
  for (let index = 0; index < 25; index += 1) await signIn("203.0.113.66", first[0].login);
  const fresh = await register("203.0.113.66");
  assert.deepEqual([fresh.points, fresh.limited], [20, undefined], "signing in did not use up the share");
  const other = await register("203.0.113.77");
  assert.deepEqual([other.status, other.points], [201, 20], "another device is not affected");
});
