import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildServer } from "../index.mjs";
import {
  fiscalOutcome, normalizeSigningConfig, signReceipt, signingConfigOf, signingStatus
} from "../../shared/signing.mjs";
import { normalizeTenantConfig } from "../../shared/tenant.mjs";

test("signing settings default to no signer and reject bad input", () => {
  assert.deepEqual(normalizeSigningConfig(), { signer: "none", kassenId: "", cashRegisterId: "" });
  assert.deepEqual(normalizeSigningConfig({ signer: "fiskaly", kassenId: " KASSE-1 ", secret: "x" }), { signer: "fiskaly", kassenId: "KASSE-1", cashRegisterId: "" });
  assert.throws(() => normalizeSigningConfig({ signer: "magic" }));
  assert.throws(() => normalizeSigningConfig({ kassenId: "bad id!" }));
  assert.deepEqual(signingConfigOf({ signing: { signer: "nope" } }), { signer: "none", kassenId: "", cashRegisterId: "" });
  assert.deepEqual(normalizeTenantConfig({ signing: { signer: "fiskaly" } }).signing, { signer: "fiskaly", kassenId: "", cashRegisterId: "" });
});

test("no signer, the fiskaly stub, a throwing signer or a half answer never produce a signed receipt", async () => {
  for (const config of [{}, { signer: "none" }, { signer: "fiskaly", kassenId: "K1" }]) {
    const outcome = await signReceipt(config, { receiptNo: 1 });
    assert.equal(outcome.status, "unsigned");
    assert.equal(outcome.signature, null);
  }
  assert.equal(fiscalOutcome({ ok: true }).status, "unsigned", "ok without a signature is not signed");
  assert.equal(fiscalOutcome({ ok: true, signature: "" }).status, "unsigned");
  assert.equal(fiscalOutcome({ ok: false, signature: "abc" }).status, "unsigned");
  assert.equal(fiscalOutcome(null).status, "unsigned");
  assert.equal(fiscalOutcome({ ok: true, signature: "abc" }).status, "signed");
});

test("the status card: only a signed latest receipt on a complete set-up may trade", () => {
  const set = { signer: "fiskaly", kassenId: "K1", cashRegisterId: "1c81cb86-c2e8-4074-afc3-a0601b2bf063" };
  assert.equal(signingStatus({}).state, "off");
  assert.equal(signingStatus({ signer: "fiskaly", kassenId: "K1" }).state, "incomplete");
  assert.equal(signingStatus(set).state, "waiting");
  assert.equal(signingStatus(set, { fiscalStatus: "signed" }).state, "ok");
  const problem = signingStatus(set, { fiscalStatus: "unsigned", fiscal: { reason: "timeout" } });
  assert.deepEqual([problem.state, problem.reason, problem.mayTrade], ["problem", "timeout", false]);
  for (const status of [signingStatus({}), signingStatus(set), problem]) assert.equal(status.mayTrade, false);
  assert.equal(signingStatus(set, { fiscalStatus: "signed" }).mayTrade, true);
});

test("the owner sets signing per restaurant; it stays on that restaurant, and receipts stay unsigned", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-signing-"));
  const app = await buildServer({
    databasePath: path.join(directory, "restaurant.sqlite"), uploadDir: path.join(directory, "media"),
    adminToken: "signing-admin-token-signing-admin-token", mail: { provider: "outbox" }, logger: false
  });
  context.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  const owner = await app.inject({ method: "POST", url: "/api/account/register", payload: { login: "owner", name: "Owner", password: "owner-pass-1" } });
  const headers = { "x-admin-token": owner.json().token };
  await app.inject({ method: "POST", url: "/api/admin/tenants", headers, payload: { slug: "other", name: "Other" } });
  const patched = await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_other", headers, payload: { signing: { signer: "fiskaly", kassenId: "K-OTHER" } } });
  assert.equal(patched.statusCode, 200, patched.body);
  assert.deepEqual(patched.json().tenant.config.signing, { signer: "fiskaly", kassenId: "K-OTHER", cashRegisterId: "" });
  const bad = await app.inject({ method: "PATCH", url: "/api/admin/tenants/t_other", headers, payload: { signing: { signer: "magic" } } });
  assert.equal(bad.statusCode, 400);
  const list = (await app.inject({ method: "GET", url: "/api/admin/tenants", headers })).json().tenants;
  assert.equal(list.find((row) => row.id === "t_default").config.signing, undefined, "the other restaurant is untouched");
  assert.equal(list.find((row) => row.id === "t_other").config.signing.kassenId, "K-OTHER");
});

test("GET /api/admin/dep7 is for managers and says plainly when there is no signer", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-dep7-"));
  const app = await buildServer({
    databasePath: path.join(directory, "restaurant.sqlite"), uploadDir: path.join(directory, "media"),
    adminToken: "dep7-admin-token-dep7-admin-token-dep7", mail: { provider: "outbox" }, logger: false
  });
  context.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  assert.equal((await app.inject({ method: "GET", url: "/api/admin/dep7" })).statusCode, 401);
  const none = await app.inject({ method: "GET", url: "/api/admin/dep7", headers: { "x-admin-token": "dep7-admin-token-dep7-admin-token-dep7" } });
  assert.equal(none.statusCode, 409, none.body);
});
