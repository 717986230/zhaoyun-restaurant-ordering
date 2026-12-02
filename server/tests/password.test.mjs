import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_PASSWORD_MIN, assertPassword, hashPassword, PASSWORD_ITERATIONS, verifyPassword, WORKERS_PBKDF2_MAX_ITERATIONS
} from "../../shared/auth.mjs";
import { isCommonPassword } from "../../shared/password-rules.mjs";

/**
 * Deployed Workers refuse PBKDF2 above 100,000 iterations; local `wrangler
 * dev` and Node do not. So the contract suite passes at any count, and the only
 * place a count that is too high shows up is a restaurant owner's phone,
 * failing to set the admin password. This is the check that would have caught
 * it before it shipped.
 */
test("the password hash stays within what deployed Workers will run", () => {
  assert.ok(
    PASSWORD_ITERATIONS <= WORKERS_PBKDF2_MAX_ITERATIONS,
    `PASSWORD_ITERATIONS is ${PASSWORD_ITERATIONS}; Cloudflare Workers reject PBKDF2 above ${WORKERS_PBKDF2_MAX_ITERATIONS}`
  );
});

test("a stored hash verifies the password it was made from, and nothing else", async () => {
  const stored = await hashPassword("kueche-passwort");
  assert.equal(stored.iterations, PASSWORD_ITERATIONS, "the count used is recorded with the hash");
  assert.equal(await verifyPassword("kueche-passwort", stored), true);
  assert.equal(await verifyPassword("kueche-passwort!", stored), false);
});

test("a guest's password is at least eight characters, the console's at least ten", () => {
  assert.equal(assertPassword("tisch-9-uhr"), "tisch-9-uhr");
  assert.throws(() => assertPassword("tisch-9"), /at least 8 characters/);
  assert.equal(assertPassword("kueche-passwort", ADMIN_PASSWORD_MIN), "kueche-passwort");
  assert.throws(() => assertPassword("kueche-9", ADMIN_PASSWORD_MIN), /at least 10 characters/);
});

test("the passwords everyone tries first are refused, however long", () => {
  for (const weak of ["12345678", "Password1", "qwertyui", "11111111", "abcdefgh", "87654321", "aaaaaaaaaaaa"]) {
    assert.throws(() => assertPassword(weak), /too common/, weak);
  }
  for (const fine of ["tisch-9-uhr", "Zhao-Yun-2026", "blau7Fenster"]) assert.equal(assertPassword(fine), fine);
  assert.equal(isCommonPassword("PASSWORD1"), true, "case does not matter");
});
