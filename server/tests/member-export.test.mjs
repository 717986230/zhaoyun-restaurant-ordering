import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, euros, exportHeader, exportRows } from "../../shared/member-export.mjs";

test("a cell that could run as a formula is defused, quotes are doubled", () => {
  for (const bad of ["=1+1", "+49 1", "-2", "@SUM(A1)", "\tx", "\rx"]) assert.equal(csvCell(bad), `"'${bad}"`);
  assert.equal(csvCell('say "hi"; ok'), '"say ""hi""; ok"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell(0), '"0"');
});

test("amounts are German-style cents", () => {
  assert.equal(euros(1250), "12,50");
  assert.equal(euros(5), "0,05");
  assert.equal(euros(-1250), "-12,50");
  assert.equal(euros(null), "0,00");
});

test("rows carry the level, phone-login as phone, and consent in the chosen language", () => {
  const memberTiers = { enabled: true, tiers: [{ name: "Silver", level: 1, count: 1, thresholdCents: 1000, discountPercent: 5 }] };
  const text = exportRows([
    { id: "a", email: "+436601112222", name: "=cmd()", points: 7, balance_cents: 250, growth_cents: 2000, birth_month: 3, birth_day: 9, created_at: "2026-01-01T00:00:00Z", marketing: 1, card_no: "123456789012" },
    { id: "b", email: "x@y.at", name: "Lena", points: 0, balance_cents: 0, growth_cents: 0, marketing: 0 },
  ], { memberTiers, language: "de" }).trim().split("\r\n");
  assert.equal(text[0], `"123456789012";"'=cmd()";"";"'+436601112222";"Silver";"7";"2,50";"20,00";"03-09";"2026-01-01T00:00:00Z";"";"ja"`);
  assert.ok(text[1].includes('"x@y.at"') && text[1].endsWith('"nein"'));
  assert.ok(exportHeader("en").startsWith("\uFEFFsep=;\r\n"));
});

