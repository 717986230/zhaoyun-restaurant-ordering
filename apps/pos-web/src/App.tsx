import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, PosApi, toProduct } from "@zhaoyun/api-client";
import type { CreateOrderCommand, PosStaff, RealtimeEnvelope } from "@zhaoyun/contracts";
import type { Product } from "@zhaoyun/domain";
import { LANGUAGE_INFO, serverErrorText } from "@zhaoyun/domain";
import { formatEuro, initialLanguage, POS_LANGUAGES, translator } from "./i18n";
import type { PosKey, PosLanguage } from "./i18n";
import { OUTBOX_KEY, dismissDropped, enqueue, flushOutbox, readDropped, readOutbox, recordDropped } from "./offline-queue";
import type { DroppedOrder } from "./offline-queue";
import { askConfirm, ConfirmHost } from "./Confirm";
import { Floor } from "./Floor";
import { Kitchen } from "./Kitchen";
import { OrderScreen } from "./OrderScreen";
import { PayScreen } from "./PayScreen";
import { Records } from "./Records";
import { TopUp } from "./TopUp";
import { useAppUpdate } from "./update";
import { UpdateBanner } from "./UpdateBanner";

export const api = new PosApi();

/** What every screen gets: the language, the signed-in waiter, the menu and a way to say something. */
export interface Pos {
  t: ReturnType<typeof translator>;
  language: PosLanguage;
  money: (cents: number) => string;
  staff: PosStaff;
  products: Product[];
  notify: (message: string, kind?: "ok" | "error") => void;
  failed: (error: unknown) => void;
  /** Whether the live channel is open: screens poll slowly while it is. */
  live: boolean;
  /** Hears every change on the floor as it happens; returns the way to stop. */
  onLive: (listener: (event: RealtimeEnvelope) => void) => () => void;
  /** Loads the menu again (a dish sold out here, say). */
  refreshMenu: () => void;
  /** 断网补发: an order that could not reach the server, kept on this device to send again once it is back online. */
  queueOffline: (command: CreateOrderCommand, count: number) => void;
  /** Latest receipt issued in this session for quick one-tap reprint. */
  lastReceipt: { id: string; no: string } | null;
  onReceiptIssued: (receipt: { id: string; no: string }) => void;
  setUnsent: (dirty: boolean) => void;
}

type LiveListener = (event: RealtimeEnvelope) => void;

/**
 * Calls `reload` once shortly after the events `wanted` picks out — several
 * writes in a row (an order and its tickets) make one reload, not several.
 */
export function useLiveReload(pos: Pos, wanted: (event: RealtimeEnvelope) => boolean, reload: () => void) {
  const latest = useRef({ wanted, reload });
  latest.current = { wanted, reload };
  useEffect(() => {
    let pending: number | undefined;
    const stop = pos.onLive((event) => {
      if (!latest.current.wanted(event)) return;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => latest.current.reload(), 250);
    });
    return () => { window.clearTimeout(pending); stop(); };
  }, [pos.onLive]);
}

export type Screen =
  | { name: "floor" }
  | { name: "tasks" }
  | { name: "order"; table: string; pickupNo?: number }
  | { name: "pay"; table: string }
  | { name: "topup" }
  | { name: "records" };

/**
 * The standalone screens (no table) are kept in the URL hash, so a deep link
 * opens straight to one. A cashier can save pos.html#topup to the home screen
 * and, once signed in, land on 会员充值 every time. Table screens aren't
 * deep-linked — they need a table picked on the floor.
 */
function screenFromHash(): Screen | null {
  const key = (typeof location === "undefined" ? "" : location.hash.replace(/^#/, ""));
  return key === "topup" || key === "records" || key === "floor" || key === "tasks" ? { name: key } : null;
}

/**
 * The POS: what the waiters and the counter work with.
 *
 * A device first has to be paired by the manager; then a waiter picks their
 * name and types their PIN; then it is the floor — the tables, each opened
 * on one device at a time, ordered on, sent to the kitchen and paid, together
 * or separately — and each waiter's settlement at the end of the shift.
 */
export function App() {
  const [language, setLanguage] = useState<PosLanguage>(initialLanguage);
  const [paired, setPaired] = useState(Boolean(api.deviceToken));
  const [staff, setStaff] = useState<PosStaff | null>(api.session?.staff ?? null);
  const [products, setProducts] = useState<Product[]>([]);
  const [screen, setScreen] = useState<Screen>(() => screenFromHash() ?? { name: "floor" });
  const [toast, setToast] = useState<{ message: string; kind: "ok" | "error" } | null>(null);
  const [live, setLive] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<{ id: string; no: string } | null>(null);
  const listeners = useRef(new Set<LiveListener>());
  const unsentRef = useRef(false);
  const swipeAsking = useRef(false);
  const setUnsent = useCallback((dirty: boolean) => { unsentRef.current = dirty; }, []);
  const t = translator(language);
  const unpair = useCallback(() => {
    api.unpair();
    try { localStorage.removeItem(OUTBOX_KEY); } catch { /* private mode */ }
    setPending(0);
    setLastReceipt(null);
    setStaff(null);
    setScreen({ name: "floor" });
    setPaired(false);
  }, []);
  const onLive = useCallback((listener: LiveListener) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);

  // One timer for the toast: a new message restarts it, so an earlier toast's
  // timer never wipes a newer message before it can be read.
  const toastTimer = useRef<number | undefined>(undefined);
  const notify = useCallback((message: string, kind: "ok" | "error" = "ok") => {
    setToast({ message, kind });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);
  const failed = useCallback((error: unknown) => {
    const message = error instanceof Error ? error.message : "";
    // A session that ran out, kicked out by another device, or switched off: clear local session & return to sign-in.
    if (/401|authentication required/i.test(message) || (error as { status?: number })?.status === 401) {
      try { localStorage.removeItem("zy_pos_session"); } catch { /* private mode */ }
      setLastReceipt(null);
      setStaff(null);
      setScreen({ name: "floor" });
    }
    // No answer at all (the line is down): say so, and what still works, instead of the browser's own "Failed to fetch".
    if (!(error instanceof ApiError) && (error instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(message))) {
      notify(translator(language)("offlineNow"), "error");
      return;
    }
    notify(message ? serverErrorText(message, language) : translator(language)("failed"), "error");
  }, [notify, language]);

  // Keep POS tabs in sync when device pairing or staff session changes in another tab.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === "zy_pos_device") {
        const hasDevice = Boolean(event.newValue);
        setPaired(hasDevice);
        if (!hasDevice) { setStaff(null); setLastReceipt(null); setScreen({ name: "floor" }); }
      } else if (event.key === "zy_pos_session") {
        setStaff(api.session?.staff ?? null);
        setLastReceipt(null);
        if (!event.newValue) setScreen({ name: "floor" });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // 断网补发: orders that could not reach the server wait in this device's
  // outbox and go out on their own once it is back online.
  const [pending, setPending] = useState(() => readOutbox(localStorage).length);
  const [dropped, setDropped] = useState<DroppedOrder[]>(() => readDropped(localStorage));
  const checkHealth = useCallback(() => api.health(), []);
  const updateReady = useAppUpdate(checkHealth);
  const queueOffline = useCallback((command: CreateOrderCommand, count: number) => {
    setPending(enqueue(localStorage, { ...command, count, queuedAt: Date.now(), ...(staff?.id ? { staffId: staff.id } : {}) }).length);
  }, [staff?.id]);
  // Sign-in, the live channel, the timer and "online" can all call flush at once: one run at a time,
  // or the same queued order is sent (and announced) twice.
  const flushing = useRef(false);
  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      const translate = translator(language);
      await flushOutbox(
        localStorage,
        (command) => api.order(command),
        (outcome) => {
          if (outcome.kind === "sent") notify(translate("queueResent", { table: outcome.order.table, count: outcome.order.count }));
          else if (outcome.kind === "dropped") {
            setDropped(recordDropped(localStorage, outcome.order, outcome.reason));
            notify(translate("queueDropped", { table: outcome.order.table, count: outcome.order.count, reason: outcome.reason }), "error");
          }
        },
        (order) => !order.staffId || order.staffId === staff?.id
      );
      setPending(readOutbox(localStorage).length);
    } finally {
      flushing.current = false;
    }
  }, [notify, language, staff?.id]);

  // Try the outbox on sign-in, the moment the device comes back online, when
  // the live channel reconnects, and every 20 s while anything still waits.
  useEffect(() => {
    if (!staff) return undefined;
    void flush();
    const onOnline = () => void flush();
    window.addEventListener("online", onOnline);
    const timer = window.setInterval(() => { if (readOutbox(localStorage).length) void flush(); }, 20_000);
    return () => { window.removeEventListener("online", onOnline); window.clearInterval(timer); };
  }, [staff, flush]);
  useEffect(() => { if (staff && live) void flush(); }, [staff, live, flush]);

  useEffect(() => {
    document.documentElement.lang = language === "zh" ? "zh-CN" : language;
    try { localStorage.setItem("zy_pos_language", language); } catch { /* not kept */ }
  }, [language]);

  // Every screen opens at the top: the floor, a table's order, paying, the
  // records — and pairing and signing in. The window is what scrolls (the
  // ticket is sticky inside it), so a new screen must not inherit the last
  // one's scroll position.
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    window.scrollTo({ top: 0 });
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [screen, paired, staff]);
  // Keep the hash in step with the standalone screens, so #topup is a saveable
  // deep link; table screens (order/pay) carry no table in the URL, so clear it.
  useEffect(() => {
    try { location.hash = screen.name === "topup" || screen.name === "records" || screen.name === "tasks" ? screen.name : ""; } catch { /* no history here */ }
  }, [screen.name]);
  // A deep link or back/forward changing the hash navigates to that screen.
  useEffect(() => {
    const onHash = () => { const next = screenFromHash(); if (next) setScreen((current) => (current.name === next.name ? current : next)); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const loadCatalog = useCallback(() => {
    api.catalog().then(({ products: list }) => setProducts(list.map(toProduct))).catch(failed);
  }, [failed]);
  useEffect(() => {
    if (staff) loadCatalog();
  }, [staff, loadCatalog]);

  // One live channel for the device while a waiter is signed in: the menu
  // reloads when a dish changes (sold out, say), and each screen hears the floor.
  useEffect(() => {
    if (!staff) return undefined;
    const stop = api.live((event) => {
      if (event.type === "catalog.changed" || event.type === "connected") loadCatalog();
      for (const listener of listeners.current) listener(event);
    }, setLive);
    return () => { stop(); setLive(false); };
  }, [staff, loadCatalog]);

  // Left-edge swipe right to go back on touch devices (iOS/Android/tablets).
  useEffect(() => {
    if (!staff || screen.name === "floor") return undefined;
    let startX = 0, startY = 0, active = false;
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) { active = false; return; }
      const touch = event.touches[0]!;
      startX = touch.clientX;
      startY = touch.clientY;
      active = startX <= 40;
    };
    const onEnd = (event: TouchEvent) => {
      if (!active) return;
      active = false;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (dx >= 68 && dy < 60 && dx > dy * 1.4) {
        if (screen.name === "pay") setScreen({ name: "order", table: screen.table });
        else if (screen.name === "order") {
          const back = () => { unsentRef.current = false; setScreen({ name: "floor" }); };
          if (!unsentRef.current) back();
          else if (!swipeAsking.current) {
            swipeAsking.current = true;
            void askConfirm({ message: t("leaveUnsent"), danger: true }).then((ok) => { swipeAsking.current = false; if (ok) back(); });
          }
        } else {
          setScreen({ name: "floor" });
        }
      }
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchend", onEnd);
    };
  }, [staff, screen, t]);

  const languages = <div className="pos-languages" role="group" aria-label="Language">{POS_LANGUAGES.map((option) => <button
    key={option} type="button" className={option === language ? "on" : ""} aria-pressed={option === language} aria-label={LANGUAGE_INFO[option].name} onClick={() => setLanguage(option)}
  ><img src={LANGUAGE_INFO[option].flag} alt="" /></button>)}</div>;

  // The kitchen display: pos.html?view=kitchen, before pairing or PIN sign-in
  // — the kitchen tablet signs in with its own role token, not a waiter's PIN
  // (apps/pos-web/src/Kitchen.tsx). It renders instead of the POS, never
  // alongside it, so the floor's pairing and sign-in are untouched.
  if (typeof location !== "undefined" && new URLSearchParams(location.search).get("view") === "kitchen") {
    return <Kitchen />;
  }

  let body;
  if (!paired) body = <Pair t={t} onPaired={() => setPaired(true)} />;
  else if (!staff) body = <SignIn t={t} onSignedIn={(signedIn) => { setLastReceipt(null); setStaff(signedIn); }} onUnpair={unpair} failed={failed} />;
  else {
    const pos: Pos = { t, language, money: (cents) => formatEuro(cents, language), staff, products, notify, failed, live, onLive, refreshMenu: loadCatalog, queueOffline, lastReceipt, onReceiptIssued: setLastReceipt, setUnsent };
    body = screen.name === "order" ? <OrderScreen pos={pos} table={screen.table} pickupNo={screen.pickupNo} go={setScreen} />
      : screen.name === "pay" ? <PayScreen pos={pos} table={screen.table} go={setScreen} />
      : screen.name === "topup" ? <TopUp pos={pos} go={setScreen} />
      : screen.name === "records" ? <Records pos={pos} go={setScreen} />
      : screen.name === "tasks" ? <Floor pos={pos} go={setScreen} view="tasks" />
      : <Floor pos={pos} go={setScreen} />;
  }

  return <div className="pos-shell">
    <header className="pos-head">
      <strong>POS</strong>
      {staff && <span className="pos-who">{staff.name}{staff.role === "manager" ? " ★" : ""}</span>}
      {staff && <i className={`pos-live ${live ? "on" : ""}`} role="img" aria-label={t(live ? "liveOn" : "liveOff")} title={t(live ? "liveOn" : "liveOff")} />}
      <span className="pos-head-actions">
        {staff && pending > 0 && <span className="pos-queue" role="status" title={t(pending === 1 ? "queuePendingOne" : "queuePendingMany", { count: pending })}>⟳ {pending}</span>}
        {languages}
        {staff && <button type="button" onClick={() => {
          try { localStorage.removeItem("zy_pos_last_user"); } catch { /* private mode */ }
          unsentRef.current = false;
          void api.signOut().finally(() => { setLastReceipt(null); setStaff(null); setScreen({ name: "floor" }); });
        }}>{t("signOut")}</button>}
      </span>
    </header>
    <ConfirmHost okLabel={t("confirmOk")} cancelLabel={t("cancel")} />
    {updateReady && <UpdateBanner screenName={screen.name} t={t} />}
    {staff && dropped.length > 0 && <div className="pos-dropped-banner" role="alert">
      <div><strong>{t("droppedBannerTitle")}</strong> {dropped.map((entry) => t("queueDropped", { table: entry.table, count: entry.count, reason: entry.reason })).join(" · ")}</div>
      <button type="button" onClick={() => setDropped(dismissDropped(localStorage))}>{t("queueDismiss")}</button>
    </div>}
    <main ref={mainRef} className="pos-main">{body}</main>
    <div className={`pos-toast ${toast ? `show ${toast.kind}` : ""}`} role="status">{toast?.message ?? ""}</div>
  </div>;
}

/** First-launch device binding: Manager account + password once per phone/tablet. */
function Pair({ t, onPaired }: { t: (key: PosKey) => string; onPaired: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const login = String(data.get("login") || "").trim().toLowerCase();
    const password = String(data.get("password") || "");
    const deviceName = String(data.get("name") || "").trim() || "POS";
    const base = String(data.get("base") || "").trim();
    setBusy(true);
    setError("");
    try {
      await api.pair(base, login, password, deviceName);
      onPaired();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("pairFailed"));
    } finally {
      setBusy(false);
    }
  }
  return <form className="pos-card pos-pair" onSubmit={submit}>
    <h1>{t("pairTitle")}</h1>
    <p>{t("pairLead")}</p>
    <label><span>{t("accountLogin")}</span><input name="login" required autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
    <label><span>{t("managerPassword")}</span><input name="password" type="password" required autoComplete="current-password" /></label>
    <details>
      <summary className="pos-link">{t("pairAdvanced")}</summary>
      <label><span>{t("deviceName")}</span><input name="name" maxLength={32} placeholder="POS" /></label>
      <label><span>{t("apiBase")}</span><input name="base" inputMode="url" placeholder="https://…" /></label>
    </details>
    {error && <p className="pos-error" role="alert">{error}</p>}
    <button className="pos-primary" type="submit" disabled={busy}>{t("pair")}</button>
  </form>;
}

/**
 * Daily sign-in on an already-bound device:
 * Waiters (`staff`) sign in with username only; managers (`manager`) also enter their PIN
 * so staff cannot gain storno/day-closing privileges just by typing a manager's name.
 */
function SignIn({ t, onSignedIn, onUnpair, failed }: { t: ReturnType<typeof translator>; onSignedIn: (staff: PosStaff) => void; onUnpair: () => void; failed: (error: unknown) => void }) {
  const [roster, setRoster] = useState<PosStaff[]>([]);
  const [name, setName] = useState(() => {
    try { return localStorage.getItem("zy_pos_last_user") ?? ""; } catch { return ""; }
  });
  const [pin, setPin] = useState("");
  const [forcePin, setForcePin] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.staff().then((data) => setRoster(data.staff)).catch((failure) => {
      if ((failure as { status?: number })?.status === 401) onUnpair();
      else failed(failure);
    });
  }, [failed, onUnpair]);

  const normalized = name.trim().replace(/\s+/g, " ").toLowerCase();
  const matched = roster.find((person) => person.name.trim().replace(/\s+/g, " ").toLowerCase() === normalized);
  const needPin = forcePin || matched?.role === "manager";

  async function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busy) return;
    const data = event ? new FormData(event.currentTarget) : null;
    const formValue = data ? data.get("staff-username") : null;
    const trimmed = String(typeof formValue === "string" ? formValue : name).trim().replace(/\s+/g, " ");
    const rawPin = String(data?.get("pin") ?? pin).trim();
    if (!trimmed) {
      setError(t("staffUsernameHint"));
      return;
    }
    const matchedOnSubmit = roster.find((person) => person.name.trim().replace(/\s+/g, " ").toLowerCase() === trimmed.toLowerCase());
    const requiresPin = forcePin || matchedOnSubmit?.role === "manager";
    if (requiresPin && !rawPin) {
      setForcePin(true);
      setError(t("managerPinRequired"));
      return;
    }
    setName(trimmed);
    setBusy(true);
    setError("");
    try { localStorage.setItem("zy_pos_last_user", trimmed); } catch { /* private mode */ }
    try {
      onSignedIn(await api.signIn({ name: trimmed }, requiresPin ? rawPin : undefined));
    } catch (failure) {
      const status = (failure as { status?: number })?.status;
      const code = (failure as { code?: string })?.code;
      const message = failure instanceof Error ? failure.message : "";
      if (status === 401 && /not paired/i.test(message)) {
        onUnpair();
        return;
      }
      if (code === "PIN_REQUIRED") {
        setForcePin(true);
        setError(t("managerPinRequired"));
      } else if (status === 401) setError(t("wrongPin"));
      else setError(message || t("failed"));
    } finally {
      setBusy(false);
    }
  }

  return <form className="pos-card pos-signin" onSubmit={(event) => void submit(event)}>
    <h1>{t("posSignInTitle")}</h1>
    <label>
      <span>{t("staffUsername")}</span>
      <input
        name="staff-username"
        value={name}
        maxLength={64}
        autoFocus
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder={t("staffUsernameHint")}
        onChange={(event) => {
          const next = event.target.value;
          setError("");
          setForcePin(false);
          setPin("");
          setName(next);
          try { localStorage.setItem("zy_pos_last_user", next); } catch { /* private mode */ }
        }}
        onInput={(event) => {
          const next = (event.target as HTMLInputElement).value;
          if (next !== name) {
            setError("");
            setForcePin(false);
            setPin("");
            setName(next);
          }
        }}
      />
    </label>
    {needPin && <label>
      <span>{t("managerPinLabel")}</span>
      <input
        name="pin"
        type="password"
        inputMode="numeric"
        maxLength={6}
        autoComplete="off"
        value={pin}
        onChange={(event) => { setPin(event.target.value.replace(/[^0-9]/g, "")); if (error) setError(""); }}
      />
    </label>}
    {error && <p className="pos-error" role="alert">{error}</p>}
    <button type="submit" className="pos-primary" disabled={busy}>OK</button>
    <button type="button" className="pos-link" onClick={() => { void askConfirm({ message: t("unpairConfirm"), danger: true }).then((ok) => { if (ok) onUnpair(); }); }}>{t("unpair")}</button>
  </form>;
}
