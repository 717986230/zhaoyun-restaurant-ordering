/**
 * 顾客自助单待店员确认. A guest's own order that is large is not sent to the
 * kitchen on its own: it waits for a waiter, who confirms it (it is then placed
 * exactly as the guest sent it) or turns it down. The numbers below are the
 * whole rule: change them here and nowhere else.
 */
import { normalizeTableNo } from "./orders.mjs";

export const APPROVAL_RULES = Object.freeze({
  /** The same dish more than this many times in one order (food only, drinks do not count). */
  dishQuantityOver: 4,
  /** A table's self-service orders since the last confirmation, over its seats' limit, in cents. */
  tableTotalOverCents: Object.freeze({ 2: 15_000, 4: 25_000, 6: 35_000, 8: 45_000 }),
  /** A table with no seat count on file is taken as this many. */
  fallbackSeats: 4,
});

export const APPROVAL_REASONS = ["dish", "table"];

/** The limit for a table of `seats` seats: the smallest listed size that holds them, the largest for a bigger one. */
export function tableLimitCents(seats) {
  const sizes = Object.keys(APPROVAL_RULES.tableTotalOverCents).map(Number).sort((a, b) => a - b);
  const wanted = Number(seats) > 0 ? Number(seats) : APPROVAL_RULES.fallbackSeats;
  const size = sizes.find((candidate) => candidate >= wanted) ?? sizes[sizes.length - 1];
  return APPROVAL_RULES.tableTotalOverCents[size];
}

/**
 * Seats of a table by its number, from the reservation table list (the only
 * place the restaurant keeps them); a table not listed has none on file.
 */
export function seatsOfTable(reservationSettings, table) {
  const key = normalizeTableNo(table);
  const found = (reservationSettings?.tables ?? []).find((entry) => normalizeTableNo(entry.table) === key);
  return found ? Number(found.seats) || null : null;
}

/**
 * Per dish, how many of it the order holds, however it is split over lines or
 * noted. Drinks do not count (the product's own `kind`), and nor do the dishes
 * inside a set: the set is the dish. A reward dish is a dish.
 * `lines`: [{ productId, productName, quantity }]; `kindOf`: productId -> kind.
 */
export function dishQuantities(lines, kindOf) {
  const totals = new Map();
  for (const line of lines) {
    if (kindOf(line.productId) === "drink") continue;
    const entry = totals.get(line.productId) ?? { productId: line.productId, name: line.productName, quantity: 0 };
    entry.quantity += line.quantity;
    totals.set(line.productId, entry);
  }
  return [...totals.values()];
}

/**
 * Why this order must wait for a waiter, or null. `tableSoFarCents`: what the
 * table's self-service orders (placed since the last confirmation, and still
 * waiting) already come to; `limitCents`: this table's limit.
 */
export function approvalReason({ lines, kindOf, totalCents, tableSoFarCents, limitCents }) {
  const many = dishQuantities(lines, kindOf).filter((dish) => dish.quantity > APPROVAL_RULES.dishQuantityOver);
  if (many.length) {
    const worst = many.reduce((max, dish) => (dish.quantity > max.quantity ? dish : max), many[0]);
    return { reason: "dish", detail: { dish: worst.name, dishId: worst.productId, quantity: worst.quantity, limit: APPROVAL_RULES.dishQuantityOver } };
  }
  if (limitCents != null && tableSoFarCents + totalCents > limitCents) {
    return { reason: "table", detail: { tableTotalCents: tableSoFarCents + totalCents, limitCents } };
  }
  return null;
}

/** What the guest's phone and the waiter's tablet see of one waiting order. */
export function approvalView(row, extra = {}) {
  let detail = {};
  let input = {};
  try { detail = JSON.parse(row.detail_json ?? "{}"); } catch { /* shown without it */ }
  try { input = JSON.parse(row.input_json ?? "{}"); } catch { /* shown without it */ }
  return {
    id: row.id,
    clientRequestId: row.client_request_id,
    table: row.channel === "pickup" ? "" : row.table_no,
    channel: row.channel,
    reason: row.reason,
    detail,
    totalCents: row.total_cents,
    status: row.status,
    createdAt: row.created_at,
    decidedAt: row.decided_at ?? null,
    orderId: row.order_id ?? null,
    ...extra,
    guestName: typeof detail.guestName === "string" ? detail.guestName : "",
    items: Array.isArray(detail.items) ? detail.items : [],
    note: typeof input.note === "string" ? input.note : "",
  };
}

/** Parameters: tenant, request id. */
export const APPROVAL_BY_REQUEST_SQL = "SELECT * FROM guest_order_approvals WHERE tenant_id = ? AND client_request_id = ?";
/** Parameters: tenant, id. */
export const APPROVAL_BY_ID_SQL = "SELECT * FROM guest_order_approvals WHERE tenant_id = ? AND id = ?";
/** Parameters: tenant. Oldest first: the waiter works through them in order. */
export const PENDING_APPROVALS_SQL = "SELECT * FROM guest_order_approvals WHERE tenant_id = ? AND status = 'pending' ORDER BY created_at";
/** Parameters: tenant, table. */
export const PENDING_APPROVALS_FOR_TABLE_SQL = "SELECT COUNT(*) AS n FROM guest_order_approvals WHERE tenant_id = ? AND table_no = ? AND status = 'pending'";
/** Parameters: tenant, request ids (IN). */
export const APPROVALS_BY_REQUEST_IN_SQL = "SELECT * FROM guest_order_approvals WHERE tenant_id = ? AND client_request_id IN (?)";
/** Parameters: tenant, table. The last order a waiter let through: what the table's total counts from. */
export const LAST_APPROVED_ORDER_SQL = `SELECT MAX(orders.created_at) AS at FROM guest_order_approvals AS a
  JOIN orders ON orders.id = a.order_id WHERE a.tenant_id = ? AND a.table_no = ? AND a.status = 'approved'`;
/** Parameters: tenant, table, after. The table's unpaid self-service orders (and the ones waiting), from that point. */
export const TABLE_SELF_SERVICE_TOTAL_SQL = `SELECT COALESCE(SUM(orders.total_cents), 0) AS cents FROM guest_orders AS go
  JOIN orders ON orders.id = go.order_id
  WHERE go.tenant_id = ? AND go.channel = 'dine-in' AND go.table_no = ? AND orders.billed_at IS NULL AND orders.status <> 'cancelled' AND orders.created_at > ?`;
/** Parameters: tenant, table, after. */
export const TABLE_PENDING_TOTAL_SQL = `SELECT COALESCE(SUM(total_cents), 0) AS cents FROM guest_order_approvals
  WHERE tenant_id = ? AND channel = 'dine-in' AND table_no = ? AND status = 'pending' AND created_at > ?`;
