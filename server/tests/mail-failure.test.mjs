import assert from "node:assert/strict";
import test from "node:test";
import { createMailer, mailFailureHint, mailStatus } from "../../shared/mail.mjs";

const mail = { provider: "brevo", apiKey: "k", senderEmail: "from@example.invalid", senderName: "" };
const store = { getSettings: async () => ({ restaurantName: "R" }) };
const message = { to: "a@example.invalid", subject: "s", text: "t", html: "<p>t</p>" };

test("a Brevo refusal is reported with its status and message, not swallowed", async () => {
  const sendMail = createMailer({ mail, store, send: async () => new Response('{"message":"sender not valid"}', { status: 400 }) });
  const result = await sendMail.detailed(message);
  assert.equal(result.ok, false);
  assert.deepEqual(result.failure, { status: 400, detail: '{"message":"sender not valid"}' });
  assert.equal(await sendMail(message), false);
});

test("a network error is reported, and success has no failure", async () => {
  let fail = true;
  const sendMail = createMailer({ mail, store, send: async () => { if (fail) throw new Error("boom"); return new Response("{}", { status: 201 }); } });
  assert.equal((await sendMail.detailed(message)).failure.detail, "boom");
  fail = false;
  assert.deepEqual(await sendMail.detailed(message), { ok: true, failure: null });
});

test("the hint names the likely cause in plain Chinese", () => {
  assert.match(mailFailureHint({ status: 401, detail: "x" }), /API 密钥|授权 IP/);
  assert.match(mailFailureHint({ status: 400, detail: "x" }), /发件人/);
  assert.match(mailFailureHint({ status: 418, detail: "x" }), /Brevo 418/);
});

test("the console warns when the key is an SMTP key, not an API key", () => {
  assert.equal(mailStatus({ ...mail, apiKey: "xsmtpsib-abc" }).smtpKey, true);
  assert.equal("smtpKey" in mailStatus({ ...mail, apiKey: "xkeysib-abc" }), false);
});
