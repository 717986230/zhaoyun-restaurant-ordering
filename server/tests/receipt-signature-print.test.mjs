import test from "node:test";
import assert from "node:assert/strict";
import { renderTickets } from "../tickets.mjs";

const QR = "_R1-AT0_K1_7_2026-12-29T14:00:00_10,00_0,00_0,00_0,00_0,00_abc_def_ghi==";
const receipt = (extra) => ({
  kind: "receipt", company: { name: "Test GmbH" },
  receipt: {
    receiptNo: 41, cashRegisterId: "K1", type: "sale", createdAt: "2026-12-29T13:00:00.000Z",
    lines: [{ kind: "item", name: "Ramen", names: { de: "Ramen" }, quantity: 1, unitPriceCents: 1000, totalCents: 1000, vatSplit: [{ percent: 10, cents: 1000 }] }],
    vat: [{ percent: 10, grossCents: 1000, netCents: 909, vatCents: 91 }], totalCents: 1000, payments: [{ type: "cash", amountCents: 1000 }],
    ...extra
  }
});
const print = (payload) => renderTickets(payload, { capabilities: { printLanguage: "de", encoding: "utf8" } });
const hasQr = (bytes) => bytes.includes(Buffer.from([0x1d, 0x28, 0x6b])) && bytes.includes(Buffer.from(QR, "latin1"));

test("no signer: TESTBELEG, our own number, no QR", () => {
  const bytes = print(receipt({ fiscalStatus: "unsigned" }));
  assert.match(bytes.toString("utf8"), /TESTBELEG/);
  assert.match(bytes.toString("utf8"), /Beleg 41 {2}Kasse K1/);
  assert.equal(hasQr(bytes), false);
});

test("signed with the signer's QR: its numbers and date, the QR, no TESTBELEG", () => {
  const bytes = print(receipt({ fiscalStatus: "signed", fiscal: { signature: QR, qrCodeData: QR, receiptNumber: 7, timeSignature: 1798549200, serialNumber: "S-1" } }));
  const text = bytes.toString("utf8");
  assert.doesNotMatch(text, /TESTBELEG/);
  assert.match(text, /Beleg 7 {2}Kasse S-1/);
  assert.match(text, /Interne Nr\. 41/);
  assert.match(text, /RKSV-Datum: 2026-12-29 14:00:00/);
  assert.ok(hasQr(bytes));
});

test("'signed' without the QR data is still a test receipt", () => {
  const bytes = print(receipt({ fiscalStatus: "signed" }));
  assert.match(bytes.toString("utf8"), /TESTBELEG/);
  assert.equal(hasQr(bytes), false);
});

test("a signer that was down but answered: the outage text and its QR, not 'signed'", () => {
  const bytes = print(receipt({ fiscalStatus: "unsigned", fiscal: { outage: true, reason: "scu-outage", qrCodeData: QR, receiptNumber: 8, timeSignature: 1798549200, serialNumber: "S-1" } }));
  const text = bytes.toString("utf8");
  assert.match(text, /Sicherheitseinrichtung\s+ausgefallen/);
  assert.doesNotMatch(text, /TESTBELEG/);
  assert.ok(hasQr(bytes));
});

test("a signer that failed without an answer prints TESTBELEG", () => {
  const bytes = print(receipt({ fiscalStatus: "unsigned", fiscal: { outage: true, reason: "timeout" } }));
  assert.match(bytes.toString("utf8"), /TESTBELEG/);
  assert.equal(hasQr(bytes), false);
});
