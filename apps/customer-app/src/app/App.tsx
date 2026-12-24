import { takeReturnToCart } from "./returnToCart";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import type { RealtimeEnvelope } from "@zhaoyun/contracts";
import { restaurantApi } from "./api";
import { useAppUpdate } from "./update";
import { useCatalog } from "./useCatalog";
import { useCustomerState } from "./model";
import { useMenuTheme } from "./useMenuTheme";
import { useColorScheme } from "./useColorScheme";
import { DEFAULT_FEATURED_TEMPLATE, DEFAULT_MENU_LANGUAGES, festiveThemeInSeason, resolveMenuLanguage } from "@zhaoyun/domain";
import { CatalogScreen } from "../features/catalog/CatalogScreen";
import { useKiosk } from "../features/kiosk/useKiosk";
import { useMinuteClock } from "./useMinuteClock";
import { t } from "./i18n";
import { DEFAULT_TIME_ZONE, isOnSchedule } from "../../../../src/schedule.js";
import { summarize } from "./cart";
import { orderingState } from "./ordering";
import { assignedTableNo } from "./table";
import { useCustomer } from "../features/account/useCustomer";
import { AccountSheet } from "../features/account/AccountSheet";
import { MemberEntrance } from "../features/account/MemberEntrance";
import { unlockAudioOnFirstGesture } from "../features/account/useTierEntry";

// iOS only plays sound from audio opened inside a tap: open it on the first one.
unlockAudioOnFirstGesture();
import { CartSheet } from "../features/cart/CartSheet";

// Booking a table opens over the menu; its code and styles load on the first tap.
const loadBookingSheet = () => import("../booking/BookingSheet");
const BookingSheet = lazy(loadBookingSheet);
import { OrdersSheet } from "../features/orders/OrdersSheet";
import { ReviewPrompt } from "../features/orders/ReviewPrompt";
import { ServiceSheet } from "../features/service/ServiceSheet";
import { AnnouncementPopup } from "../features/service/AnnouncementPopup";

/**
 * The guest app is the menu. Everything else opens over it as a sheet, and
 * only when the restaurant switched it on (served with the catalogue):
 *
 *  - the guest's account — favourites, points and rewards (features/account);
 *  - the cart, and the order it becomes, at the table or for pickup,
 *    straight to the kitchen within the owner's limits (features/cart);
 *  - the guest's orders and where they are (features/orders).
 *
 * With none of it on, it is the menu it always was. Admin access is a
 * tap-sequence on the title, handled by `useKiosk`, not a screen of its own.
 */
/** How long after the page began to load a first visit waits for the server's menu. */
const FIRST_MENU_WAIT_MS = 2400;

export function App() {
  const { state, dispatch } = useCustomerState();
  const { data: catalog, error: catalogError, settled: catalogSettled, usingBundledMenu } = useCatalog();
  // A first visit has only the menu the app ships with (other language, title and
  // chips) until the server answers; showing it and then swapping it moves everything.
  // The page stays unpainted until the answer, a failure, or 2.4 s after the page
  // began to load: the opening mark (index.html) covers that long and is gone by about
  // 2.75 s, so a slow phone never sees a bare screen. A server slower than that is
  // shown the shipped menu, replaced when the real one arrives.
  const [waitedLong, setWaitedLong] = useState(() => performance.now() >= FIRST_MENU_WAIT_MS);
  useEffect(() => {
    if (waitedLong) return undefined;
    const timer = window.setTimeout(() => setWaitedLong(true), Math.max(0, FIRST_MENU_WAIT_MS - performance.now()));
    return () => window.clearTimeout(timer);
  }, [waitedLong]);
  const awaitingFirstMenu = usingBundledMenu && !catalogSettled && !waitedLong;
  const queryClient = useQueryClient();
  const handleAdminTap = useKiosk();
  const [scheme, toggleScheme] = useColorScheme(catalog.menu?.defaultScheme);
  const menuTitle = catalog.menu?.title || "La Carte";
  useEffect(() => {
    const name = catalog.menu?.restaurantName;
    document.title = name ? `${name} · ${menuTitle}` : menuTitle;
    // What an iPhone writes under the icon when the menu is added to the home screen.
    if (name) document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", name);
    // The opening mark (index.html) shows the restaurant's name, once it is known.
    if (name) { const splashWord = document.getElementById("zy-word"); if (splashWord) splashWord.textContent = name; }
  }, [catalog.menu?.restaurantName, menuTitle]);
  // When the owner has the menu dress itself for the season, a festive style
  // whose window covers today is worn in place of the chosen one; off-season,
  // and whenever the switch is off, the chosen style stands. The minute clock
  // below re-renders the menu as days turn, so this follows the calendar on
  // its own with nothing to remember to switch.
  const themeId = catalog.menu?.seasonal ? (festiveThemeInSeason()?.id ?? catalog.theme) : catalog.theme;
  useMenuTheme(themeId, scheme);

  // The flags the restaurant switched on in 连接设置, and the one of them this
  // guest reads: their own pick while it is still offered, else their phone's
  // language, else German.
  const languages = catalog.languages?.length ? catalog.languages : DEFAULT_MENU_LANGUAGES;
  const language = resolveMenuLanguage(state.languageChosen ? state.language : null, languages, navigator.languages ?? []);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  // Warm the booking sheet (code, styles, settings) once the menu is up, so the tap opens it with no gap or flash.
  const reservationsOn = catalog.menu?.reservations ?? false;
  useEffect(() => {
    if (!reservationsOn) return;
    const timer = window.setTimeout(() => { void loadBookingSheet().then((module) => module.prefetchBookingInfo()).catch(() => {}); }, 1500);
    return () => window.clearTimeout(timer);
  }, [reservationsOn]);
  // The phone's own word, or the menu failing to reach the server at all (a
  // TypeError from fetch, not a refusal): phones on a dead Wi-Fi often still say online.
  const online = useOnline() && !(catalogError instanceof TypeError);

  useEffect(() => restaurantApi.connect((message: RealtimeEnvelope) => {
    if (message.type === "catalog.changed") void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  }), [queryClient]);

  // The promotions page and the set menus page may each have hours — a lunch
  // offer, Mon–Fri 11:00–14:30 — by the restaurant's clock. Outside them the
  // page and its tab are gone (and the sets with it, from a search too); they
  // come and go as the minutes turn. The hours come with the catalogue, so a
  // phone that has cached it keeps to them offline as well.
  const now = useMinuteClock();
  const timeZone = catalog.menu?.timeZone ?? DEFAULT_TIME_ZONE;
  const minute = Math.floor(now.getTime() / 60_000);
  const isOpen = (schedule: Parameters<typeof isOnSchedule>[0]) => isOnSchedule(schedule, new Date(minute * 60_000), timeZone);
  const setsOpen = isOpen(catalog.menu?.setsSchedule ?? null);
  const featuredOpen = isOpen(catalog.menu?.featured?.schedule ?? null);
  // 公告弹窗: the owner's notice, within its hours (null: always). The popup
  // itself shows it once per guest until the text changes.
  const announcement = catalog.menu?.announcement ?? null;
  // Only once the server has answered (or cannot): the phone's old copy may hold a
  // text the owner has since changed, and showing that one and then the new one is two popups.
  const announcementOpen = announcement && catalogSettled && isOpen(announcement.schedule ?? null);
  const products = useMemo(
    () => (setsOpen ? catalog.products : catalog.products.filter((product) => !product.bundleItems?.length)),
    [catalog.products, setsOpen]
  );

  const checkHealth = useCallback(() => restaurantApi.health(), []);
  const updateReady = useAppUpdate(checkHealth);
  // Ordering from the menu and guests' accounts, as the owner switched them on.
  const ordering = orderingState(catalog.menu, assignedTableNo(), new Date(minute * 60_000), timeZone);
  // A waiter can be called only to a table the phone was given (its card scanned).
  const serviceTable = assignedTableNo();
  const accountsOn = Boolean(catalog.menu?.accounts);
  const account = useCustomer(accountsOn);
  // Signing in began in the cart: back to the cart, with the table, dishes and note as they were.
  useEffect(() => {
    if (account.signedIn && state.sheet === "account" && takeReturnToCart()) dispatch({ type: "sheet", sheet: "cart" });
  }, [account.signedIn, state.sheet]);
  const loyalty = catalog.menu?.loyalty ?? null;
  const birthdayPerk = catalog.menu?.birthdayPerk ?? null;
  const rewardPoints = useMemo(() => new Map((loyalty?.rewards ?? []).map((reward) => [reward.productId, reward.points])), [loyalty]);
  const cart = summarize(state.cart, catalog.products, rewardPoints);
  // A sheet whose feature was switched off while it was open closes.
  const sheet = state.sheet === "account" && !accountsOn ? null : state.sheet === "cart" && !ordering.open && !ordering.closed ? null : state.sheet;

  // The promotions page's dishes, in the owner's order; a dish since taken off
  // the menu is skipped, and a page left with nothing on it is not shown.
  const featuredSettings = featuredOpen ? catalog.menu?.featured : null;
  const featured = useMemo(() => {
    if (!featuredSettings) return null;
    const byId = new Map(products.map((product) => [product.id, product]));
    const chosen = featuredSettings.productIds.flatMap((id) => byId.get(id) ?? []);
    // An older server sends no template; the gallery is what it showed.
    return chosen.length ? { title: featuredSettings.title, products: chosen, template: featuredSettings.template ?? DEFAULT_FEATURED_TEMPLATE } : null;
  }, [featuredSettings, products]);

  useEffect(() => {
    const splash = document.getElementById("zy-splash");
    if (!splash) return;
    const clear = () => splash.remove();
    const onEnd = (event: AnimationEvent) => { if (event.animationName === "zy-out") clear(); };
    splash.addEventListener("animationend", onEnd);
    const timer = window.setTimeout(clear, 2200);
    return () => { splash.removeEventListener("animationend", onEnd); window.clearTimeout(timer); };
  }, []);

  return <main className={`app-shell${awaitingFirstMenu ? " awaiting-menu" : ""}`} aria-busy={awaitingFirstMenu || undefined}>
    <AnimatePresence>
      {announcement && announcementOpen && <AnnouncementPopup key="announce" announcement={announcement} language={language} />}
    </AnimatePresence>
    {accountsOn && <MemberEntrance customer={account.customer} language={language} />}
    {!online && <div className="offline-bar" role="status">{t(language, "offlineMenu")}</div>}
    {updateReady && <button type="button" className="guest-update-banner" onClick={() => window.location.reload()}>↻ {t(language, "appUpdateReady")}</button>}
    <CatalogScreen
      state={{ ...state, language }}
      dispatch={dispatch}
      products={products}
      catalog={catalog.products}
      languages={languages}
      title={menuTitle}
      showTableNumber={catalog.menu?.showTableNumber ?? true}
      scheme={scheme}
      onToggleScheme={toggleScheme}
      onAdminTap={handleAdminTap}
      featured={featured}
      navPinned={catalog.menu?.navPinned ?? []}
      navLabels={catalog.menu?.navLabels ?? {}}
      ordering={ordering}
      account={accountsOn ? account : null}
      cart={cart}
      reservations={catalog.menu?.reservations ?? false}
    />
    <AnimatePresence>
      {sheet === "cart" && <CartSheet key="cart" state={{ ...state, language }} dispatch={dispatch} products={catalog.products} ordering={ordering} loyalty={loyalty} account={account} suggestions={catalog.menu?.suggestions ?? []} />}
      {sheet === "account" && <AccountSheet key="account" state={{ ...state, language }} dispatch={dispatch} products={catalog.products} account={account} loyalty={loyalty} birthdayPerk={birthdayPerk} ordering={ordering} restaurantName={catalog.menu?.restaurantName ?? ""} signupPoints={catalog.menu?.signupPoints ?? 0} emailVerification={catalog.menu?.emailVerification} />}
      {sheet === "service" && serviceTable && <ServiceSheet key="service" state={{ ...state, language }} dispatch={dispatch} table={serviceTable} />}
      {sheet === "orders" && <OrdersSheet key="orders" state={{ ...state, language }} dispatch={dispatch} products={catalog.products} signedIn={account.signedIn} />}
      {sheet === "booking" && <Suspense key="booking" fallback={null}><BookingSheet language={language} onClose={() => dispatch({ type: "sheet", sheet: null })} /></Suspense>}
    </AnimatePresence>
    <div className={`toast ${state.toast ? "show" : ""}`} role="status" aria-live="polite">{state.toast}</div>
    <ReviewPrompt placed={state.placed} reviewUrl={catalog.menu?.reviewUrl} language={language} />
  </main>;
}

/** Whether the phone says it has a network; the menu says so when it has not. */
function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  return online;
}
