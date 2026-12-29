import { useCallback, useEffect, useState } from "react";
import type { AdminApi } from "@zhaoyun/api-client";
import type { ApiClosingTotals, ApiOrder, ApiSettings, ApiToday } from "@zhaoyun/contracts";
import type { StaffRole } from "@zhaoyun/api-client";
import { formatMoney, useI18n } from "../../app/i18n";
import type { CopyKey } from "../../app/i18n";
import type { AdminTab } from "../../app/types";

const STATUS_KEYS: Record<string, CopyKey> = { pending: "todayPending", confirmed: "todayConfirmed", seated: "todaySeated" };

/**
 * 今日概况: what the owner opens the console for — today's takings, how many
 * paid and the average, the five dishes sold most, the tables seated now and
 * what they still owe, and the day's bookings by time. Refreshed every half
 * minute and whenever the live channel says something changed.
 */
/** After a tab switch, bring a settings section into view (and open it if it is folded). */
export function jumpTo(id: string, tries = 20) {
  const section = document.getElementById(id);
  if (!section) {
    // The tab is still rendering: look again shortly, a few times.
    if (tries > 0) window.setTimeout(() => jumpTo(id, tries - 1), 100);
    return;
  }
  if (section instanceof HTMLDetailsElement) section.open = true;
  section.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** Seats the room really has: online pickup orders (TA-…) are not tables. */
export function realTableCount(tables: Array<{ table: string }>): number {
  return tables.filter((entry) => !/^TA-/i.test(entry.table)).length;
}

export function TodayPanel({
  api, failed, liveTick, onNavigate, onOpenBooking, role = null, failedPrintsCount = 0, openCallsCount = 0, deliveryCount = 0, orders = [],
  settings = null, productsCount, tablesCount, printersReady
}: {
  api: AdminApi;
  failed: (error: unknown) => void;
  liveTick: number;
  onNavigate?: (tab: AdminTab) => void;
  /** One tap on a booking: the bookings page, at that booking. */
  onOpenBooking?: (reference: string) => void;
  /** Closing the day is the manager's: the line shows for them only. */
  role?: StaffRole | null;
  failedPrintsCount?: number;
  openCallsCount?: number;
  /** Delivery orders the kitchen is cooking now. */
  deliveryCount?: number;
  orders?: ApiOrder[];
  settings?: ApiSettings | null;
  productsCount?: number;
  tablesCount?: number;
  printersReady?: boolean;
}) {
  const { t, language } = useI18n();
  const [today, setToday] = useState<ApiToday | null>(null);
  const money = (cents: number) => formatMoney(cents, language);

  const load = useCallback(async () => {
    try {
      setToday((await api.today()).today);
    } catch (error) {
      failed(error);
    }
  }, [api]);
  useEffect(() => { void load(); }, [load, liveTick]);
  // When the day was last closed and what is still open since: for the 日结 line.
  const [closing, setClosing] = useState<{ last: string | null; open: ApiClosingTotals } | null>(null);
  useEffect(() => {
    if (role !== "manager") return;
    let alive = true;
    void Promise.all([api.closings(1), api.closingPreview()]).then(([list, preview]) => {
      if (alive) setClosing({ last: list.closings[0]?.createdAt ?? null, open: preview.totals });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [api, role, liveTick]);
  useEffect(() => {
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (!today) return <section id="todayPanel" className="admin-panel active"><div className="settings-page"><p className="admin-empty">…</p></div></section>;
  const dateLabel = new Date(`${today.date}T12:00:00Z`).toLocaleDateString(language === "zh" ? "zh-CN" : language === "de" ? "de-AT" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const timeZone = settings?.timeZone || "Europe/Vienna";
  const localDayOf = (iso: string) => {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  };
  const voidedToday = orders
    .filter((order) => localDayOf(order.createdAt) === today.date)
    .reduce((sum, order) => sum + order.items.reduce((itemSum, item) => itemSum + (item.voided ?? 0), 0), 0);
  const checks = settings ? [
    { key: "company", label: t("goLiveCompany"), ok: Boolean(settings.companyName.trim() && settings.companyUid.trim()), tab: "system" as AdminTab },
    { key: "tables", label: t("goLiveTables"), ok: (tablesCount ?? 0) > 0, tab: "tables" as AdminTab },
    { key: "catalog", label: t("goLiveCatalog"), ok: (productsCount ?? 0) > 0, tab: "catalog" as AdminTab },
    ...(settings.showOrdering ? [{ key: "printers", label: t("goLivePrinters"), ok: Boolean(printersReady), tab: "printers" as AdminTab }] : [])
  ] : [];
  const doneCount = checks.filter((item) => item.ok).length;
  const allReady = checks.length > 0 && doneCount === checks.length;
  const arriving = today.bookings.filter((booking) => booking.status !== "seated");
  // The day's modules as big blocks, each with the one figure that says
  // whether it needs a look. Coloured by group, like the menu (App.tsx).
  const tiles: Array<{ tab: AdminTab; name: CopyKey; group: CopyKey; id?: string; value?: string | number; note: string }> = [
    { tab: "tables", name: "tabTables", group: "navGroupFloor", id: "todaySeatedNow", value: today.seatedTables, note: `${t("todaySeatedNow")} · ${today.openCents ? t("todayOpen", { amount: money(today.openCents) }) : t("todayNothingOpen")}` },
    { tab: "reservations", name: "tabReservations", group: "navGroupFloor", id: "todayArriving", value: arriving.length, note: `${t("todayArriving")} · ${t("todayGuests", { n: arriving.reduce((sum, booking) => sum + booking.party, 0) })}` },
    { tab: "delivery", name: "tabDelivery", group: "navGroupFloor", id: "todayDelivery", value: deliveryCount, note: t("todayDelivery") },
    { tab: "members", name: "tabMembers", group: "navGroupFloor", note: t("todayMembers") },
    { tab: "orders", name: "tabOrders", group: "navGroupBusiness", id: "todayReceipts", value: today.receipts, note: t("todayReceipts") },
    { tab: "reports", name: "tabReports", group: "navGroupBusiness", id: "todayGross", value: money(today.grossCents), note: `${t("todayTakings")} · ${t("todayAverage")} ${money(today.averageCents)}` }
  ];
  const closingDate = closing?.last
    ? new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : language === "de" ? "de-AT" : "en-GB", { timeZone, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(closing.last))
    : null;
  return <section id="todayPanel" className="admin-panel active"><div className="settings-page">
    <h1 className="settings-title">{t("todayTitle")} <small className="today-date">{dateLabel}</small></h1>
    {(failedPrintsCount > 0 || openCallsCount > 0 || voidedToday > 0) && <div className="today-alerts">
      {failedPrintsCount > 0 && <button type="button" className="today-alert danger" onClick={() => onNavigate?.("board")}>⚠ {t("todayFailedPrints", { count: failedPrintsCount })}</button>}
      {openCallsCount > 0 && <button type="button" className="today-alert warn" onClick={() => onNavigate?.("board")}>🔔 {t("todayOpenCalls", { count: openCallsCount })}</button>}
      {voidedToday > 0 && <button type="button" className="today-alert info" onClick={() => onNavigate?.("orders")}>↺ {t("todayVoidLabel", { count: voidedToday })}</button>}
    </div>}
    <div className="home-tiles" id="todayTiles">
      {tiles.map((tile) => <button key={tile.tab} type="button" className="home-tile" data-group={tile.group} onClick={() => onNavigate?.(tile.tab)}>
        <span className="home-tile-name">{t(tile.name)}</span>
        {tile.value !== undefined && <b id={tile.id}>{tile.value}</b>}
        <small>{tile.note}</small>
      </button>)}
    </div>
    {closing && <button type="button" className="today-closing" id="todayClosing" onClick={() => { onNavigate?.("reports"); jumpTo("reportClosing"); }}>
      <span>
        <b>{t("todayClosingTitle")}</b>
        <small>{closingDate ? t("todayClosingLast", { date: closingDate }) : t("todayClosingNever")} · {closing.open.sales + closing.open.stornos > 0 ? t("todayClosingOpen", { count: closing.open.sales + closing.open.stornos, amount: money(closing.open.grossCents) }) : t("todayClosingNone")}</small>
      </span>
      <em>{t("todayClosingGo")}</em>
    </button>}
    <div className="report-grid">
      <section className="report-card" id="todayTop">
        <h2>{t("todayTopTitle")}</h2>
        {today.top.length ? <ol className="today-list">{today.top.map((item, index) => <li key={`${item.name}-${index}`}>
          <span className="today-rank">{index + 1}</span>
          <span className="today-name">{item.names?.[language] || item.name}</span>
          <b>{item.quantity}×</b>
          <small>{money(item.grossCents)}</small>
        </li>)}</ol> : <p className="settings-hint">{t("todayNoSales")}</p>}
      </section>
      <section className="report-card" id="todayBookings">
        <h2>{t("todayBookingsTitle")}</h2>
        {today.bookings.length ? <ul className="today-list">{today.bookings.map((booking) => <li key={booking.id} data-status={booking.status} className="today-booking">
          <button type="button" className="today-open" data-reference={booking.reference} onClick={() => onOpenBooking?.(booking.reference)}>
            <span className="today-rank today-time">{booking.time}</span>
            <span className="today-name">{booking.name}<small> · {t("todayParty", { n: booking.party })}{booking.table ? ` · ${t("todayTable", { table: booking.table })}` : ""}</small></span>
            <small className={`today-status ${booking.status}`}>{t(STATUS_KEYS[booking.status] ?? "todayConfirmed")}</small>
          </button>
        </li>)}</ul> : <p className="settings-hint">{t("todayNoBookings")}</p>}
      </section>
    </div>
    {checks.length > 0 && <details className={`go-live-card ${allReady ? "ready" : ""}`} open={!allReady}>
      <summary>
        <span>{allReady ? `✓ ${t("goLiveReady")}` : t("goLiveTitle")}</span>
        <small>{t("goLiveProgress", { done: doneCount, total: checks.length })}</small>
      </summary>
      <div className="go-live-list">
        {checks.map((item) => <button key={item.key} type="button" className={`go-live-item ${item.ok ? "ok" : "pending"}`} onClick={() => { onNavigate?.(item.tab); if (item.key === "company") jumpTo("company"); }}>
          <span>{item.ok ? "✓" : "!"} {item.label}</span>
          <em>→</em>
        </button>)}
      </div>
    </details>}
  </div></section>;
}
