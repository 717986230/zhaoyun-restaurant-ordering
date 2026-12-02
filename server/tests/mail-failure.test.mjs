import assert from "node:assert/strict";
import test from "node:test";
import { createMailer } from "../../shared/mail.mjs";

const mail = { provider: "brevo", apiKey: "k", senderEmail: "from@example.invalid", senderName: "" };
const store = { getSettings: async () => ({ restaurantName: "R" }) };
const message = { to: "a@example.invalid", subject: "s", text: "t", html: "<p>t</p>" };

test("a Brevo refusal is reported with its status and message, not swallowed", async () => {
  const sendMail = createMailer({ mail, store, send: async () => new Response('{"message":"sender not valid"}', { status: 400 }) });
  assert.equal(await sendMail(message), false);
  assert.deepEqual(sendMail.lastFailure, { status: 400, detail: '{"message":"sender not valid"}' });
});

test("a network error is reported, and a later success clears it", async () => {
  let fail = true;
  const sendMail = createMailer({ mail, store, send: async () => { if (fail) throw new Error("boom"); return new Response("{}", { status: 201 }); } });
  assert.equal(await sendMail(message), false);
  assert.equal(sendMail.lastFailure.detail, "boom");
  fail = false;
  assert.equal(await sendMail(message), true);
  assert.equal(sendMail.lastFailure, null);
});
