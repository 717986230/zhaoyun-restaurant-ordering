import assert from "node:assert/strict";
import test from "node:test";
import { accountingCsv } from "../../shared/accounting-export.mjs";
import { reportRange } from "../../shared/reports.mjs";

const TZ = "Europe/Vienna";
const range = reportRange("2026-06-01", "2026-06-02");
const vat = (percent, gross, net) => [{ percent, grossCents: gross, netCents: net, vatCents: gross - net }];
const dish = (cents) => ({ kind: "item", name: "Ramen", quantity: 1, totalCents: cents });
const row = (over) => ({
  id: "r1", receipt_no: 1, type: "sale", table_no: "A1", staff_name: "Anna", refers_to: null, fiscal_status: "unsigned",
  created_at: "2026-06-01T10:30:00.000Z", total_cents: 1450,
  lines_json: JSON.stringify([dish(1450)]), vat_json: JSON.stringify(vat(10, 1450, 1318)),
  payments_json: JSON.stringify([{ type: "cash", amountCents: 1450, tipCents: 100 }]), ...over,
});
const rows = [
  row({}),
  // A top-up: money in, no meal; 0 % VAT line.
  row({ id: "r2", receipt_no: 2, total_cents: 5000, lines_json: JSON.stringify([{ kind: "topup", totalCents: 5000 }]), vat_json: JSON.stringify(vat(0, 5000, 5000)), payments_json: JSON.stringify([{ type: "card", amountCents: 5000 }]), created_at: "2026-06-01T11:00:00.000Z" }),
  // A storno of receipt 1 on the next day: everything negated.
  row({ id: "r3", receipt_no: 3, type: "storno", refers_to: "r1", total_cents: -1450, lines_json: JSON.stringify([dish(-1450)]), vat_json: JSON.stringify(vat(10, -1450, -1318)), payments_json: JSON.stringify([{ type: "cash", amountCents: -1450 }]), created_at: "2026-06-02T09:00:00.000Z" }),
  // Outside the days (31 May 23:30 Vienna).
  row({ id: "r4", receipt_no: 4, created_at: "2026-05-31T21:30:00.000Z" }),
];

const cells = (text) => text.trim().split("\r\n").map((l) => l.split(";").map((c) => c.replace(/^"|"$/g, "")));

test("receipt list: one line per receipt in the days, German commas, storno negative and pointing at its original", () => {
  const { csv, count } = accountingCsv(rows, range, TZ, "de", "receipts");
  assert.equal(count, 3, "the receipt outside the days is left out");
  assert.ok(csv.startsWith("\uFEFFsep=;\r\n"));
  const [head, one, topUp, storno] = cells(csv).slice(1);
  assert.equal(one[head.indexOf("Belegnr.")], "1");
  assert.equal(one[head.indexOf("Uhrzeit")], "12:30", "Vienna time, not UTC");
  assert.equal(one[head.indexOf("Gesamt brutto (€)")], "14,50");
  assert.equal(one[head.indexOf("10% netto (€)")], "13,18");
  assert.equal(one[head.indexOf("Trinkgeld bar (€)")], "1,00");
  assert.equal(topUp[head.indexOf("Guthaben-Aufladung (€)")], "50,00");
  assert.equal(topUp[head.indexOf("Speisen & Getränke brutto (€)")], "0,00", "a top-up is no meal");
  assert.equal(storno[head.indexOf("Art")], "Storno");
  assert.equal(storno[head.indexOf("Storno zu Beleg")], "1");
  assert.equal(storno[head.indexOf("Gesamt brutto (€)")], "-14,50", "a negative amount stays a number, not defused text");
});

test("day list: one line per day and a Summe that nets the storno out", () => {
  const { csv } = accountingCsv(rows, range, TZ, "en", "days");
  const lines = cells(csv).slice(1);
  const head = lines[0];
  assert.equal(lines.length, 4, "header, two days, total");
  assert.equal(lines[1][0], "2026-06-01");
  assert.equal(lines[1][head.indexOf("Total (€)")], "64.50");
  assert.equal(lines[2][head.indexOf("Total (€)")], "-14.50");
  const total = lines[3];
  assert.equal(total[0], "Total");
  assert.equal(total[head.indexOf("Total (€)")], "50.00");
  assert.equal(total[head.indexOf("Food & drink (€)")], "0.00", "meal and its storno cancel; the top-up is not food");
  assert.equal(total[head.indexOf("Member top-up (€)")], "50.00");
});

test("free text that looks like a formula is defused", () => {
  const { csv } = accountingCsv([row({ staff_name: "=HYPERLINK(\"x\")" })], range, TZ, "de", "receipts");
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
});
