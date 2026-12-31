import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDatabase } from "../database.mjs";

/**
 * A restaurant must not be able to act on another one's rows by naming their
 * ids. Two restaurants, both with a table "01" (the worst case: the table
 * check passes on both sides), A builds data, B tries to read, change, pay or
 * void it with A's ids in the request. Every attempt has to be refused, and A's
 * data has to be exactly what it was. The ids are random UUIDs, so this is
 * defence in depth, not an open door — but one leaked id (a log line, a
 * support screenshot, an exported receipt) must never be enough.
 */

async function twoTenants(context) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zhaoyun-foreign-"));
  const a = createDatabase(path.join(directory, "restaurant.sqlite"));
  context.after(() => {
    a.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const tenant = await a.createTenant({ slug: "second", name: "Second" });
  const b = a.withTenant(tenant.id);
  await b.provisionTenant(tenant.id);
  return { a, b };
}

const device = { deviceId: "dev-foreign", staff: { id: "s1", name: "Ann" } };

async function openOrder(store, table, requestId) {
  const product = (await store.listProducts(true)).find((row) => row.published && row.available);
  const order = await store.createOrder({ clientRequestId: requestId, table, note: "", items: [{ id: product.id, qty: 1 }] });
  const bill = await store.billForTable(table);
  return { order, item: bill.items[0], bill };
}

test("B cannot pay A's order lines by naming their ids", async (context) => {
  const { a, b } = await twoTenants(context);
  const mine = await openOrder(a, "01", "foreign-a-1");
  await openOrder(b, "01", "foreign-b-1"); // B has its own table 01, so the table check passes

  await assert.rejects(() => b.checkout({
    clientRequestId: "foreign-checkout", table: "01",
    items: [{ orderItemId: mine.item.orderItemId, quantity: 1 }],
    payments: [{ type: "cash", amount: mine.bill.total, tendered: mine.bill.total }],
  }, "manager"));

  assert.equal((await a.listReceipts()).length, 0, "A has no receipt it did not make");
  assert.equal((await b.listReceipts()).length, 0, "B has no receipt over A's lines");
  const after = await a.billForTable("01");
  assert.equal(after.items.length, 1, "A's line is still open");
  assert.equal(after.total, mine.bill.total);
});

test("B cannot void, urge or fire A's order lines by naming their ids", async (context) => {
  const { a, b } = await twoTenants(context);
  const mine = await openOrder(a, "01", "foreign-a-2");
  await openOrder(b, "01", "foreign-b-2");
  await b.claimTable("01", device);

  await assert.rejects(() => b.voidItem("01", { orderItemId: mine.item.orderItemId, quantity: 1, reason: "foreign" }, device, "manager"));
  await assert.rejects(() => b.urgeItem("01", mine.item.orderItemId, device));
  await assert.rejects(() => b.fireItem("01", mine.item.orderItemId, device));

  assert.equal((await a.billForTable("01")).items.length, 1, "A's line was not voided");
});

test("a print bridge of B that reports A's bridge id does not rename A's bridge", async (context) => {
  const { a, b } = await twoTenants(context);
  await a.recordBridgeReport({ bridgeId: "bridge-shared-id", name: "Kueche A", version: "1.0.0", printers: [] });
  await b.recordBridgeReport({ bridgeId: "bridge-shared-id", name: "Evil B", version: "9.9.9", printers: [] });
  const mineBridges = await a.listPrintBridges();
  assert.deepEqual(mineBridges.map((row) => row.name), ["Kueche A"]);
});

test("B's requests that name A's products, staff, receipts, members and requests change nothing of A's", async (context) => {
  const { a, b } = await twoTenants(context);
  const aProduct = (await a.listProducts(true)).find((row) => row.published && row.available);
  const aStaff = await a.saveStaff({ name: "Ann", role: "staff", pin: "4711" });
  const mine = await openOrder(a, "03", "foreign-a-3");
  const receipt = await a.checkout({
    clientRequestId: "foreign-a-pay", table: "03",
    items: [{ orderItemId: mine.item.orderItemId, quantity: 1 }],
    payments: [{ type: "cash", amount: mine.bill.total, tendered: mine.bill.total }],
  }, "manager");
  const request = await a.createServiceRequest({ table: "03", type: "waiter" });

  // An order for A's dish is not an order at B's.
  await assert.rejects(() => b.createOrder({ clientRequestId: "foreign-b-dish", table: "01", note: "", items: [{ id: aProduct.id, qty: 1 }] }));
  assert.equal((await b.listOrders()).length, 0);

  // A's receipt cannot be stornoed or reprinted by B.
  assert.equal(await b.stornoReceipt(receipt.id, "foreign", "manager"), null);
  assert.equal(await b.reprintReceipt(receipt.id), false);
  assert.equal((await a.listReceipts()).length, 1, "no storno was written for A's receipt");

  // A's dish stock, dish and staff cannot be touched by B.
  assert.equal(await b.setStock(aProduct.id, { dailyLimit: 1 }), null);
  assert.equal(await b.saveProduct({ ...aProduct, names: { zh: "x", de: "", en: "" }, price: 1 }, aProduct.id), null);
  assert.equal(await b.deleteProduct(aProduct.id), false);
  assert.equal(await b.deleteStaff(aStaff.id), false);
  await assert.rejects(() => b.saveShift({ staffId: aStaff.id, date: "2030-01-01", startMin: 600, endMin: 900 }));
  assert.equal((await a.getProduct(aProduct.id)).price, aProduct.price, "A's price is unchanged");

  // A member of A cannot be topped up through B.
  const member = await a.customers.register({ email: "gast@example.com", name: "Gast", password: "gast-passwort-7q" });
  await assert.rejects(() => b.topUp({ memberId: member.customer?.id ?? member.id, amount: 10, payments: [{ type: "cash", amount: 10, tendered: 10 }] }, "manager"));

  // A's service request cannot be answered by B.
  assert.equal(await b.updateServiceRequest(request.id, "done"), null);
  assert.equal((await a.listServiceRequests()).find((row) => row.id === request.id).status, request.status);
});
