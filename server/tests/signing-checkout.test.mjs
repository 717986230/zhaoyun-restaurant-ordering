import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDatabase } from "../database.mjs";
import { signReceipt } from "../../shared/signing.mjs";

/**
 * The till and the signer (shared/store.mjs fiscalFor). A restaurant with no
 * signer is untouched; one with a signer gets a signed receipt when it
 * answers, and an unsigned one — never a failed or doubled sale — when it
 * does not.
 */

function open(context, options = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "zy-signing-"));
  const database = createDatabase(path.join(directory, "db.sqlite"), options);
  context.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  return database;
}

async function sell(database, table, requestId) {
  const product = (await database.listProducts()).find((item) => item.kind === "food" && item.available);
  await database.createOrder({ clientRequestId: `order-${requestId}`, table, note: "", items: [{ id: product.id, qty: 1 }] });
  const bill = await database.billForTable(table);
  return database.checkout({
    clientRequestId: `pay-${requestId}`, table,
    items: bill.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.qty })),
    payments: [{ type: "cash", amount: bill.total, tendered: bill.total }],
  }, "manager");
}

const useSigner = (database) => database.updateTenant("t_default", { signing: { signer: "fiskaly", kassenId: "K1" } });

test("a restaurant with no signer never calls one, and its receipt is as before", async (context) => {
  let calls = 0;
  const database = open(context, { signReceipt: async () => { calls += 1; return { status: "signed", signature: "x" }; } });
  const receipt = await sell(database, "A1", "none");
  assert.equal(calls, 0);
  assert.equal(receipt.fiscalStatus, "unsigned");
  const row = (await database.searchReceipts({}))[0];
  assert.equal(row.fiscalStatus, "unsigned");
});

test("a signed answer is stored on the receipt and the sale goes through once", async (context) => {
  const seen = [];
  const database = open(context, { signReceipt: async (config, receipt) => { seen.push(receipt); return { status: "signed", signature: "SIG-1", detail: { n: 1 } }; } });
  await useSigner(database);
  const receipt = await sell(database, "A1", "signed");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].key, "pay-signed", "the signer is keyed by the client request, so a repeat is the same receipt");
  assert.equal(receipt.fiscalStatus, "signed");
  // Repeating the same payment returns the first receipt and does not sign again.
  const again = await database.checkout({ clientRequestId: "pay-signed", table: "A1", items: [], payments: [] }, "manager");
  assert.equal(again.id, receipt.id);
  assert.equal(seen.length, 1);
});

/** A store whose signer is `sign`, run through the real wrapper (timeout, error catching). */
const withSigner = (context, sign, timeoutMs = 50) =>
  open(context, { signReceipt: (config, receipt, env) => signReceipt(config, receipt, env, timeoutMs, { fiskaly: { type: "fiskaly", sign } }) });

test("a signer that answers badly, throws or hangs never stops the sale; the receipt is unsigned with the reason", async (context) => {
  for (const [name, sign, reason] of [
    ["error", async () => ({ ok: false, reason: "down" }), "down"],
    ["throw", async () => { throw new Error("boom"); }, "signer-error"],
    ["half", async () => ({ ok: true }), "unsigned"],
    ["hang", () => new Promise(() => {}), "timeout"],
  ]) {
    const database = withSigner(context, sign);
    await useSigner(database);
    const started = Date.now();
    const receipt = await sell(database, "A1", name);
    assert.ok(Date.now() - started < 3000, `${name}: the sale is not held up`);
    assert.equal(receipt.fiscalStatus, "unsigned", name);
    const stored = (await database.exportJournal("2000-01-01", "2999-01-01")).entries.find((entry) => entry.kind === "receipt.issued");
    assert.equal(stored.payload.fiscal.reason, reason, `${name}: the reason is in the journal`);
    assert.equal(stored.payload.fiscalStatus, "unsigned");
  }
});

test("a sale and its storno are each signed once, receipt numbers stay continuous", async (context) => {
  const keys = [];
  const database = withSigner(context, async (receipt) => { keys.push(receipt.type); return { ok: true, signature: `SIG-${keys.length}` }; });
  await useSigner(database);
  const sale = await sell(database, "A1", "chain");
  const storno = await database.stornoReceipt(sale.id, "test", "manager");
  assert.equal(storno.fiscalStatus, "signed");
  assert.deepEqual(keys, ["sale", "storno"]);
  assert.equal(storno.receiptNo, sale.receiptNo + 1);
});

test("DEP7: no signer, nothing to export; with one, the export goes through the store for this restaurant only", async (context) => {
  const asked = [];
  const database = open(context, { exportDep7: async (config, env, tenantId, query) => { asked.push({ config, tenantId, query }); return { ok: true }; } });
  await assert.rejects(database.exportDep7({}), (error) => error.status === 409);
  await useSigner(database);
  assert.deepEqual(await database.exportDep7({ startNumber: "1" }), { ok: true });
  assert.equal(asked[0].tenantId, "t_default");
  assert.equal(asked[0].config.signer, "fiskaly");
});

test("the signing overview follows the latest receipt", async (context) => {
  let answer = { status: "signed", signature: "S", detail: { qrCodeData: "Q" } };
  const database = open(context, { signReceipt: async () => answer });
  assert.equal((await database.signingOverview()).state, "off");
  await database.updateTenant("t_default", { signing: { signer: "fiskaly", kassenId: "K1", cashRegisterId: "1c81cb86-c2e8-4074-afc3-a0601b2bf063" } });
  assert.equal((await database.signingOverview()).state, "waiting");
  await sell(database, "A1", "ov1");
  assert.equal((await database.signingOverview()).state, "ok");
  answer = { status: "unsigned", reason: "timeout" };
  await sell(database, "A2", "ov2");
  const overview = await database.signingOverview();
  assert.deepEqual([overview.state, overview.reason, overview.mayTrade], ["problem", "timeout", false]);
});
