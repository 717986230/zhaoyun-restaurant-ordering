/**
 * The cash register (Registrierkasse), with no database attached: what a
 * receipt is, what it paid for, how a storno undoes one, what the day's
 * closing adds up, and the journal every business event is written into.
 *
 * Both backends call these and only read and write the rows, the way they
 * do for orders (shared/orders.mjs).
 *
 * What the law asks, in short (RKSV, § 131 and § 132a BAO):
 * - Every sale gets a receipt with a running number, the date and time, what
 *   was sold (quantity and name), the amount, and the amount per VAT rate.
 * - A receipt is never changed or deleted. A mistake is undone by a storno
 *   receipt that refers to it and carries the same lines negated.
 * - Every business event is recorded completely, in order, and in a way
 *   that shows if anything was changed afterwards: the journal (the "DEP 131"
 *   the tax office reads beside the register's signed "DEP 7"). Each entry
 *   carries the hash of the one before it, so an entry changed, removed or
 *   put in between breaks the chain from there on.
 *
 * The receipt's signature (fiskaly SIGN AT) is not here yet. Until it is, a
 * receipt is `unsigned` and says so when printed: it is a test receipt, not
 * a Kassenbeleg.
 */

import { now, parseJson, uuid } from "./core.mjs";
import { bonusForTopUp, MAX_TOPUP_CENTS, normalizeTopUpReason } from "./customer.mjs";

export const PAYMENT_TYPES = ["cash", "card", "voucher", "balance"];
/** The hash the first journal entry follows. */
export const GENESIS_HASH = "0".repeat(64);
export const MAX_VOUCHER_CENTS = 100_000;
/** A tip is at most this much on one payment: a slip of the finger, not a guest's generosity. */
export const MAX_TIP_CENTS = 50_000;
/** 单品改价: a dish's new price is at most this much — a guard against a slip. */
export const MAX_OVERRIDE_CENTS = 100_000;
/** 满减: a whole-bill fixed cut is at most this much — a guard against a slip. */
export const MAX_AMOUNT_DISCOUNT_CENTS = 100_000;
/** 分品类折扣: at most this many category discounts ride on one checkout. */
export const MAX_CATEGORY_DISCOUNTS = 20;

/** A category compared without case or stray space, so "Bar " matches "bar". */
function categoryKey(value) {
  return String(value ?? "").trim().toUpperCase();
}

/**
 * 分品类折扣 (shared/promotions.mjs, scope "category"): the category discounts
 * the till applies, as a map from a normalised category to its percent and the
 * name to print. Bounded and de-duplicated; a bad percent is refused.
 */
function normalizeCategoryDiscounts(input) {
  const list = Array.isArray(input) ? input : [];
  const map = new Map();
  for (const entry of list.slice(0, MAX_CATEGORY_DISCOUNTS)) {
    const key = categoryKey(entry?.category);
    if (!key) continue;
    const percent = Number(entry?.percent ?? 0);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new Error("A discount is 0 to 100 percent");
    // The biggest wins if a category is named twice.
    if (!map.has(key) || map.get(key).percent < percent) map.set(key, { percent, display: String(entry.category).trim() });
  }
  return map;
}

/**
 * How much of an order line receipts have paid for. A receipt cancelled by
 * a storno pays for nothing, so its lines are open again.
 */
const PAID_QUANTITY = `(SELECT COALESCE(SUM(receipt_items.quantity), 0) FROM receipt_items
    WHERE receipt_items.order_item_id = order_items.id
      AND NOT EXISTS (SELECT 1 FROM receipts AS storno WHERE storno.refers_to = receipt_items.receipt_id))`;

/** How much of an order line was voided after it went to the kitchen (order_item_voids). */
const VOIDED_QUANTITY = `(SELECT COALESCE(SUM(order_item_voids.quantity), 0) FROM order_item_voids
    WHERE order_item_voids.order_item_id = order_items.id)`;

/** An order's lines, with their VAT split and how much of each is paid, and voided. */
export const ORDER_ITEMS_SQL = `SELECT order_items.*, order_item_vat_splits.split_json AS vat_split_json, order_item_notes.note AS item_note, order_item_holds.held_at AS held_at, products.category AS product_category, ${PAID_QUANTITY} AS paid_quantity,
  ${VOIDED_QUANTITY} AS voided_quantity
FROM order_items LEFT JOIN order_item_vat_splits ON order_item_vat_splits.order_item_id = order_items.id
LEFT JOIN order_item_notes ON order_item_notes.order_item_id = order_items.id
LEFT JOIN order_item_holds ON order_item_holds.order_item_id = order_items.id
LEFT JOIN products ON products.id = order_items.product_id
WHERE order_items.order_id = ?`;

/**
 * Order lines by id, with what planCheckout needs of their order — and the
 * dish's names now, so a receipt reads in the front printer's language
 * while the kitchen ticket was in the kitchen's.
 */
export const CHECKOUT_ITEMS_SQL = `SELECT order_items.*, orders.table_no, orders.status, orders.billed_at, orders.order_no,
  order_item_vat_splits.split_json AS vat_split_json, order_item_notes.note AS item_note, order_item_holds.held_at AS held_at,
  ${PAID_QUANTITY} AS paid_quantity, ${VOIDED_QUANTITY} AS voided_quantity,
  products.name_zh AS name_zh, products.name_de AS name_de, products.name_en AS name_en, products.category AS product_category
FROM order_items JOIN orders ON orders.id = order_items.order_id
LEFT JOIN order_item_vat_splits ON order_item_vat_splits.order_item_id = order_items.id
LEFT JOIN order_item_notes ON order_item_notes.order_item_id = order_items.id
LEFT JOIN order_item_holds ON order_item_holds.order_item_id = order_items.id
LEFT JOIN products ON products.id = order_items.product_id
WHERE orders.tenant_id = ? AND order_items.id IN (?)`;

/** Whether any line of an order is on a receipt still standing. */
export const ORDER_PAID_SQL = `SELECT 1 FROM order_items WHERE order_items.order_id = ? AND ${PAID_QUANTITY} > 0 LIMIT 1`;

export const DEBIT_VOUCHER_SQL = "UPDATE vouchers SET balance_cents = balance_cents - ?, updated_at = ? WHERE code = ? AND voided_at IS NULL";
export const CREDIT_VOUCHER_SQL = "UPDATE vouchers SET balance_cents = balance_cents + ?, updated_at = ? WHERE code = ?";
export const VOID_VOUCHER_SQL = "UPDATE vouchers SET balance_cents = 0, voided_at = ?, updated_at = ? WHERE code = ?";
export const INSERT_VOUCHER_SQL = "INSERT INTO vouchers (code, value_cents, balance_cents, sold_receipt_id, voided_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)";
/** A storno's order lines are open again, so their orders are no longer billed. */
export const REOPEN_ORDERS_SQL = `UPDATE orders SET billed_at = NULL, updated_at = ?
  WHERE id IN (SELECT order_items.order_id FROM receipt_items JOIN order_items ON order_items.id = receipt_items.order_item_id WHERE receipt_items.receipt_id = ?)`;
/** The receipts not yet in a day's closing. */
export const OPEN_RECEIPTS_SQL = "SELECT * FROM receipts WHERE receipt_no > COALESCE((SELECT MAX(last_receipt_no) FROM day_closings), 0) ORDER BY receipt_no";

/**
 * A table is paid when none of its open orders has a line with anything
 * left to pay. Run after a receipt is written, in the same transaction or
 * batch, it marks those orders billed and frees the table.
 */
export const TABLE_PAID_SQL = `NOT EXISTS (
  SELECT 1 FROM order_items JOIN orders AS open_orders ON open_orders.id = order_items.order_id
  WHERE open_orders.table_no = ? AND open_orders.billed_at IS NULL AND open_orders.status <> 'cancelled'
    AND order_items.quantity > ${PAID_QUANTITY} + ${VOIDED_QUANTITY})`;
export const SETTLE_PAID_TABLE_SQL = `UPDATE orders SET billed_at = ?, updated_at = ?
  WHERE table_no = ? AND billed_at IS NULL AND status <> 'cancelled' AND ${TABLE_PAID_SQL}`;
export const UNLOCK_PAID_TABLE_SQL = `UPDATE restaurant_tables SET locked_at = NULL, updated_at = ?
  WHERE table_no = ? AND ${TABLE_PAID_SQL}`;

/** What of an order line is still to pay: ordered, less paid, less voided. */
export function openQuantity(row) {
  return row.quantity - (row.paid_quantity ?? 0) - (row.voided_quantity ?? 0);
}

/** An order line as a void needs it: its order, what is paid and voided, and the dish's names for the kitchen. */
export const VOID_ITEM_SQL = CHECKOUT_ITEMS_SQL.replace("order_items.id IN (?)", "order_items.id = ?");
export const INSERT_VOID_SQL = `INSERT INTO order_item_voids (id, order_item_id, order_id, table_no, quantity, amount_cents, reason, staff_id, staff_name, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/**
 * Takes dishes already sent to the kitchen off a table's bill (退菜 /
 * Storno vor Bezahlung): the guest changed their mind, or the dish went
 * wrong. Nothing is rewritten — the order stays as it was sent, and the void
 * is a record of its own, with its reason and who did it — and the kitchen
 * gets a void ticket, so it stops cooking. Only what is still open (not
 * paid, not voided) may go.
 */
export function planVoid(input, row, { table, staff = null, role, at = now() }) {
  if (!row || row.table_no !== table || row.billed_at || row.status === "cancelled") {
    throw Object.assign(new Error("That dish is not open on this table"), { code: "NOT_FOUND" });
  }
  const reason = String(input?.reason ?? "").trim().slice(0, 200);
  if (!reason) throw new Error("A void says why");
  const open = openQuantity(row);
  const quantity = Number(input?.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > open) throw new Error(`Only ${open} of this dish can be voided`);
  const amountCents = row.unit_price_cents * quantity;
  const staffName = staff?.name ?? null;
  const modifiers = parseJson(row.modifiers_json, []);
  return {
    void: { id: uuid(), orderItemId: row.id, orderId: row.order_id, table, quantity, amountCents, reason, staffId: staff?.id ?? null, staffName, at },
    // The dish, for its portions to go back on today's count (shared/stock.mjs).
    productId: row.product_id,
    printJob: {
      id: uuid(),
      orderId: row.order_id,
      printerRole: row.print_station,
      payloadJson: JSON.stringify({
        kind: "void", orderNo: row.order_no, table, reason,
        items: [{ name: row.product_name, names: { zh: row.name_zh, de: row.name_de, en: row.name_en }, quantity, modifiers: modifiers.map((modifier) => ({ name: modifier.name, names: modifier.names })) }],
        ...(staffName ? { staffName } : {})
      })
    },
    journal: {
      kind: "item.voided",
      ref: row.order_id,
      payload: { orderItemId: row.id, orderNo: row.order_no, table, productId: row.product_id, name: row.product_name, quantity, unitPriceCents: row.unit_price_cents, amountCents, reason, staffName, role }
    }
  };
}

/**
 * 催菜: a reminder ticket to the station cooking a dish already sent, to hurry
 * it. Nothing is written — not the order, the bill, or the stock — it is only a
 * printed nudge, so it carries no journal entry. Only a dish still open (sent,
 * not paid, not voided) can be urged.
 */
export function planUrge(row, { table, staff = null, at = now() }) {
  const open = row && row.table_no === table && !row.billed_at && row.status !== "cancelled" ? openQuantity(row) : 0;
  if (open < 1) throw Object.assign(new Error("That dish is not open on this table"), { code: "NOT_FOUND" });
  const staffName = staff?.name ?? null;
  const modifiers = parseJson(row.modifiers_json, []);
  return {
    printJob: {
      id: uuid(),
      orderId: row.order_id,
      printerRole: row.print_station,
      payloadJson: JSON.stringify({
        kind: "urge", orderNo: row.order_no, table, at,
        items: [{ name: row.product_name, names: { zh: row.name_zh, de: row.name_de, en: row.name_en }, quantity: open, modifiers: modifiers.map((modifier) => ({ name: modifier.name, names: modifier.names })) }],
        ...(staffName ? { staffName } : {})
      })
    }
  };
}

/**
 * 叫起: fire a held (等叫) dish. The dish was written to the order and the bill
 * but never sent to the kitchen; firing prints it now as an ordinary kitchen
 * ticket, carrying its per-dish note. Only a held dish still open (not paid, not
 * voided, not billed) can be fired. Nothing fiscal changes — no receipt, no
 * journal — so it is just a print job, like 催菜.
 */
export function planFire(row, { table, staff = null, at = now() }) {
  const held = row && row.held_at && row.table_no === table && !row.billed_at && row.status !== "cancelled";
  const open = held ? openQuantity(row) : 0;
  if (open < 1) throw Object.assign(new Error("That dish is not held on this table"), { code: "NOT_FOUND" });
  const staffName = staff?.name ?? null;
  const modifiers = parseJson(row.modifiers_json, []);
  return {
    printJob: {
      id: uuid(),
      orderId: row.order_id,
      printerRole: row.print_station,
      payloadJson: JSON.stringify({
        kind: "order", orderNo: row.order_no, table, at,
        items: [{
          name: row.product_name, names: { zh: row.name_zh, de: row.name_de, en: row.name_en }, quantity: open,
          modifiers: modifiers.map((modifier) => ({ name: modifier.name, names: modifier.names })),
          ...(row.item_note ? { note: row.item_note } : {})
        }],
        ...(staffName ? { staffName } : {})
      })
    }
  };
}

/** What the journal keeps of a new order: every line, at its price and rates. */
export function orderJournalPayload(plan) {
  return {
    orderId: plan.order.id,
    orderNo: plan.order.orderNo,
    table: plan.order.table,
    note: plan.order.note,
    totalCents: plan.order.totalCents,
    items: plan.items.map((item) => ({
      orderItemId: item.id,
      productId: item.productId,
      name: item.productName,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      vatPercent: item.vatPercent,
      ...(item.vatSplitJson ? { vatSplit: JSON.parse(item.vatSplitJson) } : {}),
      ...(item.note ? { note: item.note } : {}),
      modifiers: parseJson(item.modifiersJson, []).map((modifier) => modifier.name)
    }))
  };
}

/** The text a journal entry's hash is taken over: the one before it, then itself. */
export function journalText({ seq, at, kind, ref, payloadJson, prevHash }) {
  return [prevHash, seq, at, kind, ref ?? "", payloadJson].join("\n");
}

/**
 * The next journal entry after `last` (null for the first). The hash is the
 * backend's to take (Node's hashes synchronously inside its transaction,
 * the Worker's with Web Crypto), over journalText.
 */
export function journalEntry(last, kind, ref, payload, at = now()) {
  return {
    seq: (last?.seq ?? 0) + 1,
    at,
    kind,
    ref: ref ?? null,
    payloadJson: JSON.stringify(payload),
    prevHash: last?.hash ?? GENESIS_HASH
  };
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Checks a run of journal rows, oldest first: each follows the one before
 * it and its hash is what its content gives. `before` is the row just
 * before the run (null when the run starts at the first entry).
 */
export async function verifyJournal(rows, before = null) {
  let previous = before;
  for (const row of rows) {
    const expectedSeq = previous ? previous.seq + 1 : 1;
    const expectedPrev = previous ? previous.hash : GENESIS_HASH;
    if (row.seq !== expectedSeq || row.prev_hash !== expectedPrev) return { ok: false, brokenAt: row.seq, reason: "chain" };
    const hash = await sha256Hex(journalText({ seq: row.seq, at: row.at, kind: row.kind, ref: row.ref, payloadJson: row.payload_json, prevHash: row.prev_hash }));
    if (hash !== row.hash) return { ok: false, brokenAt: row.seq, reason: "content" };
    previous = row;
  }
  return { ok: true, brokenAt: null, reason: null };
}

export function journalView(row) {
  return { seq: row.seq, at: row.at, kind: row.kind, ref: row.ref, payload: parseJson(row.payload_json, {}), prevHash: row.prev_hash, hash: row.hash };
}

/** Gross cents per rate to the receipt's VAT lines, extracted once per rate. */
function vatGroups(parts) {
  const groups = new Map();
  for (const { percent, cents } of parts) groups.set(percent, (groups.get(percent) || 0) + cents);
  return [...groups].sort(([left], [right]) => left - right).map(([percent, grossCents]) => {
    const netCents = Math.round(grossCents / (1 + percent / 100));
    return { percent, grossCents, netCents, vatCents: grossCents - netCents };
  });
}

function cents(value, what) {
  const amount = Math.round(Number(value) * 100);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`${what} must be more than zero`);
  return amount;
}

function given(value) {
  return value !== undefined && value !== null && value !== "";
}

function voucherCode() {
  // No 0/O or 1/I: read aloud or typed from paper, they get mixed up.
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("").replace(/^(.{5})/, "$1-");
}

export function normalizeVoucherCode(value) {
  return String(value ?? "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/^(.{5})/, "$1-");
}

/**
 * A sale, checked and worked out: its lines, VAT, payments and the rows to
 * write. Throws with a message the cashier can read when something does not
 * add up.
 *
 * - `input.items`: which order lines and how many of each ([{ orderItemId,
 *   quantity }]); a guest paying for their own dishes is a receipt of those
 *   lines, the next guest's is another (split bill).
 * - `input.vouchers`: vouchers sold ([{ amount }]). A value voucher is not a
 *   sale of anything yet (Mehrzweckgutschein): it is on the receipt at 0% and
 *   the VAT is due when it is spent on food or drink.
 * - `input.discountPercent`: a discount on the dishes (not on vouchers), as
 *   one line per receipt that takes it off each VAT rate in proportion —
 *   the pickup discount of a takeaway, or the owner's for a regular.
 * - `input.payments`: [{ type, amount, tendered?, voucherCode?, tip? }],
 *   adding up to the total exactly; cash may be handed over with more
 *   (`tendered`), and the change is worked out.
 * - A payment by cash or card may carry a tip (Trinkgeld, `tip`): the
 *   guest's "make it 50". It is the staff's, not the restaurant's — not in
 *   the total, not in the VAT, not in the takings — so it is kept on the
 *   payment beside its amount, and cash handed over pays for both before
 *   any change.
 *
 * `itemRows` are the order lines named, each with its order's table_no,
 * status and billed_at, and paid_quantity (ORDER_ITEMS_SQL). `voucherRows`
 * are the vouchers paid with, by code.
 */
export function planCheckout(input, { itemRows, voucherRows, memberRows = [], receiptNo, settings, role, staff = null, at = now() }) {
  const byId = new Map(itemRows.map((row) => [String(row.id), row]));
  const requested = Array.isArray(input.items) ? input.items : [];
  const soldVouchers = Array.isArray(input.vouchers) ? input.vouchers : [];
  if (!requested.length && !soldVouchers.length) throw new Error("A receipt needs at least one line");

  const lines = [];
  const receiptItems = [];
  const vatParts = [];
  // The table as its orders were written; compared without case.
  let table = input.table ? String(input.table).trim() : null;
  // 单品折扣/赠菜/单品改价: a discount, a comp or a price change on one dish
  // says why, so the journal keeps the reason next to it (like a void).
  // Whole-bill discountPercent keeps its old behaviour.
  const discountReason = String(input.discountReason ?? "").trim().slice(0, 200);
  if (requested.some((request) => Number(request.discountPercent) > 0 || request.comp === true || given(request.overridePriceCents)) && !discountReason) {
    throw new Error("A dish discount, comp or price change says why");
  }
  // 分品类折扣: a percentage off every dish in a category (营销活动 scope
  // "category"). It is accumulated per category and VAT rate as the lines are
  // read, then taken off as one discount line per category below — but only on
  // lines the cashier has not comped or discounted by hand (those win).
  const categoryDiscounts = normalizeCategoryDiscounts(input.categoryDiscounts);
  const catAccum = new Map();
  const seen = new Set();
  for (const request of requested) {
    const id = String(request.orderItemId ?? "");
    const row = byId.get(id);
    if (!row || seen.has(id)) throw new Error(`Order line ${id} cannot be paid here`);
    seen.add(id);
    if (row.status === "cancelled" || row.billed_at) throw new Error(`Order line ${id} is not open`);
    if (table && String(row.table_no).toUpperCase() !== table.toUpperCase()) throw new Error("A receipt is for one table");
    table = String(row.table_no);
    const quantity = Number(request.quantity);
    const open = openQuantity(row);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > open) throw new Error(`Only ${open} of ${row.product_name} are left to pay`);
    const unitSplit = parseJson(row.vat_split_json, null) ?? [{ percent: row.vat_percent, cents: row.unit_price_cents }];
    // 单品改价: the waiter sets this dish's unit price for this bill (a market
    // price, a haggle). A single-rate dish only — a set menu's mixed rates are
    // not the dish's to re-split. The new price is this line's VAT base, and a
    // later 单品折扣 then comes off it; the list price and reason go to the
    // journal (like a void). An override equal to the menu price is a no-op.
    let unitCents = row.unit_price_cents;
    let effSplit = unitSplit;
    let overridden = false;
    if (given(request.overridePriceCents)) {
      const value = Number(request.overridePriceCents);
      if (!Number.isInteger(value) || value < 0 || value > MAX_OVERRIDE_CENTS) throw new Error("A new price is 0 to 1000 euros");
      if (unitSplit.length !== 1) throw new Error("A set menu's price is not changed per dish");
      if (value !== row.unit_price_cents) {
        unitCents = value;
        effSplit = [{ percent: unitSplit[0].percent, cents: value }];
        overridden = true;
      }
    }
    const split = effSplit.map((part) => ({ percent: part.percent, cents: part.cents * quantity }));
    vatParts.push(...split);
    lines.push({
      kind: "item",
      orderItemId: id,
      productId: row.product_id,
      name: row.product_name,
      ...(row.name_de || row.name_en || row.name_zh ? { names: { zh: row.name_zh || row.product_name, de: row.name_de || row.product_name, en: row.name_en || row.product_name } } : {}),
      modifiers: parseJson(row.modifiers_json, []).map((modifier) => modifier.name),
      quantity,
      unitPriceCents: unitCents,
      totalCents: unitCents * quantity,
      vatSplit: split,
      ...(overridden ? { listPriceCents: row.unit_price_cents, reason: discountReason } : {})
    });
    receiptItems.push({ orderItemId: id, quantity });

    // 赠菜: this dish is comped (free). A negative line of its own (kind
    // "comp") takes its whole price off, at its own VAT rates, so the receipt
    // and the tax split stay exact. A comp is all-or-nothing, so it stands in
    // for a discount on the same line.
    if (request.comp === true) {
      const compSplit = split.map((part) => ({ percent: part.percent, cents: -part.cents })).filter((part) => part.cents !== 0);
      const off = compSplit.reduce((sum, part) => sum + part.cents, 0);
      if (off) {
        vatParts.push(...compSplit);
        lines.push({
          kind: "comp", orderItemId: id, reason: discountReason,
          name: `Gratis · ${row.product_name}`,
          names: {
            zh: `赠 · ${row.name_zh || row.product_name}`,
            de: `Gratis · ${row.name_de || row.product_name}`,
            en: `Comp · ${row.name_en || row.product_name}`
          },
          quantity: 1, unitPriceCents: off, totalCents: off, vatSplit: compSplit
        });
      }
      continue;
    }

    // 单品折扣: a discount scoped to this dish, taken off its own VAT rates so
    // the receipt and the tax split stay exact. It is a negative line of its
    // own (kind "discount"), with the dish it is for and the reason.
    const itemPercent = Number(request.discountPercent ?? 0);
    if (itemPercent > 0) {
      if (!Number.isInteger(itemPercent) || itemPercent > 100) throw new Error("A discount is 0 to 100 percent");
      const itemSplit = split.map((part) => ({ percent: part.percent, cents: -Math.round((part.cents * itemPercent) / 100) })).filter((part) => part.cents !== 0);
      const off = itemSplit.reduce((sum, part) => sum + part.cents, 0);
      if (off) {
        vatParts.push(...itemSplit);
        lines.push({
          kind: "discount", percent: itemPercent, orderItemId: id, reason: discountReason,
          name: `Rabatt ${itemPercent}% · ${row.product_name}`,
          names: {
            zh: `折扣 ${itemPercent}% · ${row.name_zh || row.product_name}`,
            de: `Rabatt ${itemPercent}% · ${row.name_de || row.product_name}`,
            en: `Discount ${itemPercent}% · ${row.name_en || row.product_name}`
          },
          quantity: 1, unitPriceCents: off, totalCents: off, vatSplit: itemSplit
        });
      }
      continue;
    }

    // 分品类折扣: this dish has no hand discount and is not comped, so a
    // category discount may apply. Accumulate its full split under its category.
    const catKey = categoryKey(row.product_category);
    if (categoryDiscounts.has(catKey)) {
      const perRate = catAccum.get(catKey) ?? new Map();
      for (const part of split) perRate.set(part.percent, (perRate.get(part.percent) || 0) + part.cents);
      catAccum.set(catKey, perRate);
    }
  }

  // 分品类折扣: one discount line per category, across the rates it touched, so
  // the receipt reads "Rabatt 10% · Getränke" and the tax split stays exact.
  for (const [key, perRate] of catAccum) {
    const { percent: catPercent, display } = categoryDiscounts.get(key);
    const split = [...perRate].sort(([left], [right]) => left - right)
      .map(([rate, cents]) => ({ percent: rate, cents: -Math.round((cents * catPercent) / 100) }))
      .filter((part) => part.cents !== 0);
    const off = split.reduce((sum, part) => sum + part.cents, 0);
    if (off) {
      vatParts.push(...split);
      lines.push({
        kind: "discount", percent: catPercent, category: display,
        name: `Rabatt ${catPercent}% · ${display}`,
        names: { zh: `折扣 ${catPercent}% · ${display}`, de: `Rabatt ${catPercent}% · ${display}`, en: `Discount ${catPercent}% · ${display}` },
        quantity: 1, unitPriceCents: off, totalCents: off, vatSplit: split
      });
    }
  }

  const percent = Number(input.discountPercent ?? 0);
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error("A discount is 0 to 100 percent");
  if (percent > 0 && lines.length) {
    const byRate = new Map();
    for (const part of vatParts) byRate.set(part.percent, (byRate.get(part.percent) || 0) + part.cents);
    const split = [...byRate].sort(([left], [right]) => left - right)
      .map(([rate, cents]) => ({ percent: rate, cents: -Math.round((cents * percent) / 100) }))
      .filter((part) => part.cents !== 0);
    const off = split.reduce((sum, part) => sum + part.cents, 0);
    if (off) {
      vatParts.push(...split);
      lines.push({ kind: "discount", name: `Rabatt ${percent}%`, names: { zh: `折扣 ${percent}%`, de: `Rabatt ${percent}%`, en: `Discount ${percent}%` }, percent, quantity: 1, unitPriceCents: off, totalCents: off, vatSplit: split });
    }
  }

  // 满减 (whole-bill fixed-amount discount): a euro cut off the dishes, never the
  // vouchers (they are added below at 0%). It is spread across the VAT rates in
  // proportion to what is left at each rate, by the largest-remainder method so
  // the negative line sums to EXACTLY the cut — the tax split stays whole. The
  // cut is capped to the dish subtotal so the dishes never go below zero, and a
  // takeaway/owner 满减 carries no per-dish reason, like the percentage above.
  const amountOff = Number(input.discountCents ?? 0);
  if (!Number.isInteger(amountOff) || amountOff < 0 || amountOff > MAX_AMOUNT_DISCOUNT_CENTS) throw new Error("A discount is 0 to 1000 euros");
  if (amountOff > 0 && lines.length) {
    const byRate = new Map();
    for (const part of vatParts) byRate.set(part.percent, (byRate.get(part.percent) || 0) + part.cents);
    const rates = [...byRate].filter(([, cents]) => cents > 0).sort(([left], [right]) => left - right);
    const subtotal = rates.reduce((sum, [, cents]) => sum + cents, 0);
    const capped = Math.min(amountOff, subtotal);
    if (capped > 0) {
      // Proportional floor per rate, then hand the leftover cents one by one to
      // the rates with the largest fractional part (ties to the earlier rate).
      const shares = rates.map(([rate, cents]) => {
        const raw = (capped * cents) / subtotal;
        const floor = Math.floor(raw);
        return { rate, floor, frac: raw - floor };
      });
      let left = capped - shares.reduce((sum, share) => sum + share.floor, 0);
      for (const share of [...shares].sort((a, b) => b.frac - a.frac || a.rate - b.rate)) {
        if (left <= 0) break;
        share.floor += 1;
        left -= 1;
      }
      const split = shares.map((share) => ({ percent: share.rate, cents: -share.floor })).filter((part) => part.cents !== 0);
      const off = split.reduce((sum, part) => sum + part.cents, 0);
      if (off) {
        vatParts.push(...split);
        const euros = (capped / 100).toFixed(2);
        lines.push({ kind: "discount", name: `Rabatt €${euros}`, names: { zh: `满减 €${euros}`, de: `Rabatt €${euros}`, en: `Discount €${euros}` }, amountCents: capped, quantity: 1, unitPriceCents: off, totalCents: off, vatSplit: split });
      }
    }
  }

  const vouchers = [];
  for (const sold of soldVouchers) {
    const valueCents = cents(sold.amount, "A voucher");
    if (valueCents > MAX_VOUCHER_CENTS) throw new Error("A voucher is at most 1000 euros");
    const code = voucherCode();
    vouchers.push({ code, valueCents });
    vatParts.push({ percent: 0, cents: valueCents });
    lines.push({ kind: "voucher", code, name: "Gutschein", names: { zh: "代金券", de: "Gutschein", en: "Voucher" }, quantity: 1, unitPriceCents: valueCents, totalCents: valueCents, vatSplit: [{ percent: 0, cents: valueCents }] });
  }

  const totalCents = lines.reduce((sum, line) => sum + line.totalCents, 0);
  const payments = [];
  const voucherDebits = new Map();
  const balanceDebits = new Map();
  const available = new Map(voucherRows.map((row) => [row.code, row]));
  const members = new Map(memberRows.map((row) => [String(row.id), row]));
  for (const payment of Array.isArray(input.payments) ? input.payments : []) {
    const type = String(payment.type);
    if (!PAYMENT_TYPES.includes(type)) throw new Error("Payment is cash, card, voucher or balance");
    const amountCents = cents(payment.amount, "A payment");
    const entry = { type, amountCents };
    const tipCents = given(payment.tip) ? Math.round(Number(payment.tip) * 100) : 0;
    if (!Number.isFinite(tipCents) || tipCents < 0 || tipCents > MAX_TIP_CENTS) throw new Error("A tip is 0 to 500 euros");
    if (tipCents) {
      if (type === "voucher" || type === "balance") throw new Error("A tip is paid in cash or by card");
      entry.tipCents = tipCents;
    }
    if (type === "cash" && given(payment.tendered)) {
      const tenderedCents = cents(payment.tendered, "The cash handed over");
      if (tenderedCents < amountCents + tipCents) throw new Error("Less cash was handed over than it pays");
      entry.tenderedCents = tenderedCents;
      entry.changeCents = tenderedCents - amountCents - tipCents;
    }
    if (type === "voucher") {
      if (vouchers.length) throw new Error("A voucher cannot pay for a voucher");
      const code = normalizeVoucherCode(payment.voucherCode);
      const voucher = available.get(code);
      if (!voucher || voucher.voided_at) throw new Error(`No voucher ${code || "without a code"}`);
      const debit = (voucherDebits.get(code) || 0) + amountCents;
      if (debit > voucher.balance_cents) throw new Error(`Voucher ${code} has ${(voucher.balance_cents / 100).toFixed(2)} left`);
      voucherDebits.set(code, debit);
      entry.voucherCode = code;
    }
    // A member's stored value (会员储值), spent like a voucher but kept against
    // the member's own balance, not a code: a top-up is never bought with it.
    if (type === "balance") {
      if (vouchers.length) throw new Error("A voucher cannot be bought with balance");
      const memberId = String(payment.memberId ?? "");
      const member = members.get(memberId);
      if (!member) throw new Error("No member for this balance payment");
      const debit = (balanceDebits.get(memberId) || 0) + amountCents;
      if (debit > member.balance_cents) throw new Error(`The member has ${(member.balance_cents / 100).toFixed(2)} left`);
      balanceDebits.set(memberId, debit);
      entry.memberId = memberId;
    }
    payments.push(entry);
  }
  const paidCents = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  if (paidCents !== totalCents) throw new Error(`The payments add up to ${(paidCents / 100).toFixed(2)}, the receipt to ${(totalCents / 100).toFixed(2)}`);

  const receipt = {
    id: uuid(),
    receiptNo,
    clientRequestId: String(input.clientRequestId || uuid()),
    cashRegisterId: settings.cashRegisterId,
    type: "sale",
    table,
    lines,
    vat: vatGroups(vatParts),
    totalCents,
    payments,
    refersTo: null,
    staffRole: role,
    staffId: staff?.id ?? null,
    staffName: staff?.name ?? null,
    createdAt: at
  };
  return {
    receipt, receiptItems, vouchers,
    voucherDebits: [...voucherDebits].map(([code, amountCents]) => ({ code, amountCents })),
    balanceDebits: [...balanceDebits].map(([memberId, amountCents]) => ({ memberId, amountCents }))
  };
}

/**
 * A member putting money in (会员储值充值): a receipt of its own with a single
 * 0% line, paid in cash or by card. Under Austrian law a top-up is the sale
 * of a multi-purpose voucher (Mehrzweckgutschein): no tax is due until the
 * balance is spent on food or drink, so the line is at 0% and nothing is a
 * sale yet. The house's bonus (充值赠送) is not paid for and not on the
 * receipt — it is only added to the balance, so `credit` carries both.
 */
export function planTopUp(input, { member, receiptNo, settings, membership, role, staff = null, at = now() }) {
  if (!member) throw Object.assign(new Error("No such member"), { code: "NOT_FOUND" });
  if (!membership?.enabled) throw new Error("Member top-up is switched off");
  const principalCents = cents(input.amount, "A top-up");
  if (principalCents > MAX_TOPUP_CENTS) throw new Error("A top-up amount is too large");
  // Why this credit is booked (必填, server-enforced) and who booked it: both
  // land on the member's balance ledger so no untraceable free credit is possible.
  const reason = normalizeTopUpReason(input.reason);
  const operator = staff?.name || role || "";
  const bonusCents = bonusForTopUp(membership, principalCents);
  const line = {
    kind: "topup", memberId: String(member.id), memberName: member.name || "", bonusCents,
    name: "Guthaben-Aufladung", names: { zh: "会员储值充值", de: "Guthaben-Aufladung", en: "Member top-up" },
    quantity: 1, unitPriceCents: principalCents, totalCents: principalCents, vatSplit: [{ percent: 0, cents: principalCents }]
  };
  const payments = [];
  for (const payment of Array.isArray(input.payments) ? input.payments : []) {
    const type = String(payment.type);
    if (type !== "cash" && type !== "card") throw new Error("A top-up is paid in cash or by card");
    const amountCents = cents(payment.amount, "A payment");
    const entry = { type, amountCents };
    if (type === "cash" && given(payment.tendered)) {
      const tenderedCents = cents(payment.tendered, "The cash handed over");
      if (tenderedCents < amountCents) throw new Error("Less cash was handed over than it pays");
      entry.tenderedCents = tenderedCents;
      entry.changeCents = tenderedCents - amountCents;
    }
    payments.push(entry);
  }
  const paidCents = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  if (paidCents !== principalCents) throw new Error(`The payments add up to ${(paidCents / 100).toFixed(2)}, the top-up to ${(principalCents / 100).toFixed(2)}`);
  const receipt = {
    id: uuid(),
    receiptNo,
    clientRequestId: String(input.clientRequestId || uuid()),
    cashRegisterId: settings.cashRegisterId,
    type: "sale",
    table: null,
    lines: [line],
    vat: vatGroups([{ percent: 0, cents: principalCents }]),
    totalCents: principalCents,
    payments,
    refersTo: null,
    staffRole: role,
    staffId: staff?.id ?? null,
    staffName: staff?.name ?? null,
    createdAt: at
  };
  return { receipt, credit: { memberId: String(member.id), principalCents, bonusCents, reason, operator } };
}

/**
 * The storno of a receipt: the same lines, VAT and payments negated, under
 * a number of its own, referring to the original. Its order lines are open
 * again (ORDER_ITEMS_SQL), to be paid on a new receipt or cancelled; the
 * vouchers it spent get their money back; vouchers it sold are voided, which
 * only an unspent voucher can be.
 */
export function planStorno(original, { receiptNo, reason, soldVoucherRows, role, staff = null, at = now() }) {
  if (original.type !== "sale") throw new Error("Only a sale can be cancelled");
  const text = String(reason ?? "").trim();
  if (!text) throw new Error("A storno needs a reason");
  for (const voucher of soldVoucherRows) {
    if (voucher.voided_at || voucher.balance_cents !== voucher.value_cents) throw new Error(`Voucher ${voucher.code} has been used and cannot be taken back`);
  }
  const lines = parseJson(original.lines_json, []).map((line) => ({
    ...line,
    quantity: -line.quantity,
    totalCents: -line.totalCents,
    vatSplit: line.vatSplit.map((part) => ({ percent: part.percent, cents: -part.cents }))
  }));
  const payments = parseJson(original.payments_json, []).map((payment) => ({
    type: payment.type,
    amountCents: -payment.amountCents,
    ...(payment.voucherCode ? { voucherCode: payment.voucherCode } : {}),
    ...(payment.memberId ? { memberId: payment.memberId } : {}),
    // The tip goes back with the sale: the guest who is refunded is refunded the tip too.
    ...(payment.tipCents ? { tipCents: -payment.tipCents } : {})
  }));
  const receipt = {
    id: uuid(),
    receiptNo,
    clientRequestId: uuid(),
    cashRegisterId: original.cash_register_id,
    type: "storno",
    table: original.table_no,
    lines,
    vat: parseJson(original.vat_json, []).map((group) => ({ percent: group.percent, grossCents: -group.grossCents, netCents: -group.netCents, vatCents: -group.vatCents })),
    totalCents: -original.total_cents,
    payments,
    refersTo: original.id,
    reason: text,
    staffRole: role,
    staffId: staff?.id ?? null,
    staffName: staff?.name ?? null,
    createdAt: at
  };
  const refunds = payments.filter((payment) => payment.type === "voucher").map((payment) => ({ code: payment.voucherCode, amountCents: -payment.amountCents }));
  // A bill paid from a balance, cancelled: the money goes back to the member.
  const balanceRefunds = payments.filter((payment) => payment.type === "balance").map((payment) => ({ memberId: payment.memberId, amountCents: -payment.amountCents }));
  // A top-up cancelled: the money and the bonus it gave are taken back (the
  // original line, not the negated one, carries both). The batch is refused
  // if the member has already spent below that (CHECK balance_cents >= 0).
  const balanceReversals = parseJson(original.lines_json, [])
    .filter((line) => line.kind === "topup")
    .map((line) => ({ memberId: line.memberId, amountCents: line.totalCents + (line.bonusCents || 0) }));
  return { receipt, refunds, voided: soldVoucherRows.map((voucher) => voucher.code), balanceRefunds, balanceReversals };
}

/** A receipt as the rows store it. */
export function receiptRow(receipt) {
  return [
    receipt.id, receipt.receiptNo, receipt.clientRequestId, receipt.cashRegisterId, receipt.type, receipt.table,
    JSON.stringify(receipt.lines), JSON.stringify(receipt.vat), receipt.totalCents, JSON.stringify(receipt.payments),
    receipt.refersTo, receipt.reason ?? null, receipt.staffRole, receipt.createdAt, receipt.staffId ?? null, receipt.staffName ?? null
  ];
}
export const INSERT_RECEIPT_SQL = `INSERT INTO receipts (id, receipt_no, client_request_id, cash_register_id, type, table_no,
  lines_json, vat_json, total_cents, payments_json, refers_to, reason, staff_role, created_at, staff_id, staff_name)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
export const INSERT_JOURNAL_SQL = "INSERT INTO journal (tenant_id, seq, at, kind, ref, payload_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

/** A receipt as the console and the printer read it. */
export function receiptView(row, { cancelledBy = null, referredNo = null, orderNos = [] } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    receiptNo: row.receipt_no,
    cashRegisterId: row.cash_register_id,
    type: row.type,
    table: row.table_no,
    lines: parseJson(row.lines_json, []),
    vat: parseJson(row.vat_json, []),
    totalCents: row.total_cents,
    payments: parseJson(row.payments_json, []),
    refersTo: row.refers_to,
    refersToNo: referredNo,
    /** The kitchen order numbers the lines came from (what a guest was told). */
    orderNos,
    reason: row.reason,
    cancelledBy,
    fiscalStatus: row.fiscal_status,
    // What the signer answered (QR data, its receipt number…), only where there is something: a receipt without a signer reads as before.
    ...(row.fiscal_json ? { fiscal: parseJson(row.fiscal_json, null) } : {}),
    staffRole: row.staff_role,
    staffId: row.staff_id ?? null,
    staffName: row.staff_name ?? null,
    createdAt: row.created_at
  };
}

/**
 * A planned receipt as receiptView shows it once written. The journal entry
 * and the print job are made from this, inside the same write, so both
 * backends journal exactly the same thing.
 */
export function plannedReceiptView(receipt, referredNo = null) {
  const [id, receiptNo, , cashRegisterId, type, table, linesJson, vatJson, totalCents, paymentsJson, refersTo, reason, staffRole, createdAt, staffId, staffName] = receiptRow(receipt);
  return receiptView({
    id, receipt_no: receiptNo, cash_register_id: cashRegisterId, type, table_no: table, lines_json: linesJson, vat_json: vatJson,
    total_cents: totalCents, payments_json: paymentsJson, refers_to: refersTo, reason, staff_role: staffRole, created_at: createdAt,
    staff_id: staffId, staff_name: staffName, fiscal_status: "unsigned"
  }, { referredNo });
}

/** Who issues the receipts, as printed at their head. */
export function companyOf(settings) {
  return { name: settings.companyName || settings.restaurantName, address: settings.companyAddress, uid: settings.companyUid };
}

/** What goes to the front printer for a receipt. */
/** `copy`: a receipt printed again (Belegkopie), marked so on paper. */
export function receiptPrintPayload(view, settings, { copy = false, memberBalance = null } = {}) {
  // memberBalance (print only, not the journal): { afterCents, bonusCents? } of the member the
  // receipt moved stored value for, so the paper shows what is left.
  return { kind: "receipt", company: companyOf(settings), receipt: view, ...(copy ? { copy: true } : {}), ...(memberBalance ? { memberBalance } : {}) };
}

/** What goes to the front printer for a day's closing. */
export function closingPrintPayload(view, settings) {
  return { kind: "closing", company: companyOf(settings), cashRegisterId: settings.cashRegisterId, closing: view };
}

/**
 * The day's closing (Z report) over the receipts since the last one: how
 * many, the number range, the takings per VAT rate and per payment type,
 * vouchers sold, and the cash that should be in the drawer. Stornos count
 * negative, so a cancelled sale adds up to nothing. Tips are beside the
 * takings, per way paid: the staff's money, not the restaurant's.
 */
export function closingTotals(rows) {
  const vatParts = [];
  const payments = Object.fromEntries(PAYMENT_TYPES.map((type) => [type, 0]));
  const tips = { cash: 0, card: 0 };
  let grossCents = 0;
  let vouchersSoldCents = 0;
  let topUpsSoldCents = 0;
  let discountCents = 0;
  let sales = 0;
  let stornos = 0;
  for (const row of rows) {
    if (row.type === "storno") stornos += 1; else sales += 1;
    grossCents += row.total_cents;
    for (const group of parseJson(row.vat_json, [])) vatParts.push({ percent: group.percent, cents: group.grossCents });
    for (const payment of parseJson(row.payments_json, [])) {
      payments[payment.type] += payment.amountCents;
      if (payment.tipCents && payment.type in tips) tips[payment.type] += payment.tipCents;
    }
    for (const line of parseJson(row.lines_json, [])) {
      if (line.kind === "voucher") vouchersSoldCents += line.totalCents;
      if (line.kind === "topup") topUpsSoldCents += line.totalCents;
      if (line.kind === "discount") discountCents += line.totalCents;
    }
  }
  const numbers = rows.map((row) => row.receipt_no);
  return {
    sales,
    stornos,
    firstReceiptNo: numbers.length ? Math.min(...numbers) : null,
    lastReceiptNo: numbers.length ? Math.max(...numbers) : null,
    grossCents,
    vat: vatGroups(vatParts).filter((group) => group.grossCents !== 0),
    payments,
    vouchersSoldCents,
    topUpsSoldCents,
    discountCents,
    cashCents: payments.cash,
    tips,
    tipsCents: tips.cash + tips.card
  };
}

export function closingView(row) {
  if (!row) return null;
  return { id: row.id, closingNo: row.closing_no, totals: parseJson(row.totals_json, {}), createdAt: row.created_at };
}
