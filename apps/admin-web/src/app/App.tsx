import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AdminApi, toProduct } from "@zhaoyun/api-client";
import type { AdminProductInput, AdminStorage, StaffRole } from "@zhaoyun/api-client";
import type { AccountUpdateCommand, ApiCatalogProduct, ApiOrder, ApiServiceRequest, ApiSettings, RegisterCommand, VatPercent } from "@zhaoyun/contracts";
import type { PrinterProfile, Product } from "@zhaoyun/domain";
import { LANGUAGE_INFO, serverErrorText } from "@zhaoyun/domain";
import { kiosk, printer as nativePrinter } from "@zhaoyun/native-bridge";
import type { AdminState, AdminTab, ProductFilter } from "./types";
import { ADMIN_LANGUAGES, useI18n } from "./i18n";
import type { CopyKey } from "./i18n";
import { GatePanel } from "../features/gate/GatePanel";
import { BoardPanel } from "../features/board/BoardPanel";
import { TablesPanel } from "../features/tables/TablesPanel";
import { CatalogPanel } from "../features/catalog/CatalogPanel";
import { PrintersPanel } from "../features/printers/PrintersPanel";
import { SettingsPanel } from "../features/settings/SettingsPanel";
import { MembersPanel } from "../features/members/MembersPanel";
import { LinksPanel } from "../features/links/LinksPanel";
import { OwnerPanel } from "../features/owner/OwnerPanel";
import { ReportsPanel } from "../features/reports/ReportsPanel";
import { OrdersPanel } from "../features/orders/OrdersPanel";
import { StockPanel } from "../features/stock/StockPanel";
import { PromotionsPanel } from "../features/promotions/PromotionsPanel";
import { TodayPanel, jumpTo, realTableCount } from "../features/reports/TodayPanel";
import { ReservationsPanel } from "../features/reservations/ReservationsPanel";
import { DeliveryPanel } from "../features/delivery/DeliveryPanel";
import { BackToTop } from "./BackToTop";
import { useAppUpdate } from "./update";
import { ConfirmHost } from "../components/Confirm";

const adminApi = new AdminApi();

/**
 * The header's two icons, drawn rather than typed: "⏻" and friends are not in
 * every phone's fonts, and a missing glyph is an empty circle nobody can read.
 */
function OpenIcon() {
  return <svg className="head-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>;
}

function SignOutIcon() {
  return <svg className="head-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11" /></svg>;
}

const initialState: AdminState = {
  tab: "today", role: null, account: null,
  gate: { checking: true, registered: false, busy: false, error: null, reachable: true },
  auditEntries: [],
  connected: false, connectionError: null, products: [], printers: [], printBridges: [], printQueue: null, printFound: [],
  orders: [], requests: [], failedJobs: [], deliveryOrders: [], deliveryNew: 0, bill: null, tables: [], tableOverview: [], todayBookings: [], staffActivity: [], boardBusy: false,
  discoveredPrinters: [], editingProduct: null, editingPrinter: null, productFilter: "all", productQuery: "", settings: null, toast: null
};

const BOARD_REFRESH_MS = 5000;
const BOARD_REFRESH_LIVE_MS = 30_000;
/** Several writes in a row (an order and its print jobs) make one reload. */
const LIVE_SETTLE_MS = 250;

/**
 * Which sections exist for whom. The waiter tablet and the kitchen screen
 * open the same console, and the role decides which of it exists at all, so
 * nobody is offered a 403. For the owner, orders, tables and printers only
 * appear once ordering is switched on: while the menu is view-only they would
 * be three empty screens.
 */
function tabsFor(role: StaffRole, showOrdering: boolean, owner: boolean | "only" = false): AdminTab[] {
  // The platform owner's login, once the restaurant has an account of its own: the platform page and nothing else.
  if (owner === "only") return ["owner"];
  const tabs = managerTabs(role, showOrdering);
  // 总控 is the platform owner's own page: only their account sees it.
  return owner && role === "manager" ? [...tabs, "owner"] : tabs;
}

function managerTabs(role: StaffRole, showOrdering: boolean): AdminTab[] {
  if (role === "kitchen") return ["board"];
  if (role === "staff") return ["board", "tables", "reservations", "delivery", "links"];
  // 报表 (the money view) and 桌位 (table status — who is seated, which bills are
  // open) are what a manager needs every service, whether or not the live orders
  // board and the printer setup are shown. The POS opens tables and writes the
  // receipts both read, so they do not belong behind the guest-ordering-era
  // gate; only the realtime 订单 board and 打印 setup stay behind showOrdering,
  // and the toggle's label now says exactly those two.
  return showOrdering ? ["today", "catalog", "stock", "board", "tables", "reservations", "delivery", "reports", "orders", "promos", "printers", "members", "system", "links"] : ["today", "reports", "orders", "promos", "tables", "catalog", "stock", "reservations", "delivery", "members", "system", "links"];
}

/** What the owner's account sees: "only" when it is kept to the platform page, true while it still also runs a restaurant. */
function ownerMode(account: { role?: string; platformOnly?: boolean } | null | undefined): boolean | "only" {
  return account?.platformOnly ? "only" : account?.role === "owner";
}

const TAB_KEYS: Record<AdminTab, CopyKey> = {
  catalog: "tabCatalog",
  stock: "tabStock",
  board: "tabBoard",
  tables: "tabTables",
  reservations: "tabReservations",
  delivery: "tabDelivery",
  reports: "tabReports",
  orders: "tabOrders",
  promos: "tabPromos",
  printers: "tabPrinters",
  members: "tabMembers",
  system: "tabSettings",
  links: "tabLinks",
  today: "tabToday",
  owner: "tabOwner"
};

const ROLE_KEYS: Record<StaffRole, CopyKey> = { manager: "roleManager", staff: "roleStaff", kitchen: "roleKitchen" };

/**
 * The tabs, grouped by the job they belong to: the floor, the menu, the
 * business, the guests. Each group has its own colour in the menu (admin.css,
 * Navigation). The order inside a group follows tabsFor; a role that
 * does not get a tab does not get its group either.
 */
const TAB_GROUPS: Array<{ label: CopyKey; tabs: AdminTab[] }> = [
  { label: "navGroupFloor", tabs: ["today", "members", "tables", "reservations", "board", "delivery"] },
  { label: "navGroupMenu", tabs: ["catalog", "stock", "printers"] },
  { label: "navGroupBusiness", tabs: ["reports", "orders", "promos", "system"] },
  { label: "navGroupGuests", tabs: ["links"] },
  { label: "navGroupPlatform", tabs: ["owner"] }
];

/**
 * The four modules a phone keeps one tap away at the bottom of the screen:
 * the overview, the floor, the bookings and the bills — what a service
 * touches all day. Everything else sits behind 「更多」. A role with five tabs
 * or fewer gets them all in the bar and no 「更多」.
 */
const PRIMARY_TABS: AdminTab[] = ["today", "tables", "reservations", "orders"];
const groupOf = (tab: AdminTab): CopyKey | undefined => TAB_GROUPS.find((group) => group.tabs.includes(tab))?.label;
const COMPACT_QUERY = "(max-width: 899px)";

/** True on a phone or a narrow tablet, where the menu is a bottom bar. */
function useCompactNav(): boolean {
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.matchMedia(COMPACT_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(COMPACT_QUERY);
    const sync = () => setCompact(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return compact;
}

/**
 * The open tab is kept in the URL hash (#members, #reports, …) so a deep link
 * opens straight to it — a staff member can save admin.html#members to the home
 * screen and land on the 会员 page every time. Unknown or empty hash: no change.
 */
function tabFromHash(): AdminTab | null {
  const key = (typeof location === "undefined" ? "" : location.hash.replace(/^#/, "")) as AdminTab;
  return key in TAB_KEYS ? key : null;
}

export function App() {
  const { t, language, setLanguage } = useI18n();
  const [state, setState] = useState(() => ({ ...initialState, tab: tabFromHash() ?? initialState.tab }));
  // The board polls on an interval; keeping the role in a ref avoids rebuilding
  // that callback (and restarting the timer) on every reconnect.
  const roleRef = useRef<StaffRole | null>(null);
  const platformRef = useRef(false);
  const storage = useMemo(() => adminApi.storage, [state.connected, state.tab]);
  const checkHealth = useCallback(() => adminApi.health(), []);
  const updateReady = useAppUpdate(checkHealth);
  const restaurantName = state.settings?.restaurantName ?? "";

  useEffect(() => {
    document.title = restaurantName ? `${restaurantName} · ${t("admin")}` : t("admin");
  }, [restaurantName, t]);

  // One timer for the toast: a new message restarts it, so an earlier toast's
  // timer never wipes a newer message before it can be read.
  const toastTimer = useRef<number | undefined>(undefined);
  const notify = useCallback((message: string, kind: "success" | "warning" | "error" = "success") => {
    setState((current) => ({ ...current, toast: { message, kind } }));
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setState((current) => ({ ...current, toast: null })), kind === "error" ? 4000 : 2400);
  }, []);

  const failed = useCallback((error: unknown, fallback: CopyKey) => {
    notify(error instanceof Error && error.message ? serverErrorText(error.message, language) : t(fallback), "error");
  }, [notify, t, language]);

  /** True when the console is through and loaded; false when whatever is in
   *  the header did not open the door. */
  const connect = useCallback(async (): Promise<boolean> => {
    try {
      await adminApi.health();
      const { role, account = null } = await adminApi.session();
      roleRef.current = role;
      platformRef.current = account?.platformOnly === true;
      // The platform account has no restaurant to load: everything below would be refused.
      const manager = role === "manager" && !platformRef.current;
      const [catalog, printerList, settings, ordersList, requestsList, tablesList] = manager
        ? await Promise.all([
          adminApi.products(),
          adminApi.printers(),
          adminApi.settings(),
          adminApi.orders().catch(() => ({ orders: [] })),
          adminApi.serviceRequests().catch(() => ({ requests: [] })),
          adminApi.tables().catch(() => ({ tables: [] }))
        ])
        : [{ products: [] }, { printers: [] }, null, { orders: [] }, { requests: [] }, { tables: [] }];
      setState((current) => {
        const tabs = tabsFor(role, settings?.showOrdering ?? false, ownerMode(account));
        return {
          ...current,
          role,
          account,
          connected: true,
          connectionError: null,
          products: catalog.products.map(toProduct),
          printers: printerList.printers,
          printBridges: "bridges" in printerList ? printerList.bridges ?? [] : [],
          printQueue: "queue" in printerList ? printerList.queue ?? null : null,
          printFound: "discovered" in printerList ? printerList.discovered ?? [] : [],
          settings: settings ?? current.settings,
          orders: manager ? ordersList.orders : current.orders,
          requests: manager ? requestsList.requests : current.requests,
          tables: manager ? tablesList.tables : current.tables,
          tab: tabs.includes(current.tab) ? current.tab : tabs[0] ?? "board"
        };
      });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : null;
      setState((current) => ({ ...current, role: null, account: null, connected: false, connectionError: message }));
      return false;
    }
  }, []);

  const loadBoard = useCallback(async (silent = false) => {
    if (!adminApi.storage.token) return;
    try {
      const { orders } = await adminApi.orders();
      // The platforms' orders being cooked, for the kitchen as for the floor; the board works without them.
      const deliveryOrders = await adminApi.deliveryKitchen().then(({ orders: cooking }) => cooking, () => []);
      // The kitchen screen may only read orders; asking for the rest would 403.
      const floor = roleRef.current === "kitchen"
        ? { requests: [], jobs: [], tables: [], staff: [], bookings: [] }
        : await Promise.all([
          adminApi.serviceRequests(), adminApi.printJobs("failed"), adminApi.tableOverview(),
          // Who is on the floor and their shift: the manager's to see.
          roleRef.current === "manager" ? adminApi.staffActivity() : Promise.resolve({ staff: [] }),
          roleRef.current === "manager" ? adminApi.today().then(({ today }) => today.bookings, () => []) : Promise.resolve([])
        ]).then(([a, b, c, d, e]) => ({ requests: a.requests, jobs: b.jobs, tables: c.tables, staff: d.staff, bookings: e }));
      setState((current) => ({ ...current, orders, deliveryOrders, requests: floor.requests, failedJobs: floor.jobs, tableOverview: floor.tables, todayBookings: floor.bookings, staffActivity: floor.staff }));
    } catch (error) {
      if (!silent) failed(error, "boardLoadFailed");
    }
  }, [failed]);

  /**
   * Ask the door before drawing anything.
   *
   * A token already in the header gets first go — that is a session from
   * earlier in this browser tab, or an ADMIN_TOKEN somebody configured on the
   * connection section, and either way there is nothing to ask. Only when it
   * does not open the door does the gate appear.
   *
   * If the gate itself is unreachable the console falls back to settings,
   * because then the problem is the address, not the password.
   */
  useEffect(() => {
    void (async () => {
      if (adminApi.storage.token && await connect()) {
        setState((current) => ({ ...current, gate: { ...current.gate, checking: false, registered: true } }));
        return;
      }
      try {
        const { registered } = await adminApi.accountStatus();
        setState((current) => ({ ...current, gate: { checking: false, registered, busy: false, error: null, reachable: true } }));
      } catch (error) {
        setState((current) => ({
          ...current,
          tab: "system",
          connectionError: error instanceof Error ? error.message : null,
          gate: { ...current.gate, checking: false, reachable: false }
        }));
      }
    })();
  }, [connect]);

  /** Both doors end the same way: keep the token, then load the console. */
  const enterWith = useCallback(async (open: () => Promise<{ token: string }>) => {
    setState((current) => ({ ...current, gate: { ...current.gate, busy: true, error: null } }));
    try {
      const { token } = await open();
      adminApi.remember(token);
      const entered = await connect();
      setState((current) => ({
        ...current,
        gate: { ...current.gate, checking: false, registered: true, busy: false, error: entered ? null : current.connectionError }
      }));
    } catch (error) {
      setState((current) => ({
        ...current,
        gate: { ...current.gate, busy: false, error: error instanceof Error ? error.message : t("signInFailed") }
      }));
    }
  }, [connect, t]);

  const signIn = useCallback((login: string, password: string) => enterWith(() => adminApi.signIn(login, password)), [enterWith]);
  // Registering signs in: the account is ready to use at once.
  const register = useCallback((command: RegisterCommand) => enterWith(() => adminApi.register(command)), [enterWith]);

  const signOut = useCallback(async () => {
    try { await adminApi.signOut(); } catch { /* Leaving is not something to fail at. */ }
    adminApi.forget();
    setState((current) => ({
      ...initialState,
      gate: { checking: false, registered: current.gate.registered, busy: false, error: null, reachable: true }
    }));
  }, []);

  const loadTables = useCallback(async () => {
    if (!adminApi.storage.token) return;
    try {
      const [{ tables }, { entries }] = await Promise.all([adminApi.tables(), adminApi.audit(50)]);
      setState((current) => ({ ...current, tables, auditEntries: entries }));
    } catch {
      /* The connection form stays usable while the server is unreachable. */
    }
  }, []);

  useEffect(() => {
    if (state.tab !== "system" && state.tab !== "tables") return;
    void loadTables();
  }, [state.tab, loadTables]);

  // Each section is its own page: a tab switched to opens at the top, not
  // wherever the last one was left scrolled. On a phone the whole window
  // scrolls; the desktop catalog's framed panes are fresh on each mount, so
  // taking the window (and the main column) back to the top is enough.
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo({ top: 0 });
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [state.tab]);

  // The board and the room follow the floor live (shared/live.mjs): a waiter's
  // order, a guest's call or a paid bill shows at once. Polling stays as the
  // net under it — slow while the channel is open, quick while it is not.
  const [live, setLive] = useState(false);
  const floorTab = state.tab === "board" || state.tab === "tables";
  useEffect(() => {
    if (!state.role || !floorTab) return undefined;
    let pending: number | undefined;
    const stop = adminApi.live((event) => {
      if (event.type === "catalog.changed" || event.type === "print.queued") return;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => void loadBoard(true), LIVE_SETTLE_MS);
    }, setLive);
    return () => { window.clearTimeout(pending); stop(); setLive(false); };
  }, [state.role, floorTab, loadBoard]);

  // The bookings, delivery and today overview follow the floor live too.
  const [reservationTick, setReservationTick] = useState(0);
  useEffect(() => {
    if (!state.role || (state.tab !== "reservations" && state.tab !== "delivery" && state.tab !== "today")) return undefined;
    let pending: number | undefined;
    const stop = adminApi.live((event) => {
      if (event.type !== "floor.changed") return;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => setReservationTick((tick) => tick + 1), LIVE_SETTLE_MS);
    }, setLive);
    return () => { window.clearTimeout(pending); stop(); setLive(false); };
  }, [state.role, state.tab]);

  useEffect(() => {
    if (!floorTab) return undefined;
    void loadBoard();
    const timer = window.setInterval(() => void loadBoard(true), live ? BOARD_REFRESH_LIVE_MS : BOARD_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [floorTab, live, loadBoard]);

  // Platform orders nobody has accepted yet print no kitchen ticket until someone does:
  // their count rides on the 外卖 menu entry, on whatever page the console is open.
  const loadDeliveryNew = useCallback(async () => {
    if (!adminApi.storage.token || roleRef.current === "kitchen" || platformRef.current) return;
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const deliveryNew = await adminApi.deliveryOrders(weekAgo, tomorrow, { status: "new" }).then(({ orders: waiting }) => waiting?.length ?? 0).catch(() => 0);
    setState((current) => (current.deliveryNew === deliveryNew ? current : { ...current, deliveryNew }));
  }, []);
  useEffect(() => {
    if (!state.role) return undefined;
    void loadDeliveryNew();
    const timer = window.setInterval(() => void loadDeliveryNew(), 30_000);
    return () => window.clearInterval(timer);
  }, [state.role, state.tab, reservationTick, loadDeliveryNew]);

  const reportFailed = useCallback((error: unknown) => failed(error, "genericFailed"), [failed]);
  // A panel's load effect lists `failed` among its dependencies: a function made anew on every render would
  // run the load again after each failure (the toast re-renders), request after request, without end.
  const saveFailed = useCallback((error: unknown) => failed(error, "saveFailed"), [failed]);

  /** A refusal about a table, in words: a number taken, someone at it, open on a POS. */
  function tableFailed(error: unknown, fallback: CopyKey) {
    const code = (error as { code?: string } | null)?.code;
    const key: CopyKey | null = code === "TABLE_EXISTS" ? "tableErrExists" : code === "TABLE_IN_USE" ? "tableErrInUse" : code === "TABLE_CLAIMED" ? "tableErrClaimed" : null;
    if (key) notify(t(key), "error");
    else failed(error, fallback);
  }

  async function runBoardAction(action: () => Promise<unknown>, message: string) {
    setState((current) => ({ ...current, boardBusy: true }));
    try {
      await action();
      await loadBoard(true);
      notify(message);
    } catch (error) {
      tableFailed(error, "genericFailed");
    } finally {
      setState((current) => ({ ...current, boardBusy: false }));
    }
  }

  /** The room changed (a table added, renumbered, removed): the floor and the settings' list both follow. */
  async function editRoom(action: () => Promise<unknown>, message: string): Promise<boolean> {
    setState((current) => ({ ...current, boardBusy: true }));
    try {
      await action();
      await Promise.all([loadBoard(true), loadTables()]);
      notify(message);
      return true;
    } catch (error) {
      tableFailed(error, "tableSaveFailed");
      await loadBoard(true);
      return false;
    } finally {
      setState((current) => ({ ...current, boardBusy: false }));
    }
  }

  /** The one-click generators: like editRoom, but the toast names how many
   *  tables were actually created (the rest already existed and were kept). */
  async function generateRoom(action: () => Promise<{ created: number }>): Promise<boolean> {
    setState((current) => ({ ...current, boardBusy: true }));
    try {
      const { created } = await action();
      await Promise.all([loadBoard(true), loadTables()]);
      notify(t("tablesGenerated", { created }));
      return true;
    } catch (error) {
      tableFailed(error, "tableSaveFailed");
      await loadBoard(true);
      return false;
    } finally {
      setState((current) => ({ ...current, boardBusy: false }));
    }
  }

  async function lockTable(table: string, locked: boolean) {
    await runBoardAction(() => adminApi.setTableLock(table, locked), t(locked ? "tableLockedToast" : "tableUnlockedToast", { table }));
  }

  async function openBill(table: string) {
    try {
      const { bill } = await adminApi.bill(table);
      setState((current) => ({ ...current, bill }));
    } catch (error) { failed(error, "billLoadFailed"); }
  }

  /** The bill on the front printer for the guest to read; paying is at the register. */
  async function printBill(table: string) {
    try {
      await adminApi.printBill(table);
      notify(t("billPrinted", { table }));
    } catch (error) { failed(error, "billPrintFailed"); }
  }


  async function saveProduct(input: AdminProductInput, id: string | null, media: File | null, dailyLimit?: number | null): Promise<boolean> {
    try {
      const result = id ? await adminApi.updateProduct(id, input) : await adminApi.createProduct(input);
      if (media) await adminApi.uploadMedia(result.product.id, media);
      // 每日限量, kept apart from the dish itself (shared/stock.mjs).
      if (dailyLimit !== undefined) await adminApi.setProductStock(result.product.id, { dailyLimit });
      setState((current) => ({ ...current, editingProduct: null }));
      await connect();
      notify(t("productSaved"));
      return true;
    } catch (error) {
      failed(error, "saveFailed");
      return false;
    }
  }

  /** Applies one change (price / 上架 / 有货) to several dishes at once, each a
   *  full PUT built from the dish as it is, so nothing else is touched. One
   *  refresh and one toast at the end, however many dishes. */
  async function bulkSaveProducts(updates: Array<{ id: string; input: AdminProductInput }>): Promise<boolean> {
    if (!updates.length) return true;
    try {
      for (const update of updates) await adminApi.updateProduct(update.id, update.input);
      await connect();
      notify(t("bulkSaved", { n: updates.length }));
      return true;
    } catch (error) {
      failed(error, "saveFailed");
      await connect();
      return false;
    }
  }

  /** Copies a dish and opens the copy, so only what differs needs typing. */
  async function duplicateProduct(id: string) {
    try {
      const { product } = await adminApi.duplicateProduct(id);
      await connect();
      setState((current) => ({ ...current, editingProduct: toProduct(product) }));
      notify(t("productDuplicated"));
    } catch (error) { failed(error, "saveFailed"); }
  }

  /** Renames a category, or merges it into another; its dishes move with it. */
  async function renameCategory(from: string, to: string) {
    try {
      const { renamed, category } = await adminApi.renameCategory(from, to);
      await connect();
      notify(t("categoryRenamed", { count: renamed, category }));
      return true;
    } catch (error) {
      failed(error, "saveFailed");
      return false;
    }
  }

  /** A whole category at one VAT rate; set menus keep their split. */
  async function setCategoryVat(category: string, vatPercent: VatPercent) {
    try {
      const { updated } = await adminApi.setCategoryVat(category, vatPercent);
      await connect();
      notify(t("vatSaved", { category, count: updated, rate: vatPercent }));
    } catch (error) { failed(error, "saveFailed"); }
  }

  function toggleFeatured(id: string, on: boolean) {
    const current = state.settings?.featuredProductIds ?? [];
    const next = on ? [...current.filter((item) => item !== id), id] : current.filter((item) => item !== id);
    void saveSettings({ featuredProductIds: next }, on ? "featuredAdded" : "featuredRemoved");
  }

  async function deleteProduct(id: string): Promise<boolean> {
    try {
      await adminApi.deleteProduct(id);
      setState((current) => ({ ...current, editingProduct: null }));
      await connect();
      notify(t("productDeleted"));
      return true;
    } catch (error) { failed(error, "deleteFailed"); return false; }
  }

  async function discoverPrinters() {
    try {
      const { devices } = await nativePrinter.plugin.discover();
      setState((current) => ({ ...current, discoveredPrinters: devices }));
      notify(t("printersFoundToast", { count: devices.length }));
    } catch (error) { failed(error, "printersSearchFailed"); }
  }

  async function discoverNetworkPrinters() {
    try {
      await adminApi.discoverPrinters();
      notify(t("printersScanningWifi"));
      window.setTimeout(() => void loadPrinters(), 1500);
      window.setTimeout(() => void loadPrinters(), 4000);
    } catch (error) { failed(error, "printersSearchFailed"); }
  }

  async function savePrinter(profile: Omit<PrinterProfile, "id">, id: string | null) {
    try {
      if (id) await adminApi.updatePrinter(id, profile); else await adminApi.createPrinter(profile);
      setState((current) => ({ ...current, editingPrinter: null }));
      await connect();
      notify(t("printerSaved"));
    } catch (error) { failed(error, "saveFailed"); }
  }

  /** The printers again, with what the print bridge last found at each. */
  const loadPrinters = useCallback(async () => {
    try {
      const { printers, bridges = [], queue = null, discovered = [] } = await adminApi.printers();
      setState((current) => ({ ...current, printers, printBridges: bridges, printQueue: queue, printFound: discovered }));
    } catch { /* The next round tries again. */ }
  }, []);

  // While the printers are on screen, their state follows the bridge's checks.
  useEffect(() => {
    if (state.tab !== "printers" || state.role !== "manager") return undefined;
    void loadPrinters();
    const timer = window.setInterval(() => void loadPrinters(), 30_000);
    const stop = adminApi.live((event) => {
      if (event.type === "print.discovered") void loadPrinters();
    }, setLive);
    return () => { window.clearInterval(timer); stop(); setLive(false); };
  }, [state.tab, state.role, loadPrinters]);

  async function deletePrinter(profile: PrinterProfile) {
    try {
      await adminApi.deletePrinter(profile.id);
      setState((current) => ({ ...current, editingPrinter: null }));
      await connect();
      notify(t("printerDeleted"));
    } catch (error) { failed(error, "deleteFailed"); }
  }

  /** Published dishes per station: a station with dishes and no printer is worth a warning. */
  const dishesPerStation = useMemo(() => {
    const counts: Partial<Record<PrinterProfile["role"], number>> = {};
    for (const product of state.products) if (product.published) counts[product.printStation] = (counts[product.printStation] ?? 0) + 1;
    return counts;
  }, [state.products]);

  async function testPrinterRemote(profile: PrinterProfile) {
    try {
      await adminApi.testPrinter(profile.id);
      notify(t("printerTestQueued"));
      window.setTimeout(() => void loadPrinters(), 4_000);
    } catch (error) { failed(error, "printerTestFailed"); }
  }

  async function pairPrintBridge(): Promise<string | null> {
    try {
      const { token } = await adminApi.pairDevice(`${t("printerBridgeTitle")} ${new Date().toLocaleDateString()}`);
      return token;
    } catch (error) {
      failed(error, "saveFailed");
      return null;
    }
  }

  async function testPrinter(profile: PrinterProfile) {
    try { await nativePrinter.plugin.testPrint(profile); notify(t("printerTestSent")); }
    catch (error) { failed(error, "printerTestFailed"); }
  }

  /**
   * Every setting saves the same way: shown at once, saved behind it. A
   * control works out its next value from what is on screen, so waiting for
   * the server before updating the screen meant a second tap during a save
   * was computed from the value before the first — which is how the language
   * toggles once saved a set of languages nobody chose.
   */
  async function saveSettings(change: Partial<ApiSettings>, done: CopyKey) {
    const before = state.settings;
    if (!before) return;
    const optimistic = { ...before, ...change };
    setState((current) => ({
      ...current,
      settings: current.settings ? { ...current.settings, ...change } : current.settings
    }));
    try {
      const saved = await adminApi.updateSettings(change);
      // Only adopt the server's answer for what this save touched, so a later
      // change already on screen is not rolled back by an earlier reply.
      setState((current) => {
        if (!current.settings) return current;
        const merged = { ...current.settings };
        for (const key of Object.keys(change) as Array<keyof ApiSettings>) {
          if (current.settings[key] === optimistic[key]) (merged as Record<string, unknown>)[key] = saved[key];
        }
        const tabs = current.role ? tabsFor(current.role, merged.showOrdering, ownerMode(current.account)) : [];
        return { ...current, settings: merged, tab: current.role && !tabs.includes(current.tab) ? "system" : current.tab };
      });
      notify(t(done));
    } catch (error) {
      setState((current) => {
        if (!current.settings) return current;
        const reverted = { ...current.settings };
        for (const key of Object.keys(change) as Array<keyof ApiSettings>) {
          if (current.settings[key] === optimistic[key]) (reverted as Record<string, unknown>)[key] = before[key];
        }
        return { ...current, settings: reverted };
      });
      failed(error, "saveFailed");
    }
  }

  /** A new password ends every session, this one included; the server hands
   *  this device a fresh one, so nobody here has to sign in again. */
  async function updateAccount(command: AccountUpdateCommand): Promise<boolean> {
    try {
      const { account, token } = await adminApi.updateAccount(command);
      if (token) adminApi.remember(token);
      setState((current) => ({ ...current, account }));
      notify(t(command.password ? "passwordChanged" : "accountSaved"));
      return true;
    } catch (error) {
      failed(error, "passwordChangeFailed");
      return false;
    }
  }

  /** ADMIN_TOKEN's way back in: the password set anew; every session of the account ends. */
  async function recoverAccount(command: { login?: string; password: string }): Promise<boolean> {
    try {
      const { account } = await adminApi.recoverAccount(command);
      notify(t("accountRecovered", { login: account.login }));
      return true;
    } catch (error) {
      failed(error, "passwordChangeFailed");
      return false;
    }
  }

  async function saveConnection(nextStorage: AdminStorage) {
    adminApi.configure(nextStorage);
    await connect();
    await loadTables();
    notify(t("connectionSaved"));
  }

  async function saveTable(input: { table: string; label?: string; rotateToken?: boolean }): Promise<boolean> {
    try {
      await adminApi.saveTable(input);
      await loadTables();
      notify(t(input.rotateToken ? "tokenRotated" : "tableRegistered"));
      return true;
    } catch (error) {
      failed(error, "tableSaveFailed");
      return false;
    }
  }

  async function openMenu() {
    if (kiosk.isNative()) { try { await kiosk.plugin.lock(); } catch { /* Navigation remains available in test mode. */ } }
    window.location.href = "index.html";
  }

  // The booking 今日 pointed at, for the bookings page to bring into view.
  const [focusReservation, setFocusReservation] = useState<string | null>(null);
  const clearFocusReservation = useCallback(() => setFocusReservation(null), []);

  function setTab(tab: AdminTab) {
    setState((current) => ({ ...current, tab }));
    try { if (location.hash.replace(/^#/, "") !== tab) location.hash = tab; } catch { /* no history in this environment */ }
  }

  // A deep link or the browser's back/forward changes the hash: follow it, so
  // admin.html#members always lands on the 会员 page.
  useEffect(() => {
    const onHash = () => { const tab = tabFromHash(); if (tab) setState((current) => (current.tab === tab ? current : { ...current, tab })); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // On a short screen the left menu scrolls: keep the open tab in view so a
  // deep link never lands on one that is off screen.
  const activeTabRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [state.tab]);
  const compactNav = useCompactNav();
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMoreOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moreOpen]);
  useEffect(() => { if (!compactNav) setMoreOpen(false); }, [compactNav]);

  const languagePicker = <div className="admin-languages" role="group" aria-label={t("language")}>{ADMIN_LANGUAGES.map((option) => <button
    key={option}
    type="button"
    className={option === language ? "on" : ""}
    aria-label={LANGUAGE_INFO[option].name}
    aria-pressed={option === language}
    onClick={() => setLanguage(option)}
  ><img src={LANGUAGE_INFO[option].flag} alt="" /></button>)}</div>;

  // The gate stands in front of everything, and nothing behind it is rendered
  // — not even the tab strip, which is what a hidden tab would be.
  if (state.gate.checking) {
    return <div className="admin-shell gate-shell"><p className="gate-note">{t("connecting")}</p></div>;
  }
  if (!state.role && state.gate.reachable) {
    return <div className="admin-shell gate-shell">
      <div className="gate-languages">{languagePicker}</div>
      <GatePanel
        registered={state.gate.registered}
        busy={state.gate.busy}
        error={state.gate.error}
        onSignIn={signIn}
        onRegister={register}
      />
    </div>;
  }

  const tabs = state.role ? tabsFor(state.role, state.settings?.showOrdering ?? false, ownerMode(state.account)) : (["system"] as AdminTab[]);

  return <><div className="admin-shell">
    {/* Who, where and the way out stay on screen however far down a page is. */}
    <div className="admin-top">
    <header className="admin-head">
      <div className="admin-brand">
        <strong>{state.account?.platformOnly ? t("tabOwner") : restaurantName || t("admin")}</strong>
        {state.role && <span className={`admin-role ${state.role}`}>{state.account ? state.account.name : t(ROLE_KEYS[state.role])}</span>}
        <i role="img" className={`admin-status ${state.connected ? "online" : ""} ${live ? "live" : ""}`} title={t(state.connected ? (live ? "onlineLive" : "online") : "offline")} aria-label={t(state.connected ? (live ? "onlineLive" : "online") : "offline")} />
      </div>
      <div className="admin-head-actions">
        {languagePicker}
        {!state.account?.platformOnly && <button className="head-action" onClick={() => void openMenu()} aria-label={t("openMenu")} title={t("openMenu")}><OpenIcon /><em>{t("openMenu")}</em></button>}
        {state.role && <button className="head-action" onClick={() => void signOut()} aria-label={t("signOut")} title={t("signOut")}><SignOutIcon /><em>{t("signOut")}</em></button>}
      </div>
    </header>
    <nav className={`admin-tabs${compactNav ? " compact" : ""}`} aria-label={t("modules")}>
      {compactNav && tabs.length > 5
        ? <>
          {PRIMARY_TABS.filter((tab) => tabs.includes(tab)).map((tab) => <button
            key={tab}
            data-group={groupOf(tab)}
            className={state.tab === tab ? "active" : ""}
            aria-current={state.tab === tab ? "page" : undefined}
            onClick={() => { setMoreOpen(false); setTab(tab); }}
          >{t(TAB_KEYS[tab])}{tab === "delivery" && state.deliveryNew > 0 && <b className="tab-badge" aria-label={t("navNewCount", { n: state.deliveryNew })}>{state.deliveryNew}</b>}</button>)}
          <button
            className={`nav-more${moreOpen || !PRIMARY_TABS.includes(state.tab) ? " active" : ""}`}
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >{t("navMore")}{state.deliveryNew > 0 && <b className="tab-badge" aria-label={t("navNewCount", { n: state.deliveryNew })}>{state.deliveryNew}</b>}</button>
        </>
        : TAB_GROUPS.map((group) => {
          const visibleTabs = group.tabs.filter((tab) => tabs.includes(tab));
          if (!visibleTabs.length) return null;
          return <div className="admin-tab-group" key={group.label} title={t(group.label)} data-group={group.label}>
            {visibleTabs.map((tab) => <button
              key={tab}
              ref={state.tab === tab ? activeTabRef : undefined}
              className={state.tab === tab ? "active" : ""}
              aria-current={state.tab === tab ? "page" : undefined}
              onClick={() => setTab(tab)}
            >{t(TAB_KEYS[tab])}{tab === "delivery" && state.deliveryNew > 0 && <b className="tab-badge" aria-label={t("navNewCount", { n: state.deliveryNew })}>{state.deliveryNew}</b>}</button>)}
          </div>;
        })}
    </nav>
    {compactNav && moreOpen && <>
      <div className="nav-more-scrim" onClick={() => setMoreOpen(false)} />
      <div className="nav-more-sheet" role="dialog" aria-label={t("navMore")}>
        {TAB_GROUPS.map((group) => {
          const rest = group.tabs.filter((tab) => tabs.includes(tab) && !PRIMARY_TABS.includes(tab));
          if (!rest.length) return null;
          return <div className="nav-more-group" key={group.label} data-group={group.label}>
            {rest.map((tab) => <button
              key={tab}
              className={state.tab === tab ? "active" : ""}
              aria-current={state.tab === tab ? "page" : undefined}
              onClick={() => { setMoreOpen(false); setTab(tab); }}
            >{t(TAB_KEYS[tab])}{tab === "delivery" && state.deliveryNew > 0 && <b className="tab-badge" aria-label={t("navNewCount", { n: state.deliveryNew })}>{state.deliveryNew}</b>}</button>)}
          </div>;
        })}
      </div>
    </>}
    {!state.connected && state.connectionError && <p className="admin-banner" role="alert">{t("offline")} · {state.connectionError}</p>}
    {updateReady && <button type="button" className="admin-update-banner" onClick={() => window.location.reload()}>↻ {t("appUpdateReady")}</button>}
    </div>
    <main ref={mainRef}>
      {state.tab === "catalog" && <CatalogPanel products={state.products} printers={state.printers} editing={state.editingProduct} filter={state.productFilter} mediaUrl={(path) => adminApi.mediaUrl(path)} onFilter={(productFilter: ProductFilter) => setState((current) => ({ ...current, productFilter }))} query={state.productQuery} onQuery={(productQuery) => setState((current) => ({ ...current, productQuery }))} onEdit={(editingProduct) => setState((current) => ({ ...current, editingProduct }))} onSave={saveProduct} onBulkSave={bulkSaveProducts} onDelete={deleteProduct} onDuplicate={duplicateProduct} featuredIds={state.settings?.featuredProductIds ?? []} navLabels={state.settings?.navLabels} onToggleFeatured={toggleFeatured} onRefresh={async () => { await connect(); }} />}
      {state.tab === "board" && <BoardPanel
        orders={state.orders}
        requests={state.requests}
        failedJobs={state.failedJobs}
        deliveryOrders={state.deliveryOrders}
        onDeliveryReady={(id: string) => runBoardAction(() => adminApi.deliveryAction(id, "ready"), t("dlReadyDone"))}
        busy={state.boardBusy}
        onRefresh={() => loadBoard()}
        onOrderStatus={(id: string, status: ApiOrder["status"]) => runBoardAction(() => adminApi.updateOrderStatus(id, status), t("orderUpdated"))}
        onRequestStatus={(id: string, status: ApiServiceRequest["status"]) => runBoardAction(() => adminApi.updateServiceRequestStatus(id, status), t("callHandled"))}
        onRetryJob={(id: string) => runBoardAction(() => adminApi.retryPrintJob(id), t("jobRequeued"))}
        role={state.role}
      />}
      {state.tab === "tables" && <TablesPanel
        tables={state.tableOverview}
        staff={state.staffActivity}
        requests={state.requests}
        bookings={state.todayBookings}
        onRequestStatus={(id: string, status: ApiServiceRequest["status"]) => runBoardAction(() => adminApi.updateServiceRequestStatus(id, status), t("callHandled"))}
        bill={state.bill}
        role={state.role}
        busy={state.boardBusy}
        registeredTables={state.tables}
        restaurantName={state.settings?.restaurantName ?? ""}
        menuLanguages={state.settings?.menuLanguages ?? []}
        apiBase={adminApi.storage.baseUrl}
        onRotateToken={async (table: string, label: string) => { await saveTable({ table, label, rotateToken: true }); }}
        onRefresh={() => loadBoard()}
        onLock={lockTable}
        onOpenBill={openBill}
        onCancelOrders={(orderIds: string[]) => runBoardAction(async () => { for (const id of orderIds) await adminApi.updateOrderStatus(id, "cancelled"); }, t("orderUpdated"))}
        onCloseBill={() => setState((current) => ({ ...current, bill: null }))}
        onPrintBill={printBill}
        onOrdering={(table: string, open: boolean) => runBoardAction(() => adminApi.setTableOrdering(table, open), t(open ? "openForOrdering" : "closeForOrdering"))}
        onSetUpTables={(count: number) => editRoom(() => adminApi.registerNumberedTables(count), t("tablesSetUpDone", { count }))}
        onGenerateNumbered={(count: number) => generateRoom(() => adminApi.registerNumberedTables(count))}
        onGenerateLettered={(letters: number, perLetter: number) => generateRoom(() => adminApi.registerLetteredTables(letters, perLetter))}
        onAddTable={(table: string) => state.tableOverview.some((known) => known.table === table && known.registered)
          ? Promise.resolve((notify(t("tableErrExists"), "error"), false))
          : editRoom(() => adminApi.saveTable({ table }), t("tableAdded", { table }))}
        onRenameTable={(table: string, input: { table?: string; label?: string }) => editRoom(() => adminApi.renameTable(table, input), input.table ? t("tableRenamed", { table: input.table }) : t("tableSaved"))}
        onDeleteTable={async (table: string) => { await editRoom(() => adminApi.deleteTable(table), t("tableDeleted")); }}
      />}
      {state.tab === "printers" && <PrintersPanel printers={state.printers} bridges={state.printBridges} queue={state.printQueue} found={state.printFound} dishesPerStation={dishesPerStation} apiBase={adminApi.storage.baseUrl} onDelete={deletePrinter} onTestRemote={testPrinterRemote} onPairBridge={pairPrintBridge} discovered={state.discoveredPrinters} editing={state.editingPrinter} native={nativePrinter.isNative()} onEdit={(editingPrinter) => setState((current) => ({ ...current, editingPrinter }))} onDiscover={discoverPrinters} onDiscoverNetwork={discoverNetworkPrinters} onSave={savePrinter} onTest={testPrinter} />}
      {state.tab === "delivery" && <DeliveryPanel api={adminApi} role={state.role} settings={state.settings} notify={notify} failed={reportFailed} onSaveSettings={saveSettings} liveTick={reservationTick} />}
      {state.tab === "reservations" && <ReservationsPanel api={adminApi} role={state.role} settings={state.settings} notify={notify} failed={reportFailed} onSaveSettings={saveSettings} liveTick={reservationTick} focusReference={focusReservation} onFocusDone={clearFocusReservation} />}
      {state.tab === "reports" && state.settings && <ReportsPanel api={adminApi} timeZone={state.settings.timeZone} failed={reportFailed} notify={notify} />}
      {state.tab === "orders" && state.settings && <OrdersPanel api={adminApi} timeZone={state.settings.timeZone} failed={reportFailed} notify={notify} />}
      {state.tab === "stock" && <StockPanel api={adminApi} products={state.products} navLabels={state.settings?.navLabels} onRefresh={async () => { await connect(); }} notify={notify} failed={reportFailed} />}
      {state.tab === "promos" && state.settings && <PromotionsPanel api={adminApi} timeZone={state.settings.timeZone} notify={notify} failed={reportFailed} />}
      {state.tab === "today" && <TodayPanel
        api={adminApi}
        failed={reportFailed}
        liveTick={reservationTick + state.orders.length}
        onNavigate={setTab}
        onOpenBooking={(reference) => { setFocusReservation(reference); setTab("reservations"); }}
        role={state.role}
        failedPrintsCount={state.failedJobs.length}
        openCallsCount={state.requests.filter((request) => request.status !== "completed" && request.status !== "cancelled").length}
        deliveryCount={state.deliveryOrders.length}
        orders={state.orders}
        settings={state.settings}
        productsCount={state.products.filter((product) => product.published && product.available).length}
        tablesCount={realTableCount(state.tables)}
        printersReady={state.printers.length > 0 || state.printBridges.length > 0}
      />}
      {state.tab === "owner" && <OwnerPanel api={adminApi} notify={notify} failed={saveFailed} account={state.account} onUpdateAccount={updateAccount} />}
      {state.tab === "links" && <LinksPanel apiBase={adminApi.storage.baseUrl} restaurantName={state.settings?.restaurantName ?? ""} menuLanguages={state.settings?.menuLanguages ?? []} />}
      {state.tab === "members" && <MembersPanel api={adminApi} settings={state.settings} notify={notify} failed={saveFailed} onOpenRules={() => { setTab("system"); jumpTo("group-members"); }} />}
      {state.tab === "system" && <SettingsPanel
        api={adminApi}
        notify={notify}
        failed={saveFailed}
        storage={storage}
        settings={state.settings}
        products={state.products}
        printers={state.printers}
        auditEntries={state.auditEntries}
        onSaveSettings={saveSettings}
        onBulkSave={bulkSaveProducts}
        onRenameCategory={renameCategory}
        onSetCategoryVat={setCategoryVat}
        onSaveConnection={saveConnection}
        account={state.account}
        onUpdateAccount={updateAccount}
        onRecoverAccount={recoverAccount}
      />}
    </main>
  </div><ConfirmHost /><BackToTop key={state.tab} label={t("backToTop")} /><div id="adminToast" data-tone={state.toast?.kind ?? "ok"} className={`admin-toast ${state.toast ? "show" : ""} ${state.toast?.kind ?? ""}`} role="status">{state.toast?.message ?? ""}</div></>;
}
