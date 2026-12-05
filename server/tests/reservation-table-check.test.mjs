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

test("a cancelled booking brought back costs its points again, once per round, and not when the guest cannot pay", async () => {
  await withDatabase(async (store, file) => {
    const db = new DatabaseSync(file);
    db.prepare("INSERT INTO customers (id, email, name, password_hash, password_salt, password_iterations, points, created_at, updated_at) VALUES ('c1', 'a@example.com', 'Anna', 'x', 'x', 1, 5, 'x', 'x')").run();
    insert(db, { ...base, id: "r1", reference: "P00001", time: "19:00", status: "confirmed", customer_id: "c1" });
    // The booking took 5 points (the guest had 10).
    db.prepare("INSERT INTO points_ledger (tenant_id, id, customer_id, delta, reason, ref, note, created_at) SELECT tenant_id, 'booking-r1', 'c1', -5, 'adjust', 'r1', '', 'x' FROM reservations WHERE id = 'r1'").run();
    db.prepare("INSERT INTO points_ledger (tenant_id, id, customer_id, delta, reason, ref, note, created_at) SELECT tenant_id, 'seed-c1', 'c1', 10, 'adjust', 'seed', '', 'w' FROM reservations WHERE id = 'r1'").run();
    const points = () => db.prepare("SELECT points FROM customers WHERE id = 'c1'").get().points;
    const status = () => db.prepare("SELECT status FROM reservations WHERE id = 'r1'").get().status;
    db.prepare("UPDATE customers SET points = 5 WHERE id = 'c1'").run();

    await store.reservations.update("r1", { status: "cancelled" });
    assert.equal(points(), 10, "given back");
    await store.reservations.update("r1", { status: "confirmed" });
    assert.equal(points(), 5, "taken again on reopening");
    await store.reservations.update("r1", { status: "cancelled" });
    assert.equal(points(), 10, "given back again, once");

    // Too few points to book again: refused, nothing changes.
    db.prepare("INSERT INTO points_ledger (tenant_id, id, customer_id, delta, reason, ref, note, created_at) SELECT tenant_id, 'spent-c1', 'c1', -8, 'adjust', 'spent', '', 'y' FROM reservations WHERE id = 'r1'").run();
    db.prepare("UPDATE customers SET points = 2 WHERE id = 'c1'").run();
    await assert.rejects(store.reservations.update("r1", { status: "confirmed" }), (error) => error.code === "NEED_POINTS" && error.status === 409);
    assert.equal(status(), "cancelled");
    assert.equal(points(), 2);
    db.close();
  });
});

test("bookings made before the new ledger ids still round-trip, and r1 is not confused with r10", async () => {
  await withDatabase(async (store, file) => {
    const db = new DatabaseSync(file);
    db.prepare("INSERT INTO customers (id, email, name, password_hash, password_salt, password_iterations, points, created_at, updated_at) VALUES ('c1', 'a@example.com', 'Anna', 'x', 'x', 1, 20, 'x', 'x')").run();
    for (const id of ["r1", "r10"]) insert(db, { ...base, id, reference: id === "r1" ? "LEG001" : "LEG010", time: id === "r1" ? "19:00" : "21:00", status: "cancelled", customer_id: "c1" });
    const ledger = (id, delta, ref) => db.prepare("INSERT INTO points_ledger (tenant_id, id, customer_id, delta, reason, ref, note, created_at) SELECT tenant_id, ?, 'c1', ?, 'adjust', ?, '', 'x' FROM reservations WHERE id = 'r1'").run(id, delta, ref);
    ledger("seed", 20, "seed");
    // The old format: the cost, and the old single give-back row.
    ledger("booking-r1", -5, "r1"); ledger("bookingback-r1", 5, "r1");
    ledger("booking-r10", -7, "r10"); ledger("bookingback-r10", 7, "r10");
    db.prepare("UPDATE customers SET points = 20 WHERE id = 'c1'").run();
    const points = () => db.prepare("SELECT points FROM customers WHERE id = 'c1'").get().points;

    await store.reservations.update("r1", { status: "confirmed" });
    assert.equal(points(), 15, "r1 costs its 5 again, not r10's 7");
    await store.reservations.update("r1", { status: "cancelled" });
    assert.equal(points(), 20, "and gives exactly that back");
    await store.reservations.update("r10", { status: "confirmed" });
    assert.equal(points(), 13);
    await store.reservations.update("r10", { status: "cancelled" });
    assert.equal(points(), 20, "net unchanged, to the point");
    db.close();
  });
});

test("an older booking paid from the balance: cancelling gives the fee back once, nothing more after", async () => {
  await withDatabase(async (store, file) => {
    const db = new DatabaseSync(file);
    insert(db, { ...base, id: "fee1", reference: "F00001", time: "19:00", status: "confirmed", table_no: "5", customer_id: "cf" });
    db.prepare("INSERT INTO customers (id, tenant_id, email, name, password_hash, password_salt, password_iterations, points, created_at, updated_at) SELECT 'cf', tenant_id, 'cf@example.com', '', 'h', 's', 1, 0, 'x', 'x' FROM reservations WHERE id = 'fee1'").run();
    db.prepare("INSERT INTO member_balances (customer_id, tenant_id, balance_cents, updated_at) SELECT 'cf', tenant_id, 200, 'x' FROM reservations WHERE id = 'fee1'").run();
    db.prepare("INSERT INTO balance_ledger (id, tenant_id, customer_id, delta_cents, reason, ref, note, created_at) SELECT 'bookingfee-fee1', tenant_id, 'cf', -500, 'spend', 'fee1', '', 'x' FROM reservations WHERE id = 'fee1'").run();
    db.close();
    const balance = () => {
      const check = new DatabaseSync(file);
      const row = check.prepare("SELECT balance_cents AS c FROM member_balances WHERE customer_id = 'cf'").get();
      check.close();
      return row.c;
    };
    await store.reservations.update("fee1", { status: "cancelled" });
    assert.equal(balance(), 700, "the fee is back");
    await assert.rejects(store.reservations.update("fee1", { status: "declined" }));
    assert.equal(balance(), 700, "a second turn at the same booking refunds nothing more");
    // Bringing it back costs nothing now, and cancelling it again gives nothing more back.
    await store.reservations.update("fee1", { status: "confirmed" });
    assert.equal(balance(), 700, "restoring takes no balance");
    await store.reservations.update("fee1", { status: "declined" });
    assert.equal(balance(), 700, "the fee already went back, not twice");
  });
});
