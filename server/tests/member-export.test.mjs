import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, euros, exportHeader, exportRows, textCell } from "../../shared/member-export.mjs";

test("a cell that could run as a formula is defused, quotes are doubled", () => {
  for (const bad of ["=1+1", "+49 1", "-2", "@SUM(A1)", "\tx", "\rx"]) assert.equal(csvCell(bad), `"'${bad}"`);
  assert.equal(csvCell('say "hi"; ok'), '"say ""hi""; ok"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell(0), '"0"');
});

test("amounts follow the language: comma in German, point otherwise", () => {
  assert.equal(euros(1250, "de"), "12,50");
  assert.equal(euros(1250, "zh"), "12.50");
  assert.equal(euros(1250, "en"), "12.50");
  assert.equal(euros(5), "0.05");
  assert.equal(euros(null, "de"), "0,00");
});

test("card, phone and birthday are Excel text; anything odd stays a defused cell", () => {
  assert.equal(textCell("123456789012"), '="123456789012"');
  assert.equal(textCell("+43 660 1112222"), '="+43 660 1112222"');
  assert.equal(textCell("=1+1"), "\"'=1+1\"");
  assert.equal(textCell('1";=cmd'), "\"1\"\";=cmd\"");
  assert.equal(textCell(""), '""');
});

const tiers = { enabled: true, tiers: [{ name: "Silver", level: 1, count: 1, thresholdCents: 1000, discountPercent: 5 }] };
const sample = [
  { id: "a", email: "+436601112222", name: "=cmd()", points: 7, balance_cents: 250, growth_cents: 2000, birth_month: 3, birth_day: 9, created_at: "2026-01-01T00:00:00Z", marketing: 1, card_no: "123456789012" },
  { id: "b", email: "x@y.at", name: "Le;na\nX", points: 0, balance_cents: 0, growth_cents: 0, marketing: 0 },
];

test("zh: points as decimal separator, text columns, phone login as phone, no stray apostrophe", () => {
  const lines = exportRows(sample, { memberTiers: tiers, language: "zh" }).split("\r\n");
  assert.equal(lines[0], `="123456789012";"'=cmd()";"";="+436601112222";"Silver";"7";"2.50";"20.00";="03-09";"2026-01-01T00:00:00Z";"";"是"`);
});

test("de: comma amounts and German yes/no", () => {
  const lines = exportRows(sample, { memberTiers: tiers, language: "de" }).split("\r\n");
  assert.equal(lines[0], `="123456789012";"'=cmd()";"";="+436601112222";"Silver";"7";"2,50";"20,00";="03-09";"2026-01-01T00:00:00Z";"";"ja"`);
});

test("a name with a semicolon and a line break stays in one cell; levels off leaves the column empty", () => {
  const second = exportRows(sample, { memberTiers: { enabled: false, tiers: [] }, language: "en" }).split("\r\n").slice(1).join("\r\n");
  assert.ok(second.startsWith('"";"Le;na\nX";"x@y.at";"";"";"0";"0.00";"0.00";"";"";"";"no"'), second);
});

test("the header is exactly the twelve expected columns, none of them a credential", () => {
  for (const [language, first] of [["zh", "会员卡号"], ["en", "Card no."], ["de", "Kartennr."]]) {
    const header = exportHeader(language).split("\r\n")[1].split(";");
    assert.equal(header.length, 12);
    assert.equal(header[0], `"${first}"`);
    assert.ok(!/password|hash|salt|token|密码|令牌/i.test(header.join()));
  }
  assert.ok(exportHeader("en").startsWith("\uFEFFsep=;\r\n"));
});

test("an export gives at most 800 old members a card, says how many wait, and a second export finishes", async (context) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const { buildServer } = await import("../index.mjs");
  const ADMIN = "export-admin-token-export-admin-token";
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-export-"));
  const databasePath = path.join(directory, "r.sqlite");
  const app = await buildServer({ databasePath, uploadDir: path.join(directory, "media"), adminToken: ADMIN, logger: false });
  context.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  const db = new DatabaseSync(databasePath);
  const at = "2026-01-01T00:00:00.000Z";
  const insert = db.prepare("INSERT INTO customers (id, email, name, password_hash, password_salt, password_iterations, points, created_at, updated_at) VALUES (?, ?, ?, 'x', 'x', 1, 3, ?, ?)");
  for (let n = 0; n < 1050; n += 1) insert.run(`c${String(n).padStart(5, "0")}`, `old${n}@example.com`, `Old ${n}`, at, at);
  db.close();
  const exportNow = async () => app.inject({ method: "GET", url: "/api/admin/members/export?lang=en", headers: { "x-admin-token": ADMIN } });
  const first = await exportNow();
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.headers["x-member-count"], "1050", "all members, across two pages of 1000");
  assert.equal(first.headers["x-cards-pending"], "250", "800 got a card, 250 wait");
  const withCard = (text) => text.split("\r\n").slice(2).filter((line) => /^="\d{12}";/.test(line)).length;
  assert.equal(withCard(first.body), 800);
  const second = await exportNow();
  assert.equal(second.headers["x-cards-pending"], "0");
  assert.equal(withCard(second.body), 1050, "the second export finishes the rest");
  const audit = (await app.inject({ method: "GET", url: "/api/admin/audit", headers: { "x-admin-token": ADMIN } })).json().entries.filter((entry) => entry.route === "/api/admin/members/export");
  assert.deepEqual(audit.map((entry) => [entry.detail.cardsIssued, entry.detail.cardsPending]).sort(), [[250, 0], [800, 250]]);
});

test("the file name's day is the Vienna day, not the UTC one", async () => {
  const { exportFileName } = await import("../../shared/member-export.mjs");
  assert.equal(exportFileName(new Date("2026-12-03T23:30:00Z")), "members_2026-12-04.csv");
  assert.equal(exportFileName(new Date("2026-12-03T12:00:00Z")), "members_2026-12-03.csv");
});
