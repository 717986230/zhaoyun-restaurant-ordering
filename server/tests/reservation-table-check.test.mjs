import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createDatabase } from "../database.mjs";

/** Bringing a booking back, or moving it, must not double-book its table (shared/reservation-store.mjs update). */

const COLUMNS = "id, reference, token_hash, date, time, party, name, phone, email, notes, language, status, table_no, source, customer_id, created_at, updated_at";
function insert(db, row) {
  const full = { token_hash: null, phone: "", email: "", notes: "", language: "", table_no: null, source: "staff", customer_id: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", ...row };
  db.prepare(`INSERT INTO reservations (${COLUMNS}) VALUES (${COLUMNS.split(", ").map(() => "?").join(", ")})`)
    .run(...COLUMNS.split(", ").map((column) => full[column]));
}
async function withDatabase(run) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zy-table-"));
  const file = path.join(directory, "restaurant.sqlite");
  const store = createDatabase(file);
  try { await run(store, file); } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
}
const base = { date: "2030-03-10", party: 2, name: "Gast" };

test("the table check on reopening and moving a booking", async () => {
  await withDatabase(async (store, file) => {
    const db = new DatabaseSync(file);
    insert(db, { ...base, id: "held", reference: "H00001", time: "19:00", status: "confirmed", table_no: "5" });
    insert(db, { ...base, id: "gone", reference: "G00001", time: "19:30", status: "cancelled", table_no: "5" });
    insert(db, { ...base, id: "later", reference: "L00001", time: "23:00", status: "cancelled", table_no: "5" });
    insert(db, { ...base, id: "mover", reference: "M00001", time: "12:00", status: "confirmed", table_no: "6" });
    db.close();
    const rejects = (promise) => assert.rejects(promise, (error) => error.code === "TABLE_TAKEN" && error.status === 409);

    // Same table, overlapping stay: no.
    await rejects(store.reservations.update("gone", { status: "confirmed" }));
    // Another time on the same day, clear of the stay: yes.
    assert.equal((await store.reservations.update("later", { status: "confirmed" })).status, "confirmed");
    // A confirmed booking moved onto a taken table or time: no.
    await rejects(store.reservations.update("mover", { table: "5", time: "19:15" }));
    // Moving its time on its own table, which is free: yes (it does not clash with itself).
    assert.equal((await store.reservations.update("mover", { time: "12:30" })).time, "12:30");
  });
});

test("changing only the party size does not re-check the table", async () => {
  await withDatabase(async (store, file) => {
    const db = new DatabaseSync(file);
    insert(db, { ...base, id: "a", reference: "A00001", time: "19:00", status: "confirmed", table_no: "5" });
    insert(db, { ...base, id: "b", reference: "B00001", time: "19:00", status: "confirmed", table_no: "5" });
    db.close();
    // Already clashing (old data): a party change is still allowed.
    assert.equal((await store.reservations.update("a", { party: 3 })).party, 3);
  });
});
