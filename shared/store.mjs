/**
 * The store: every read and write the API makes, over any SQLite — the one
 * implementation both backends run (the Node server over node:sqlite, the
 * Worker over D1).
 *
 * Every decision — what a product row means, what an order costs, which
 * status may follow which — comes from the rule modules next to this one.
 * What lives here is reading the rows those rules need and writing the rows
 * they plan, through `driver` (server/sqlite-driver.mjs, workers/d1-driver.mjs):
 *
 *   first(sql, ...params) → row | null
 *   all(sql, ...params)   → rows
 *   run(sql, ...params)   → rows changed
 *   batch([[sql, params], …]) → rows changed by each, all or nothing
 *
 * D1 has no interactive transaction, so nothing here relies on one. What a
 * transaction would give — nothing changes between a read and the write that
 * depends on it — the journal gives: every order, receipt and closing writes
 * the next journal entry, whose number is the primary key, and reads the last
 * one before anything else. Two writes that read the same state both claim
 * the same number; the second batch fails whole, and `retrying` works it out
 * again from what is there now. The same holds on node:sqlite, where batch
 * is a BEGIN IMMEDIATE … COMMIT.
 */
import { bool, boundedLimit, now, parseJson, uuid } from "./core.mjs";
import {
  APPROVAL_BY_ID_SQL, APPROVAL_BY_REQUEST_SQL, APPROVALS_BY_REQUEST_IN_SQL, LAST_APPROVED_ORDER_SQL, PENDING_APPROVALS_FOR_TABLE_SQL,
  PENDING_APPROVALS_SQL, TABLE_PENDING_TOTAL_SQL, TABLE_SELF_SERVICE_TOTAL_SQL, approvalReason, approvalView, seatsOfTable, tableLimitCents,
} from "./guest-approval.mjs";
import {
  ACCOUNT_TOKEN_TTL_MS,
  DEFAULT_TENANT_ID,
  DEFAULT_TENANT_SLUG,
  normalizeTenantConfig,
  normalizeTenantName,
  normalizeTenantSlug,
  tenantView,
} from "./tenant.mjs";
import { normalizeSigningConfig, signReceipt, signingConfigOf, signingEnabled, signingStatus } from "./signing.mjs";
import { exportDep7 as fiskalyExportDep7 } from "./fiskaly.mjs";
import { ADMIN_PASSWORD_MIN } from "./password-rules.mjs";
import { assertPassword, auditView, hashPassword, hashSessionToken, newSessionToken, PASSWORD_ITERATIONS, verifyPassword } from "./auth.mjs";
import { bundleComponentIds, duplicateInput, mapProduct, normalizeProduct, normalizeVatPercent } from "./products.mjs";
import { normalizeCategoryName, normalizeSettingsInput, renamedCategorySettings, settingsView } from "./settings.mjs";
import {
  assertOrderTransition, assertRequestTransition, billView, normalizeTableNo, OPEN_TABLE_ORDERS_SQL, ORDER_BY_ID_SQL, ORDER_BY_REQUEST_SQL, orderProductIds, orderView, planOrder, RECENT_ORDERS_SQL, serviceRequestView, tablesOverviewView, tableView
} from "./orders.mjs";
import { discoveredPrinterView, normalizeBridgeReport, normalizePrinter, PRINT_STATIONS, planPrintFailure, planTestPrint, printBridgeView, printerView, printJobView } from "./printing.mjs";
import {
  CHECKOUT_ITEMS_SQL, closingPrintPayload, closingTotals, closingView, companyOf, INSERT_JOURNAL_SQL,
  journalEntry, journalText, journalView, normalizeVoucherCode,
  ORDER_ITEMS_SQL, ORDER_PAID_SQL, orderJournalPayload, planCheckout, plannedReceiptView, planStorno, planTopUp, receiptPrintPayload,
  receiptRow, receiptView, REOPEN_ORDERS_SQL, sha256Hex, verifyJournal, VOID_ITEM_SQL, planVoid, planUrge, planFire
} from "./register.mjs";
import {
  assertClaim, claimView, CLAIM_TTL_MS, holdsClaim, CLAIM_UPSERT_SQL, CLAIM_WITH_META_SQL, CLAIM_META_UPSERT_SQL, LIVE_CLAIMS_SQL, deviceView, isTakeaway, NEXT_PICKUP_SQL, normalizeDeviceName,
  normalizeStaffInput, OPEN_STAFF_RECEIPTS_SQL, POS_SESSION_TTL_MS, LIVE_POS_SESSIONS_SQL, OPEN_STAFF_VOIDS_SQL, staffActivityView, settlementTotals, settlementView, staffView, TAKEAWAY_PREFIX
} from "./pos.mjs";
import {
  ACCOUNT_BY_ID_SQL, ACCOUNT_BY_LOGIN_SQL, ACCOUNT_COUNT_SQL, ACCOUNT_SESSION_SQL, ACCOUNT_TOKEN_SQL, ACCOUNT_SESSION_TTL_MS, accountView,
  ADMIN_ROLE, DELETE_ACCOUNT_SESSION_SQL,
  DELETE_ACCOUNT_SESSIONS_SQL, INSERT_ACCOUNT_SQL,
  INSERT_ACCOUNT_TOKEN_SQL, INSERT_TENANT_SQL, INSERT_TENANT_TOKEN_SQL, LIST_TENANTS_SQL, MIGRATED_LOGIN,
  normalizeAccountEmail, normalizeAccountName, normalizeLogin,
  normalizeRegistration, ownerAccountView, ACCOUNTS_BY_TENANT_SQL, OWNER_ACCOUNT_SQL, TENANT_SHOP_ADMIN_COUNT_SQL, DELETE_UNUSED_INVITES_SQL, OWNER_ROLE, REGISTER_ACCOUNT_SQL, storedPassword, TENANT_BY_ID_SQL,
  TENANT_BY_SLUG_SQL, TENANT_TOKEN_SQL, UPDATE_ACCOUNT_SQL, USE_ACCOUNT_TOKEN_SQL
} from "./account.mjs";
import {
  customerView, earnPointsStatements, isOverdrawn, isPhoneLogin,
  refundBalanceStatements, refundPointsStatements, reverseBalanceStatements,
  pointsShares, reversePointsStatements, spendBalanceStatements, topUpBalanceStatements, welcomePointsStatements
} from "./customer.mjs";
import { createCustomerStore } from "./customer-store.mjs";
import { createDeliveryStore } from "./delivery-store.mjs";
import { LIVE_TICKET_MS, liveTicketValid, signLiveTicket } from "./live.mjs";
import {
  CLOSE_DRAWER_SQL, countedOf, DRAWER_MOVEMENTS_SQL, DRAWER_RECEIPTS_SQL, drawerPrintPayload, drawerTotals, drawerView, floatOf, INSERT_DRAWER_SQL,
  INSERT_MOVEMENT_SQL, movementView, OPEN_DRAWER_SQL, planMovement
} from "./drawer.mjs";
import { assertStock, normalizeStockInput, restaurantDay, RETURN_STOCK_SQL, setStockStatement, stockDemand, stockView, takeStockStatements } from "./stock.mjs";
import { normalizePromotion, promotionView } from "./promotions.mjs";
import { matchesSegment, normalizeSegment } from "./segments.mjs";
import { ACCOUNTING_KINDS, accountingCsv, accountingFileName } from "./accounting-export.mjs";
import { normalizeShift, shiftView } from "./roster.mjs";
import { createReservationStore } from "./reservation-store.mjs";
import { createWaitlistStore } from "./waitlist-store.mjs";
import { appIconsView } from "./app-icons.mjs";
import {
  MEMBER_BALANCE_LEDGER_SQL, MEMBER_NEW_SQL, MEMBER_POINTS_LEDGER_SQL, MEMBER_TOP_BALANCE_SQL, MEMBER_TOP_POINTS_SQL,
  memberReport, REPORT_RECEIPTS_SQL, reportRange, salesReport
} from "./reports.mjs";
import {
  CLOSE_TABLE_SESSION_SQL, closePaidTableStatements, guestOrderError, LAST_CUSTOMER_PICKUP_SQL, LAST_TABLE_GUEST_ORDER_SQL, LIVE_TABLE_SESSIONS_SQL,
  moveTableSessionStatements, NEXT_GUEST_PICKUP_SQL, OPEN_PICKUPS_SQL, openTableStatements, pickupDayStart, planGuestOrder, TABLE_SESSION_SQL, tableSessionView
} from "./ordering.mjs";

// A salt for nobody: signing in against an account that does not exist costs
// the same PBKDF2 work as a wrong password, so timing says nothing.
const ABSENT_PASSWORD_SALT = "AAAAAAAAAAAAAAAAAAAAAA==";

const PRODUCT_COLUMNS = [
  "id", "tenant_id", "sku", "kind", "category", "name_zh", "name_de", "name_en", "description", "price_cents",
  "allergens_json", "prep_time", "portion", "level", "ingredients", "art", "pattern", "tag_color", "available",
  "published", "sort_order", "print_station", "print_printer_id", "modifiers_json", "vat_percent", "bundle_items_json", "created_at", "updated_at"
];

export const PRODUCT_INSERT_SQL = `INSERT INTO products (${PRODUCT_COLUMNS.join(", ")}) VALUES (${PRODUCT_COLUMNS.map(() => "?").join(", ")})`;

/** A normalized product (normalizeProduct) as PRODUCT_INSERT_SQL's parameters. */
export function productInsertParams(product, timestamp, tenantId = DEFAULT_TENANT_ID) {
  return [
    product.id, tenantId, product.sku, product.kind, product.category, product.nameZh,
    product.nameDe, product.nameEn, product.description, product.priceCents,
    product.allergensJson, product.prepTime, product.portion, product.level,
    product.ingredients, product.art, product.pattern, product.tagColor, product.available,
    product.published, product.sortOrder, product.printStation, product.printPrinterId, product.modifiersJson, product.vatPercent, product.bundleItemsJson, timestamp, timestamp
  ];
}

/** One statement for a batch. */
const sql = (text, ...params) => [text, params];

/** The printers, with what the print bridge last found at each. */
const PRINTERS_WITH_STATUS_SQL = `SELECT printer_profiles.*, printer_status.ok AS status_ok, printer_status.error AS status_error,
    printer_status.checked_at AS status_checked_at, printer_status.bridge_id AS status_bridge_id
  FROM printer_profiles LEFT JOIN printer_status ON printer_status.printer_id = printer_profiles.id
  WHERE printer_profiles.tenant_id = ?
  ORDER BY printer_profiles.role, printer_profiles.name`;

/**
 * A read cache shared by every store built for one deployment, kept alive by
 * the host across requests (the Worker passes one module-level cache into
 * every `createStore`; the Node server's single store carries its own). It
 * holds only the menu's heavy, rarely-changing reads — the dishes' rows and
 * pictures, the settings, the tenant list — never a dish's stock, which is
 * read fresh every time so what is left today is never stale.
 *
 * Freshness: every write a store makes bumps a per-tenant version (detected
 * from the SQL, so no write path can forget to), which drops that tenant's
 * cached menu and settings at once in the same process — the contract's
 * write-then-read holds. Across the Worker's many isolates a write bumps only
 * its own isolate's version, so a short TTL bounds how long another isolate
 * may serve the old menu (a catalogue change a guest's live channel already
 * tells them to refetch).
 */
export function createMenuCache() {
  return { settings: new Map(), catalog: new Map(), versions: new Map(), dyn: new Map(), tenants: null };
}
// How long a cached read may outlive a write made in another isolate.
const MENU_CACHE_TTL_MS = 10_000;
const TENANTS_CACHE_TTL_MS = 60_000;

export function createStore(driver, options = {}) {
  const cache = options.cache ?? createMenuCache();
  const { first, all } = driver;
  const menuVersion = () => cache.versions.get(tenantId) ?? 0;
  const dynVersion = () => cache.dyn.get(tenantId) ?? 0;
  /**
   * The current tenant's cache stamp, in memory and synchronous (no query):
   * `menu` moves when the dishes/pictures/settings change, `dyn` when the
   * stock or the sales do. The HTTP layer caches the whole built /api/catalog
   * body against this stamp (plus the restaurant day, for the midnight reset).
   */
  const menuStamp = () => ({ menu: menuVersion(), dyn: dynVersion() });
  /**
   * A write touching the menu, the settings or the tenant list drops the
   * matching cache. Reads (`first`/`all`) never pass through here. Two kinds:
   * the dishes/pictures/settings (`menu` version — the cached rows) and the
   * stock/sales (`dyn` version — product_stock, orders and their items, which
   * move what is left today and the best-seller suggestions). The cached rows
   * deliberately do NOT move on stock/sales, so `listProducts` keeps serving
   * them and only re-reads the live stock.
   */
  function noteWrite(text) {
    if (typeof text !== "string" || !/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(text)) return;
    if (/\b(products|product_media|restaurant_settings|app_settings)\b/i.test(text)) {
      cache.versions.set(tenantId, menuVersion() + 1);
    }
    if (/\b(product_stock|orders|order_items|order_item_voids)\b/i.test(text)) {
      cache.dyn.set(tenantId, dynVersion() + 1);
    }
    if (/\btenants\b/i.test(text)) cache.tenants = null;
  }
  const run = (text, ...params) => { noteWrite(text); return driver.run(text, ...params); };
  const batch = (list) => { for (const [text] of list) noteWrite(text); return driver.batch(list); };

  /**
   * The tenant this store reads and writes: `options.tenantId`, or the
   * default tenant when none is named — the one all data predating tenants
   * lives under, so a store built without a tenant keeps working exactly as
   * before (fail-closed, the same rule the sub-stores' factories use). Every
   * statement below takes that tenant as its first bound parameter (after any
   * SET values in an UPDATE, the way the sub-stores do it).
   */
  const tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
  /** The key the owner's password view uses, when one is configured (base64 of 32 bytes, or a CryptoKey). */
  /**
   * The same store for another tenant: a cheap closure allocation, per request.
   * It must carry the same read cache, so a deployment's one cache is shared by
   * every tenant scoping of the root store (without this, each per-request
   * `withTenant` would get a fresh, empty cache and nothing would ever be
   * reused or — worse, against a persistent body cache — invalidated).
   */
  const withTenant = (nextTenantId) => createStore(driver, { ...options, tenantId: nextTenantId, cache });

  /**
   * What a receipt is stored as, with its tenant: INSERT_RECEIPT_SQL
   * (shared/register.mjs) carries no tenant column — the column default would
   * put every receipt under t_default — so the store writes its own. Values
   * are receiptRow's, with the tenant first.
   */
  const INSERT_RECEIPT_TENANT_SQL = `INSERT INTO receipts (tenant_id, id, receipt_no, client_request_id, cash_register_id, type, table_no,
    lines_json, vat_json, total_cents, payments_json, refers_to, reason, staff_role, created_at, staff_id, staff_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  /** The voucher statements, with their tenant: the register.mjs constants are keyed by code alone. */
  const INSERT_VOUCHER_TENANT_SQL = "INSERT INTO vouchers (tenant_id, code, value_cents, balance_cents, sold_receipt_id, voided_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)";
  const DEBIT_VOUCHER_TENANT_SQL = "UPDATE vouchers SET balance_cents = balance_cents - ?, updated_at = ? WHERE tenant_id = ? AND code = ? AND voided_at IS NULL";
  const CREDIT_VOUCHER_TENANT_SQL = "UPDATE vouchers SET balance_cents = balance_cents + ?, updated_at = ? WHERE tenant_id = ? AND code = ?";
  const VOID_VOUCHER_TENANT_SQL = "UPDATE vouchers SET balance_cents = 0, voided_at = ?, updated_at = ? WHERE tenant_id = ? AND code = ?";
  /** The receipts not yet in a day's closing, for this tenant: OPEN_RECEIPTS_SQL (register.mjs) reads across tenants. */
  const OPEN_RECEIPTS_TENANT_SQL = "SELECT * FROM receipts WHERE tenant_id = ? AND receipt_no > COALESCE((SELECT MAX(last_receipt_no) FROM day_closings WHERE tenant_id = ?), 0) ORDER BY receipt_no";
  /**
   * A table is paid when none of its open orders has a line with anything
   * left to pay — the tenant's own orders, on the tenant's own table. The
   * paid/voided subqueries are the ones in shared/register.mjs (not exported);
   * the ids they join on are globally unique, so they need no tenant of their own.
   */
  const TABLE_PAID_TENANT_SQL = `NOT EXISTS (
    SELECT 1 FROM order_items JOIN orders AS open_orders ON open_orders.id = order_items.order_id
    WHERE open_orders.tenant_id = ? AND open_orders.table_no = ? AND open_orders.billed_at IS NULL AND open_orders.status <> 'cancelled'
      AND order_items.quantity > (SELECT COALESCE(SUM(receipt_items.quantity), 0) FROM receipt_items
          WHERE receipt_items.order_item_id = order_items.id
            AND NOT EXISTS (SELECT 1 FROM receipts AS storno WHERE storno.refers_to = receipt_items.receipt_id))
        + (SELECT COALESCE(SUM(order_item_voids.quantity), 0) FROM order_item_voids
          WHERE order_item_voids.order_item_id = order_items.id))`;
  const SETTLE_PAID_TABLE_TENANT_SQL = `UPDATE orders SET billed_at = ?, updated_at = ?
    WHERE tenant_id = ? AND table_no = ? AND billed_at IS NULL AND status <> 'cancelled' AND ${TABLE_PAID_TENANT_SQL}`;
  const UNLOCK_PAID_TABLE_TENANT_SQL = `UPDATE restaurant_tables SET locked_at = NULL, updated_at = ?
    WHERE tenant_id = ? AND table_no = ? AND ${TABLE_PAID_TENANT_SQL}`;
  /** An account session, with its tenant: INSERT_ACCOUNT_SESSION_SQL (account.mjs) carries no tenant column. */
  const INSERT_ACCOUNT_SESSION_TENANT_SQL = "INSERT INTO account_sessions (tenant_id, token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)";
  const DELETE_EXPIRED_ACCOUNT_SESSIONS_TENANT_SQL = "DELETE FROM account_sessions WHERE tenant_id = ? AND expires_at <= ?";

  // SQLite binds at most 100 variables per statement, and the menu is 111
  // dishes, so an `IN (?, ?, ...)` over a whole catalogue fails outright.
  const BIND_LIMIT = 90;

  /** The last journal entry: read first, so a write that follows it cannot miss what came between. */
  const lastJournal = () => first("SELECT seq, hash FROM journal WHERE tenant_id = ? ORDER BY seq DESC LIMIT 1", tenantId);

  async function journalStatement(last, kind, ref, payload, at) {
    const entry = journalEntry(last ?? null, kind, ref, payload, at);
    return sql(INSERT_JOURNAL_SQL, tenantId, entry.seq, entry.at, entry.kind, entry.ref, entry.payloadJson, entry.prevHash, await sha256Hex(journalText(entry)));
  }

  // The composite keys: journal (tenant_id, seq), receipts (tenant_id, receipt_no), day_closings (tenant_id, closing_no / last_receipt_no).
  const TAKEN = /UNIQUE constraint failed: (journal\.(tenant_id, journal\.)?seq|receipts\.(tenant_id, receipts\.)?receipt_no|day_closings\.(tenant_id, day_closings\.)?(closing_no|last_receipt_no))/;

  /**
   * Runs `attempt` again while a concurrent write took its journal entry or
   * number first. Each try waits a little longer, by a random amount: at
   * rush hour eight tablets that all lost to the same write would otherwise
   * collide again, every one of them, on every try.
   */
  async function retrying(attempt, tries = 12) {
    for (let round = 1; ; round += 1) {
      try {
        return await attempt();
      } catch (error) {
        if (round >= tries || !TAKEN.test(String(error?.message ?? error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 15 * round));
      }
    }
  }

  /** `ids` fill the `(?)` in `sql`; `leading` params come before them (the tenant, first). */
  async function selectByIds(sql, ids, ...leading) {
    const rows = [];
    for (let index = 0; index < ids.length; index += BIND_LIMIT) {
      const slice = ids.slice(index, index + BIND_LIMIT);
      rows.push(...await all(sql.replace("(?)", `(${slice.map(() => "?").join(", ")})`), ...leading, ...slice));
    }
    return rows;
  }

  /** 12 random bytes, base64url, the same shape the Node server prints on a card. */
  function entryToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // Same join as the Node server: pictures kept in media_files carry a credit.
  const MEDIA_SQL = "SELECT product_media.*, media_files.credit AS credit FROM product_media LEFT JOIN media_files ON product_media.url = '/media/' || media_files.id";
  const MEDIA_ORDER = " ORDER BY product_media.sort_order, product_media.created_at";

  /** `productIds` null: every dish's, in one query (the whole menu, not 100 ids at a time). */
  async function mediaFor(productIds) {
    if (productIds && !productIds.length) return new Map();
    const rows = productIds
      ? await selectByIds(`${MEDIA_SQL} WHERE product_media.tenant_id = ? AND product_media.product_id IN (?)${MEDIA_ORDER}`, productIds, tenantId)
      : await all(`${MEDIA_SQL} WHERE product_media.tenant_id = ?${MEDIA_ORDER}`, tenantId);
    if (!productIds) {
      const map = new Map();
      for (const row of rows) {
        if (!map.has(row.product_id)) map.set(row.product_id, []);
        map.get(row.product_id).push(row);
      }
      return map;
    }
    const map = new Map(productIds.map((id) => [id, []]));
    for (const row of rows) map.get(row.product_id)?.push(row);
    return map;
  }

  /** The dishes' limits and today's portions (shared/stock.mjs), by product id, and the restaurant's day. */
  async function stockFor(ids = null, timeZone = null) {
    const [rows, zone] = await Promise.all([
      ids ? selectByIds("SELECT * FROM product_stock WHERE tenant_id = ? AND product_id IN (?)", ids, tenantId) : all("SELECT * FROM product_stock WHERE tenant_id = ?", tenantId),
      timeZone ?? getSettings().then((settings) => settings.timeZone)
    ]);
    return { stock: new Map(rows.map((row) => [String(row.product_id), row])), today: restaurantDay(zone) };
  }

  async function getProduct(id) {
    const row = await first("SELECT * FROM products WHERE tenant_id = ? AND id = ?", tenantId, String(id));
    if (!row) return null;
    const media = await mediaFor([row.id]);
    const { stock, today } = await stockFor([String(row.id)]);
    return mapProduct(row, media.get(row.id), stockView(stock.get(String(row.id)), today));
  }

  /**
   * The dishes, each with its daily limit and what is left today. The guests'
   * catalogue (`publishedOnly`) leaves out what is unpublished; the staff see it all, a dish counted out with `leftToday` 0.
   */
  /**
   * The menu, every guest's first request: the dishes, their pictures and
   * today's stock asked for at once (each is a round trip on D1), the
   * restaurant's time zone passed in when the caller has the settings already.
   */
  async function listProducts(publishedOnly = false, timeZone = null) {
    // The dishes and their pictures are the same for every guest and change
    // only when the owner edits the menu, so they are cached; the stock is
    // asked for fresh every time, so what is left today is always right.
    const key = `${tenantId}:${publishedOnly ? 1 : 0}`;
    const version = menuVersion();
    let base = cache.catalog.get(key);
    if (!base || base.version !== version || Date.now() - base.at >= MENU_CACHE_TTL_MS) {
      const [rows, media] = await Promise.all([
        publishedOnly
          ? all("SELECT * FROM products WHERE tenant_id = ? AND published = 1 ORDER BY sort_order, created_at", tenantId)
          : all("SELECT * FROM products WHERE tenant_id = ? ORDER BY sort_order, created_at", tenantId),
        mediaFor(null)
      ]);
      base = { version, at: Date.now(), rows, media };
      cache.catalog.set(key, base);
    }
    const { stock, today } = await stockFor(null, timeZone);
    const products = base.rows.map((row) => mapProduct(row, base.media.get(row.id) ?? [], stockView(stock.get(String(row.id)), today)));
    return publishedOnly ? products.filter((product) => product.leftToday !== 0) : products;
  }

  /** A dish's daily limit, or today's portions, set by the floor or the owner (shared/stock.mjs). */
  async function setStock(id, input) {
    const change = normalizeStockInput(input);
    if (!(await first("SELECT id FROM products WHERE tenant_id = ? AND id = ?", tenantId, String(id)))) return null;
    const { stock, today } = await stockFor([String(id)]);
    await batch([setStockStatement(tenantId, sql, id, stock.get(String(id)), change, today, now())]);
    return getProduct(id);
  }

  async function saveProduct(input, id) {
    const current = id ? await first("SELECT * FROM products WHERE tenant_id = ? AND id = ?", tenantId, String(id)) : null;
    if (id && !current) return null;
    const product = normalizeProduct({ ...input, id: id || input.id }, current || {});
    const timestamp = now();
    if (current) {
      await run(
        `UPDATE products SET sku = ?, kind = ?, category = ?, name_zh = ?, name_de = ?,
           name_en = ?, description = ?, price_cents = ?, allergens_json = ?, prep_time = ?,
           portion = ?, level = ?, ingredients = ?, art = ?, pattern = ?, tag_color = ?, available = ?,
           published = ?, sort_order = ?, print_station = ?, print_printer_id = ?, modifiers_json = ?,
           vat_percent = ?, bundle_items_json = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`,
        product.sku, product.kind, product.category, product.nameZh, product.nameDe,
        product.nameEn, product.description, product.priceCents, product.allergensJson,
        product.prepTime, product.portion, product.level, product.ingredients, product.art,
        product.pattern, product.tagColor, product.available, product.published, product.sortOrder,
        product.printStation, product.printPrinterId, product.modifiersJson, product.vatPercent, product.bundleItemsJson, timestamp, tenantId, product.id
      );
    } else {
      await run(PRODUCT_INSERT_SQL, ...productInsertParams(product, timestamp, tenantId));
    }
    return getProduct(product.id);
  }

  /**
   * Every dish in one category moved to another name, and the settings that
   * name the category with it (its place among the first tabs, its names).
   * Onto an existing category, the two become one. Null when no dish is in
   * the category.
   */
  async function renameCategory(fromInput, toInput) {
    const from = normalizeCategoryName(fromInput);
    const to = normalizeCategoryName(toInput);
    if (from === to) throw new Error("The new name is the same as the old one");
    if (!await first("SELECT 1 FROM products WHERE tenant_id = ? AND category = ? LIMIT 1", tenantId, from)) return null;
    // The dishes and the settings that name the category move in one atomic
    // batch: never dishes under a new name with pins and names left behind.
    const { rows } = normalizeSettingsInput(renamedCategorySettings(await getSettings(), from, to));
    const timestamp = now();
    const [moved] = await batch([
      sql("UPDATE products SET category = ?, updated_at = ? WHERE tenant_id = ? AND category = ?", to, timestamp, tenantId, from),
      ...rows.map(([key, value]) => sql(
        `INSERT INTO app_settings (tenant_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      , tenantId, key, value, timestamp))
    ]);
    return { renamed: Number(moved ?? 0), category: to, settings: await getSettings() };
  }

  /**
   * Every dish of one category at one VAT rate. Set menus are left alone:
   * their rate is their dishes' (vatSplit). Null when the category has no
   * dish this applies to.
   */
  async function setCategoryVat(categoryInput, percentInput) {
    const category = normalizeCategoryName(categoryInput);
    const vatPercent = normalizeVatPercent(percentInput);
    const updated = await run(
      "UPDATE products SET vat_percent = ?, updated_at = ? WHERE tenant_id = ? AND category = ? AND bundle_items_json IN ('', '[]')",
      vatPercent, now(), tenantId, category
    );
    return updated ? { updated, category, vatPercent } : null;
  }

  /** A new, unpublished dish with everything the original had, photos included. */
  async function duplicateProduct(id) {
    const original = await getProduct(id);
    if (!original) return null;
    const copy = await saveProduct(duplicateInput(original));
    for (const media of original.media) {
      await run(
        "INSERT INTO product_media (id, tenant_id, product_id, type, url, poster_url, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        uuid(), tenantId, copy.id, media.type, media.url, media.posterUrl || null, Number(media.sortOrder || 0), now()
      );
    }
    return getProduct(copy.id);
  }

  async function addMedia(productId, media) {
    if (!(await first("SELECT id FROM products WHERE tenant_id = ? AND id = ?", tenantId, String(productId)))) return null;
    await run(
      "INSERT INTO product_media (id, tenant_id, product_id, type, url, poster_url, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      uuid(), tenantId, String(productId), media.type, media.url, media.posterUrl || null, Number(media.sortOrder || 0), now()
    );
    return getProduct(productId);
  }

  /** A BLOB comes back as a Uint8Array, an ArrayBuffer or an array of numbers, depending on the runtime. */
  async function getMediaFile(id) {
    const row = await first("SELECT content_type, bytes FROM media_files WHERE tenant_id = ? AND id = ?", tenantId, String(id));
    return row ? { contentType: row.content_type, bytes: new Uint8Array(row.bytes) } : null;
  }

  /** A picture uploaded from the admin console, kept in the database (a Worker has no disk). */
  async function storeMedia(productId, { contentType, extension, bytes }) {
    if (!(await first("SELECT id FROM products WHERE tenant_id = ? AND id = ?", tenantId, String(productId)))) return null;
    const fileId = `${uuid()}${extension}`;
    await run(
      "INSERT INTO media_files (id, tenant_id, content_type, bytes, credit, source_url, created_at) VALUES (?, ?, ?, ?, NULL, NULL, ?)",
      fileId, tenantId, contentType, bytes, now()
    );
    return addMedia(productId, { type: "image", url: `/media/${fileId}` });
  }

  /**
   * The owner's own icons for the installed apps (shared/app-icons.mjs), kept
   * with the other pictures; app_settings says which files are whose.
   */
  async function storedAppIcons() {
    const row = await first("SELECT value FROM app_settings WHERE tenant_id = ? AND key = 'app_icons'", tenantId);
    const stored = parseJson(row?.value, {});
    return stored && typeof stored === "object" ? stored : {};
  }

  /** One of an app's icon files, or null while it wears the built one. */
  async function appIconFile(app, file) {
    const id = (await storedAppIcons())[app]?.files?.[file];
    return id ? getMediaFile(id) : null;
  }

  /** `files` maps each size's file name ("192", "maskable-512", …) to its PNG bytes; the old ones go. */
  async function saveAppIcon(app, files) {
    const icons = await storedAppIcons();
    const replaced = Object.values(icons[app]?.files ?? {});
    const timestamp = now();
    const ids = {};
    const statements = [];
    for (const [file, bytes] of Object.entries(files)) {
      ids[file] = `icon-${app}-${uuid()}.png`;
      statements.push(sql("INSERT INTO media_files (id, tenant_id, content_type, bytes, credit, source_url, created_at) VALUES (?, ?, 'image/png', ?, NULL, NULL, ?)", ids[file], tenantId, bytes, timestamp));
    }
    icons[app] = { version: uuid().slice(0, 8), updatedAt: timestamp, files: ids };
    statements.push(appIconsStatement(icons, timestamp));
    for (const id of replaced) statements.push(sql("DELETE FROM media_files WHERE tenant_id = ? AND id = ?", tenantId, id));
    await batch(statements);
    return appIconsView(icons);
  }

  /** Back to the built icon. */
  async function resetAppIcon(app) {
    const icons = await storedAppIcons();
    const replaced = Object.values(icons[app]?.files ?? {});
    delete icons[app];
    const timestamp = now();
    await batch([appIconsStatement(icons, timestamp), ...replaced.map((id) => sql("DELETE FROM media_files WHERE tenant_id = ? AND id = ?", tenantId, id))]);
    return appIconsView(icons);
  }

  function appIconsStatement(icons, timestamp) {
    return sql(
      `INSERT INTO app_settings (tenant_id, key, value, updated_at) VALUES (?, 'app_icons', ?, ?)
       ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      tenantId, JSON.stringify(icons), timestamp
    );
  }

  async function viewOrder(row) {
    if (!row) return null;
    return orderView(row, await all(ORDER_ITEMS_SQL, row.id));
  }

  /**
   * The same, for a list of orders at once: one query for every order's lines
   * instead of one per order (listOrders, tablesOverview). The order ids are
   * globally unique, so ORDER_ITEMS_SQL needs no tenant of its own.
   */
  async function viewOrders(rows) {
    if (!rows.length) return [];
    const items = await selectByIds(
      ORDER_ITEMS_SQL.replace("WHERE order_items.order_id = ?", "WHERE order_items.order_id IN (?)"),
      rows.map((row) => row.id),
    );
    const byOrder = new Map(rows.map((row) => [row.id, []]));
    for (const item of items) byOrder.get(item.order_id)?.push(item);
    return rows.map((row) => orderView(row, byOrder.get(row.id) ?? []));
  }

  /**
   * The VAT split itself lives in `shared/products.mjs`, so this computes a bill
   * the same way the Node server does rather than a second, guessed way. All
   * that is left here is reading the rows.
   */
  async function billForTable(tableNo) {
    const orders = await all(
      "SELECT * FROM orders WHERE tenant_id = ? AND table_no = ? AND billed_at IS NULL AND status <> 'cancelled' ORDER BY created_at",
      tenantId, String(tableNo)
    );
    // One query for every order's lines, not one per order.
    const itemRows = await selectByIds(
      ORDER_ITEMS_SQL.replace("WHERE order_items.order_id = ?", "WHERE order_items.order_id IN (?)"),
      orders.map((order) => order.id),
    );
    const itemsByOrderId = new Map(orders.map((order) => [order.id, []]));
    const productIds = new Set();
    for (const row of itemRows) {
      itemsByOrderId.get(row.order_id)?.push(row);
      productIds.add(String(row.product_id));
    }
    const productsById = new Map(
      (await selectByIds("SELECT * FROM products WHERE tenant_id = ? AND id IN (?)", [...productIds], tenantId)).map((row) => [String(row.id), row])
    );
    return billView(tableNo, orders, itemsByOrderId, productsById);
  }

  async function createOrder(input, pos = null, guest = null) {
    const requestId = String(input.clientRequestId || "");
    if (requestId) {
      const existing = await first(ORDER_BY_REQUEST_SQL, tenantId, requestId);
      if (existing) return viewOrder(existing);
      // A guest's order that is waiting for a waiter (or was turned down): the same answer again, never a second one.
      if (guest && !guest.approved) {
        const waiting = await first(APPROVAL_BY_REQUEST_SQL, tenantId, requestId);
        if (waiting) return { awaiting: approvalView(waiting) };
      }
    }

    return retrying(() => writeOrder(input, pos, guest));
  }

  /** Why a guest's order must wait for a waiter (guest-approval.mjs), or null. */
  async function approvalNeeded(plan, products, guest, settings) {
    const dineIn = guest.channel === "dine-in";
    const table = String(plan.order.table ?? "").toUpperCase();
    let tableSoFarCents = 0;
    let limitCents = null;
    if (dineIn) {
      limitCents = tableLimitCents(seatsOfTable(settings.reservations, table));
      const after = (await first(LAST_APPROVED_ORDER_SQL, tenantId, table))?.at ?? "";
      tableSoFarCents = Number((await first(TABLE_SELF_SERVICE_TOTAL_SQL, tenantId, table, after))?.cents ?? 0)
        + Number((await first(TABLE_PENDING_TOTAL_SQL, tenantId, table, after))?.cents ?? 0);
    }
    return approvalReason({
      lines: plan.items,
      kindOf: (productId) => products.get(String(productId))?.kind,
      totalCents: plan.order.totalCents,
      tableSoFarCents,
      limitCents,
    });
  }

  /** The order set aside for a waiter, as the guest's phone is told of it. */
  async function parkOrder(input, guest, plan, why) {
    const row = {
      id: uuid(), client_request_id: plan.order.clientRequestId, table_no: guest.channel === "pickup" ? "" : String(plan.order.table).toUpperCase(),
      channel: guest.channel, customer_id: guest.customer.id, reason: why.reason, total_cents: plan.order.totalCents, status: "pending", created_at: now(),
      detail_json: JSON.stringify({
        ...why.detail,
        guestName: guest.customer.name || String(guest.customer.email ?? "").split("@")[0],
        items: plan.items.map((item) => ({ id: item.productId, name: item.productName, quantity: item.quantity })),
      }),
      input_json: JSON.stringify({ ...input, clientRequestId: plan.order.clientRequestId }),
    };
    try {
      await batch([sql(
        "INSERT INTO guest_order_approvals (id, tenant_id, client_request_id, table_no, channel, customer_id, reason, detail_json, input_json, total_cents, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
        row.id, tenantId, row.client_request_id, row.table_no, row.channel, row.customer_id, row.reason, row.detail_json, row.input_json, row.total_cents, row.created_at,
      )]);
    } catch (error) {
      // The same order sent twice at once: the first one waits, both phones are told so.
      const winner = await first(APPROVAL_BY_REQUEST_SQL, tenantId, row.client_request_id);
      if (winner) return { awaiting: approvalView(winner) };
      throw error;
    }
    return { awaiting: approvalView(row) };
  }

  /** The orders waiting for a waiter, oldest first, for the floor. */
  async function pendingApprovals() {
    return (await all(PENDING_APPROVALS_SQL, tenantId)).map((row) => approvalView(row));
  }

  /** A guest's phone asks what became of the orders it sent: by the request ids it made up. */
  async function approvalsByRequest(ids) {
    const unique = [...new Set(ids.map(String).filter(Boolean))].slice(0, 50);
    if (!unique.length) return [];
    return (await selectByIds(APPROVALS_BY_REQUEST_IN_SQL, unique, tenantId)).map((row) => approvalView(row));
  }

  /**
   * A waiter lets a waiting order through: it is placed now, exactly as the
   * guest sent it. Two waiters pressing at once place it once — the order's
   * request id is unique, and the loser is handed the winner's order.
   */
  async function approveGuestOrder(id, pos) {
    const row = await first(APPROVAL_BY_ID_SQL, tenantId, String(id));
    if (!row) return null;
    if (row.status === "rejected") {
      const error = new Error("This order was turned down");
      error.code = "ALREADY_DECIDED";
      error.status = 409;
      throw error;
    }
    const member = (await customersStore.get(row.customer_id))?.customer;
    if (!member) {
      const error = new Error("The guest's account no longer exists; turn the order down");
      error.code = "GUEST_GONE";
      error.status = 409;
      throw error;
    }
    // The guests' table was paid off and closed while this waited: placing it now would
    // open a bill on an empty table. The waiter turns it down (or opens the table again).
    if (row.channel === "dine-in" && (await getSettings()).guestOrdering?.requireOpenTable) {
      const session = await first(TABLE_SESSION_SQL, tenantId, String(row.table_no).toUpperCase());
      if (!(session && session.expires_at > new Date().toISOString())) {
        const error = new Error("This table is closed for ordering: open it again, or turn the order down");
        error.code = "TABLE_NOT_OPEN";
        error.status = 409;
        throw error;
      }
    }
    const by = pos?.staff?.name ?? pos?.deviceName ?? "staff";
    const order = await createOrder(JSON.parse(row.input_json), null, { channel: row.channel, payment: "in-store", customer: member, approved: true, approvedBy: by });
    await run("UPDATE guest_order_approvals SET status = 'approved', decided_at = COALESCE(decided_at, ?), decided_by = COALESCE(decided_by, ?), order_id = ? WHERE tenant_id = ? AND id = ? AND status = 'pending'", now(), by, order.id, tenantId, row.id);
    return { order, approval: approvalView(await first(APPROVAL_BY_ID_SQL, tenantId, row.id)) };
  }

  /** A waiter turns a waiting order down: it never becomes an order. */
  async function rejectGuestOrder(id, pos) {
    const row = await first(APPROVAL_BY_ID_SQL, tenantId, String(id));
    if (!row) return null;
    if (row.status === "approved") {
      const error = new Error("This order was already sent to the kitchen");
      error.code = "ALREADY_DECIDED";
      error.status = 409;
      throw error;
    }
    await run("UPDATE guest_order_approvals SET status = 'rejected', decided_at = ?, decided_by = ? WHERE tenant_id = ? AND id = ? AND status = 'pending'", now(), pos?.staff?.name ?? pos?.deviceName ?? "staff", tenantId, row.id);
    return { approval: approvalView(await first(APPROVAL_BY_ID_SQL, tenantId, row.id)) };
  }

  /** What a guest's order is checked against (shared/ordering.mjs, assertGuestOrder). */
  async function guestReads(input, guest) {
    const at = new Date();
    const table = String(input.table ?? "").toUpperCase();
    const dineIn = guest.channel === "dine-in";
    const last = dineIn ? await first(LAST_TABLE_GUEST_ORDER_SQL, tenantId, table) : guest.customer ? await first(LAST_CUSTOMER_PICKUP_SQL, tenantId, guest.customer.id) : null;
    return {
      tableSession: dineIn ? await first(TABLE_SESSION_SQL, tenantId, table) : null,
      lastOrderAt: last?.at ?? null,
      openPickups: guest.customer ? Number((await first(OPEN_PICKUPS_SQL, tenantId, guest.customer.id))?.n ?? 0) : 0,
      nextPickupNo: dineIn ? null : Number((await first(NEXT_GUEST_PICKUP_SQL, tenantId, pickupDayStart(at, (await getSettings()).timeZone), tenantId, at.toISOString()))?.next ?? 1)
    };
  }

  async function writeOrder(input, pos, guest) {
    const last = await lastJournal();
    const ids = [...new Set(orderProductIds(input))];
    const products = new Map();
    for (const row of await selectByIds("SELECT * FROM products WHERE tenant_id = ? AND id IN (?)", ids, tenantId)) {
      products.set(String(row.id), row);
    }
    // The dishes inside a set, for its VAT split.
    const parts = bundleComponentIds(products.values()).filter((partId) => !products.has(partId));
    if (parts.length) for (const row of await selectByIds("SELECT * FROM products WHERE tenant_id = ? AND id IN (?)", parts, tenantId)) products.set(String(row.id), row);
    const settings = await getSettings();
    const { timeZone, setsSchedule, printCourses } = settings;
    // A guest's own order is planned with its limits and rewards (shared/ordering.mjs).
    // Read after the journal: two pickups that read the same next number both
    // claim the same journal entry, and the loser works it out again.
    const guestPlan = guest ? planGuestOrder(tenantId, input, products, settings, guest, await guestReads(input, guest)) : null;
    const pickupNo = guestPlan ? guestPlan.pickupNo : pos && isTakeaway(input.table) ? Number(String(input.table).slice(TAKEAWAY_PREFIX.length)) || null : null;
    const plan = guestPlan?.plan ?? planOrder(input, products, { timeZone, setsSchedule, printCourses }, { staffName: pos?.staff?.name, pickupNo });
    const { id, orderNo, clientRequestId, table, note, totalCents, timestamp } = plan.order;
    // Portions left today (每日限量): an order for more than there is says which dish and how many.
    const demand = stockDemand(plan.items);
    const { stock, today } = await stockFor([...demand.keys()]);
    assertStock(demand, products, stock, today);

    // A large order of a guest's own waits for a waiter before it is one.
    if (guest && !guest.approved) {
      const why = await approvalNeeded(plan, products, guest, settings);
      if (why) return parkOrder(input, guest, plan, why);
    }

    // A locked table is one whose bill is being settled. Refusing here is the
    // whole point of the lock: an order that lands mid-settle is either missing
    // from the bill the guest just paid or reopens a table that was released.
    const tableRow = await first("SELECT locked_at FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, String(table).toUpperCase());
    // The lock is against guests adding to a bill being paid; the floor staff
    // who set it may still add to it. Another device's open table is theirs.
    if (pos) assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, String(table).toUpperCase()), pos.deviceId);
    if (tableRow?.locked_at && !pos) {
      const error = new Error("This table is locked; please ask a waiter");
      error.code = "TABLE_LOCKED";
      throw error;
    }

    // D1 has no interactive transaction, so the re-read that guards a retried
    // order cannot sit inside one. The UNIQUE index on client_request_id is what
    // actually decides it: the loser of a race fails the batch, and the order
    // the winner wrote is the one both tablets are then handed.
    const statements = [
      sql("INSERT INTO orders (tenant_id, id, order_no, client_request_id, table_no, status, note, total_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)", tenantId, id, orderNo, clientRequestId, table, note, totalCents, timestamp, timestamp),
      ...plan.items.map((item) => sql("INSERT INTO order_items (tenant_id, id, order_id, product_id, product_name, quantity, unit_price_cents, print_station, modifiers_json, vat_percent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", tenantId, item.id, item.orderId, item.productId, item.productName, item.quantity, item.unitPriceCents, item.printStation, item.modifiersJson, item.vatPercent)),
      ...plan.items.filter((item) => item.vatSplitJson).map((item) => sql("INSERT INTO order_item_vat_splits (tenant_id, order_item_id, split_json) VALUES (?, ?, ?)", tenantId, item.id, item.vatSplitJson)),
      ...plan.items.filter((item) => item.note).map((item) => sql("INSERT INTO order_item_notes (tenant_id, order_item_id, note) VALUES (?, ?, ?)", tenantId, item.id, item.note)),
      ...plan.items.filter((item) => item.held).map((item) => sql("INSERT INTO order_item_holds (tenant_id, order_item_id, held_at) VALUES (?, ?, ?)", tenantId, item.id, timestamp)),
      ...plan.printJobs.map((job) => sql("INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)", tenantId, job.id, job.orderId, job.printerRole, job.payloadJson, timestamp, timestamp)),
      ...(pos ? [sql("INSERT INTO order_staff (tenant_id, order_id, staff_id, staff_name, pickup_no, created_at) VALUES (?, ?, ?, ?, ?, ?)", tenantId, id, pos.staff?.id ?? null, pos.staff?.name ?? null, pickupNo, timestamp)] : []),
      // The guests are seated: their phones may order too.
      ...(pos ? (openTableStatements(tenantId, table, settings, pos.staff?.name)) : []),
      ...(guestPlan ? (guestPlan.statements) : []),
      ...takeStockStatements(tenantId, sql, demand, stock, today, timestamp),
      await journalStatement(last, "order.created", id, { ...orderJournalPayload(plan), ...(pos ? { staffName: pos.staff?.name ?? null, pickupNo } : {}), ...(guestPlan ? guestPlan.journal : {}), ...(guest?.approvedBy ? { approvedBy: guest.approvedBy } : {}) }, timestamp)
    ];

    try {
      await batch(statements);
    } catch (error) {
      const committed = await first(ORDER_BY_REQUEST_SQL, tenantId, clientRequestId);
      if (committed) return viewOrder(committed);
      if (isOverdrawn(error)) throw guestOrderError("NOT_ENOUGH_POINTS", "Not enough points for this reward", 409);
      throw error;
    }
    return viewOrder(await first(ORDER_BY_ID_SQL, tenantId, id));
  }

  /** A table opened for its guests to order from (开台), or kept open longer. */
  async function openTable(tableInput, pos) {
    const table = normalizeTableNo(tableInput);
    await batch((openTableStatements(tenantId, table, await getSettings(), pos?.staff?.name)));
    return tableSessionView(await first(TABLE_SESSION_SQL, tenantId, table));
  }

  async function updateOrder(id, status) {
    return retrying(async () => {
      const last = await lastJournal();
      const current = await first("SELECT * FROM orders WHERE tenant_id = ? AND id = ?", tenantId, String(id));
      if (!current) return null;
      assertOrderTransition(current.status, status);
      if (current.status === status) return viewOrder(current);
      // A paid line stays paid: cancelling it is a storno of its receipt.
      if (status === "cancelled" && await first(ORDER_PAID_SQL, current.id)) throw new Error("This order is on a receipt; cancel the receipt first");
      const at = now();
      await batch([
        sql("UPDATE orders SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?", status, at, tenantId, current.id),
        // A reward's points come back with the order it was in.
        ...(status === "cancelled" ? (refundPointsStatements(tenantId, current.id, at)) : []),
        await journalStatement(last, "order.status", current.id, { orderId: current.id, orderNo: current.order_no, table: current.table_no, from: current.status, to: status }, at)
      ]);
      return viewOrder(await first(ORDER_BY_ID_SQL, tenantId, current.id));
    });
  }

  async function receiptDetail(row) {
    if (!row) return null;
    const storno = await first("SELECT id FROM receipts WHERE tenant_id = ? AND refers_to = ?", tenantId, row.id);
    const referred = row.refers_to ? await first("SELECT receipt_no FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, row.refers_to) : null;
    const orderNos = (await orderNosByReceipt([row])).get(row.id) ?? [];
    return receiptView(row, { cancelledBy: storno?.id ?? null, referredNo: referred?.receipt_no ?? null, orderNos });
  }

  /** Which order numbers each receipt's lines belong to: receipt id -> sorted numbers. */
  async function orderNosByReceipt(rows) {
    const itemIds = new Map();
    for (const row of rows) {
      let lines = [];
      try { lines = JSON.parse(row.lines_json ?? "[]"); } catch { /* an unreadable receipt just shows no numbers */ }
      const ids = [...new Set((Array.isArray(lines) ? lines : []).map((line) => line?.orderItemId).filter(Boolean).map(String))];
      if (ids.length) itemIds.set(row.id, ids);
    }
    const all_ids = [...new Set([...itemIds.values()].flat())];
    if (!all_ids.length) return new Map();
    const found = await selectByIds(
      "SELECT order_items.id AS item_id, orders.order_no AS order_no FROM order_items JOIN orders ON orders.id = order_items.order_id WHERE order_items.tenant_id = ? AND order_items.id IN (?)",
      all_ids, tenantId,
    );
    const numberOf = new Map(found.map((row) => [row.item_id, row.order_no]));
    const result = new Map();
    for (const [receiptId, ids] of itemIds) {
      const numbers = [...new Set(ids.map((id) => numberOf.get(id)).filter((no) => no !== undefined && no !== null))];
      numbers.sort((a, b) => (String(a).localeCompare(String(b), undefined, { numeric: true })));
      result.set(receiptId, numbers);
    }
    return result;
  }

  /**
   * The same, for a list of receipts at once: one query for the stornos and
   * one for the receipts they refer to, instead of two per receipt
   * (listReceipts).
   */
  async function receiptDetails(rows) {
    if (!rows.length) return [];
    const stornos = await selectByIds(
      "SELECT id, refers_to FROM receipts WHERE tenant_id = ? AND refers_to IN (?)",
      rows.map((row) => row.id), tenantId,
    );
    const cancelledBy = new Map(stornos.map((row) => [row.refers_to, row.id]));
    const referredIds = [...new Set(rows.map((row) => row.refers_to).filter(Boolean))];
    const referred = referredIds.length
      ? await selectByIds("SELECT id, receipt_no FROM receipts WHERE tenant_id = ? AND id IN (?)", referredIds, tenantId)
      : [];
    const referredNo = new Map(referred.map((row) => [row.id, row.receipt_no]));
    const orderNos = await orderNosByReceipt(rows);
    return rows.map((row) => receiptView(row, {
      orderNos: orderNos.get(row.id) ?? [],
      cancelledBy: cancelledBy.get(row.id) ?? null,
      referredNo: row.refers_to ? (referredNo.get(row.refers_to) ?? null) : null,
    }));
  }

  const printStatement = (payload, at) => sql("INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, NULL, 'front', ?, 'queued', ?, ?)", tenantId, uuid(), JSON.stringify(payload), at, at);

  /**
   * The receipt's signature, when this restaurant has a signer (shared/signing.mjs); null when it
   * has none, and then nothing here costs a query or a wait. `key` is the signer's idempotency key
   * (stable across the retries of one checkout). A signer that is down, slow or wrong gives an
   * unsigned receipt with the reason, never a failed checkout.
   */
  async function fiscalFor(receipt, key) {
    const tenant = (await listTenants()).find((row) => row.id === tenantId);
    const config = signingConfigOf(tenant?.config);
    if (!signingEnabled(config)) return null;
    const outcome = await (options.signReceipt ?? signReceipt)(config, {
      key, type: receipt.type, receiptNo: receipt.receiptNo, lines: receipt.lines, createdAt: receipt.createdAt, totalCents: receipt.totalCents,
      vat: receipt.vat, payments: receipt.payments.map((payment) => ({ type: payment.type, amountCents: payment.amountCents })), refersTo: receipt.refersTo
    }, options.env ?? {}, undefined, undefined, tenantId);
    return outcome.status === "signed"
      ? { status: "signed", json: { signature: outcome.signature, ...(outcome.detail ?? {}) } }
      : { status: "unsigned", json: { outage: true, reason: outcome.reason, at: receipt.createdAt, ...(outcome.detail ?? {}) } };
  }
  /**
   * The DEP7 export (RKSV, for the tax office) of this restaurant's register, from its signer.
   * A restaurant with no signer has nothing signed to export: say so rather than return an empty file.
   */
  async function exportDep7(query = {}) {
    const tenant = (await listTenants()).find((row) => row.id === tenantId);
    const config = signingConfigOf(tenant?.config);
    if (!signingEnabled(config)) throw Object.assign(new Error("No signer is set up for this restaurant: nothing has been signed"), { status: 409 });
    return (options.exportDep7 ?? fiskalyExportDep7)(config, options.env ?? {}, tenantId, query);
  }
  /** The signing card's facts: the restaurant's settings and how its latest receipt came out. */
  async function signingOverview() {
    const tenant = (await listTenants()).find((row) => row.id === tenantId);
    const row = await first("SELECT fiscal_status, fiscal_json FROM receipts WHERE tenant_id = ? ORDER BY receipt_no DESC LIMIT 1", tenantId);
    return signingStatus(signingConfigOf(tenant?.config), row ? { fiscalStatus: row.fiscal_status, fiscal: parseJson(row.fiscal_json, null) } : null);
  }
  /** The statement that records the outcome on the receipt just inserted, and the view with it. */
  const fiscalStatements = (receipt, fiscal) => fiscal
    ? [sql("UPDATE receipts SET fiscal_status = ?, fiscal_json = ? WHERE tenant_id = ? AND id = ?", fiscal.status, JSON.stringify(fiscal.json), tenantId, receipt.id)]
    : [];
  const fiscalView = (view, fiscal) => (fiscal ? { ...view, fiscalStatus: fiscal.status, fiscal: fiscal.json } : view);

  /** A sale at the register (planCheckout): the receipt, and the table freed once it is all paid. */
  async function checkout(input, role, pos = null) {
    const requestId = String(input.clientRequestId || uuid());
    const existing = await first("SELECT * FROM receipts WHERE tenant_id = ? AND client_request_id = ?", tenantId, requestId);
    if (existing) return receiptDetail(existing);
    let fiscal; // signed once per checkout: a retry after a receipt-number clash must not sign twice
    return retrying(async () => {
      const last = await lastJournal();
      const ids = [...new Set((Array.isArray(input.items) ? input.items : []).map((item) => String(item.orderItemId)))];
      const itemRows = ids.length ? await selectByIds(CHECKOUT_ITEMS_SQL, ids, tenantId) : [];
      const codes = [...new Set((Array.isArray(input.payments) ? input.payments : []).filter((payment) => payment.type === "voucher").map((payment) => normalizeVoucherCode(payment.voucherCode)))];
      const voucherRows = codes.length ? await selectByIds("SELECT * FROM vouchers WHERE tenant_id = ? AND code IN (?)", codes, tenantId) : [];
      const memberIds = [...new Set((Array.isArray(input.payments) ? input.payments : []).filter((payment) => payment.type === "balance").map((payment) => String(payment.memberId ?? "")).filter(Boolean))];
      const memberRows = memberIds.length
        ? await selectByIds("SELECT customers.id, COALESCE((SELECT balance_cents FROM member_balances WHERE member_balances.tenant_id = customers.tenant_id AND member_balances.customer_id = customers.id), 0) AS balance_cents FROM customers WHERE customers.tenant_id = ? AND customers.id IN (?)", memberIds, tenantId)
        : [];
      // Another device's open table is theirs to pay, before anything else is looked at.
      const openTable = input.table || itemRows[0]?.table_no;
      // The console has no table of its own: one open on a POS is that POS's.
      if (openTable) assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, String(openTable).toUpperCase()), pos?.deviceId ?? null);
      const settings = await getSettings();
      const plan = planCheckout({ ...input, clientRequestId: requestId }, {
        itemRows, voucherRows, memberRows, receiptNo: ((await first("SELECT MAX(receipt_no) AS no FROM receipts WHERE tenant_id = ?", tenantId))?.no ?? 0) + 1, settings, role, staff: pos?.staff ?? null
      });
      const at = plan.receipt.createdAt;
      fiscal ??= await fiscalFor(plan.receipt, requestId);
      const view = fiscalView(plannedReceiptView(plan.receipt), fiscal);
      const table = plan.receipt.table;
      // Who ordered each dish, for the points (a table can hold several guests' dishes).
      const guestOfItem = new Map();
      if (settings.loyalty?.enabled && ids.length) {
        for (const row of await selectByIds("SELECT order_items.id AS id, guest_orders.customer_id AS customer_id FROM order_items JOIN guest_orders ON guest_orders.order_id = order_items.order_id AND guest_orders.tenant_id = order_items.tenant_id WHERE order_items.tenant_id = ? AND guest_orders.customer_id IS NOT NULL AND order_items.id IN (?)", ids, tenantId))
          guestOfItem.set(String(row.id), row.customer_id);
      }
      // The member identified at the till (scanned code, or paying from their balance) earns on
      // every dish no signed-in guest ordered — a waiter's order. Dishes a guest ordered stay
      // theirs. Unknown ids are ignored; the earn row's id is per receipt and member, so a
      // retried checkout cannot pay twice (clientRequestId returns the first receipt).
      const counterMemberId = String(input.pointsMemberId ?? "") || String(plan.balanceDebits[0]?.memberId ?? "");
      if (settings.loyalty?.enabled && counterMemberId) {
        const counterMember = await first("SELECT id FROM customers WHERE tenant_id = ? AND id = ?", tenantId, counterMemberId);
        if (counterMember) {
          for (const line of plan.receipt.lines ?? []) {
            if (line.orderItemId && !guestOfItem.has(String(line.orderItemId))) guestOfItem.set(String(line.orderItemId), counterMember.id);
          }
        }
      }
      // The member whose stored value pays this bill, for the balance left on the paper
      // (a snapshot read before the batch, see the top-up path).
      const spentDebit = plan.balanceDebits[0]?.amountCents ?? 0;
      const spentFrom = spentDebit ? memberRows.find((row) => String(row.id) === String(plan.balanceDebits[0].memberId)) : null;
      const statements = [
        sql(INSERT_RECEIPT_TENANT_SQL, tenantId, ...receiptRow(plan.receipt)),
        ...fiscalStatements(plan.receipt, fiscal),
        ...plan.receiptItems.map((item) => sql("INSERT INTO receipt_items (tenant_id, receipt_id, order_item_id, quantity) VALUES (?, ?, ?, ?)", tenantId, plan.receipt.id, item.orderItemId, item.quantity)),
        ...plan.vouchers.map((voucher) => sql(INSERT_VOUCHER_TENANT_SQL, tenantId, voucher.code, voucher.valueCents, voucher.valueCents, plan.receipt.id, at, at)),
        ...plan.voucherDebits.map((debit) => sql(DEBIT_VOUCHER_TENANT_SQL, debit.amountCents, at, tenantId, debit.code)),
        // Members' stored value spent on this bill (shared/customer.mjs).
        ...(spendBalanceStatements(tenantId, plan.receipt.id, plan.balanceDebits, at)),
        ...(table ? [
          sql(SETTLE_PAID_TABLE_TENANT_SQL, at, at, tenantId, table, tenantId, table),
          sql(UNLOCK_PAID_TABLE_TENANT_SQL, at, tenantId, table.toUpperCase(), tenantId, table),
          ...(closePaidTableStatements(tenantId, table))
        ] : []),
        // Points for the signed-in guests whose orders this paid (shared/customer.mjs).
        ...(earnPointsStatements(tenantId, plan.receipt.id, settings.loyalty, at, pointsShares(plan.receipt.lines, (orderItemId) => guestOfItem.get(String(orderItemId)) ?? null))),
        // A member's first paid visit: the bonus that lets them book (shared/reservations.mjs).
        ...(welcomePointsStatements(tenantId, plan.receipt.id, settings.reservations?.enabled ? settings.reservations.welcomePoints : 0, at)),
        printStatement(receiptPrintPayload(view, settings, { memberBalance: spentFrom ? { afterCents: spentFrom.balance_cents - spentDebit } : null }), at),
        await journalStatement(last, "receipt.issued", plan.receipt.id, view, at)
      ];
      try {
        await batch(statements);
      } catch (error) {
        const committed = await first("SELECT * FROM receipts WHERE tenant_id = ? AND client_request_id = ?", tenantId, requestId);
        if (committed) return receiptDetail(committed);
        throw error;
      }
      return receiptDetail(await first("SELECT * FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, plan.receipt.id));
    });
  }

  /** Cancels a receipt with a storno receipt (planStorno). Null when there is no such receipt. */
  async function stornoReceipt(id, reason, role, pos = null) {
    let fiscal;
    const signKey = uuid();
    return retrying(async () => {
      const last = await lastJournal();
      const original = await first("SELECT * FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, String(id));
      if (!original) return null;
      if (await first("SELECT id FROM receipts WHERE tenant_id = ? AND refers_to = ?", tenantId, original.id)) throw new Error("This receipt has already been cancelled");
      const settings = await getSettings();
      const plan = planStorno(original, {
        receiptNo: ((await first("SELECT MAX(receipt_no) AS no FROM receipts WHERE tenant_id = ?", tenantId))?.no ?? 0) + 1,
        reason,
        soldVoucherRows: await all("SELECT * FROM vouchers WHERE tenant_id = ? AND sold_receipt_id = ?", tenantId, original.id),
        role,
        staff: pos?.staff ?? null
      });
      const at = plan.receipt.createdAt;
      fiscal ??= await fiscalFor(plan.receipt, signKey);
      const view = fiscalView(plannedReceiptView(plan.receipt, original.receipt_no), fiscal);
      try {
        await batch([
          sql(INSERT_RECEIPT_TENANT_SQL, tenantId, ...receiptRow(plan.receipt)),
          ...fiscalStatements(plan.receipt, fiscal),
          ...plan.refunds.map((refund) => sql(CREDIT_VOUCHER_TENANT_SQL, refund.amountCents, at, tenantId, refund.code)),
          ...plan.voided.map((code) => sql(VOID_VOUCHER_TENANT_SQL, at, at, tenantId, code)),
          sql(REOPEN_ORDERS_SQL, at, original.id),
          ...(reversePointsStatements(tenantId, plan.receipt.id, original.id, at)),
          // A bill paid from balances given back; a top-up's money and bonus taken back.
          ...(refundBalanceStatements(tenantId, plan.receipt.id, plan.balanceRefunds, at)),
          ...(reverseBalanceStatements(tenantId, plan.receipt.id, plan.balanceReversals, at)),
          printStatement(receiptPrintPayload(view, settings), at),
          await journalStatement(last, "receipt.storno", plan.receipt.id, view, at)
        ]);
      } catch (error) {
        // The member spent the top-up before it was cancelled: their balance would go below zero.
        if (isOverdrawn(error) && plan.balanceReversals.length) throw new Error("This top-up has been spent and cannot be cancelled", { cause: error });
        throw error;
      }
      return receiptDetail(await first("SELECT * FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, plan.receipt.id));
    });
  }

  /**
   * A member puts money in (会员储值充值): a top-up receipt (0% line, paid cash
   * or card — planTopUp), the money and the house's bonus added to their
   * balance, in one batch and in the journal, exactly as a sale is. Idempotent
   * on clientRequestId, so a tap sent twice tops up once.
   */
  async function topUp(input, role, pos = null) {
    const requestId = String(input.clientRequestId || uuid());
    const existing = await first("SELECT * FROM receipts WHERE tenant_id = ? AND client_request_id = ?", tenantId, requestId);
    if (existing) return topUpResult(existing);
    let fiscal;
    return retrying(async () => {
      const last = await lastJournal();
      const member = await first("SELECT * FROM customers WHERE tenant_id = ? AND id = ?", tenantId, String(input.memberId ?? ""));
      const settings = await getSettings();
      const plan = planTopUp({ ...input, clientRequestId: requestId }, {
        member, receiptNo: ((await first("SELECT MAX(receipt_no) AS no FROM receipts WHERE tenant_id = ?", tenantId))?.no ?? 0) + 1,
        settings, membership: settings.membership, role, staff: pos?.staff ?? null
      });
      const at = plan.receipt.createdAt;
      fiscal ??= await fiscalFor(plan.receipt, requestId);
      const view = fiscalView(plannedReceiptView(plan.receipt), fiscal);
      // The balance printed is a snapshot read just before the batch: a concurrent
      // top-up or spend in the same instant could make the paper differ by that amount
      // (the ledger is the truth; the receipt is a convenience line).
      const before = (await first("SELECT balance_cents FROM member_balances WHERE tenant_id = ? AND customer_id = ?", tenantId, plan.credit.memberId))?.balance_cents ?? 0;
      const statements = [
        sql(INSERT_RECEIPT_TENANT_SQL, tenantId, ...receiptRow(plan.receipt)),
        ...fiscalStatements(plan.receipt, fiscal),
        ...(topUpBalanceStatements(tenantId, plan.credit.memberId, plan.credit.principalCents, plan.credit.bonusCents, plan.receipt.id, at, plan.credit.reason, plan.credit.operator)),
        printStatement(receiptPrintPayload(view, settings, { memberBalance: { afterCents: before + plan.credit.principalCents + plan.credit.bonusCents, bonusCents: plan.credit.bonusCents } }), at),
        await journalStatement(last, "receipt.issued", plan.receipt.id, view, at)
      ];
      try {
        await batch(statements);
      } catch (error) {
        const committed = await first("SELECT * FROM receipts WHERE tenant_id = ? AND client_request_id = ?", tenantId, requestId);
        if (committed) return topUpResult(committed);
        throw error;
      }
      return topUpResult(await first("SELECT * FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, plan.receipt.id), plan.credit.memberId);
    });
  }

  /** A top-up's receipt, and the member's balance as it now stands. */
  async function topUpResult(receiptRow, memberId = null) {
    const id = memberId ?? parseJson(receiptRow.lines_json, [])[0]?.memberId;
    const member = id
      ? await first("SELECT customers.*, COALESCE((SELECT balance_cents FROM member_balances WHERE member_balances.tenant_id = customers.tenant_id AND member_balances.customer_id = customers.id), 0) AS balance_cents FROM customers WHERE tenant_id = ? AND id = ?", tenantId, String(id))
      : null;
    return { receipt: await receiptDetail(receiptRow), member: customerView(member) };
  }

  /** The day's closing (Z report) over the receipts since the last one. Null when there are none. */
  async function closeDay(role) {
    return retrying(async () => {
      const last = await lastJournal();
      const rows = await all(OPEN_RECEIPTS_TENANT_SQL, tenantId, tenantId);
      if (!rows.length) return null;
      const totals = closingTotals(rows);
      const id = uuid();
      const at = now();
      const closingNo = ((await first("SELECT MAX(closing_no) AS no FROM day_closings WHERE tenant_id = ?", tenantId))?.no ?? 0) + 1;
      const view = closingView({ id, closing_no: closingNo, totals_json: JSON.stringify(totals), created_at: at });
      await batch([
        sql("INSERT INTO day_closings (tenant_id, id, closing_no, first_receipt_no, last_receipt_no, totals_json, staff_role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", tenantId, id, closingNo, totals.firstReceiptNo, totals.lastReceiptNo, JSON.stringify(totals), role, at),
        printStatement(closingPrintPayload(view, await getSettings()), at),
        await journalStatement(last, "day.closed", id, view, at)
      ]);
      return closingView(await first("SELECT * FROM day_closings WHERE tenant_id = ? AND id = ?", tenantId, id));
    });
  }

  /** The journal between two days (from inclusive, to exclusive), checked link by link. */
  async function exportJournal(from, to) {
    const rows = await all("SELECT * FROM journal WHERE tenant_id = ? AND at >= ? AND at < ? ORDER BY seq", tenantId, from, to);
    const before = rows.length && rows[0].seq > 1 ? await first("SELECT * FROM journal WHERE tenant_id = ? AND seq = ?", tenantId, rows[0].seq - 1) : null;
    return { entries: rows.map(journalView), verification: await verifyJournal(rows, before) };
  }

  async function createServiceRequest(input) {
    const table = String(input.table || "").trim();
    if (!table) throw new Error("Service request requires a table number");
    // Asked again before anyone came: the same call, not a second one on the waiter's screen.
    const waiting = await first("SELECT * FROM service_requests WHERE tenant_id = ? AND table_no = ? AND type = ? AND status IN ('open', 'acknowledged') ORDER BY created_at LIMIT 1", tenantId, table, String(input.type || "").trim());
    if (waiting) return { ...serviceRequestView(waiting), repeated: true };
    const id = uuid();
    const timestamp = now();
    await run(
      "INSERT INTO service_requests (id, tenant_id, table_no, type, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?)",
      id, tenantId, table, String(input.type || "").trim(), timestamp, timestamp
    );
    return serviceRequestView(await first("SELECT * FROM service_requests WHERE tenant_id = ? AND id = ?", tenantId, id));
  }

  /** The calls nobody has dealt with yet, oldest first: what the POS floor shows. */
  async function openServiceRequests() {
    return (await all("SELECT * FROM service_requests WHERE tenant_id = ? AND status IN ('open', 'acknowledged') ORDER BY created_at LIMIT 100", tenantId)).map(serviceRequestView);
  }

  async function updateServiceRequest(id, status) {
    const current = await first("SELECT * FROM service_requests WHERE tenant_id = ? AND id = ?", tenantId, String(id));
    if (!current) return null;
    assertRequestTransition(current.status, status);
    await run("UPDATE service_requests SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?", status, now(), tenantId, String(id));
    return serviceRequestView(await first("SELECT * FROM service_requests WHERE tenant_id = ? AND id = ?", tenantId, String(id)));
  }

  async function savePrinter(input, id) {
    const current = id ? await first("SELECT * FROM printer_profiles WHERE tenant_id = ? AND id = ?", tenantId, String(id)) : null;
    if (id && !current) return null;
    const printer = normalizePrinter({ ...input, id: id || input.id }, current);
    const backup = JSON.parse(printer.capabilities).backupPrinterId;
    if (backup && !(await first("SELECT id FROM printer_profiles WHERE tenant_id = ? AND id = ?", tenantId, backup))) throw new Error("The backup printer does not exist");
    const timestamp = now();
    if (current) {
      await run(
        "UPDATE printer_profiles SET name = ?, transport = ?, address = ?, port = ?, role = ?, enabled = ?, capabilities_json = ?, updated_at = ? WHERE tenant_id = ? AND id = ?",
        printer.name, printer.transport, printer.address, printer.port, printer.role, printer.enabled, printer.capabilities, timestamp, tenantId, printer.id
      );
    } else {
      await run(
        "INSERT INTO printer_profiles (tenant_id, id, name, transport, address, port, role, enabled, capabilities_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        tenantId, printer.id, printer.name, printer.transport, printer.address, printer.port, printer.role, printer.enabled, printer.capabilities, timestamp, timestamp
      );
    }
    return printerView(await first("SELECT * FROM printer_profiles WHERE tenant_id = ? AND id = ?", tenantId, printer.id));
  }

  // ——— The account (shared/account.mjs): the same decisions server/database.mjs
  // makes; only the reads and writes differ.

  async function accountStatus() {
    return { registered: (await first(ACCOUNT_COUNT_SQL)).count > 0 };
  }

  /** One restaurant's accounts for the owner's page (no hashes). */
  async function listTenantAccounts(targetTenantId) {
    const rows = await all(ACCOUNTS_BY_TENANT_SQL, String(targetTenantId));
    return rows.map(ownerAccountView);
  }

  /**
   * Whether this restaurant has its own admin account with a password. Once it
   * has, the platform owner's account stops managing the restaurant and keeps
   * to the platform page (shared/http.mjs requireRole): until then it is the
   * only way in, so it keeps working.
   */
  async function tenantHasShopAdmin(targetTenantId) {
    return ((await first(TENANT_SHOP_ADMIN_COUNT_SQL, String(targetTenantId ?? tenantId)))?.count ?? 0) > 0;
  }

  async function openAccountSession(row) {
    const token = newSessionToken();
    const timestamp = now();
    const sessionTenant = row.tenant_id ?? DEFAULT_TENANT_ID;
    await run(DELETE_EXPIRED_ACCOUNT_SESSIONS_TENANT_SQL, sessionTenant, timestamp);
    await run(INSERT_ACCOUNT_SESSION_TENANT_SQL, sessionTenant, await hashSessionToken(token), row.id, new Date(Date.now() + ACCOUNT_SESSION_TTL_MS).toISOString(), timestamp);
    return { token, expiresInMs: ACCOUNT_SESSION_TTL_MS, account: accountView(row) };
  }

  async function registerAccount(input) {
    const { login, name, password } = normalizeRegistration(input);
    const stored = await hashPassword(password);
    const timestamp = now();
    const id = uuid();
    if (!(await run(REGISTER_ACCOUNT_SQL, id, DEFAULT_TENANT_ID, OWNER_ROLE, "active", login, name, "", stored.hash, stored.salt, stored.iterations, null, timestamp, timestamp))) return null;
    return openAccountSession(await first(ACCOUNT_BY_ID_SQL, id));
  }

  async function signInAccount(loginInput, password) {
    const row = await first(ACCOUNT_BY_LOGIN_SQL, String(loginInput ?? "").trim().toLowerCase());
    const stored = row ? storedPassword(row) : { hash: "", salt: ABSENT_PASSWORD_SALT, iterations: PASSWORD_ITERATIONS };
    const correct = await verifyPassword(String(password ?? ""), stored);
    return row && correct ? openAccountSession(row) : null;
  }

  async function updateAccount(accountId, input) {
    const row = await first(ACCOUNT_BY_ID_SQL, String(accountId));
    if (!row || !(await verifyPassword(String(input?.currentPassword ?? ""), storedPassword(row)))) return null;
    const login = input.login === undefined ? row.login : normalizeLogin(input.login);
    const name = input.name === undefined ? row.name : normalizeAccountName(input.name, login);
    const stored = input.password === undefined ? storedPassword(row) : await hashPassword(assertPassword(input.password, ADMIN_PASSWORD_MIN));
    // No readable copy of a password is kept anywhere: password_enc stays NULL.
    const passwordEnc = null;
    if (login !== row.login && (await first(ACCOUNT_BY_LOGIN_SQL, login))) throw new Error("That account name is taken");
    await run(UPDATE_ACCOUNT_SQL, login, name, row.email ?? "", stored.hash, stored.salt, stored.iterations, passwordEnc, now(), row.id);
    if (input.password !== undefined) await run(DELETE_ACCOUNT_SESSIONS_SQL, row.id);
    const updated = await first(ACCOUNT_BY_ID_SQL, row.id);
    return input.password !== undefined ? openAccountSession(updated) : { account: accountView(updated) };
  }

  async function recoverAccount(input) {
    const owner = await first(OWNER_ACCOUNT_SQL);
    if (!owner) {
      await registerAccount({ login: input?.login ?? MIGRATED_LOGIN, name: input?.name, password: input?.password });
      return { account: accountView(await first(OWNER_ACCOUNT_SQL)) };
    }
    const login = input?.login === undefined ? owner.login : normalizeLogin(input.login);
    const stored = await hashPassword(assertPassword(input?.password, ADMIN_PASSWORD_MIN));
    const passwordEnc = null;
    await run(UPDATE_ACCOUNT_SQL, login, normalizeAccountName(input?.name ?? owner.name, login), owner.email ?? "", stored.hash, stored.salt, stored.iterations, passwordEnc, now(), owner.id);
    await run(DELETE_ACCOUNT_SESSIONS_SQL, owner.id);
    return { account: accountView(await first(ACCOUNT_BY_ID_SQL, owner.id)) };
  }

  async function roleForSession(token) {
    if (!token) return null;
    const tokenHash = await hashSessionToken(token);
    const row = await first(ACCOUNT_SESSION_SQL, tokenHash);
    // Not the account's: a waiter's session on a POS device, perhaps.
    if (!row) {
      // Or one of the tenant's own role tokens (a kitchen screen, a tablet).
      const tenantToken = await tenantTokenFor(token);
      if (tenantToken) return { role: tenantToken.role, tenantId: tenantToken.tenantId };
      return posSession(token);
    }
    if (row.expires_at <= now()) {
      await run(DELETE_ACCOUNT_SESSION_SQL, tokenHash);
      return null;
    }
    return { role: "manager", account: accountView(row), tenantId: row.tenant_id ?? DEFAULT_TENANT_ID };
  }

  /**
   * Which tenant a request belongs to, from what it carries — before any
   * tenant is known, so every lookup here is global (no closure tenant).
   * Priority is the order the tokens identify their bearer: an admin session
   * (or a tenant role token, or a waiter's POS session), a paired device, a
   * table's card, a guest account, a booking's link, and last a restaurant
   * slug. Null when nothing identifies one: the caller falls back to the
   * default tenant. An expired session resolves nothing — the scoped store's
   * own auth still refuses it either way.
   */
  async function resolveTenant({ adminToken, deviceToken, tableToken, customerToken, reservationToken, slug } = {}) {
    if (adminToken) {
      const tokenHash = await hashSessionToken(adminToken);
      const accountRow = await first(ACCOUNT_SESSION_SQL, tokenHash);
      if (accountRow) {
        if (accountRow.expires_at <= now()) await run(DELETE_ACCOUNT_SESSION_SQL, tokenHash);
        else return accountRow.tenant_id ?? DEFAULT_TENANT_ID;
      }
      const tenantToken = await tenantTokenFor(adminToken);
      if (tenantToken) return tenantToken.tenantId;
      const posRow = await first(
        "SELECT pos_sessions.tenant_id FROM pos_sessions JOIN staff ON staff.id = pos_sessions.staff_id AND staff.tenant_id = pos_sessions.tenant_id WHERE pos_sessions.token_hash = ? AND pos_sessions.expires_at > ? AND staff.active = 1",
        tokenHash, now()
      );
      if (posRow) return posRow.tenant_id;
    }
    if (deviceToken) {
      const row = await first("SELECT tenant_id FROM pos_devices WHERE token_hash = ?", await hashSessionToken(deviceToken));
      if (row) return row.tenant_id;
    }
    if (tableToken) {
      const row = await first("SELECT tenant_id FROM restaurant_tables WHERE token = ?", String(tableToken));
      if (row) return row.tenant_id;
    }
    if (customerToken) {
      const row = await first("SELECT tenant_id FROM customer_sessions WHERE token_hash = ? AND expires_at > ?", await hashSessionToken(customerToken), now());
      if (row) return row.tenant_id;
    }
    if (reservationToken) {
      const row = await first("SELECT tenant_id FROM reservations WHERE token_hash = ?", await hashSessionToken(reservationToken));
      if (row) return row.tenant_id;
    }
    if (slug) {
      const row = await first(TENANT_BY_SLUG_SQL, normalizeTenantSlug(slug));
      if (row) return row.id;
    }
    return null;
  }

  // ——— The POS (shared/pos.mjs): devices, waiters, open tables, takeaway, settlement.

  async function pairDevice(nameInput) {
    const name = normalizeDeviceName(nameInput);
    const token = newSessionToken();
    const id = uuid();
    await run("INSERT INTO pos_devices (tenant_id, id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, NULL)", tenantId, id, name, await hashSessionToken(token), now());
    return { device: deviceView(await first("SELECT * FROM pos_devices WHERE tenant_id = ? AND id = ?", tenantId, id)), token };
  }

  async function deviceForToken(token) {
    if (!token) return null;
    const row = await first("SELECT * FROM pos_devices WHERE tenant_id = ? AND token_hash = ?", tenantId, await hashSessionToken(token));
    if (row) await run("UPDATE pos_devices SET last_seen_at = ? WHERE tenant_id = ? AND id = ?", now(), tenantId, row.id);
    return row ?? null;
  }

  async function saveStaff(input, id = null) {
    const current = id ? await first("SELECT * FROM staff WHERE tenant_id = ? AND id = ?", tenantId, String(id)) : null;
    if (id && !current) return null;
    const staff = normalizeStaffInput(input, current);
    const at = now();
    try {
      if (current) {
        const pin = staff.pin ? await hashPassword(staff.pin) : null;
        await batch([
          sql("UPDATE staff SET name = ?, role = ?, active = ?, updated_at = ? WHERE tenant_id = ? AND id = ?", staff.name, staff.role, staff.active ? 1 : 0, at, tenantId, current.id),
          ...(pin ? [
            sql("UPDATE staff SET pin_hash = ?, pin_salt = ?, pin_iterations = ?, updated_at = ? WHERE tenant_id = ? AND id = ?", pin.hash, pin.salt, pin.iterations, at, tenantId, current.id),
            sql("INSERT INTO staff_pins (staff_id, tenant_id, pin_code, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(staff_id) DO UPDATE SET pin_code = excluded.pin_code, updated_at = excluded.updated_at", current.id, tenantId, staff.pin, at)
          ] : []),
          // A waiter switched off, or given a new PIN, is signed out everywhere.
          ...(!staff.active || pin ? [sql("DELETE FROM pos_sessions WHERE tenant_id = ? AND staff_id = ?", tenantId, current.id)] : [])
        ]);
        return staffView(await first("SELECT * FROM staff WHERE tenant_id = ? AND id = ?", tenantId, current.id));
      }
      const { hash, salt, iterations } = await hashPassword(staff.pin);
      const newId = uuid();
      await batch([
        sql("INSERT INTO staff (tenant_id, id, name, role, pin_hash, pin_salt, pin_iterations, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          tenantId, newId, staff.name, staff.role, hash, salt, iterations, staff.active ? 1 : 0, at, at),
        sql("INSERT INTO staff_pins (staff_id, tenant_id, pin_code, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(staff_id) DO UPDATE SET pin_code = excluded.pin_code, updated_at = excluded.updated_at",
          newId, tenantId, staff.pin, at)
      ]);
      return staffView(await first("SELECT * FROM staff WHERE tenant_id = ? AND id = ?", tenantId, newId));
    } catch (error) {
      if (/UNIQUE constraint failed: staff\.(tenant_id, staff\.)?name/.test(String(error?.message))) throw new Error("There is already a waiter of that name", { cause: error });
      throw error;
    }
  }

  async function deleteStaff(id) {
    const staffId = String(id ?? "").trim();
    if (!staffId) return false;
    const row = await first("SELECT id FROM staff WHERE tenant_id = ? AND id = ?", tenantId, staffId);
    if (!row) return false;
    await batch([
      sql("DELETE FROM pos_sessions WHERE tenant_id = ? AND staff_id = ?", tenantId, staffId),
      sql("DELETE FROM table_claims WHERE tenant_id = ? AND staff_id = ?", tenantId, staffId),
      sql("DELETE FROM staff_pins WHERE tenant_id = ? AND staff_id = ?", tenantId, staffId),
      sql("DELETE FROM roster_shifts WHERE tenant_id = ? AND staff_id = ?", tenantId, staffId),
      sql("DELETE FROM staff WHERE tenant_id = ? AND id = ?", tenantId, staffId)
    ]);
    return true;
  }

  async function posSignIn(device, target, pin) {
    const staffId = typeof target === "string" ? target : target?.staffId;
    const name = typeof target === "object" && target ? String(target.name ?? "").trim().replace(/\s+/g, " ") : "";
    const row = staffId
      ? await first("SELECT * FROM staff WHERE tenant_id = ? AND id = ?", tenantId, String(staffId))
      : name
        ? await first("SELECT * FROM staff WHERE tenant_id = ? AND LOWER(TRIM(name)) = LOWER(?)", tenantId, name)
        : null;
    if (!row || !row.active) return null;
    const hasPin = pin !== undefined && String(pin) !== "";
    if (row.role === "manager" && !hasPin) {
      const error = new Error("Manager PIN is required");
      error.code = "PIN_REQUIRED";
      error.status = 403;
      throw error;
    }
    const stored = { hash: row.pin_hash, salt: row.pin_salt, iterations: row.pin_iterations };
    const correct = hasPin ? await verifyPassword(String(pin), stored) : true;
    if (!correct) return null;
    const token = newSessionToken();
    // 单设备登录（顶号）：同一员工在新设备登录时，踢出旧设备会话并释放其遗留桌台锁，避免切设备后自己锁自己。
    await run("DELETE FROM pos_sessions WHERE tenant_id = ? AND staff_id = ?", tenantId, row.id);
    await run("DELETE FROM table_claims WHERE tenant_id = ? AND staff_id = ? AND device_id <> ?", tenantId, row.id, device.id);
    await run("INSERT INTO pos_sessions (tenant_id, token_hash, staff_id, device_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      tenantId, await hashSessionToken(token), row.id, device.id, new Date(Date.now() + POS_SESSION_TTL_MS).toISOString(), now());
    return { token, staff: staffView(row), expiresInMs: POS_SESSION_TTL_MS };
  }

  async function posSession(token) {
    const row = await first(
      "SELECT pos_sessions.*, staff.name AS staff_name, staff.role AS staff_role, staff.active AS staff_active FROM pos_sessions JOIN staff ON staff.id = pos_sessions.staff_id AND staff.tenant_id = pos_sessions.tenant_id WHERE pos_sessions.tenant_id = ? AND token_hash = ?",
      tenantId, await hashSessionToken(token)
    );
    if (!row) return null;
    if (row.expires_at <= now() || !row.staff_active) {
      await run("DELETE FROM pos_sessions WHERE tenant_id = ? AND token_hash = ?", tenantId, row.token_hash);
      return null;
    }
    return { role: row.staff_role === "manager" ? "manager" : "staff", staff: { id: row.staff_id, name: row.staff_name }, deviceId: row.device_id, tenantId };
  }

  async function claimTable(tableInput, pos, { shared } = {}) {
    const table = String(tableInput).trim().toUpperCase();
    const at = now();
    // Who held the table before this call decides the fence: a different device
    // taking a free or lapsed table bumps the epoch, while the same device
    // renewing leaves it. Read before the upsert overwrites it.
    const before = await first("SELECT device_id, expires_at FROM table_claims WHERE tenant_id = ? AND table_no = ?", tenantId, table);
    await run(CLAIM_UPSERT_SQL, tenantId, table, pos.deviceId, pos.staff?.id ?? null, pos.staff?.name ?? null, new Date(Date.now() + CLAIM_TTL_MS).toISOString(), at);
    const row = await first(CLAIM_WITH_META_SQL, tenantId, table);
    // Another device's non-shared table is closed to this one: stop before
    // touching anything. A shared table, or one this device now owns, reads on.
    assertClaim(row, pos.deviceId, at);
    // A device joining a live shared table does not own the row, so the upsert
    // left it untouched: it rides alongside the lead rather than taking over.
    const joiningShared = Boolean(row?.shared) && row.device_id !== pos.deviceId && row.expires_at > at;
    // A takeover (different device, or a free or lapsed table) that actually
    // changed the owner climbs the fence and starts the mode fresh, so a stale
    // collaborative flag left by an earlier party is not inherited. `shared`
    // undefined (the hold heartbeat) keeps the current mode; true/false set it.
    const tookOver = row?.device_id === pos.deviceId && (!before || before.expires_at <= at || before.device_id !== pos.deviceId);
    const sharedNow = shared === undefined ? (tookOver ? 0 : Number(Boolean(row?.shared))) : (shared ? 1 : 0);
    await run(CLAIM_META_UPSERT_SQL, tenantId, table, sharedNow, at, tookOver ? 1 : 0);
    if (joiningShared) {
      // Keep the shared table's hold from lapsing while this device is active.
      await run("UPDATE table_claims SET expires_at = ? WHERE tenant_id = ? AND table_no = ?", new Date(Date.now() + CLAIM_TTL_MS).toISOString(), tenantId, table);
    }
    return claimView(await first(CLAIM_WITH_META_SQL, tenantId, table), at);
  }

  function tableConflict(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  /**
   * Throws unless nobody is at the table: no bill left open, no waiter with it
   * open on a POS, no guests ordering from their phones. What renumbering or
   * removing a table waits for.
   */
  async function assertTableIdle(tableNo) {
    const at = now();
    const claim = claimView(await first("SELECT * FROM table_claims WHERE tenant_id = ? AND table_no = ?", tenantId, tableNo), at);
    if (claim) throw tableConflict(`Table ${tableNo} is open on a POS (${claim.staffName ?? "?"})`, "TABLE_IN_USE");
    const open = (await first("SELECT COUNT(*) AS n FROM orders WHERE tenant_id = ? AND table_no = ? AND billed_at IS NULL AND status <> 'cancelled'", tenantId, tableNo))?.n ?? 0;
    if (open) throw tableConflict(`Table ${tableNo} still has a bill open`, "TABLE_IN_USE");
    if (await first("SELECT table_no FROM table_sessions WHERE tenant_id = ? AND table_no = ? AND expires_at > ?", tenantId, tableNo, at)) throw tableConflict(`Table ${tableNo} is open for guests to order`, "TABLE_IN_USE");
  }

  async function holdsTable(tableInput, deviceId) {
    return holdsClaim(await first("SELECT * FROM table_claims WHERE tenant_id = ? AND table_no = ?", tenantId, String(tableInput).trim().toUpperCase()), deviceId);
  }

  async function newTakeaway(pos) {
    const since = `${now().slice(0, 10)}T00:00:00.000Z`;
    let next = (await first(NEXT_PICKUP_SQL, tenantId, since))?.next ?? 1;
    for (;; next += 1) {
      try {
        return { table: `${TAKEAWAY_PREFIX}${next}`, pickupNo: next, claim: await claimTable(`${TAKEAWAY_PREFIX}${next}`, pos) };
      } catch (error) {
        if (error.code !== "TABLE_CLAIMED") throw error;
      }
    }
  }

  /**
   * 转桌 / 并台: an open table's unbilled orders move to another table.
   * Onto a free table it is a plain move; onto a table with its own open
   * bill it is a merge, and that takes saying so — a typed number or a stale
   * client must never silently fold two bills into one. Null when the source
   * has nothing open.
   */
  async function moveTable(fromInput, toInput, pos, { merge = false } = {}) {
    const from = normalizeTableNo(fromInput);
    const to = normalizeTableNo(toInput);
    if (from === to) throw new Error("That is the same table");
    return retrying(async () => {
      const last = await lastJournal();
      assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, from), pos.deviceId);
      assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, to), pos.deviceId);
      const open = (await first("SELECT COUNT(*) AS n FROM orders WHERE tenant_id = ? AND table_no = ? AND billed_at IS NULL AND status <> 'cancelled'", tenantId, from))?.n ?? 0;
      if (!open) return null;
      if (!merge) {
        const targetOpen = (await first("SELECT COUNT(*) AS n FROM orders WHERE tenant_id = ? AND table_no = ? AND billed_at IS NULL AND status <> 'cancelled'", tenantId, to))?.n ?? 0;
        if (targetOpen) {
          const error = new Error(
            `Table ${to} already has an open bill — merge the tables to combine them`,
          );
          error.code = "TABLE_OCCUPIED";
          throw error;
        }
      }
      const at = now();
      // Guests' orders still waiting for a waiter go with the bill: approved later, they would
      // otherwise land on the table the guests have left.
      const waiting = await all("SELECT id, input_json FROM guest_order_approvals WHERE tenant_id = ? AND table_no = ? AND channel = 'dine-in' AND status = 'pending'", tenantId, from);
      const followWaiting = waiting.map((row) => {
        let input = {};
        try { input = JSON.parse(row.input_json ?? "{}"); } catch { /* moved without it */ }
        return sql("UPDATE guest_order_approvals SET table_no = ?, input_json = ? WHERE tenant_id = ? AND id = ? AND status = 'pending'", to, JSON.stringify({ ...input, table: to }), tenantId, row.id);
      });
      await batch([
        sql("UPDATE orders SET table_no = ?, updated_at = ? WHERE tenant_id = ? AND table_no = ? AND billed_at IS NULL AND status <> 'cancelled'", to, at, tenantId, from),
        ...followWaiting,
        sql("DELETE FROM table_claims WHERE tenant_id = ? AND table_no = ? AND device_id = ?", tenantId, from, pos.deviceId),
        // The table the bill left behind lets go of its collaborative flag too.
        sql("DELETE FROM table_claim_meta WHERE tenant_id = ? AND table_no = ?", tenantId, from),
        ...(moveTableSessionStatements(tenantId, from, to, await getSettings(), pos.staff?.name)),
        await journalStatement(last, "table.moved", from, { from, to, orders: open, staffName: pos.staff?.name ?? null }, at)
      ]);
      return { from, to, moved: open };
    });
  }

  async function reprintReceipt(id) {
    const view = await receiptDetail(await first("SELECT * FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, String(id)));
    if (!view) return false;
    const at = now();
    await batch([printStatement(receiptPrintPayload(view, await getSettings(), { copy: true }), at)]);
    return true;
  }

  /**
   * Takes dishes sent to the kitchen off this table's bill (shared/register.mjs,
   * planVoid). Two voids of the same dish at once read the same journal entry;
   * the second batch fails on its number and is worked out again.
   */
  async function voidItem(tableInput, input, pos, role) {
    const table = normalizeTableNo(tableInput);
    return retrying(async () => {
      const last = await lastJournal();
      assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, table), pos.deviceId);
      const at = now();
      const plan = planVoid(input, await first(VOID_ITEM_SQL, tenantId, String(input?.orderItemId ?? "")), { table, staff: pos.staff, role, at });
      const entry = plan.void;
      await batch([
        // INSERT_VOID_SQL (register.mjs) carries no tenant column: the store writes its own.
        sql("INSERT INTO order_item_voids (tenant_id, id, order_item_id, order_id, table_no, quantity, amount_cents, reason, staff_id, staff_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", tenantId, entry.id, entry.orderItemId, entry.orderId, entry.table, entry.quantity, entry.amountCents, entry.reason, entry.staffId, entry.staffName, at),
        // Not cooked after all: the portions go back on today's count.
        sql(RETURN_STOCK_SQL, entry.quantity, at, tenantId, String(plan.productId ?? ""), restaurantDay((await getSettings()).timeZone)),
        sql("INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)", tenantId, plan.printJob.id, plan.printJob.orderId, plan.printJob.printerRole, plan.printJob.payloadJson, at, at),
        await journalStatement(last, plan.journal.kind, plan.journal.ref, plan.journal.payload, at),
        // The last open dish voided, and the rest paid: the table is settled.
        sql(SETTLE_PAID_TABLE_TENANT_SQL, at, at, tenantId, table, tenantId, table),
        sql(UNLOCK_PAID_TABLE_TENANT_SQL, at, tenantId, table, tenantId, table)
      ]);
      return { id: entry.id, orderItemId: entry.orderItemId, quantity: entry.quantity, amountCents: entry.amountCents, reason: entry.reason, staffName: entry.staffName, createdAt: at };
    });
  }

  /**
   * 催菜: queue a reminder ticket to the kitchen for a dish already sent on this
   * table. No journal entry — it changes nothing, it only prints (shared/register.mjs,
   * planUrge).
   */
  async function urgeItem(tableInput, orderItemId, pos) {
    const table = normalizeTableNo(tableInput);
    assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, table), pos.deviceId);
    const plan = planUrge(await first(VOID_ITEM_SQL, tenantId, String(orderItemId ?? "")), { table, staff: pos.staff, at: now() });
    const at = now();
    await batch([
      sql("INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)", tenantId, plan.printJob.id, plan.printJob.orderId, plan.printJob.printerRole, plan.printJob.payloadJson, at, at)
    ]);
    return { orderItemId: String(orderItemId), printJobId: plan.printJob.id };
  }

  /**
   * 叫起: fire a held (等叫) dish — clear its hold and print it to the kitchen
   * now. Only the device that holds the table may fire. Nothing fiscal changes.
   */
  async function fireItem(tableInput, orderItemId, pos) {
    const table = normalizeTableNo(tableInput);
    assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, table), pos.deviceId);
    const plan = planFire(await first(VOID_ITEM_SQL, tenantId, String(orderItemId ?? "")), { table, staff: pos.staff, at: now() });
    const at = now();
    await batch([
      sql("DELETE FROM order_item_holds WHERE tenant_id = ? AND order_item_id = ?", tenantId, String(orderItemId)),
      sql("INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)", tenantId, plan.printJob.id, plan.printJob.orderId, plan.printJob.printerRole, plan.printJob.payloadJson, at, at)
    ]);
    return { orderItemId: String(orderItemId), printJobId: plan.printJob.id };
  }

  async function settleStaff(staffId, role) {
    return retrying(async () => {
      const last = await lastJournal();
      const staff = await first("SELECT * FROM staff WHERE tenant_id = ? AND id = ?", tenantId, String(staffId));
      const rows = staff ? await all(OPEN_STAFF_RECEIPTS_SQL, tenantId, staff.id, staff.id) : [];
      if (!rows.length) return null;
      const totals = settlementTotals(rows, await all(OPEN_STAFF_VOIDS_SQL, tenantId, staff.id, staff.id));
      const id = uuid();
      const at = now();
      const view = settlementView({ id, staff_id: staff.id, staff_name: staff.name, totals_json: JSON.stringify(totals), created_at: at });
      await batch([
        sql("INSERT INTO staff_settlements (tenant_id, id, staff_id, staff_name, last_receipt_no, totals_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", tenantId, id, staff.id, staff.name, totals.lastReceiptNo, JSON.stringify(totals), at),
        printStatement({ kind: "settlement", company: companyOf(await getSettings()), settlement: view }, at),
        await journalStatement(last, "staff.settled", id, { ...view, by: role }, at)
      ]);
      return settlementView(await first("SELECT * FROM staff_settlements WHERE tenant_id = ? AND id = ?", tenantId, id));
    });
  }

  // ——— The cash drawer (shared/drawer.mjs): opened with a float, money in and out, counted at the end.

  const drawerError = (message, code) => Object.assign(new Error(message), { code });

  /** A drawer with its figures: so far while open, as counted once closed. */
  async function drawerDetail(row) {
    if (!row) return null;
    const movements = await all(DRAWER_MOVEMENTS_SQL, tenantId, row.id);
    const totals = row.closed_at ? null : drawerTotals(row, await all(DRAWER_RECEIPTS_SQL, tenantId, row.after_receipt_no), movements);
    return drawerView(row, totals, movements);
  }

  async function openDrawer(input, staff = null) {
    const floatCents = floatOf(input);
    return retrying(async () => {
      const last = await lastJournal();
      const id = uuid();
      const at = now();
      try {
        await batch([
          sql(INSERT_DRAWER_SQL, tenantId, id, tenantId, floatCents, staff?.name ?? null, at),
          await journalStatement(last, "drawer.opened", id, { floatCents, by: staff?.name ?? null }, at)
        ]);
      } catch (error) {
        if (/UNIQUE constraint failed: drawer_sessions\.(tenant_id, drawer_sessions\.)?open_flag/.test(String(error?.message ?? error))) throw drawerError("The drawer is open already: count it before opening it again", "DRAWER_OPEN");
        throw error;
      }
      return drawerDetail(await first("SELECT * FROM drawer_sessions WHERE tenant_id = ? AND id = ?", tenantId, id));
    });
  }

  async function moveCash(input, staff = null) {
    return retrying(async () => {
      const session = await first(OPEN_DRAWER_SQL, tenantId);
      if (!session) throw drawerError("Open the drawer first", "NO_DRAWER");
      const last = await lastJournal();
      const at = now();
      const movement = planMovement(session, input, { staff, at });
      await batch([
        sql(INSERT_MOVEMENT_SQL, tenantId, movement.id, movement.kind, movement.amountCents, movement.reason, movement.staffId, movement.staffName, at, tenantId, session.id),
        await journalStatement(last, movement.kind === "in" ? "drawer.in" : "drawer.out", session.id, { amountCents: movement.amountCents, reason: movement.reason, by: movement.staffName }, at)
      ]);
      const row = await first("SELECT * FROM drawer_movements WHERE tenant_id = ? AND id = ?", tenantId, movement.id);
      // Counted by someone else in between: the movement had no drawer to go into.
      if (!row) throw drawerError("The drawer was counted meanwhile: open it again", "NO_DRAWER");
      return movementView(row);
    });
  }

  /** Counts the open drawer (Kassensturz) and closes it; the slip goes to the front printer. */
  async function closeDrawer(input, staff = null) {
    const counted = countedOf(input);
    const note = String(input?.note ?? "").trim().slice(0, 200) || null;
    return retrying(async () => {
      const session = await first(OPEN_DRAWER_SQL, tenantId);
      if (!session) throw drawerError("No drawer is open", "NO_DRAWER");
      const last = await lastJournal();
      const at = now();
      const movements = await all(DRAWER_MOVEMENTS_SQL, tenantId, session.id);
      const totals = drawerTotals(session, await all(DRAWER_RECEIPTS_SQL, tenantId, session.after_receipt_no), movements, counted.cents);
      const closed = { ...session, open_flag: null, closed_at: at, closed_by: staff?.name ?? null, counts_json: counted.counts ? JSON.stringify(counted.counts) : null, totals_json: JSON.stringify(totals), note };
      const view = drawerView(closed, totals, movements);
      await batch([
        sql(CLOSE_DRAWER_SQL, at, closed.closed_by, totals.lastReceiptNo ?? session.after_receipt_no, counted.cents, closed.counts_json, closed.totals_json, note, tenantId, session.id),
        printStatement(drawerPrintPayload(view, companyOf(await getSettings())), at),
        await journalStatement(last, "drawer.closed", session.id, { ...totals, counts: counted.counts, note, by: closed.closed_by }, at)
      ]);
      return drawerDetail(await first("SELECT * FROM drawer_sessions WHERE tenant_id = ? AND id = ?", tenantId, session.id));
    });
  }

  async function signOut(token) {
    if (!token) return false;
    return (await run(DELETE_ACCOUNT_SESSION_SQL, await hashSessionToken(token))) > 0;
  }

  async function getSettings() {
    // Read on nearly every request (the menu, every guest order, the table
    // checks), yet it changes only when the owner saves settings — cached per
    // tenant, dropped the moment a write touches app_settings/restaurant_settings.
    const version = menuVersion();
    const hit = cache.settings.get(tenantId);
    if (hit && hit.version === version && Date.now() - hit.at < MENU_CACHE_TTL_MS) return hit.value;
    const values = Object.fromEntries((await all("SELECT key, value FROM app_settings WHERE tenant_id = ?", tenantId)).map((row) => [row.key, row.value]));
    const view = settingsView(await first("SELECT * FROM restaurant_settings WHERE tenant_id = ?", tenantId), values);
    cache.settings.set(tenantId, { version, at: Date.now(), value: view });
    return view;
  }

  /** Any subset of the settings may come; the ones left out keep their value.
   *  All of it is checked before any of it is written. */
  async function saveSettings(input) {
    const { menuTheme, rows } = normalizeSettingsInput(input);
    const timestamp = now();
    if (menuTheme !== undefined) {
      await run(
        `INSERT INTO restaurant_settings (tenant_id, menu_theme, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET menu_theme = excluded.menu_theme, updated_at = excluded.updated_at`,
        tenantId, menuTheme, timestamp
      );
    }
    for (const [key, value] of rows) {
      await run(
        `INSERT INTO app_settings (tenant_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        tenantId, key, value, timestamp
      );
    }
    return getSettings();
  }

  /** The audit writer the HTTP layer and the owner methods share: the entry lands under this store's tenant (or `auditTenantId`). */
  async function recordAudit(entry, auditTenantId = tenantId) {
    await run(
      "INSERT INTO audit_log (tenant_id, id, at, role, ip, method, route, status, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      auditTenantId, uuid(), now(), String(entry.role), String(entry.ip ?? ""), String(entry.method),
      String(entry.route), Number(entry.status), JSON.stringify(entry.detail ?? {})
    );
  }

  // ——— Tenants, and the owner's account powers (shared/tenant.mjs, shared/account.mjs).

  /** A tenant by id, or null. */
  async function getTenant(id) {
    return tenantView(await first(TENANT_BY_ID_SQL, String(id)));
  }

  /** One account, by id, across tenants — the owner routes gate it to the owner role. */
  async function getAccount(id) {
    const row = await first(ACCOUNT_BY_ID_SQL, String(id));
    return row ? accountView(row) : null;
  }

  async function listTenants() {
    // Read on every tokenless request to route it to the one restaurant, yet
    // the tenant list changes only when one is opened or closed (which clears
    // this). Cached deployment-wide; a short TTL bounds cross-isolate lag.
    if (cache.tenants && Date.now() - cache.tenants.at < TENANTS_CACHE_TTL_MS) return cache.tenants.value;
    const value = (await all(LIST_TENANTS_SQL)).map(tenantView);
    cache.tenants = { at: Date.now(), value };
    return value;
  }

  /**
   * A new restaurant. Its id is `t_<slug>` unless one is given. A tenant
   * with the same slug or id already there throws instead of failing on the
   * UNIQUE index.
   */
  async function createTenant(input) {
    const slug = normalizeTenantSlug(input?.slug);
    const id = input?.id === undefined ? `t_${slug}` : String(input.id);
    const name = normalizeTenantName(input?.name, slug);
    const config = normalizeTenantConfig(input?.config ?? {});
    const at = now();
    if (await first(TENANT_BY_ID_SQL, id)) throw new Error(`Tenant ${id} already exists`);
    if (await first(TENANT_BY_SLUG_SQL, slug)) throw new Error(`Tenant ${slug} already exists`);
    await run(INSERT_TENANT_SQL, id, slug, name, "active", JSON.stringify(config), at, at);
    return tenantView(await first(TENANT_BY_ID_SQL, id));
  }

  /**
   * Every table that carries tenant_id (server/database.mjs, SCHEMA_SQL) —
   * the per-tenant export and full delete walk exactly this list, so a table
   * added without a tenant_id column is a schema bug, not a leak. The
   * isolation tests assert the list matches the live schema. `tenants`
   * itself is not in the list: its key is `id`, and the tenant row goes last.
   * The order is the delete's order: children before the rows they point at,
   * because the foreign keys are enforced on node:sqlite.
   */
  const TENANT_TABLES = [
    "account_sessions", "account_tokens", "balance_ledger", "birthday_greetings",
    "customer_favorites", "customer_sessions", "drawer_movements", "guest_orders",
    "member_balances", "member_birthdays", "points_ledger", "order_item_holds",
    "order_item_notes", "order_item_vat_splits", "order_item_voids", "order_staff",
    "print_jobs", "receipt_items", "vouchers", "pos_sessions", "printer_status",
    "product_media", "product_stock",
    "app_settings", "audit_log", "balance_operators", "customer_verified_emails",
    "day_closings", "delivery_orders", "discovered_printers", "email_codes",
    "journal", "mail_outbox", "media_files", "print_bridges", "reservation_reminders", "reservation_dining", "guest_order_approvals",
    "reservations", "restaurant_settings", "restaurant_tables", "service_requests",
    "promotions", "member_consent", "broadcasts", "broadcast_sends", "roster_shifts",
    "customer_contacts", "member_cards", "member_code_tokens", "staff_pins", "staff_settlements", "table_claim_meta", "table_claims", "table_sessions",
    "tenant_tokens", "waitlist",
    "order_items", "receipts", "customers", "accounts", "staff", "pos_devices",
    "printer_profiles", "products", "drawer_sessions",
    "orders",
  ];

  /** This restaurant's secret for live tickets, made on first use. Never leaves the store. */
  async function liveSecret(forTenant = tenantId) {
    const read = () => first("SELECT value FROM app_settings WHERE tenant_id = ? AND key = 'live_secret'", forTenant);
    let row = await read();
    if (!row) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const secret = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      await run("INSERT OR IGNORE INTO app_settings (tenant_id, key, value, updated_at) VALUES (?, 'live_secret', ?, ?)", forTenant, secret, now());
      row = await read();
    }
    return row.value;
  }

  /** What a signed-in device needs to open its restaurant's live channel: the restaurant's address and a short-lived ticket. */
  async function liveTicket() {
    const tenant = tenantView(await first(TENANT_BY_ID_SQL, tenantId));
    const expiresAt = Date.now() + LIVE_TICKET_MS;
    return { restaurant: tenant?.slug ?? DEFAULT_TENANT_SLUG, ticket: await signLiveTicket(await liveSecret(), tenantId, expiresAt), expiresAt };
  }

  /**
   * Which restaurant a live socket listens to, and whether it may hear the
   * floor. The restaurant is named by its address; a staff socket proves it with
   * a ticket. Without an address the socket is the default restaurant's, which
   * is how devices from before tickets still connect while it is the only one. Null for a restaurant that
   * is unknown or turned off.
   */
  async function resolveLiveSocket({ slug, ticket, role } = {}) {
    const row = slug ? await first(TENANT_BY_SLUG_SQL, normalizeTenantSlug(slug)) : await first(TENANT_BY_ID_SQL, DEFAULT_TENANT_ID);
    if (!row || row.status !== "active") return null;
    // A device from before tickets names no restaurant: it is the default one's
    // only while the deployment still has just that one. With a second restaurant
    // it hears what guests hear, and the print helper falls back to polling.
    const legacyStaff = !slug && !ticket && role === "staff" && (await listTenants()).length === 1;
    const staff = role === "staff" && (legacyStaff || (Boolean(ticket) && await liveTicketValid(await liveSecret(row.id), row.id, ticket)));
    return { tenantId: row.id, staff };
  }

  /**
   * Turn a restaurant off or on (and rename it). A disabled restaurant keeps
   * every row and loses all access: the HTTP layer answers 403 for it. The
   * default restaurant is the deployment's own and cannot be turned off.
   */
  async function updateTenant(tenantIdArg, input = {}) {
    const targetId = String(tenantIdArg ?? tenantId);
    const row = await first(TENANT_BY_ID_SQL, targetId);
    if (!row) throw new Error("No such tenant");
    const status = input.status === undefined ? row.status : input.status;
    if (!["active", "disabled"].includes(status)) throw new Error("Status is active or disabled");
    if (targetId === DEFAULT_TENANT_ID && status !== "active") throw new Error("The default tenant cannot be disabled");
    const name = input.name === undefined ? row.name : normalizeTenantName(input.name, row.name);
    let configJson = row.config_json;
    if (input.signing !== undefined) {
      // Receipt signing settings (shared/signing.mjs): validated, merged into this tenant's config only.
      const current = tenantView(row).config;
      configJson = JSON.stringify({ ...current, signing: normalizeSigningConfig({ ...(current.signing ?? {}), ...input.signing }) });
    }
    await run("UPDATE tenants SET status = ?, name = ?, config_json = ?, updated_at = ? WHERE id = ?", status, name, configJson, now(), targetId);
    cache.tenants = null;
    return tenantView(await first(TENANT_BY_ID_SQL, targetId));
  }

  /**
   * How each restaurant is doing, as numbers only — never an order, a guest or
   * a price list: orders in the last 24 hours and in all, the sales of those
   * 24 hours, the last order, how many dishes, accounts and guests it has.
   * What the owner's dashboard shows; the restaurants' data stays theirs.
   */
  async function tenantStats() {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const stats = new Map();
    const row = (id) => {
      if (!stats.has(id)) stats.set(id, { orders24h: 0, salesCents24h: 0, ordersTotal: 0, lastOrderAt: null, products: 0, accounts: 0, guests: 0 });
      return stats.get(id);
    };
    for (const r of await all("SELECT tenant_id, COUNT(*) AS n, MAX(created_at) AS last, SUM(CASE WHEN created_at >= ? AND status <> 'cancelled' THEN 1 ELSE 0 END) AS recent, SUM(CASE WHEN created_at >= ? AND status <> 'cancelled' THEN total_cents ELSE 0 END) AS sales FROM orders GROUP BY tenant_id", since, since)) {
      Object.assign(row(r.tenant_id), { ordersTotal: r.n, lastOrderAt: r.last, orders24h: r.recent ?? 0, salesCents24h: r.sales ?? 0 });
    }
    for (const [table, key] of [["products", "products"], ["accounts", "accounts"], ["customers", "guests"]]) {
      for (const r of await all(`SELECT tenant_id, COUNT(*) AS n FROM ${table} GROUP BY tenant_id`)) row(r.tenant_id)[key] = r.n;
    }
    return Object.fromEntries(stats);
  }

  /**
   * The tenant's whole database, as plain rows — the export a restaurant
   * takes with it when it moves, or the owner keeps before a delete. Raw
   * rows, not views: the shape is the schema's, for a restore, not the API's.
   */
  async function exportTenantData(tenantIdArg) {
    const targetId = String(tenantIdArg ?? tenantId);
    const tenant = tenantView(await first(TENANT_BY_ID_SQL, targetId));
    if (!tenant) throw new Error("No such tenant");
    const tables = {};
    for (const name of TENANT_TABLES) tables[name] = await all(`SELECT * FROM ${name} WHERE tenant_id = ? ORDER BY rowid`, targetId);
    return { tenant, tables };
  }

  /**
   * The tenant, gone: every row it owns in every tenant table, then the
   * tenant row itself, in one batch — all or nothing. The default tenant
   * cannot be deleted: it is the deployment's own restaurant. This does not
   * audit: the audit row would be deleted with the tenant. The caller — the
   * owner dashboard (phase 3), acting as the platform owner — audits the
   * delete into the default tenant instead.
   */
  async function deleteTenant(tenantIdArg) {
    const targetId = String(tenantIdArg ?? tenantId);
    if (targetId === DEFAULT_TENANT_ID) throw new Error("The default tenant cannot be deleted");
    const tenant = tenantView(await first(TENANT_BY_ID_SQL, targetId));
    if (!tenant) throw new Error("No such tenant");
    const statements = [];
    for (const name of TENANT_TABLES) {
      // A receipt that refers to another receipt cannot go while the receipt
      // it refers to is still there: referrers first, then the rest.
      if (name === "receipts") statements.push(sql("DELETE FROM receipts WHERE tenant_id = ? AND refers_to IS NOT NULL", targetId));
      statements.push(sql(`DELETE FROM ${name} WHERE tenant_id = ?`, targetId));
    }
    const counts = await batch(statements);
    const deleted = {};
    let i = 0;
    for (const name of TENANT_TABLES) {
      deleted[name] = counts[i++];
      if (name === "receipts") deleted[name] += counts[i++];
    }
    await run("DELETE FROM tenants WHERE id = ?", targetId);
    return { tenant, deleted };
  }

  /**
   * Copies the default tenant's seed catalogue into a new tenant: every dish
   * and set menu under a NEW id (`<tenant>-<seed id>`, the seed ids would
   * collide on the products table's global id), bundle references remapped to
   * the new ids, the dishes' photos copied to new media files with the
   * product_media urls rewritten to them, and any stock rows carried over.
   * A tenant that already has dishes is left alone.
   */
  async function provisionTenant(tenantIdArg) {
    const targetId = String(tenantIdArg ?? tenantId);
    const tenant = tenantView(await first(TENANT_BY_ID_SQL, targetId));
    if (!tenant) throw new Error("No such tenant");
    const existing = await all("SELECT id FROM products WHERE tenant_id = ?", targetId);
    if (existing.length) return { tenant, products: existing.length, media: 0, files: 0, skipped: true };
    const seedProducts = await all("SELECT * FROM products WHERE tenant_id = ? ORDER BY sort_order, created_at", DEFAULT_TENANT_ID);
    const idMap = new Map(seedProducts.map((row) => [String(row.id), `${targetId}-${row.id}`]));
    const timestamp = now();
    const statements = [];
    for (const row of seedProducts) {
      const bundle = parseJson(row.bundle_items_json, []).map((item) => ({
        ...item,
        productId: idMap.get(String(item.productId)) ?? item.productId,
      }));
      statements.push(sql(PRODUCT_INSERT_SQL, ...productInsertParams({
        id: idMap.get(String(row.id)),
        sku: row.sku, kind: row.kind, category: row.category,
        nameZh: row.name_zh, nameDe: row.name_de, nameEn: row.name_en,
        description: row.description, priceCents: row.price_cents,
        allergensJson: row.allergens_json, prepTime: row.prep_time,
        portion: row.portion, level: row.level, ingredients: row.ingredients,
        art: row.art, pattern: row.pattern, tagColor: row.tag_color,
        available: row.available, published: row.published,
        sortOrder: row.sort_order, printStation: row.print_station,
        printPrinterId: row.print_printer_id, modifiersJson: row.modifiers_json,
        vatPercent: row.vat_percent, bundleItemsJson: JSON.stringify(bundle),
      }, timestamp, targetId)));
    }
    // The dishes' photos: each file copied under a new id, the media rows
    // rewritten to the new file and the new dish.
    const seedMedia = await all("SELECT * FROM product_media WHERE tenant_id = ? ORDER BY sort_order, created_at", DEFAULT_TENANT_ID);
    const fileMap = new Map();
    const fileIdOf = (url) => {
      const match = /^\/media\/(.+)$/.exec(String(url ?? ""));
      return match ? match[1] : null;
    };
    for (const mediaRow of seedMedia) {
      for (const url of [mediaRow.url, mediaRow.poster_url]) {
        const oldFileId = fileIdOf(url);
        if (!oldFileId || fileMap.has(oldFileId)) continue;
        if (!(await first("SELECT id FROM media_files WHERE tenant_id = ? AND id = ?", DEFAULT_TENANT_ID, oldFileId))) continue;
        const dot = String(oldFileId).lastIndexOf(".");
        const newFileId = `${uuid()}${dot > 0 ? String(oldFileId).slice(dot) : ""}`;
        fileMap.set(oldFileId, newFileId);
        statements.push(sql(
          "INSERT INTO media_files (id, tenant_id, content_type, bytes, credit, source_url, created_at) SELECT ?, ?, content_type, bytes, credit, source_url, ? FROM media_files WHERE tenant_id = ? AND id = ?",
          newFileId, targetId, timestamp, DEFAULT_TENANT_ID, oldFileId,
        ));
      }
    }
    for (const mediaRow of seedMedia) {
      const newProductId = idMap.get(String(mediaRow.product_id));
      if (!newProductId) continue;
      const rewrite = (url) => {
        const oldFileId = fileIdOf(url);
        return oldFileId && fileMap.has(oldFileId) ? `/media/${fileMap.get(oldFileId)}` : url;
      };
      statements.push(sql(
        "INSERT INTO product_media (id, tenant_id, product_id, type, url, poster_url, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        uuid(), targetId, newProductId, mediaRow.type, rewrite(mediaRow.url), mediaRow.poster_url ? rewrite(mediaRow.poster_url) : null, mediaRow.sort_order, timestamp,
      ));
    }
    const seedStock = await all("SELECT * FROM product_stock WHERE tenant_id = ?", DEFAULT_TENANT_ID);
    for (const stockRow of seedStock) {
      const newProductId = idMap.get(String(stockRow.product_id));
      if (!newProductId) continue;
      statements.push(sql(
        "INSERT INTO product_stock (tenant_id, product_id, daily_limit, stock_day, stock_left, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        targetId, newProductId, stockRow.daily_limit, stockRow.stock_day, stockRow.stock_left, timestamp,
      ));
    }
    // A D1 batch is one request: keep each under its statement budget.
    for (let index = 0; index < statements.length; index += 50) {
      await batch(statements.slice(index, index + 50));
    }
    return { tenant, products: seedProducts.length, media: seedMedia.length, files: fileMap.size, skipped: false };
  }

  /** A tenant's role token (its kitchen screen, its staff tablets): the raw token, returned once — only its SHA-256 is stored. */
  const TENANT_TOKEN_ROLES = new Set(["kitchen", "staff", "manager"]);
  async function createTenantToken(tenantIdArg, role) {
    const targetId = String(tenantIdArg ?? tenantId);
    if (!TENANT_TOKEN_ROLES.has(String(role))) throw new Error("A tenant token is for kitchen, staff or manager");
    if (!(await first(TENANT_BY_ID_SQL, targetId))) throw new Error("No such tenant");
    const token = newSessionToken();
    await run(INSERT_TENANT_TOKEN_SQL, await hashSessionToken(token), targetId, String(role), now());
    return { token, tenantId: targetId, role: String(role) };
  }

  async function tenantTokenFor(token) {
    if (!token) return null;
    const row = await first(TENANT_TOKEN_SQL, await hashSessionToken(token));
    return row ? { tenantId: row.tenant_id, role: row.role, createdAt: row.created_at } : null;
  }

  /**
   * The owner sets a user's password (never views it: passwords exist only as
   * PBKDF2 hashes). The account lookup is by id across tenants — the HTTP layer
   * gates this method to the owner role — so it never leaks through a tenant
   * store on its own. Every change is audit-logged, without the password.
   */
  async function setAccountPassword(accountId, { password }) {
    const row = await first(ACCOUNT_BY_ID_SQL, String(accountId));
    if (!row) return null;
    const stored = await hashPassword(assertPassword(password, ADMIN_PASSWORD_MIN));
    const passwordEnc = null;
    const at = now();
    await run(UPDATE_ACCOUNT_SQL, row.login, row.name, row.email ?? "", stored.hash, stored.salt, stored.iterations, passwordEnc, at, row.id);
    await run(DELETE_ACCOUNT_SESSIONS_SQL, row.id);
    await recordAudit({ role: "owner", ip: "", method: "SET_PASSWORD", route: `/api/admin/accounts/${row.id}/password`, status: 200, detail: { accountId: row.id, login: row.login } }, row.tenant_id ?? DEFAULT_TENANT_ID);
    return accountView(await first(ACCOUNT_BY_ID_SQL, row.id));
  }

  /**
   * An invite: the admin account, with no password yet (it cannot sign in
   * until the link is used), plus the one-time link. The raw token is
   * returned once — only its SHA-256 is stored, for 7 days.
   */
  async function inviteAccount({ tenantId: inviteTenantId, login, name, email }) {
    const targetTenant = String(inviteTenantId ?? tenantId);
    const tenant = tenantView(await first(TENANT_BY_ID_SQL, targetTenant));
    if (!tenant) throw new Error("No such tenant");
    const loginNorm = normalizeLogin(login);
    const nameNorm = normalizeAccountName(name, loginNorm);
    const emailNorm = normalizeAccountEmail(email);
    const existing = await first(ACCOUNT_BY_LOGIN_SQL, loginNorm);
    // An invite nobody has used yet — this restaurant's own admin, still without a
    // password — is sent again as a fresh link; the old link stops working. Any other
    // name in use stays refused.
    const reissue = existing && existing.tenant_id === targetTenant && existing.role === ADMIN_ROLE && !existing.password_hash;
    if (existing && !reissue) throw new Error("That account name is taken");
    const token = newSessionToken();
    const at = now();
    const id = reissue ? existing.id : uuid();
    const expiresAt = new Date(Date.now() + ACCOUNT_TOKEN_TTL_MS).toISOString();
    if (reissue) {
      await run(DELETE_UNUSED_INVITES_SQL, id);
      await batch([sql(INSERT_ACCOUNT_TOKEN_SQL, uuid(), "invite", targetTenant, id, loginNorm, nameNorm, emailNorm, await hashSessionToken(token), expiresAt, at)]);
      return { account: accountView(existing), token };
    }
    await batch([
      // No password yet: an empty hash, which verifyPassword refuses (shared/auth.mjs).
      sql(INSERT_ACCOUNT_SQL, id, targetTenant, ADMIN_ROLE, "active", loginNorm, nameNorm, emailNorm, "", "", 0, null, at, at),
      sql(INSERT_ACCOUNT_TOKEN_SQL, uuid(), "invite", targetTenant, id, loginNorm, nameNorm, emailNorm, await hashSessionToken(token), expiresAt, at),
    ]);
    await recordAudit({ role: "owner", ip: "", method: "INVITE_ACCOUNT", route: "/api/admin/accounts/invite", status: 201, detail: { accountId: id, login: loginNorm, tenantId: targetTenant } }, targetTenant);
    return { account: accountView(await first(ACCOUNT_BY_ID_SQL, id)), token };
  }

  /**
   * An invite or reset link used: the token must exist, be unused and
   * unexpired, and the account it names gets its password — hash, and the
   * owner's encrypted copy while a view key is configured. Null when the
   * link is no good. The token itself carries the tenant, so the link works
   * whatever store the caller built.
   */
  async function useAccountToken(token, { password }) {
    if (!token) return null;
    const row = await first(ACCOUNT_TOKEN_SQL, await hashSessionToken(token));
    if (!row || row.used_at || row.expires_at <= now()) return null;
    const account = await first(ACCOUNT_BY_ID_SQL, row.account_id);
    if (!account) return null;
    const stored = await hashPassword(assertPassword(password, ADMIN_PASSWORD_MIN));
    const passwordEnc = null;
    const at = now();
    // The token is marked used only while it still is unused and unexpired:
    // the loser of a race gets 0 changes and no password is set.
    if (!(await run(USE_ACCOUNT_TOKEN_SQL, at, row.id, at))) return null;
    await run(UPDATE_ACCOUNT_SQL, account.login, account.name, account.email ?? "", stored.hash, stored.salt, stored.iterations, passwordEnc, at, account.id);
    await run(DELETE_ACCOUNT_SESSIONS_SQL, account.id);
    await recordAudit({ role: "owner", ip: "", method: "USE_ACCOUNT_TOKEN", route: "/api/admin/accounts/set-password", status: 200, detail: { accountId: account.id, login: account.login, kind: row.kind } }, account.tenant_id ?? DEFAULT_TENANT_ID);
    return accountView(await first(ACCOUNT_BY_ID_SQL, account.id));
  }

  /**
   * A password reset link for an account, by login. Null when the login is
   * unknown — the caller must not learn whether it exists.
   */
  async function requestPasswordReset(loginInput) {
    const row = await first(ACCOUNT_BY_LOGIN_SQL, String(loginInput ?? "").trim().toLowerCase());
    if (!row) return null;
    const token = newSessionToken();
    const at = now();
    await run(INSERT_ACCOUNT_TOKEN_SQL, uuid(), "reset", row.tenant_id ?? DEFAULT_TENANT_ID, row.id, row.login, row.name, row.email ?? "", await hashSessionToken(token), new Date(Date.now() + ACCOUNT_TOKEN_TTL_MS).toISOString(), at);
    return { token, account: accountView(row) };
  }

  /**
   * Retention: what is past its life goes — expired sessions, spent auth
   * throttles, used or expired one-time links, expired email codes, the mail
   * outbox past 30 days and the audit log past 84 months (BAO § 132, 7 years).
   * Counts per category. Wiring (Worker cron, Node timer) is the caller's job.
   */
  async function purgeExpired() {
    const at = now();
    // BAO § 132: Austrian tax & audit records must be retained for 7 years (84 months).
    const sevenYearsAgo = new Date();
    sevenYearsAgo.setMonth(sevenYearsAgo.getMonth() - 84);
    return {
      accountSessions: await run(DELETE_EXPIRED_ACCOUNT_SESSIONS_TENANT_SQL, tenantId, at),
      posSessions: await run("DELETE FROM pos_sessions WHERE tenant_id = ? AND expires_at <= ?", tenantId, at),
      customerSessions: await run("DELETE FROM customer_sessions WHERE tenant_id = ? AND expires_at <= ?", tenantId, at),
      // auth_throttle has no tenant column: the expired rows go globally.
      authThrottle: await run("DELETE FROM auth_throttle WHERE reset_at <= ?", at),
      accountTokens: await run("DELETE FROM account_tokens WHERE tenant_id = ? AND (used_at IS NOT NULL OR expires_at <= ?)", tenantId, at),
      emailCodes: await run("DELETE FROM email_codes WHERE tenant_id = ? AND expires_at <= ?", tenantId, at),
      mailOutbox: await run("DELETE FROM mail_outbox WHERE tenant_id = ? AND created_at < ?", tenantId, new Date(Date.now() - 30 * 86_400_000).toISOString()),
      auditLog: await run("DELETE FROM audit_log WHERE tenant_id = ? AND at < ?", tenantId, sevenYearsAgo.toISOString()),
    };
  }

  const deliveryStore = createDeliveryStore(driver, { settings: getSettings, tenantId });

  const PROMOTION_COLUMNS = "name_zh, name_de, name_en, kind, config_json, scope, category, active_from, active_to, weekdays, start_min, end_min, enabled, priority";
  /** The restaurant's promotions, newest-effective first (shared/promotions.mjs). */
  async function listPromotions() {
    const rows = await all("SELECT * FROM promotions WHERE tenant_id = ? ORDER BY priority DESC, updated_at DESC", tenantId);
    return rows.map(promotionView);
  }
  /** Create (no id) or update (id present) a promotion; null when an id names none. Throws a plain message on bad input. */
  async function savePromotion(input) {
    const columns = normalizePromotion(input);
    const timestamp = now();
    const id = input.id ? String(input.id) : uuid();
    if (input.id && !(await first("SELECT id FROM promotions WHERE tenant_id = ? AND id = ?", tenantId, id))) return null;
    const values = [columns.name_zh, columns.name_de, columns.name_en, columns.kind, columns.config_json, columns.scope,
      columns.category, columns.active_from, columns.active_to, columns.weekdays, columns.start_min, columns.end_min, columns.enabled, columns.priority];
    if (input.id) {
      await run(`UPDATE promotions SET name_zh=?, name_de=?, name_en=?, kind=?, config_json=?, scope=?, category=?, active_from=?, active_to=?, weekdays=?, start_min=?, end_min=?, enabled=?, priority=?, updated_at=? WHERE tenant_id=? AND id=?`,
        ...values, timestamp, tenantId, id);
    } else {
      await run(`INSERT INTO promotions (id, tenant_id, ${PROMOTION_COLUMNS}, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, tenantId, ...values, timestamp, timestamp);
    }
    return promotionView(await first("SELECT * FROM promotions WHERE tenant_id = ? AND id = ?", tenantId, id));
  }

  // 会员分群 + 群发营销 (shared/segments.mjs). A member's lifetime top-up, points,
  // balance, birthday month, consent and last order, read in one pass so the
  // segment engine can judge each one. The two subquery tenant filters bind
  // first, the outer one last — hence tenantId three times.
  const BROADCAST_AUDIENCE_SQL = `SELECT c.id AS id, c.email AS email, c.name AS name, c.points AS points, c.created_at AS created_at,
      COALESCE(mb.balance_cents, 0) AS balance_cents,
      COALESCE(g.growth_cents, 0) AS growth_cents,
      bd.month AS birth_month,
      COALESCE(mc.marketing, 0) AS marketing,
      mc.token AS token,
      lo.last_order_at AS last_order_at
    FROM customers c
    LEFT JOIN member_balances mb ON mb.customer_id = c.id
    LEFT JOIN (SELECT customer_id, SUM(delta_cents) AS growth_cents FROM balance_ledger WHERE tenant_id = ? AND reason IN ('topup','reverse','adjust') GROUP BY customer_id) g ON g.customer_id = c.id
    LEFT JOIN member_birthdays bd ON bd.customer_id = c.id
    LEFT JOIN member_consent mc ON mc.customer_id = c.id
    LEFT JOIN (SELECT customer_id, MAX(created_at) AS last_order_at FROM guest_orders WHERE tenant_id = ? GROUP BY customer_id) lo ON lo.customer_id = c.id
    WHERE c.tenant_id = ?`;

  const MAX_SUBJECT = 150;
  const MAX_BODY = 5000;

  function broadcastView(row) {
    return row
      ? {
          id: row.id,
          subject: row.subject,
          body: row.body,
          segment: normalizeSegment(parseJson(row.segment_json, {})),
          status: row.status,
          audience: row.audience,
          sent: row.sent,
          createdAt: row.created_at,
          sentAt: row.sent_at ?? null,
        }
      : null;
  }

  function normalizeBroadcast(input) {
    const subject = String(input?.subject ?? "").trim();
    const body = String(input?.body ?? "").trim();
    if (!subject) throw new Error("A broadcast needs a subject");
    if (subject.length > MAX_SUBJECT) throw new Error("The subject is too long");
    if (!body) throw new Error("A broadcast needs a message");
    if (body.length > MAX_BODY) throw new Error("The message is too long");
    return { subject, body, segment: normalizeSegment(input?.segment) };
  }

  /** Every member the segment picks, with whether they consented and can be mailed. */
  async function audienceFor(segment) {
    const { memberTiers, timeZone } = await getSettings();
    const rules = normalizeSegment(segment);
    const rows = await all(BROADCAST_AUDIENCE_SQL, tenantId, tenantId, tenantId);
    const at = new Date();
    const members = [];
    for (const row of rows) {
      const stats = {
        growthCents: row.growth_cents ?? 0,
        points: row.points ?? 0,
        balanceCents: row.balance_cents ?? 0,
        birthMonth: row.birth_month ?? null,
        createdAt: row.created_at,
        lastOrderAt: row.last_order_at ?? null,
      };
      if (!matchesSegment(stats, rules, { at, timeZone, memberTiers })) continue;
      const emailable = Boolean(row.email) && !isPhoneLogin(row.email);
      members.push({ id: row.id, email: row.email, name: row.name, token: row.token ?? null, marketing: Boolean(row.marketing), emailable });
    }
    return members;
  }

  /** How many a segment picks, and how many of those a broadcast can actually reach (consented + emailable). */
  async function broadcastPreview(segment) {
    const members = await audienceFor(segment);
    const reachable = members.filter((member) => member.marketing && member.emailable);
    return {
      total: members.length,
      reachable: reachable.length,
      sample: reachable.slice(0, 8).map((member) => member.name || String(member.email).split("@")[0]),
    };
  }

  const customersStore = createCustomerStore(driver, {
    ordersFor: (rows) => viewOrders(rows),
    membershipConfig: async () => { const s = await getSettings(); return { memberTiers: s.memberTiers, birthdayPerk: s.birthdayPerk, timeZone: s.timeZone }; },
    tenantId
  });

  return {
    listPromotions,
    savePromotion,
    deletePromotion: async (id) => (await run("DELETE FROM promotions WHERE tenant_id = ? AND id = ?", tenantId, String(id))) > 0,
    audienceFor,
    broadcastPreview,
    /** The restaurant's broadcasts, newest first. */
    listBroadcasts: async (limit = 50) =>
      (await all("SELECT * FROM broadcasts WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?", tenantId, boundedLimit(limit))).map(broadcastView),
    getBroadcast: async (id) => broadcastView(await first("SELECT * FROM broadcasts WHERE tenant_id = ? AND id = ?", tenantId, String(id))),
    /** Compose a draft. Throws a plain message on bad input. */
    createBroadcast: async (input) => {
      const { subject, body, segment } = normalizeBroadcast(input);
      const id = uuid();
      const at = now();
      await run("INSERT INTO broadcasts (id, tenant_id, subject, body, segment_json, status, audience, sent, created_at) VALUES (?, ?, ?, ?, ?, 'draft', 0, 0, ?)",
        id, tenantId, subject, body, JSON.stringify(segment), at);
      return broadcastView(await first("SELECT * FROM broadcasts WHERE tenant_id = ? AND id = ?", tenantId, id));
    },
    deleteBroadcast: async (id) => (await run("DELETE FROM broadcasts WHERE tenant_id = ? AND id = ? AND status != 'sent'", tenantId, String(id))) > 0,
    markBroadcastSending: async (id) => { await run("UPDATE broadcasts SET status = 'sending' WHERE tenant_id = ? AND id = ? AND status = 'draft'", tenantId, String(id)); },
    /** Claim a member for this broadcast; 1 when this call has it, 0 when it was already mailed. */
    claimBroadcastSend: async (broadcastId, customerId) =>
      (await run("INSERT OR IGNORE INTO broadcast_sends (broadcast_id, tenant_id, customer_id, sent_at) VALUES (?, ?, ?, ?)", String(broadcastId), tenantId, String(customerId), now())) > 0,
    releaseBroadcastSend: async (broadcastId, customerId) => { await run("DELETE FROM broadcast_sends WHERE tenant_id = ? AND broadcast_id = ? AND customer_id = ?", tenantId, String(broadcastId), String(customerId)); },
    /** Close a broadcast: its audience fixed, its sent count read from the claim ledger. */
    finishBroadcast: async (id, audience) => {
      const at = now();
      await run("UPDATE broadcasts SET status = 'sent', audience = ?, sent = (SELECT COUNT(*) FROM broadcast_sends WHERE broadcast_id = ?), sent_at = ? WHERE tenant_id = ? AND id = ?",
        Number(audience) || 0, String(id), at, tenantId, String(id));
      return broadcastView(await first("SELECT * FROM broadcasts WHERE tenant_id = ? AND id = ?", tenantId, String(id)));
    },
    // 员工排班 (shared/roster.mjs). The roster over a span of days, oldest first.
    listShifts: async (from, to) => {
      const start = String(from ?? "");
      const end = String(to ?? from ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error("from and to are dates (YYYY-MM-DD)");
      const rows = await all("SELECT * FROM roster_shifts WHERE tenant_id = ? AND work_date BETWEEN ? AND ? ORDER BY work_date, start_min, staff_id", tenantId, start, end);
      return rows.map(shiftView);
    },
    /** Create (no id) or update (id present) a shift; null when an id names none, or the staff member is gone. Throws a plain message on bad input. */
    saveShift: async (input) => {
      const columns = normalizeShift(input);
      if (!(await first("SELECT id FROM staff WHERE tenant_id = ? AND id = ?", tenantId, columns.staff_id))) throw new Error("No such staff member");
      const id = input.id ? String(input.id) : uuid();
      const at = now();
      if (input.id) {
        if (!(await first("SELECT id FROM roster_shifts WHERE tenant_id = ? AND id = ?", tenantId, id))) return null;
        await run("UPDATE roster_shifts SET staff_id = ?, work_date = ?, start_min = ?, end_min = ?, note = ?, updated_at = ? WHERE tenant_id = ? AND id = ?",
          columns.staff_id, columns.work_date, columns.start_min, columns.end_min, columns.note, at, tenantId, id);
      } else {
        await run("INSERT INTO roster_shifts (id, tenant_id, staff_id, work_date, start_min, end_min, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          id, tenantId, columns.staff_id, columns.work_date, columns.start_min, columns.end_min, columns.note, at, at);
      }
      return shiftView(await first("SELECT * FROM roster_shifts WHERE tenant_id = ? AND id = ?", tenantId, id));
    },
    deleteShift: async (id) => (await run("DELETE FROM roster_shifts WHERE tenant_id = ? AND id = ?", tenantId, String(id))) > 0,
    listProducts,
    menuStamp,
    getProduct,
    setStock,
    saveProduct,
    deleteProduct: async (id) => (await run("DELETE FROM products WHERE tenant_id = ? AND id = ?", tenantId, String(id))) > 0,
    addMedia,
    duplicateProduct,
    renameCategory,
    setCategoryVat,
    getMediaFile,
    storeMedia,
    appIcons: async () => appIconsView(await storedAppIcons()),
    storedAppIcons,
    appIconFile,
    saveAppIcon,
    resetAppIcon,
    listOrders: async (limit = 100) => {
      const rows = await all(RECENT_ORDERS_SQL, tenantId, boundedLimit(limit));
      return viewOrders(rows);
    },
    createOrder,
    /** A guest's own order from the menu (shared/ordering.mjs): `guest` is { channel, customer, payment }. */
    placeGuestOrder: (input, guest) => createOrder(input, null, guest),
    /** Large guest orders waiting for a waiter (shared/guest-approval.mjs). */
    pendingApprovals,
    approvalsByRequest,
    approveGuestOrder,
    rejectGuestOrder,
    pendingApprovalCount: async (table) => Number((await first(PENDING_APPROVALS_FOR_TABLE_SQL, tenantId, normalizeTableNo(table)))?.n ?? 0),
    openTable,
    closeTable: async (table) => (await run(CLOSE_TABLE_SESSION_SQL, tenantId, normalizeTableNo(table))) > 0,
    // Guests' accounts, favourites and points: the one implementation both backends share.
    customers: customersStore,
    // Table reservations (shared/reservation-store.mjs), both backends alike.
    reservations: createReservationStore(driver, { settings: getSettings, tenantId }),
    // The walk-in waitlist (shared/waitlist-store.mjs), both backends alike.
    waitlist: createWaitlistStore(driver, { tenantId }),
    // Orders from the delivery platforms (shared/delivery-store.mjs), both backends alike.
    delivery: deliveryStore,
    /** For what the backends add of their own (seeding, the Node print agent). */
    driver,
    updateOrder,
    listServiceRequests: async (limit = 100) =>
      (await all("SELECT * FROM service_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?", tenantId, boundedLimit(limit))).map(serviceRequestView),
    createServiceRequest,
    openServiceRequests,
    updateServiceRequest,
    listPrinters: async () => (await all(PRINTERS_WITH_STATUS_SQL, tenantId)).map(printerView),
    savePrinter,
    deletePrinter: async (id) => (await run("DELETE FROM printer_profiles WHERE tenant_id = ? AND id = ?", tenantId, String(id))) > 0,
    getSettings,
    saveSettings,
    accountStatus,
    registerAccount,
    signInAccount,
    updateAccount,
    recoverAccount,
    signOut,
    roleForSession,
    resolveTenant,
    pairDevice,
    deviceForToken,
    listDevices: async () => (await all("SELECT * FROM pos_devices WHERE tenant_id = ? ORDER BY created_at", tenantId)).map(deviceView),
    deleteDevice: async (id) => (await run("DELETE FROM pos_devices WHERE tenant_id = ? AND id = ?", tenantId, String(id))) > 0,
    listStaff: async (activeOnly = false) => (await all("SELECT * FROM staff WHERE tenant_id = ? ORDER BY active DESC, name", tenantId)).filter((row) => !activeOnly || row.active).map(staffView),
    listStaffWithPins: async () => {
      const rows = await all(
        "SELECT s.*, p.pin_code FROM staff s LEFT JOIN staff_pins p ON p.staff_id = s.id WHERE s.tenant_id = ? ORDER BY s.active DESC, s.name",
        tenantId
      );
      return rows.map((row) => ({ ...staffView(row), ...(row.pin_code ? { pin: row.pin_code } : {}) }));
    },
    saveStaff,
    deleteStaff,
    posSignIn,
    posSignOut: async (token) => {
      if (!token) return false;
      const hash = await hashSessionToken(token);
      const row = await first("SELECT staff_id, device_id FROM pos_sessions WHERE tenant_id = ? AND token_hash = ?", tenantId, hash);
      const changes = await run("DELETE FROM pos_sessions WHERE tenant_id = ? AND token_hash = ?", tenantId, hash);
      if (row) await run("DELETE FROM table_claims WHERE tenant_id = ? AND staff_id = ? AND device_id = ?", tenantId, row.staff_id, row.device_id);
      return changes > 0;
    },
    claimTable,
    holdsTable,
    voidItem,
    urgeItem,
    fireItem,
    reprintReceipt,
    releaseTable: async (table, pos, force = false) => {
      const tableNo = String(table).trim().toUpperCase();
      const released = (await run("DELETE FROM table_claims WHERE tenant_id = ? AND table_no = ? AND (device_id = ? OR ? = 1)", tenantId, tableNo, pos.deviceId, force ? 1 : 0)) > 0;
      // Letting the table go drops its collaborative flag and fencing token too,
      // so the next party that sits there starts over.
      if (released) await run("DELETE FROM table_claim_meta WHERE tenant_id = ? AND table_no = ?", tenantId, tableNo);
      return released;
    },
    liveClaims: async () => (await all(LIVE_CLAIMS_SQL, tenantId, now())).map((row) => claimView(row)),
    newTakeaway,
    moveTable,
    settleStaff,
    staffSettlementPreview: async (staffId) => settlementTotals(await all(OPEN_STAFF_RECEIPTS_SQL, tenantId, String(staffId), String(staffId)), await all(OPEN_STAFF_VOIDS_SQL, tenantId, String(staffId), String(staffId))),
    listSettlements: async (limit = 30) => (await all("SELECT * FROM staff_settlements WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?", tenantId, Math.min(Number(limit) || 30, 200))).map(settlementView),
    listPrintJobs: async (status = "queued", limit = 100) =>
      (await all("SELECT * FROM print_jobs WHERE tenant_id = ? AND status = ? ORDER BY created_at LIMIT ?", tenantId, String(status), boundedLimit(limit)))
        .map(printJobView),
    retryPrintJob: async (id) =>
      (await run(
        "UPDATE print_jobs SET status = 'queued', attempts = 0, error = NULL, claimed_by = NULL, lease_until = NULL, next_attempt_at = NULL, updated_at = ? WHERE tenant_id = ? AND id = ? AND status = 'failed'",
        now(), tenantId, String(id)
      )) > 0,

    /**
     * The print agent runs in the restaurant, next to the printers, and claims
     * work over HTTP now instead of opening the database file. The lease is what
     * stops two agents printing the same ticket: the UPDATE only lands if the
     * job is still claimable, so a loser gets 0 changes and asks again.
     */
    /**
     * The print bridge's way in: up to `max` jobs across the stations it
     * serves, oldest first, each claimed the way claimPrintJob claims one.
     */
    claimPrintJobs: async (roles, workerId, leaseMs = 30_000, max = 5) => {
      const stations = [...new Set((Array.isArray(roles) ? roles : []).map(String))].filter((role) => PRINT_STATIONS.has(role));
      if (!stations.length) return [];
      const timestamp = now();
      const leaseUntil = new Date(Date.now() + leaseMs).toISOString();
      const candidates = await all(
        `SELECT * FROM print_jobs WHERE tenant_id = ? AND printer_role IN (${stations.map(() => "?").join(", ")})
           AND ((status = 'queued')
             OR (status = 'retry-wait' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
             OR (status = 'claimed' AND lease_until <= ?))
         ORDER BY created_at LIMIT ?`,
        tenantId, ...stations, timestamp, timestamp, Math.min(20, Math.max(1, Number(max) || 5))
      );
      const claimed = [];
      for (const job of candidates) {
        const changed = await run(
          `UPDATE print_jobs SET status = 'claimed', claimed_by = ?, lease_until = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ? AND (status = 'queued' OR status = 'retry-wait' OR (status = 'claimed' AND lease_until <= ?))`,
          String(workerId), leaseUntil, timestamp, tenantId, job.id, timestamp
        );
        if (changed) claimed.push(printJobView({ ...job, status: "claimed", claimed_by: String(workerId), lease_until: leaseUntil }));
      }
      return claimed;
    },
    claimPrintJob: async (role, workerId, leaseMs = 30_000) => {
      const timestamp = now();
      const leaseUntil = new Date(Date.now() + leaseMs).toISOString();
      const job = await first(
        `SELECT * FROM print_jobs WHERE tenant_id = ? AND printer_role = ?
           AND ((status = 'queued')
             OR (status = 'retry-wait' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
             OR (status = 'claimed' AND lease_until <= ?))
         ORDER BY created_at LIMIT 1`,
        tenantId, String(role), timestamp, timestamp
      );
      if (!job) return null;
      const changed = await run(
        `UPDATE print_jobs SET status = 'claimed', claimed_by = ?, lease_until = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ? AND (status = 'queued' OR status = 'retry-wait' OR (status = 'claimed' AND lease_until <= ?))`,
        String(workerId), leaseUntil, timestamp, tenantId, job.id, timestamp
      );
      if (!changed) return null;
      return { ...job, status: "claimed", claimed_by: String(workerId), lease_until: leaseUntil, payload: parseJson(job.payload_json, {}) };
    },
    completePrintJob: async (id, workerId) =>
      (await run(
        "UPDATE print_jobs SET status = 'printed', claimed_by = NULL, lease_until = NULL, next_attempt_at = NULL, error = NULL, updated_at = ? WHERE tenant_id = ? AND id = ? AND status = 'claimed' AND claimed_by = ?",
        now(), tenantId, String(id), String(workerId)
      )) > 0,
    failPrintJob: async (id, workerId, error, maxAttempts = 5) => {
      const current = await first("SELECT * FROM print_jobs WHERE tenant_id = ? AND id = ?", tenantId, String(id));
      if (!current || current.claimed_by !== String(workerId)) return false;
      const { status, nextAttemptAt } = planPrintFailure(current.attempts, maxAttempts);
      return (await run(
        "UPDATE print_jobs SET status = ?, attempts = attempts + 1, error = ?, claimed_by = NULL, lease_until = NULL, next_attempt_at = ?, updated_at = ? WHERE tenant_id = ? AND id = ? AND status = 'claimed' AND claimed_by = ?",
        status, String(error).slice(0, 1000), nextAttemptAt, now(), tenantId, String(id), String(workerId)
      )) > 0;
    },
    /**
     * Tables, and the entry token printed on their card.
     *
     * The token is rotated by asking, never on every save: reprinting every
     * card in the restaurant because someone fixed a typo in a label is not a
     * thing anyone wants. `crypto.getRandomValues` is what a Worker has in
     * place of `node:crypto`.
     */
    /** Sales over the manager's days, from the receipts (shared/reports.mjs). */
    salesReport: async (from, to) => {
      const range = reportRange(from, to);
      const rows = await all(REPORT_RECEIPTS_SQL, tenantId, range.readFrom, range.readTo);
      const report = salesReport(rows, range, (await getSettings()).timeZone);
      // The delivery platforms' orders beside the register's: their money is the platform's to collect, not in the receipts.
      report.delivery = await deliveryStore.totalsFor(range.readFrom, range.readTo, range.from, range.to);
      return report;
    },
    /** 账务导出 for the tax adviser: the receipts of the manager's days as one CSV (shared/accounting-export.mjs). */
    accountingExport: async (from, to, kind, language) => {
      if (!ACCOUNTING_KINDS.includes(kind)) {
        const error = new Error("kind is receipts or days");
        error.status = 400;
        error.code = "BAD_KIND";
        throw error;
      }
      const range = reportRange(from, to);
      const rows = await all(REPORT_RECEIPTS_SQL, tenantId, range.readFrom, range.readTo);
      return { ...accountingCsv(rows, range, (await getSettings()).timeZone, language, kind), fileName: accountingFileName(kind, range) };
    },
    /** 会员数据看板: read-only member analytics over the manager's days (shared/reports.mjs). */
    memberReport: async (from, to) => {
      const range = reportRange(from, to);
      const [memberCounts, balanceTotal, newMembers, balanceLedger, pointsLedger, topBalance, topPoints] = await Promise.all([
        first("SELECT COUNT(*) AS members, COALESCE(SUM(points), 0) AS points FROM customers WHERE tenant_id = ?", tenantId),
        first("SELECT COALESCE(SUM(balance_cents), 0) AS balance_cents FROM member_balances WHERE tenant_id = ?", tenantId),
        all(MEMBER_NEW_SQL, tenantId, range.readFrom, range.readTo),
        all(MEMBER_BALANCE_LEDGER_SQL, tenantId, range.readFrom, range.readTo),
        all(MEMBER_POINTS_LEDGER_SQL, tenantId, range.readFrom, range.readTo),
        all(MEMBER_TOP_BALANCE_SQL, tenantId),
        all(MEMBER_TOP_POINTS_SQL, tenantId)
      ]);
      const data = {
        totals: { members: memberCounts?.members ?? 0, points: memberCounts?.points ?? 0, balanceCents: balanceTotal?.balance_cents ?? 0 },
        newMembers, balanceLedger, pointsLedger, topBalance, topPoints
      };
      return memberReport(data, range, (await getSettings()).timeZone);
    },
    /**
     * Wrong passwords and PINs, counted in the database so that every Worker
     * isolate and every Node process adds to the same count (shared/http.mjs).
     * `entries` are [key, limit]; `retryAfter` is the seconds until the most
     * spent of them opens again, or 0.
     */
    authThrottle: {
      async retryAfter(entries) {
        const at = now();
        let wait = 0;
        for (const [key, limit] of entries) {
          const row = await first("SELECT failures, reset_at FROM auth_throttle WHERE key = ? AND reset_at > ?", key, at);
          if (row && row.failures >= limit) wait = Math.max(wait, Math.ceil((Date.parse(row.reset_at) - Date.now()) / 1000));
        }
        return wait;
      },
      async fail(keys, windowMs) {
        const at = now();
        const resetAt = new Date(Date.now() + windowMs).toISOString();
        await batch([
          sql("DELETE FROM auth_throttle WHERE reset_at <= ?", at),
          ...keys.map((key) => sql(
            `INSERT INTO auth_throttle (key, failures, reset_at) VALUES (?, 1, ?)
             ON CONFLICT(key) DO UPDATE SET failures = auth_throttle.failures + 1`,
            key, resetAt
          ))
        ]);
      },
      async clear(keys) {
        await batch(keys.map((key) => sql("DELETE FROM auth_throttle WHERE key = ?", key)));
      }
    },
    /**
     * A fixed-window rate limit shared by every isolate and process, over the
     * same `auth_throttle` table (keys are prefixed, so they never meet the
     * auth counts). For the low-volume public endpoints a burst from one
     * source would otherwise be capped per isolate only; the hot paths
     * (catalogue, polling, ordering) keep the in-memory burst guard, and
     * ordering's real limits live in shared/ordering.mjs. Each key's count is
     * returned post-increment by one atomic UPSERT (reset when its window has
     * passed), so a window needs no read-then-write race.
     */
    async rateLimit(keys, max, windowMs) {
      if (!Number.isFinite(max) || max <= 0) return { allowed: true, retryAfter: 0 };
      const at = now();
      const resetAt = new Date(Date.now() + windowMs).toISOString();
      let worst = 0;
      for (const key of keys) {
        const row = await first(
          `INSERT INTO auth_throttle (key, failures, reset_at) VALUES (?, 1, ?)
           ON CONFLICT(key) DO UPDATE SET
             failures = CASE WHEN auth_throttle.reset_at <= ? THEN 1 ELSE auth_throttle.failures + 1 END,
             reset_at = CASE WHEN auth_throttle.reset_at <= ? THEN excluded.reset_at ELSE auth_throttle.reset_at END
           RETURNING failures, reset_at`,
          key, resetAt, at, at
        );
        if (row && row.failures > max) worst = Math.max(worst, Math.ceil((Date.parse(row.reset_at) - Date.now()) / 1000));
      }
      return worst > 0 ? { allowed: false, retryAfter: Math.max(1, worst) } : { allowed: true, retryAfter: 0 };
    },
    /** The database answers: what /api/health asks. */
    ping: async () => Boolean(await first("SELECT 1 AS ok")),
    hasTables: async () => Boolean(await first("SELECT table_no FROM restaurant_tables WHERE tenant_id = ? LIMIT 1", tenantId)),
    /** Whether a waiter has opened the table for its guests to order (开台), and it has not run out. */
    /** The drinks ordered most in the last `days`, cancelled orders aside: what the cart offers when the owner picked none. */
    topDrinks: async (days = 30, limit = 3) => (await all(
      `SELECT order_items.product_id AS id, SUM(order_items.quantity) AS sold FROM order_items
         JOIN orders ON orders.id = order_items.order_id AND orders.tenant_id = order_items.tenant_id
         JOIN products ON products.id = order_items.product_id AND products.tenant_id = order_items.tenant_id
       WHERE order_items.tenant_id = ? AND products.kind = 'drink' AND orders.status <> 'cancelled' AND orders.created_at >= ?
       GROUP BY order_items.product_id ORDER BY sold DESC, order_items.product_id LIMIT ?`,
      tenantId, new Date(Date.now() - days * 86_400_000).toISOString(), limit
    )).map((row) => String(row.id)),
    tableOpenForGuests: async (table) => Boolean(await first("SELECT table_no FROM table_sessions WHERE tenant_id = ? AND table_no = ? AND expires_at > ?", tenantId, String(table), now())),
    // 2 before 10: numbers in the order a waiter counts them.
    listTables: async () => (await all("SELECT * FROM restaurant_tables WHERE tenant_id = ? ORDER BY length(table_no), table_no", tenantId)).map(tableView),
    getTable: async (table) => tableView(await first("SELECT * FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, normalizeTableNo(table))),
    saveTable: async (input) => {
      const table = normalizeTableNo(input.table);
      const current = await first("SELECT * FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, table);
      const timestamp = now();
      const token = input.rotateToken || !current ? entryToken() : current.token;
      await run(
        `INSERT INTO restaurant_tables (tenant_id, table_no, label, token, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, table_no) DO UPDATE SET label = excluded.label, token = excluded.token,
           enabled = excluded.enabled, updated_at = excluded.updated_at`,
        tenantId,
        table,
        String(input.label ?? current?.label ?? "").trim(),
        token,
        bool(input.enabled, current ? Boolean(current.enabled) : true) ? 1 : 0,
        current?.created_at ?? timestamp,
        timestamp
      );
      return tableView(await first("SELECT * FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, table));
    },
    /**
     * Tables 1 to `count` set up in one go, for the table cards: each gets an
     * entry code of its own, and a table already there keeps the code on the
     * card that stands on it.
     */
    registerNumberedTables: async (count) => {
      const numbers = Array.from({ length: count }, (_, index) => String(index + 1));
      const existing = new Set((await all("SELECT table_no FROM restaurant_tables WHERE tenant_id = ?", tenantId)).map((row) => row.table_no));
      const missing = numbers.filter((table) => !existing.has(table));
      const timestamp = now();
      if (missing.length) {
        await batch(missing.map((table) => sql(
          "INSERT INTO restaurant_tables (tenant_id, table_no, label, token, enabled, created_at, updated_at) VALUES (?, ?, '', ?, 1, ?, ?) ON CONFLICT(tenant_id, table_no) DO NOTHING",
          tenantId, table, entryToken(), timestamp, timestamp
        )));
      }
      const wanted = new Set(numbers);
      const tables = (await all("SELECT * FROM restaurant_tables WHERE tenant_id = ? ORDER BY length(table_no), table_no", tenantId)).filter((row) => wanted.has(row.table_no)).map(tableView);
      return { tables, created: missing.length };
    },
    /**
     * The by-letter generator: `letters` zones A, B, C … each with `perLetter`
     * tables, giving A1, A2 … A{n}, B1 … in that order. The names it would make
     * mirror the console's preview exactly, capped at 400 so one click can't
     * flood the room. Tables that already exist keep their code; only the
     * missing ones are inserted. The result is sorted in generation order (A2
     * before A10), so the printable cards come out in the order a manager laid
     * the room out.
     */
    registerLetteredTables: async ({ letters, perLetter }) => {
      const names = [];
      for (let zone = 0; zone < letters && names.length < 400; zone += 1) {
        const letter = String.fromCharCode(65 + zone);
        for (let n = 1; n <= perLetter && names.length < 400; n += 1) names.push(`${letter}${n}`);
      }
      const order = new Map(names.map((name, index) => [name, index]));
      const existing = new Set((await all("SELECT table_no FROM restaurant_tables WHERE tenant_id = ?", tenantId)).map((row) => row.table_no));
      const missing = names.filter((table) => !existing.has(table));
      const timestamp = now();
      if (missing.length) {
        await batch(missing.map((table) => sql(
          "INSERT INTO restaurant_tables (tenant_id, table_no, label, token, enabled, created_at, updated_at) VALUES (?, ?, '', ?, 1, ?, ?) ON CONFLICT(tenant_id, table_no) DO NOTHING",
          tenantId, table, entryToken(), timestamp, timestamp
        )));
      }
      const wanted = new Set(names);
      const tables = (await all("SELECT * FROM restaurant_tables WHERE tenant_id = ?", tenantId))
        .filter((row) => wanted.has(row.table_no))
        .sort((a, b) => order.get(a.table_no) - order.get(b.table_no))
        .map(tableView);
      return { tables, created: missing.length };
    },
    /**
     * A table given another number, a label, or both. The number changes only
     * while nobody is at the table: an open bill, a waiter on a POS or guests
     * ordering from their phones all hang on the number. The card on the table
     * keeps its code, so it only needs the new number written on it.
     */
    renameTable: async (fromInput, input) => {
      const from = normalizeTableNo(fromInput);
      const to = input.table === undefined ? from : normalizeTableNo(input.table);
      const current = await first("SELECT * FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, from);
      if (!current) return null;
      if (to !== from) {
        if (await first("SELECT table_no FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, to)) throw tableConflict(`Table ${to} already exists`, "TABLE_EXISTS");
        await assertTableIdle(from);
        await assertTableIdle(to);
      }
      const timestamp = now();
      await batch([
        sql("UPDATE restaurant_tables SET table_no = ?, label = ?, updated_at = ? WHERE tenant_id = ? AND table_no = ?", to, String(input.label ?? current.label ?? "").trim(), timestamp, tenantId, from),
        ...(to !== from ? [sql(CLOSE_TABLE_SESSION_SQL, tenantId, from)] : [])
      ]);
      return tableView(await first("SELECT * FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, to));
    },
    /** A table taken out of the room, once nobody is at it. */
    deleteTable: async (table) => {
      const tableNo = normalizeTableNo(table);
      if (!await first("SELECT table_no FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, tableNo)) return false;
      await assertTableIdle(tableNo);
      return (await run("DELETE FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, tableNo)) > 0;
    },
    /** Throws when another device has the table open: what the console and other POS may not touch. */
    assertTableFree: async (table, deviceId = null) =>
      assertClaim(await first(CLAIM_WITH_META_SQL, tenantId, String(table).trim().toUpperCase()), deviceId),
    setTableLock: async (table, locked) => {
      const tableNo = normalizeTableNo(table);
      if (!await first("SELECT table_no FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, tableNo)) return null;
      const timestamp = now();
      await run("UPDATE restaurant_tables SET locked_at = ?, updated_at = ? WHERE tenant_id = ? AND table_no = ?", locked ? timestamp : null, timestamp, tenantId, tableNo);
      return tableView(await first("SELECT * FROM restaurant_tables WHERE tenant_id = ? AND table_no = ?", tenantId, tableNo));
    },

    /**
     * Every table the floor has to look at, whether or not it is registered.
     *
     * An unregistered table with orders on it is real — someone scanned a card
     * that was deleted, or typed a number — so it appears as seated rather
     * than not appearing at all.
     */
    tablesOverview: async () => {
      const orders = await viewOrders(await all(OPEN_TABLE_ORDERS_SQL, tenantId));
      const claims = (await all(LIVE_CLAIMS_SQL, tenantId, now())).map((row) => claimView(row));
      const { floorTables } = await getSettings();
      // Tables 1 to floorTables stand in until the manager sets the room up;
      // from then on the room is the tables they set up, added and taken away.
      const tableRows = await all("SELECT * FROM restaurant_tables WHERE tenant_id = ? ORDER BY table_no", tenantId);
      return tablesOverviewView(tableRows, orders, claims, await all(LIVE_TABLE_SESSIONS_SQL, tenantId, now()), tableRows.length ? 0 : floorTables);
    },
    staffActivity: async () => {
      const staffRows = await all("SELECT * FROM staff WHERE tenant_id = ? ORDER BY active DESC, name", tenantId);
      const shifts = new Map();
      for (const row of staffRows) shifts.set(row.id, settlementTotals(await all(OPEN_STAFF_RECEIPTS_SQL, tenantId, row.id, row.id), await all(OPEN_STAFF_VOIDS_SQL, tenantId, row.id, row.id)));
      const claims = (await all(LIVE_CLAIMS_SQL, tenantId, now())).map((row) => claimView(row));
      return staffActivityView(staffRows, await all(LIVE_POS_SESSIONS_SQL, tenantId, now()), claims, shifts);
    },
    openBillTables: async () =>
      (await all("SELECT DISTINCT table_no FROM orders WHERE tenant_id = ? AND billed_at IS NULL AND status <> 'cancelled' ORDER BY table_no", tenantId))
        .map((row) => row.table_no),

    billForTable,

    /**
     * Settling: mark the table's orders billed, release the lock, and queue the
     * bill for the front printer.
     *
     * D1 has no interactive transaction, so the bill is read first and the
     * three writes go in one `batch()`, which is atomic. Two waiters settling
     * the same table at once would otherwise both read the same bill and both
     * queue a ticket, so the INSERT is conditional in SQL and sits before the
     * UPDATE: inside the batch it still sees the orders as unbilled, and the
     * loser's INSERT matches nothing. That is the same race the order write
     * hands to the UNIQUE index, solved the same way — in the database.
     */
    /**
     * The table's bill on the front printer: what is still to pay, for the
     * guest to read. An interim bill, not a receipt — it frees nothing and
     * marks nothing paid. Paying is a receipt (checkout).
     */
    printTableBill: async (tableNo) => {
      const bill = await billForTable(String(tableNo));
      if (!bill.items.length) return null;
      const jobId = uuid();
      const timestamp = now();
      await run(
        "INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, ?, 'front', ?, 'queued', ?, ?)",
        tenantId, jobId, bill.orderIds[0], JSON.stringify({ kind: "bill", ...bill, issuedAt: timestamp }), timestamp, timestamp
      );
      return { ...bill, issuedAt: timestamp, printJobId: jobId };
    },
    checkout,
    topUp,
    stornoReceipt,
    closeDay,
    exportJournal,
    exportDep7,
    signingOverview,
    closingPreview: async () => closingTotals(await all(OPEN_RECEIPTS_TENANT_SQL, tenantId, tenantId)),
    drawer: {
      current: async () => drawerDetail(await first(OPEN_DRAWER_SQL, tenantId)),
      list: async (limit = 20) => Promise.all((await all("SELECT * FROM drawer_sessions WHERE tenant_id = ? AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT ?", tenantId, boundedLimit(limit, 20))).map(drawerDetail)),
      open: openDrawer,
      move: moveCash,
      close: closeDrawer
    },
    listClosings: async (limit = 30) => (await all("SELECT * FROM day_closings WHERE tenant_id = ? ORDER BY closing_no DESC LIMIT ?", tenantId, Math.min(Number(limit) || 30, 366))).map(closingView),
    listReceipts: async (limit = 50) => receiptDetails(await all("SELECT * FROM receipts WHERE tenant_id = ? ORDER BY receipt_no DESC LIMIT ?", tenantId, boundedLimit(limit, 50))),
    /**
     * The back office's bill lookup: the same receipts, narrowed by a date
     * range (the restaurant's own calendar days, like the sales report), table,
     * payment type, sale/storno, and a free-text match on receipt number,
     * table, staff or the dish names on the bill. All filters optional; none
     * given is the same as listReceipts but with a larger default page.
     *
     * The date range is resolved in the restaurant's time zone the same way the
     * sales report does it: read a padded UTC window, then keep the rows whose
     * local day falls inside [from, to].
     */
    searchReceipts: async ({ from = "", to = "", table = "", payment = "", type = "", q = "", limit = 200 } = {}) => {
      const where = ["tenant_id = ?"];
      const args = [tenantId];
      const range = from || to ? reportRange(from || to, to || from) : null;
      if (range) { where.push("created_at >= ?", "created_at < ?"); args.push(range.readFrom, range.readTo); }
      if (table) { where.push("UPPER(table_no) = ?"); args.push(String(table).toUpperCase()); }
      if (type === "sale" || type === "storno") { where.push("type = ?"); args.push(type); }
      if (payment) { where.push("payments_json LIKE ?"); args.push(`%"type":"${String(payment).replace(/[^a-z]/gi, "")}"%`); }
      const text = String(q ?? "").trim();
      // A plain number is a receipt number — matched exactly, not as a
      // substring, so it does not collide with the figures inside the bill.
      const numberQuery = text && /^\d+$/.test(text);
      // A word query narrows the SQL read to rows that carry it somewhere (a
      // cheap superset), then a JS pass keeps only the rows where it is in the
      // human-visible text — the table, the waiter, or a dish's name. The raw
      // lines_json also holds opaque ids (order-item and product UUIDs), and
      // "B2" must not match a bill because its UUID happens to contain "b2".
      const wordQuery = text && !numberQuery;
      if (numberQuery) { where.push("receipt_no = ?"); args.push(Number(text)); }
      else if (wordQuery) {
        const like = `%${text.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
        where.push("(table_no LIKE ? ESCAPE '\\' OR staff_name LIKE ? ESCAPE '\\' OR lines_json LIKE ? ESCAPE '\\')");
        args.push(like, like, like);
      }
      const capped = boundedLimit(limit, 200);
      // With no day range and no word pass the SQL window already bounds the read.
      if (!range && !wordQuery) args.push(capped);
      let rows = await all(`SELECT * FROM receipts WHERE ${where.join(" AND ")} ORDER BY receipt_no DESC${range || wordQuery ? "" : " LIMIT ?"}`, ...args);
      if (wordQuery) {
        const needle = text.toLowerCase();
        const visible = (row) => {
          const parts = [row.table_no, row.staff_name];
          for (const line of parseJson(row.lines_json, [])) {
            parts.push(line.name);
            if (line.names) parts.push(line.names.zh, line.names.de, line.names.en);
            if (Array.isArray(line.modifiers)) parts.push(...line.modifiers);
          }
          return parts.filter(Boolean).join("\u0001").toLowerCase().includes(needle);
        };
        rows = rows.filter(visible);
      }
      if (!range) return receiptDetails(rows.slice(0, capped));
      // Keep only the rows whose restaurant-local day is inside the picked range.
      const timeZone = (await getSettings()).timeZone;
      const localDay = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
      const inRange = rows.filter((row) => { const day = localDay(row.created_at); return day >= range.from && day <= range.to; });
      return receiptDetails(inRange.slice(0, capped));
    },
    getReceipt: async (id) => receiptDetail(await first("SELECT * FROM receipts WHERE tenant_id = ? AND id = ?", tenantId, String(id))),
    getVoucher: async (code) => {
      const row = await first("SELECT * FROM vouchers WHERE tenant_id = ? AND code = ?", tenantId, normalizeVoucherCode(code));
      return row ? { code: row.code, valueCents: row.value_cents, balanceCents: row.balance_cents, voided: Boolean(row.voided_at), createdAt: row.created_at } : null;
    },

    // A valid token used beyond its role is worth recording, not just refusing.
    recordAudit,
    listAudit: async (limit = 100) =>
      (await all("SELECT * FROM audit_log WHERE tenant_id = ? ORDER BY at DESC, rowid DESC LIMIT ?", tenantId, boundedLimit(limit))).map(auditView),

    /** A test page for one printer, through the bridge like any ticket. */
    queueTestPrint: async (id) => {
      const printer = await first("SELECT * FROM printer_profiles WHERE tenant_id = ? AND id = ?", tenantId, String(id));
      if (!printer) return null;
      const at = now();
      const job = planTestPrint(printer, at);
      await run("INSERT INTO print_jobs (tenant_id, id, order_id, printer_role, payload_json, status, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, 'queued', ?, ?)", tenantId, job.id, job.printerRole, job.payloadJson, at, at);
      return { jobId: job.id };
    },
    /** A print bridge checking in: itself, and what it found at each printer. */
    recordBridgeReport: async (input) => {
      const report = normalizeBridgeReport(input);
      const at = now();
      const known = new Set((await all("SELECT id FROM printer_profiles WHERE tenant_id = ?", tenantId)).map((row) => row.id));
      await batch([
        sql(`INSERT INTO print_bridges (tenant_id, id, name, version, last_seen_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, version = excluded.version, last_seen_at = excluded.last_seen_at
             WHERE print_bridges.tenant_id = excluded.tenant_id`, tenantId, report.id, report.name, report.version, at),
        ...report.printers.filter((printer) => known.has(printer.id)).map((printer) => sql(
          `INSERT INTO printer_status (tenant_id, printer_id, bridge_id, ok, error, checked_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(printer_id) DO UPDATE SET bridge_id = excluded.bridge_id, ok = excluded.ok, error = excluded.error, checked_at = excluded.checked_at`,
          tenantId, printer.id, report.id, printer.ok ? 1 : 0, printer.error, at
        )),
        // What this bridge found replaces what it found before.
        ...(report.discovered ? [
          sql("DELETE FROM discovered_printers WHERE tenant_id = ? AND bridge_id = ?", tenantId, report.id),
          ...report.discovered.map((entry) => sql(
            `INSERT INTO discovered_printers (tenant_id, address, port, escpos, bridge_id, seen_at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(tenant_id, address, port) DO UPDATE SET escpos = excluded.escpos, bridge_id = excluded.bridge_id, seen_at = excluded.seen_at`,
            tenantId, entry.address, entry.port, entry.escpos ? 1 : 0, report.id, at
          ))
        ] : [])
      ]);
      return { ok: true, at };
    },
    /** What the bridges found on the shop's network that is not a printer here yet. */
    listDiscoveredPrinters: async () => (await all(
      `SELECT * FROM discovered_printers WHERE tenant_id = ? AND NOT EXISTS (
         SELECT 1 FROM printer_profiles WHERE printer_profiles.tenant_id = discovered_printers.tenant_id AND printer_profiles.address = discovered_printers.address AND COALESCE(printer_profiles.port, 9100) = discovered_printers.port)
       ORDER BY escpos DESC, address`, tenantId
    )).map(discoveredPrinterView),
    listPrintBridges: async () => (await all("SELECT * FROM print_bridges WHERE tenant_id = ? ORDER BY last_seen_at DESC LIMIT 20", tenantId)).map(printBridgeView),
    printQueue: async () => {
      const rows = await all("SELECT status, COUNT(*) AS count FROM print_jobs WHERE tenant_id = ? AND status IN ('queued', 'claimed', 'retry-wait', 'failed') GROUP BY status", tenantId);
      const count = (status) => Number(rows.find((row) => row.status === status)?.count ?? 0);
      return { waiting: count("queued") + count("claimed") + count("retry-wait"), failed: count("failed") };
    },
    printerForRole: async (role) => {
      const row = await first("SELECT * FROM printer_profiles WHERE tenant_id = ? AND role = ? AND enabled = 1 ORDER BY name LIMIT 1", tenantId, String(role));
      return printerView(row);
    },

    // ——— Tenants, and the owner's account powers (phase 3's HTTP routes call these).
    tenantId,
    withTenant,
    getTenant,
    getAccount,
    listTenants,
    createTenant,
    exportTenantData,
    deleteTenant,
    liveTicket,
    resolveLiveSocket,
    updateTenant,
    tenantStats,
    provisionTenant,
    createTenantToken,
    tenantTokenFor,
    inviteAccount,
    tenantHasShopAdmin,
    listTenantAccounts,
    useAccountToken,
    requestPasswordReset,
    setAccountPassword,
    purgeExpired
  };
}
