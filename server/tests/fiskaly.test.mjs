import test from "node:test";
import assert from "node:assert/strict";
import { createFiskalySigner, decimal, receiptBody, receiptUuid } from "../../shared/fiskaly.mjs";
import { signReceipt } from "../../shared/signing.mjs";

const CONFIG = { signer: "fiskaly", kassenId: "K1", cashRegisterId: "1c81cb86-c2e8-4074-afc3-a0601b2bf063" };
const ENV = { FISKALY_API_KEY: "key", FISKALY_API_SECRET: "secret" };
const sale = {
  key: "pay-1", type: "sale", totalCents: 2450,
  vat: [{ percent: 10, grossCents: 1450 }, { percent: 20, grossCents: 1000 }],
  payments: [{ type: "cash", amountCents: 2000 }, { type: "voucher", amountCents: 450 }],
  lines: [{ kind: "item", name: "Ramen", names: { de: "Ramen" }, quantity: 2, totalCents: 1450 }, { kind: "item", name: "Bier", quantity: 1, totalCents: 1000 }]
};

/** A fake fiskaly: records calls, answers auth and signing as told. */
function fake({ sign = () => ({ status: 200, body: { signed: true, qr_code_data: "_R1-AT0_K1_1_...", receipt_number: 7, time_signature: 1, cash_register_serial_number: "S1" } }), authStatus = 200 } = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/api/v1/auth")) return { ok: authStatus === 200, status: authStatus, json: async () => ({ access_token: `t${calls.length}`, access_token_expires_in: 600 }) };
    const { status, body } = sign(calls.filter((call) => !call.url.endsWith("/auth")).length, init);
    return { ok: status < 300, status, json: async () => body };
  };
  return { fetcher, calls };
}

test("amounts are decimal strings, ids are stable UUIDs", async () => {
  assert.equal(decimal(1234), "12.34");
  assert.equal(decimal(-5), "-0.05");
  assert.equal(decimal(0), "0.00");
  const id = await receiptUuid("pay-1");
  assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(id, await receiptUuid("pay-1"));
  assert.notEqual(id, await receiptUuid("pay-2"));
});

test("the receipt body maps VAT containers, payments and lines; a storno is a CANCELLATION; odd VAT is refused", () => {
  const body = receiptBody(sale);
  assert.equal(body.receipt_type, "NORMAL");
  assert.deepEqual(body.schema.standard_v1.amounts_per_vat_rate, [{ vat_rate: "REDUCED_1", amount: "14.50" }, { vat_rate: "STANDARD", amount: "10.00" }]);
  assert.deepEqual(body.schema.standard_v1.amounts_per_payment_type.map((p) => [p.payment_type, p.amount]), [["CASH", "20.00"], ["NON_CASH", "4.50"]]);
  assert.deepEqual(body.schema.standard_v1.line_items[0], { quantity: "2", text: "Ramen", price_per_unit: "7.25" });
  assert.equal(receiptBody({ ...sale, type: "storno" }).receipt_type, "CANCELLATION");
  assert.throws(() => receiptBody({ ...sale, vat: [{ percent: 7, grossCents: 100 }] }), /unsupported-vat-7/);
});

test("a good answer is signed: token fetched once, receipt PUT under the derived id with the Bearer token", async () => {
  const { fetcher, calls } = fake();
  const signers = { fiskaly: createFiskalySigner(fetcher) };
  const first = await signReceipt(CONFIG, sale, { ...ENV, FISKALY_API_KEY: "key-a" }, 1000, signers, "t_a");
  assert.equal(first.status, "signed");
  assert.match(first.signature, /^_R1-AT0/);
  assert.equal(first.detail.receiptNumber, 7);
  const put = calls.find((call) => call.init.method === "PUT");
  assert.ok(put.url.endsWith(`/cash-register/${CONFIG.cashRegisterId}/receipt/${await receiptUuid("pay-1")}`));
  assert.match(put.init.headers.authorization, /^Bearer t/);
  await signReceipt(CONFIG, { ...sale, key: "pay-2" }, { ...ENV, FISKALY_API_KEY: "key-a" }, 1000, signers, "t_a");
  assert.equal(calls.filter((call) => call.url.endsWith("/auth")).length, 1, "the token is reused");
});

test("every failure is unsigned with a reason, and nothing is sent without credentials or a register id", async () => {
  const cases = [
    ["no credentials", CONFIG, {}, fake(), "no-credentials", 0],
    ["no register id", { ...CONFIG, cashRegisterId: "" }, ENV, fake(), "not-configured", 0],
    ["auth refused", CONFIG, { ...ENV, FISKALY_API_KEY: "key-b" }, fake({ authStatus: 401 }), "unsigned", 1],
    ["server error", CONFIG, { ...ENV, FISKALY_API_KEY: "key-c" }, fake({ sign: () => ({ status: 503, body: {} }) }), "http-503", 2],
    ["signing unit down", CONFIG, { ...ENV, FISKALY_API_KEY: "key-d" }, fake({ sign: () => ({ status: 200, body: { signed: false, qr_code_data: "x", hints: ["Sicherheitseinrichtung ausgefallen"] } }) }), "scu-outage", 2],
  ];
  for (const [name, config, env, { fetcher, calls }, reason, expectedCalls] of cases) {
    const outcome = await signReceipt(config, sale, env, 1000, { fiskaly: createFiskalySigner(fetcher) }, "t_x");
    assert.equal(outcome.status, "unsigned", name);
    if (reason !== "unsigned") assert.equal(outcome.reason, reason, name);
    assert.equal(calls.length, expectedCalls, name);
  }
});

test("an expired token is renewed once and the signing retried", async () => {
  let puts = 0;
  const { fetcher, calls } = fake({ sign: () => (++puts === 1 ? { status: 401, body: {} } : { status: 200, body: { signed: true, qr_code_data: "Q", receipt_number: 1, time_signature: 1, cash_register_serial_number: "S" } }) });
  const outcome = await signReceipt(CONFIG, sale, { ...ENV, FISKALY_API_KEY: "key-e" }, 1000, { fiskaly: createFiskalySigner(fetcher) }, "t_e");
  assert.equal(outcome.status, "signed");
  assert.equal(calls.filter((call) => call.url.endsWith("/auth")).length, 2);
});

test("one restaurant's own key wins over the shared one", async () => {
  const { fetcher, calls } = fake();
  await signReceipt(CONFIG, sale, { ...ENV, FISKALY_API_KEY__T_PIZZA: "pizza-key", FISKALY_API_SECRET__T_PIZZA: "pizza-secret" }, 1000, { fiskaly: createFiskalySigner(fetcher) }, "t_pizza");
  assert.equal(JSON.parse(calls[0].init.body).api_key, "pizza-key");
});

test("a signer that hangs is aborted at the timeout", async () => {
  let aborted = false;
  const fetcher = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); }));
  const outcome = await signReceipt(CONFIG, sale, { ...ENV, FISKALY_API_KEY: "key-f" }, 30, { fiskaly: createFiskalySigner(fetcher) }, "t_f");
  assert.equal(outcome.reason, "timeout");
  assert.ok(aborted);
});

import { exportDep7 } from "../../shared/fiskaly.mjs";

test("the DEP7 export asks fiskaly for this register, with the range, and returns their JSON as is", async () => {
  const dep = { "Belege-Gruppe": [{ Signaturzertifikat: "c", Zertifizierungsstellen: [], "Belege-kompakt": ["a.b.c"] }] };
  const { fetcher, calls } = fake({ sign: () => ({ status: 200, body: dep }) });
  const data = await exportDep7(CONFIG, { ...ENV, FISKALY_API_KEY: "key-g" }, "t_g", { startNumber: "5", from: "2026-12-01", to: "2026-12-31" }, { fetcher });
  assert.deepEqual(data, dep);
  const url = new URL(calls.find((call) => call.url.includes("/export")).url);
  assert.equal(url.pathname, `/api/v1/cash-register/${CONFIG.cashRegisterId}/export`);
  assert.equal(url.searchParams.get("start_receipt_number"), "5");
  assert.equal(url.searchParams.get("start_time_signature"), String(Date.UTC(2026, 11, 1) / 1000));
  assert.equal(url.searchParams.get("end_time_signature"), String(Date.UTC(2026, 11, 31, 23, 59, 59) / 1000));
  const whole = fake({ sign: () => ({ status: 200, body: dep }) });
  await exportDep7(CONFIG, { ...ENV, FISKALY_API_KEY: "key-g" }, "t_g", {}, { fetcher: whole.fetcher });
  assert.ok(!whole.calls.at(-1).url.includes("?"), "no range means the complete export");
});

test("the DEP7 export refuses clearly: no credentials, bad input, the signer down", async () => {
  await assert.rejects(exportDep7(CONFIG, {}, "t_h", {}, { fetcher: fake().fetcher }), /credentials/);
  await assert.rejects(exportDep7({ ...CONFIG, cashRegisterId: "" }, ENV, "t_h", {}, { fetcher: fake().fetcher }), /register id/);
  await assert.rejects(exportDep7(CONFIG, { ...ENV, FISKALY_API_KEY: "key-i" }, "t_i", { startNumber: "x" }, { fetcher: fake().fetcher }), /digits/);
  await assert.rejects(exportDep7(CONFIG, { ...ENV, FISKALY_API_KEY: "key-j" }, "t_j", { from: "nope" }, { fetcher: fake().fetcher }), /dates/);
  const down = fake({ sign: () => ({ status: 503, body: {} }) });
  await assert.rejects(exportDep7(CONFIG, { ...ENV, FISKALY_API_KEY: "key-k" }, "t_k", {}, { fetcher: down.fetcher }), (error) => error.status === 502);
});
