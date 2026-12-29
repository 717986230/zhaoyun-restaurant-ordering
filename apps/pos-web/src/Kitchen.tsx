import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { openLive } from "@zhaoyun/api-client";
import type { ApiCatalogProduct, ApiOrder, PrintStationName, RealtimeEnvelope } from "@zhaoyun/contracts";
import { LANGUAGE_INFO } from "@zhaoyun/domain";
import { POS_LANGUAGES, initialLanguage, translator } from "./i18n";
import type { PosKey, PosLanguage } from "./i18n";
import { playAlertChime } from "./sound";
import { useAppUpdate } from "./update";

/**
 * The kitchen display (KDS): a board for an old tablet bolted to the pass.
 *
 * Entry: pos.html?view=kitchen — the same POS bundle, no new vite entry, no
 * new route on the server. It asks for one of the three shared role tokens
 * (KITCHEN_TOKEN first; a staff or manager token also works) and then reads
 * the orders the kitchen already gets — GET /api/orders, gated at "kitchen"
 * — and moves them along the same state machine the POS and the console use,
 * new → preparing → ready → completed, PATCH /api/orders/:id/status. The
 * printer is untouched and stays the backup: every ticket still prints, and
 * on a network outage the paper ticket rules.
 *
 * Live: the same /ws channel as the POS (?role=staff), so a new order, a
 * fire (叫起) or a void lands without a reload. While the socket is down the
 * board polls every 15 s and says so, showing the time of the data it has.
 *
 * Sold out: /api/pos/catalog (available / leftToday, shared/stock.mjs) needs
 * at least the staff role, so a kitchen token cannot read it — the board then
 * shows the orders only, and says the sold-out list needs a waiter or owner
 * token. A staff token entered here unlocks it.
 */

export const KDS_OVERDUE_MINUTES = 20;
export const KDS_STATIONS: PrintStationName[] = ["kitchen", "bar", "sushi", "front"];
/** The orders the kitchen still has work in, oldest first. */
export const KDS_OPEN_STATUSES: ApiOrder["status"][] = ["new", "preparing", "ready"];

const TOKEN_KEY = "zy_kitchen_token";
const SIGNED_OUT_KEY = "zy_kitchen_signed_out";

function initialKitchenToken(): string {
  try {
    if (sessionStorage.getItem(SIGNED_OUT_KEY)) return "";
    const direct = sessionStorage.getItem(TOKEN_KEY);
    if (direct) return direct;
  } catch { /* private mode */ }
  for (const key of ["zy_admin_session", "zy_pos_session"]) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { token?: string };
      if (parsed?.token) return parsed.token;
    } catch { /* ignore invalid stored JSON */ }
  }
  return "";
}

function baseUrl(): string {
  try {
    const stored = localStorage.getItem("zy_api_base");
    if (stored) return stored;
  } catch { /* private mode */ }
  if (typeof location !== "undefined" && location.port === "5173") return "http://127.0.0.1:8787";
  return typeof location !== "undefined" ? location.origin : "";
}

export function nextStatus(status: ApiOrder["status"]): ApiOrder["status"] | null {
  return status === "new" ? "preparing" : status === "preparing" ? "ready" : status === "ready" ? "completed" : null;
}

/** Whole minutes since the order came in. */
export function minutesWaiting(order: ApiOrder, nowMs: number = Date.now()): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(order.createdAt)) / 60_000));
}

/** Red: still waiting to be cooked past the pass's patience. Ready orders
 *  are called, not cooked, so they never go red for waiting. */
export function isOverdue(order: ApiOrder, nowMs: number = Date.now()): boolean {
  return (order.status === "new" || order.status === "preparing") && minutesWaiting(order, nowMs) > KDS_OVERDUE_MINUTES;
}

export function openOrders(orders: ApiOrder[]): ApiOrder[] {
  return orders
    .filter((order) => (KDS_OPEN_STATUSES as string[]).includes(order.status))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export interface StationCard {
  order: ApiOrder;
  items: ApiOrder["items"];
}

/** One card per station an order touches: a sushi roll does not wait behind
 *  the grill's queue. A line with no station cooks at the kitchen. Held
 *  (等叫) lines stay on the card, marked — they are on the bill but the
 *  kitchen must not cook them until 叫起 fires them. */
export function groupByStation(orders: ApiOrder[]): Array<{ station: PrintStationName; cards: StationCard[] }> {
  const byStation = new Map<PrintStationName, StationCard[]>();
  for (const order of openOrders(orders)) {
    const itemsByStation = new Map<PrintStationName, ApiOrder["items"]>();
    for (const item of order.items) {
      const station = item.printStation ?? "kitchen";
      itemsByStation.set(station, [...(itemsByStation.get(station) ?? []), item]);
    }
    for (const [station, items] of itemsByStation) {
      byStation.set(station, [...(byStation.get(station) ?? []), { order, items }]);
    }
  }
  return KDS_STATIONS.filter((station) => byStation.has(station)).map((station) => ({ station, cards: byStation.get(station) ?? [] }));
}

/** Sum active (new/preparing, non-held) quantities per dish for batch cooking. */
export function batchSummary(columns: Array<{ station: PrintStationName; cards: StationCard[] }>): Array<{ name: string; qty: number }> {
  const counts = new Map<string, number>();
  for (const column of columns) {
    for (const { order, items } of column.cards) {
      if (order.status !== "new" && order.status !== "preparing") continue;
      for (const item of items) {
        if (item.held) continue;
        const label = item.name?.trim();
        if (!label) continue;
        counts.set(label, (counts.get(label) ?? 0) + item.qty);
      }
    }
  }
  return [...counts.entries()]
    .map(([name, qty]) => ({ name, qty }))
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, "zh-CN"));
}

/** Sold out, in red: counted down to zero today (leftToday, shared/stock.mjs). A dish with no limit never lands here. */
export function soldOutProducts(products: ApiCatalogProduct[]): ApiCatalogProduct[] {
  return products.filter((product) => product.leftToday === 0);
}

const STATION_KEY: Record<PrintStationName, "stationKitchen" | "stationBar" | "stationSushi" | "stationFront"> = {
  kitchen: "stationKitchen", bar: "stationBar", sushi: "stationSushi", front: "stationFront"
};

export function Kitchen() {
  const [language, setLanguage] = useState<PosLanguage>(initialLanguage);
  const t = translator(language);
  const [token, setToken] = useState(initialKitchenToken);
  const [authed, setAuthed] = useState(() => Boolean(initialKitchenToken()));
  const [busyAuth, setBusyAuth] = useState(false);
  const [orders, setOrders] = useState<ApiOrder[]>([]);
  const [soldOut, setSoldOut] = useState<ApiCatalogProduct[] | null>(null);
  const [soldOutBlocked, setSoldOutBlocked] = useState(false);
  const [live, setLive] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [station, setStation] = useState<PrintStationName | "all">("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [bumped, setBumped] = useState<Record<string, PrintStationName[]>>({});
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem("zy_kds_muted") === "1"; } catch { return false; }
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const seenIdsRef = useRef<Set<string> | null>(null);
  const checkHealth = useCallback(async () => {
    const res = await fetch(`${baseUrl()}/api/health`);
    if (!res.ok) return {};
    return (await res.json()) as { version?: string | null };
  }, []);
  const updateReady = useAppUpdate(checkHealth);
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const load = useCallback(async () => {
    const current = tokenRef.current;
    if (!current) return;
    const headers = { "x-admin-token": current };
    const ordersResponse = await fetch(`${baseUrl()}/api/orders?limit=100`, { headers });
    if (ordersResponse.status === 401) {
      setAuthed(false);
      setError("kitchenWrongToken");
      try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* not kept */ }
      return;
    }
    if (!ordersResponse.ok) throw new Error(`Request failed (${ordersResponse.status})`);
    const { orders: fresh } = (await ordersResponse.json()) as { orders: ApiOrder[] };
    const activeNew = fresh.filter((order) => order.status === "new").map((order) => order.id);
    if (seenIdsRef.current === null) {
      seenIdsRef.current = new Set(activeNew);
    } else {
      const arrived = activeNew.some((id) => !seenIdsRef.current!.has(id));
      for (const id of activeNew) seenIdsRef.current.add(id);
      if (arrived && !muted) {
        playAlertChime(true);
        try { navigator.vibrate?.([140, 80, 140]); } catch { /* ignore */ }
      }
    }
    setOrders(fresh);
    setError("");
    setUpdatedAt(new Date().toISOString());
    // Sold out needs the staff role; a kitchen token gets a 403 here and the
    // board carries on with the orders alone (see the header comment).
    const catalogResponse = await fetch(`${baseUrl()}/api/pos/catalog`, { headers });
    if (catalogResponse.status === 403) { setSoldOut(null); setSoldOutBlocked(true); return; }
    if (!catalogResponse.ok) throw new Error(`Request failed (${catalogResponse.status})`);
    const { products } = (await catalogResponse.json()) as { products: ApiCatalogProduct[] };
    setSoldOut(soldOutProducts(products));
    setSoldOutBlocked(false);
  }, []);

  const signInAccount = useCallback(async (loginInput: string, passwordInput: string) => {
    const login = loginInput.trim();
    if (!login || !passwordInput) return;
    setBusyAuth(true);
    setError("");
    try {
      const response = await fetch(`${baseUrl()}/api/account/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ login, password: passwordInput })
      });
      if (response.status === 401 || response.status === 403) {
        setError("kitchenWrongAccount");
        return;
      }
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const data = (await response.json()) as { token?: string };
      if (!data.token) {
        setError("kitchenWrongAccount");
        return;
      }
      tokenRef.current = data.token;
      setToken(data.token);
      try { sessionStorage.removeItem(SIGNED_OUT_KEY); sessionStorage.setItem(TOKEN_KEY, data.token); } catch { /* not kept */ }
      setAuthed(true);
    } catch {
      setError("kitchenWrongAccount");
    } finally {
      setBusyAuth(false);
    }
  }, []);

  // Keep Kitchen synced when Admin or POS account session changes in another tab.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "zy_admin_session" && event.key !== "zy_pos_session") return;
      let next = "";
      for (const key of ["zy_admin_session", "zy_pos_session"]) {
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || "null") as { token?: string } | null;
          if (parsed?.token) { next = parsed.token; break; }
        } catch { /* ignore invalid stored JSON */ }
      }
      if (!next) {
        try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
        tokenRef.current = "";
        setToken("");
        setAuthed(false);
        return;
      }
      if (next !== tokenRef.current) {
        try { sessionStorage.setItem(TOKEN_KEY, next); } catch { /* private mode */ }
        tokenRef.current = next;
        setToken(next);
        setAuthed(true);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // One live channel while signed in, plus a clock for the waiting minutes.
  useEffect(() => {
    if (!authed) return undefined;
    void load().catch(() => setError("liveOff"));
    const stop = openLive(baseUrl(), async () => {
      const response = await fetch(`${baseUrl()}/api/admin/live-ticket`, { headers: { "x-admin-token": tokenRef.current } });
      if (!response.ok) throw new Error("live ticket");
      const { restaurant, ticket } = (await response.json()) as { restaurant: string; ticket: string };
      return { role: "staff", restaurant, ticket };
    }, (event: RealtimeEnvelope) => {
      if (event.type === "floor.changed" || event.type === "catalog.changed" || event.type === "connected") void load().catch(() => undefined);
    }, setLive);
    const clock = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => { stop(); window.clearInterval(clock); setLive(false); };
  }, [authed, load]);

  // While the socket is down, poll: the board must not freeze on a tablet
  // whose Wi-Fi dropped, it must say so and keep refreshing.
  useEffect(() => {
    if (!authed || live) return undefined;
    const timer = window.setInterval(() => { void load().catch(() => undefined); }, 15_000);
    return () => window.clearInterval(timer);
  }, [authed, live, load]);

  async function advance(order: ApiOrder, cardStation: PrintStationName, orderStations: PrintStationName[]) {
    const next = nextStatus(order.status);
    if (!next || busy) return;
    if (next === "completed" && orderStations.length > 1) {
      const done = bumped[order.id] ?? [];
      const nextDone = done.includes(cardStation) ? done : [...done, cardStation];
      const remaining = orderStations.filter((s) => !nextDone.includes(s));
      if (remaining.length > 0) {
        setBumped((current) => ({ ...current, [order.id]: nextDone }));
        return;
      }
    }
    setBusy(order.id);
    setError("");
    try {
      const response = await fetch(`${baseUrl()}/api/orders/${encodeURIComponent(order.id)}/status`, {
        method: "PATCH",
        headers: { "x-admin-token": tokenRef.current, "content-type": "application/json" },
        body: JSON.stringify({ status: next })
      });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      if (next === "completed") {
        setBumped((current) => { const { [order.id]: _drop, ...rest } = current; return rest; });
      }
      await load();
    } catch {
      setError("liveOff");
    } finally {
      setBusy(null);
    }
  }

  if (!authed) {
    return <div className="pos-shell">
      <main className="pos-main">
        <form className="pos-card pos-signin" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const data = new FormData(event.currentTarget); void signInAccount(String(data.get("login") ?? ""), String(data.get("password") ?? "")); }}>
          <h1>{t("kitchenTitle")}</h1>
          <p>{t("kitchenAccountHint")}</p>
          <label><span>{t("accountLogin")}</span><input name="login" required autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
          <label><span>{t("managerPassword")}</span><input name="password" type="password" required autoComplete="current-password" /></label>
          {error && <p className="pos-error" role="alert">{t(error as PosKey)}</p>}
          <button className="pos-primary" type="submit" disabled={busyAuth}>{t("kitchenEnter")}</button>
        </form>
      </main>
    </div>;
  }

  const rawColumns = groupByStation(orders);
  const stationsByOrder = new Map<string, PrintStationName[]>();
  for (const col of rawColumns) {
    for (const card of col.cards) {
      stationsByOrder.set(card.order.id, [...(stationsByOrder.get(card.order.id) ?? []), col.station]);
    }
  }
  const columns = rawColumns.map((col) => ({
    ...col,
    cards: col.cards.filter((card) => !(bumped[card.order.id] ?? []).includes(col.station))
  })).filter((col) => col.cards.length > 0);
  const shown = station === "all" ? columns : columns.filter((column) => column.station === station);
  const batch = batchSummary(shown);
  const open = openOrders(orders);
  const locale = language === "zh" ? "zh-CN" : language === "de" ? "de-AT" : "en-GB";
  const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(locale, { timeZone: "Europe/Vienna", hour: "2-digit", minute: "2-digit" }) : "—");
  const statusLabel = (status: ApiOrder["status"]) => t(status === "new" ? "kitchenStart" : status === "preparing" ? "kitchenReady" : "kitchenDone");

  return <div className="pos-shell">
    <header className="pos-head">
      <strong>{t("kitchenTitle")}</strong>
      <i className={`pos-live ${live ? "on" : ""}`} role="img" aria-label={t(live ? "liveOn" : "liveOff")} title={t(live ? "liveOn" : "liveOff")} />
      <span className="pos-head-actions">
        <span>{t("kitchenUpdated", { time: time(updatedAt) })}</span>
        <button type="button" aria-pressed={!muted} onClick={() => {
          const next = !muted;
          setMuted(next);
          try { localStorage.setItem("zy_kds_muted", next ? "1" : "0"); } catch { /* ignore */ }
        }}>{muted ? `🔕 ${t("kitchenSoundOff")}` : `🔔 ${t("kitchenSoundOn")}`}</button>
        <div className="pos-languages" role="group" aria-label="Language">{POS_LANGUAGES.map((option) => <button
          key={option} type="button" className={option === language ? "on" : ""} aria-pressed={option === language} aria-label={LANGUAGE_INFO[option].name}
          onClick={() => { setLanguage(option); try { localStorage.setItem("zy_pos_language", option); } catch { /* private mode */ } }}
        ><img src={LANGUAGE_INFO[option].flag} alt="" /></button>)}</div>
        <button type="button" onClick={() => { location.search = ""; }}>POS</button>
        <button type="button" onClick={() => {
          try {
            sessionStorage.setItem(SIGNED_OUT_KEY, "1");
            sessionStorage.removeItem(TOKEN_KEY);
          } catch { /* not kept */ }
          setToken("");
          setAuthed(false);
        }}>{t("signOut")}</button>
      </span>
    </header>
    {updateReady && <button type="button" className="pos-update-banner" onClick={() => window.location.reload()}>↻ {t("appUpdateReady")}</button>}
    <main className="pos-main">
      {!live && <p className="pos-error" role="status">{t("kitchenOffline", { time: time(updatedAt) })}</p>}
      {error && <p className="pos-error" role="alert">{t(error as PosKey)}</p>}
      {soldOutBlocked && <p className="pos-muted">{t("kitchenSoldOutNote")}</p>}
      {soldOut && soldOut.length > 0 && <p className="pos-error" role="status">
        {t("kitchenSoldOut")}: {soldOut.map((product) => product.names?.[language] || product.names?.zh || product.names?.de || product.sku).join(" · ")}
      </p>}
      <div role="group" aria-label={t("kitchenAll")} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {(["all", ...KDS_STATIONS] as const).map((choice) => <button
          key={choice} type="button" className={station === choice ? "pos-primary" : ""} aria-pressed={station === choice}
          onClick={() => setStation(choice)}
        >{choice === "all" ? t("kitchenAll") : t(STATION_KEY[choice])}</button>)}
        <button type="button" onClick={() => void load().catch(() => setError("liveOff"))}>⟳</button>
      </div>
      {batch.length > 0 && <div data-testid="kds-batch-summary" aria-label={t("kitchenBatch")}
        style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 12, padding: "8px 10px", border: "1px solid #888", borderRadius: 8 }}>
        <strong style={{ marginRight: 4 }}>{t("kitchenBatch")}:</strong>
        {batch.map((entry) => <span key={entry.name} style={{ border: "1px solid #ccc", borderRadius: 6, padding: "2px 8px", fontSize: 15 }}>
          {entry.name} ×{entry.qty}
        </span>)}
      </div>}
      {open.length === 0
        ? <p className="pos-muted">{t("kitchenNoOrders")}</p>
        : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
          {shown.map((column) => <section key={column.station} aria-label={t(STATION_KEY[column.station])}>
            <h2 style={{ margin: "0 0 8px" }}>{t(STATION_KEY[column.station])}</h2>
            {column.cards.map(({ order, items }) => {
              const waiting = minutesWaiting(order, nowMs);
              const overdue = isOverdue(order, nowMs);
              const next = nextStatus(order.status);
              const allHeld = items.every((item) => item.held);
              const orderStations = stationsByOrder.get(order.id) ?? [column.station];
              return <article key={`${column.station}-${order.id}`} data-testid={`kds-card-${order.id}`}
                style={{ border: `3px solid ${overdue ? "#c00" : "#888"}`, borderRadius: 8, padding: 12, marginBottom: 12, background: overdue ? "#fff0f0" : "#fff" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <b style={{ fontSize: 28 }}>{order.pickupNo ? `#${order.pickupNo}` : t("table", { table: order.table })}</b>
                  <span style={{ color: overdue ? "#c00" : "inherit", fontWeight: overdue ? 700 : 400 }}>
                    {waiting}′{overdue ? ` · ${t("kitchenOverdue", { min: waiting - KDS_OVERDUE_MINUTES })}` : ""}
                  </span>
                </div>
                <div className="pos-muted">{order.no}{order.staffName ? ` · ${order.staffName}` : ""} · {statusLabel(order.status)}</div>
                {allHeld && <p><b>{t("kitchenHeld")}</b></p>}
                <ul style={{ listStyle: "none", padding: 0, margin: "8px 0", fontSize: 20 }}>
                  {items.map((item) => <li key={item.id} style={{ opacity: item.held ? 0.55 : 1 }}>
                    {item.qty} × {item.name ?? item.id}
                    {item.held && <> <b>· {t("kitchenHeld")}</b></>}
                    {item.modifiers?.length ? <small> ({item.modifiers.map((m) => m.name).join(" · ")})</small> : null}
                    {item.note && <div className="pos-line-note" style={{ fontSize: 15 }}>✎ {item.note}</div>}
                  </li>)}
                </ul>
                {order.note && <p><b>{t("note")}: </b>{order.note}</p>}
                {next && <button type="button" className="pos-primary" disabled={busy === order.id || allHeld} title={allHeld ? t("kitchenHeld") : undefined} style={{ width: "100%", fontSize: 18, padding: "10px 0" }}
                  onClick={() => void advance(order, column.station, orderStations)}>
                  {t(next === "preparing" ? "kitchenStart" : next === "ready" ? "kitchenReady" : "kitchenDone")}
                </button>}
              </article>;
            })}
          </section>)}
        </div>}
    </main>
  </div>;
}
