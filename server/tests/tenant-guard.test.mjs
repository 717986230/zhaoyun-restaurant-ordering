import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createDatabase } from "../database.mjs";

/**
 * Tables that belong to no restaurant, by design. A new table is a
 * restaurant's data unless it is added here with a reason; without a
 * tenant_id column it would be shared by every customer.
 */
const GLOBAL_TABLES = new Map([
  ["tenants", "the list of restaurants itself"],
  ["auth_throttle", "sign-in throttling, keyed by login and address"],
  ["admin_gate", "legacy, empty"],
  ["admin_sessions", "legacy, empty"],
]);

function openDatabase(context) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-guard-"));
  const databasePath = path.join(directory, "restaurant.sqlite");
  const database = createDatabase(databasePath);
  context.after(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { database, directory, databasePath };
}

test("every table is a restaurant's own (has tenant_id) unless it is on the global list", async (context) => {
  const { database } = openDatabase(context);
  const tables = await database.driver.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  const unscoped = [];
  for (const { name } of tables) {
    const columns = await database.driver.all(`PRAGMA table_info("${name}")`);
    if (!columns.some((column) => column.name === "tenant_id") && !GLOBAL_TABLES.has(name)) unscoped.push(name);
  }
  assert.deepEqual(unscoped, [], "a table without tenant_id is shared by every restaurant: add the column, or list it as global with a reason");
  for (const name of GLOBAL_TABLES.keys()) assert.ok(tables.some((table) => table.name === name), `${name} is still a table: drop it from the list`);
});

test("a backup restores with every restaurant's data intact and nothing crossed", async (context) => {
  const { database, directory, databasePath } = openDatabase(context);
  const tenant = await database.createTenant({ slug: "second", name: "Second" });
  const second = database.withTenant(tenant.id);
  await second.provisionTenant(tenant.id);
  const firstProducts = (await database.listProducts()).length;
  const secondProducts = (await second.listProducts()).length;
  assert.ok(firstProducts > 0 && secondProducts > 0);
  for (const [store, table] of [[database, "01"], [second, "02"]]) {
    const [product] = await store.listProducts();
    await store.createOrder({ clientRequestId: `guard-${table}-0001`, table, note: "", items: [{ id: product.id, qty: 1 }] });
  }

  // The drill, as server/backup.mjs does it: a consistent copy, then open it
  // as a database of its own, the way a restore would.
  const copy = path.join(directory, "restored.sqlite");
  const source = new DatabaseSync(databasePath);
  source.exec(`VACUUM INTO '${copy.replaceAll("'", "''")}'`);
  source.close();
  const restored = createDatabase(copy);
  context.after(() => restored.close());

  assert.equal((await restored.listProducts()).length, firstProducts);
  assert.equal((await restored.withTenant(tenant.id).listProducts()).length, secondProducts);
  const tenants = await restored.listTenants();
  assert.deepEqual(tenants.map((row) => row.slug).sort(), ["default", "second"]);
  // Each restaurant's own hash chain still verifies after the restore.
  for (const store of [restored, restored.withTenant(tenant.id)]) {
    const journal = await store.exportJournal("2000-01-01", "2100-01-01");
    assert.ok(journal.entries.length > 0);
    assert.equal(journal.verification.ok, true, JSON.stringify(journal.verification));
  }
});
