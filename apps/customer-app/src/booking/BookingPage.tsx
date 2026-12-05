import { useCallback, useEffect, useMemo, useState } from "react";
import { ForgotPassword } from "../components/ForgotPassword";
import { isCommonPassword } from "../../../../shared/password-rules.mjs";
import type { FormEvent } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence } from "motion/react";
import type { ApiBookingInfo, ApiCustomer, ApiGuestReservation, ApiReservationSlot, ApiTableChoice } from "@zhaoyun/contracts";
import { ApiError, RestaurantApi } from "@zhaoyun/api-client";
import { apiBaseUrl, customerToken, setCustomerToken } from "../app/api";
import { useMemberCodeQr } from "../app/memberCode";
import { Sheet } from "../components/Sheet";
import { CalendarIcon, PersonIcon, QrIcon, RefreshIcon } from "../components/LineIcons";
import { b, bookingError, formatDay, formatMonth, initialLanguage, weekdayInitials } from "./booking-i18n";
import type { BookingErrorKey, BookingLanguage } from "./booking-i18n";
import { COUNTRY_DIAL_CODES, validateEmailOrPhone } from "../app/contactInput";
import { broadcastCustomerChange, CUSTOMER_SYNC_EVENT } from "../features/account/useCustomer";

// The guest's session is the menu's own (the same account, the same phone); the table this phone scanned, if any, for the sign-up bonus.
const api = new RestaurantApi({ baseUrl: apiBaseUrl, headers: () => ({ "x-customer-token": customerToken() }) });

/** A booking this phone holds: its id and the token that opens it. */
interface Held { id: string; token: string }

const HELD_KEY = "zy_booking";
/** The booking page speaks what the menu speaks: its flags, in its order (Settings → menu languages). */
const BOOKING_LANGUAGES: readonly BookingLanguage[] = ["zh", "en", "de"];

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay() || 7;

/** The booking in this page's link: `?r=<id>#t=<token>`. The token rides in the fragment, which never reaches a server. */
function heldFromLink(): Held | null {
  const id = new URLSearchParams(location.search).get("r");
  const token = new URLSearchParams(location.hash.slice(1)).get("t");
  return id && token ? { id, token } : null;
}
function heldOnPhone(): Held | null {
  try {
    const held = JSON.parse(localStorage.getItem(HELD_KEY) || "null") as Held | null;
    return held?.id && held.token ? held : null;
  } catch {
    return null;
  }
}
function remember(held: Held | null): void {
  try {
    if (held) localStorage.setItem(HELD_KEY, JSON.stringify(held));
    else localStorage.removeItem(HELD_KEY);
  } catch { /* Private tab: the link on screen is what the guest keeps. */ }
}
function linkFor(held: Held): string {
  return `${location.origin}${location.pathname}?r=${encodeURIComponent(held.id)}#t=${encodeURIComponent(held.token)}`;
}

function refusal(language: BookingLanguage, error: unknown, info: ApiBookingInfo | null = null): string {
  if (error instanceof ApiError) {
    if (error.status === 429 && error.code !== "NO_SHOW_BLOCKED" && error.code !== "CODE_TOO_SOON" && error.code !== "TOO_MANY_CODES") return bookingError(language, "RATE");
    const known: BookingErrorKey[] = ["SLOT_FULL", "SLOT_UNAVAILABLE", "PARTY_TOO_LARGE", "RESERVATIONS_OFF", "INVALID", "TABLE_TAKEN", "TABLE_REQUIRED", "DINING_REQUIRED", "DINING_UNAVAILABLE", "TABLE_TOO_SMALL", "SIGN_IN_REQUIRED", "NO_SHOW_BLOCKED", "DAY_LIMIT", "TOO_MANY_BOOKINGS",
      "EMAIL_UNVERIFIED", "BAD_PHONE", "NOT_MOBILE", "WRONG_CODE", "CODE_EXPIRED", "CODE_TOO_SOON", "TOO_MANY_CODES", "MAIL_FAILED", "NOT_ENOUGH_POINTS", "CONTACT_REQUIRED", "BAD_LOGIN"];
    const limit = error.code === "DAY_LIMIT" ? info?.maxPerDayPerGuest : info?.maxActivePerGuest;
    const details = (error.details ?? {}) as { attemptsLeft?: number; retryAfter?: number; minPoints?: number; points?: number };
    if (error.code && (known as string[]).includes(error.code)) return bookingError(language, error.code as BookingErrorKey, { message: error.message, limit: limit ?? "", left: details.attemptsLeft ?? "", s: details.retryAfter ?? "", min: details.minPoints ?? info?.minPoints ?? "", points: details.points ?? "" });
    return bookingError(language, "INVALID", { message: error.message });
  }
  return bookingError(language, "OFFLINE");
}

/**
 * Booking a table, in a pane of frosted glass (components/Sheet.tsx, as the
 * cart): how many, which day, which time, who — and afterwards the booking,
 * which the link the guest keeps opens again. Over the menu it opens from the
 * calendar in the top bar, in the menu's language, and closes back to it; on
 * its own (/book.html, from a website or Google Maps) closing it goes to the
 * menu. No language or light/dark switch of its own: the menu's are the ones.
 */
/** The booking settings from the last open, so reopening shows the form at once instead of "loading" then a fade-in. */
let lastInfo: ApiBookingInfo | null = null;
export function prefetchBookingInfo() {
  void api.bookingInfo().then((r) => { lastInfo = r.booking; }).catch(() => {});
}

export function BookingPage({ language: menuLanguage, onClose }: { language?: BookingLanguage; onClose: () => void }) {
  const standalone = !menuLanguage;
  const [ownLanguage, setLanguage] = useState<BookingLanguage>(initialLanguage);
  const language = menuLanguage ?? ownLanguage;
  const [info, setInfo] = useState<ApiBookingInfo | null>(lastInfo);
  const [loadFailed, setLoadFailed] = useState(false);
  const [held, setHeld] = useState<Held | null>(() => heldFromLink());
  const [booking, setBooking] = useState<ApiGuestReservation | null>(null);
  const [notFound, setNotFound] = useState(false);
  // The signed-in guest: booking needs one (against fake bookings), and their bookings are listed.
  const [customer, setCustomer] = useState<ApiCustomer | null>(null);
  // The sign-up points an email account got on proving its address (shown once).
  const [bonusGot, setBonusGot] = useState(0);
  // The device's share of sign-up points was used up today (they come on a later sign-in).
  const [bonusLimited, setBonusLimited] = useState(false);
  const [mine, setMine] = useState<ApiGuestReservation[]>([]);
  // The guest's other bookings and their account open over the page from the dock.
  const [sheet, setSheet] = useState<"bookings" | "account" | null>(null);

  const loadMine = useCallback(async () => {
    if (!customerToken()) return;
    try {
      setMine((await api.myReservations()).reservations);
    } catch { /* The list is a convenience; the form still works. */ }
  }, []);

  useEffect(() => {
    const loadAccount = () => {
      if (!customerToken()) { setCustomer(null); setMine([]); return; }
      api.customer().then(({ customer: signedIn }) => {
        setCustomer(signedIn);
        void loadMine();
      }).catch((error: unknown) => {
        // An expired session is no session.
        if (error instanceof ApiError && error.status === 401) setCustomer(null);
      });
    };
    loadAccount();
    window.addEventListener(CUSTOMER_SYNC_EVENT, loadAccount);
    return () => window.removeEventListener(CUSTOMER_SYNC_EVENT, loadAccount);
  }, [loadMine]);

  // A booking costs points and a cancel brings them back: the balance shown follows.
  const refreshCustomer = () => {
    broadcastCustomerChange();
    if (!customerToken()) return;
    api.customer().then(({ customer: fresh }) => setCustomer(fresh)).catch(() => { /* What is on screen stays. */ });
  };

  const signedIn = (session: { token: string; customer: ApiCustomer; signupBonus?: boolean; signupBonusPoints?: number; signupBonusLimited?: boolean }) => {
    setBonusLimited(Boolean(session.signupBonusLimited));
    if (session.signupBonus && session.signupBonusPoints) setBonusGot(session.signupBonusPoints);
    setCustomerToken(session.token);
    setCustomer(session.customer);
    void loadMine();
    broadcastCustomerChange();
  };
  const signOut = async () => {
    try { await api.signOutCustomer(); } catch { /* Gone from this phone either way. */ }
    setCustomerToken(null);
    setCustomer(null);
    setMine([]);
    broadcastCustomerChange();
  };

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const next = (await api.bookingInfo()).booking;
      lastInfo = next;
      setInfo(next);
    } catch {
      setLoadFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // A booking opened by its link, or the one this phone made last.
  useEffect(() => {
    const opening = held ?? heldOnPhone();
    if (!opening) return;
    let cancelled = false;
    api.reservation(opening.id, opening.token).then(({ reservation }) => {
      if (cancelled) return;
      setHeld(opening);
      setBooking(reservation);
    }).catch((error: unknown) => {
      if (cancelled) return;
      if (error instanceof ApiError && error.status === 404) {
        if (held) setNotFound(true);
        else remember(null);
      }
    });
    return () => { cancelled = true; };
  // Once, for whatever the page opened with.
  }, []);

  // On its own page, the page is the booking; over the menu, the menu keeps its own title.
  useEffect(() => {
    if (!standalone) return;
    document.documentElement.lang = language === "zh" ? "zh-CN" : language;
    document.title = info?.restaurantName ? `${b(language, "title")} · ${info.restaurantName}` : b(language, "title");
  }, [standalone, language, info]);

  const booked = (reservation: ApiGuestReservation, token: string) => {
    const next = { id: reservation.id, token };
    remember(next);
    setHeld(next);
    setBooking({ ...reservation, cancellable: true });
    if (standalone) history.replaceState(null, "", linkFor(next));
    document.querySelector("#bookingModal .sheet-body")?.scrollTo({ top: 0 });
    void loadMine();
    refreshCustomer();
  };

  const startOver = () => {
    remember(null);
    setHeld(null);
    setBooking(null);
    setNotFound(false);
    if (standalone) history.replaceState(null, "", location.pathname);
  };

  // On its own page: one of the languages the menu offers (an older server: all three).
  const languages = (info?.languages ?? BOOKING_LANGUAGES).filter((code): code is BookingLanguage => (BOOKING_LANGUAGES as readonly string[]).includes(code));
  useEffect(() => {
    if (standalone && languages.length && !languages.includes(ownLanguage)) setLanguage(languages[0]!);
  }, [standalone, languages.join(","), ownLanguage]);

  const others = mine.filter((entry) => !(booking && held && entry.id === booking.id));
  // The name and number of the guest's latest booking, to start the next one from.
  const latest = mine.find((entry) => entry.phone);
  const recent = useMemo(() => (latest ? { name: latest.name, phone: latest.phone } : null), [latest?.name, latest?.phone]);

  return <Sheet id="bookingModal" className="bk-modal" title={booking ? b(language, "myBooking") : b(language, "title")} closeLabel={b(language, "close")} onClose={onClose}>
  <div className="bk-page">
    {info?.restaurantName ? <p className="bk-restaurant">{info.restaurantName}</p> : null}
    {notFound && !booking ? <section className="bk-card bk-message" id="bookingNotFound">
      <p>{b(language, "notFound")}</p>
      <button type="button" className="bk-secondary" onClick={startOver}>{b(language, "another")}</button>
    </section> : null}

    {booking && held
      ? <BookingDetails language={language} booking={booking} held={held} info={info} customer={customer} onChange={(next) => { setBooking(next); void loadMine(); refreshCustomer(); }} onAnother={startOver} />
      : loadFailed
        ? <section className="bk-card bk-message"><p>{b(language, "failedLoad")}</p><button type="button" className="bk-secondary" onClick={() => void load()}>{b(language, "retry")}</button></section>
        : !info
          ? <p className="bk-muted">{b(language, "loading")}</p>
          : !info.enabled
            ? <section className="bk-card bk-message" id="bookingOff"><p>{b(language, "off")}</p></section>
            : <>
              {/* Short of the points, said first: no picking a time that cannot be booked yet. */}
              {customer && bonusLimited ? <p className="bk-muted" id="bookingSignupLimited" role="status">{b(language, "signupLimited")}</p> : null}
              {customer && bonusGot > 0 ? <p className="bk-signup-bonus" id="bookingSignupBonusGot" role="status">{b(language, "signupBonusGot", { n: bonusGot })}</p> : null}
              {customer && shortOfPoints(info, customer) ? <MemberCard language={language} info={info} customer={customer} onRefreshed={setCustomer} /> : null}
              <BookingForm language={language} info={info} customer={customer} recent={recent} onSignedIn={signedIn} onVerified={(fresh, bonus, limited) => { setCustomer(fresh); if (bonus) setBonusGot(bonus); setBonusLimited(Boolean(limited)); }} onBooked={booked} />
            </>}

    {/* The guest's other bookings and their account: two round buttons, raised
        off the bottom corner — only once signed in. Signed out, both buttons
        only lead to "sign in to see", which the form on the page already is,
        and they would sit over its password field and the sign-in button. */}
    {customer && <nav className="bk-dock" aria-label={b(language, "account")}>
      <button type="button" id="bookingDockBookings" aria-haspopup="dialog" aria-label={b(language, "myBookings")} title={b(language, "myBookings")} onClick={() => setSheet("bookings")}>
        <CalendarIcon />{others.length ? <b className="bk-dock-count">{others.length}</b> : null}
      </button>
      <button type="button" id="bookingDockAccount" aria-haspopup="dialog" aria-label={b(language, "account")} title={b(language, "account")} onClick={() => setSheet("account")}>
        <PersonIcon />
      </button>
    </nav>}
  </div>
  {/* A second pane of glass over the first, outside it so it covers the whole screen. */}
  {createPortal(<AnimatePresence>
    {sheet ? <Sheet key={sheet} id="bookingPanel" title={b(language, sheet === "bookings" ? "myBookings" : "account")} closeLabel={b(language, "close")} onClose={() => setSheet(null)}>
      {sheet === "bookings"
        // Signed in: the guest's own list (the booking open on the page is not listed a second time).
        // Always: finding a booking again by its number and contact, for a guest with no account or saved link.
        ? <>
            {customer ? (others.length ? <MyBookings language={language} bookings={others} info={info} onChange={() => { void loadMine(); refreshCustomer(); }} /> : <p className="bk-muted">{b(language, "noBookings")}</p>) : null}
            <LookupCard language={language} onFound={(reservation, token) => { setSheet(null); booked(reservation, token); }} />
          </>
        : !customer
          ? <p className="bk-muted" id="bookingSignInToSee">{b(language, "signInToSee")}</p>
          : <AccountPanel language={language} info={info} customer={customer} onRefreshed={setCustomer} onSignOut={() => { setSheet(null); void signOut(); }} />}
    </Sheet> : null}
  </AnimatePresence>, document.body)}
  </Sheet>;
}

/** The guest's account: who, how many points, the rule, the member code behind a tap, and signing out. */
function AccountPanel({ language, info, customer, onRefreshed, onSignOut }: {
  language: BookingLanguage; info: ApiBookingInfo | null; customer: ApiCustomer; onRefreshed: (customer: ApiCustomer) => void; onSignOut: () => void;
}) {
  useEffect(() => {
    // Opened to see the points: the latest, after a visit at the counter.
    api.customer().then(({ customer: fresh }) => onRefreshed(fresh)).catch(() => { /* What is on screen stays. */ });
  }, []);
  return <div className="bk-account-panel" id="bookingAccount">
    <div className="bk-account-hero">
      <div className="bk-account-head">
        <div>
          {customer.name ? <strong className="bk-account-name">{customer.name}</strong> : null}
          <p className="bk-account-email">{customer.email}</p>
        </div>
        {customer.membership?.tier ? <span className="bk-account-tier">{customer.membership.tier}</span> : null}
      </div>
      <p className="bk-account-points"><b id="bookingPoints">{b(language, "pointsBalance", { points: customer.points })}</b></p>
      {info && pointsRules(language, info) ? <p className="bk-muted" id="bookingMemberRule">{pointsRules(language, info)}</p> : null}
    </div>
    <MemberCode language={language} customer={customer} id="accountMemberQr" />
    <button type="button" className="bk-text-button bk-sign-out" id="bookingSignOut" onClick={onSignOut}>{b(language, "signOut")}</button>
  </div>;
}

/** The guest's member code (a short-lived ZYMT: token), shown on a tap, for the waiter to scan when they pay. */
function MemberCode({ language, customer, id }: { language: BookingLanguage; customer: ApiCustomer; id: string }) {
  const [shown, setShown] = useState(false);
  const { qr, status, retry } = useMemberCodeQr(api, shown);
  return <>
    <button type="button" className="bk-pill" id={`${id}Toggle`} aria-expanded={shown} onClick={() => setShown((value) => !value)}>
      <QrIcon />{b(language, shown ? "hideMemberCode" : "showMemberCode")}
    </button>
    {shown && qr ? <span className="bk-member-code"><img id={id} src={qr} alt={b(language, "memberQrAlt")} width="220" height="220" /></span> : null}
    {shown && !qr ? <span className="bk-member-code bk-member-code-wait" role="status">
      {status === "failed"
        ? <><span>{b(language, "memberCodeFailed")}</span><button type="button" className="bk-text-button" onClick={retry}>{b(language, "memberCodeRetry")}</button></>
        : <span>{b(language, "memberCodeLoading")}</span>}
    </span> : null}
  </>;
}

/**
 * Finding a booking again by its number and the phone or email it was made
 * with — for a guest with no account and no saved link, who only has the
 * reference the page showed them. A match opens the booking the same way a
 * fresh one does, from where they can see it or cancel it.
 */
function LookupCard({ language, onFound }: { language: BookingLanguage; onFound: (reservation: ApiGuestReservation, token: string) => void }) {
  const [reference, setReference] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const { reservation, token } = await api.lookupReservation(reference.trim(), contact.trim());
      onFound(reservation, token);
    } catch (failure) {
      setError(failure instanceof ApiError && failure.status === 429 ? bookingError(language, "RATE") : b(language, "lookupNotFound"));
      setBusy(false);
    }
  }
  const ready = reference.trim().length >= 4 && contact.trim().length >= 3;
  return <section className="bk-card" id="bookingLookup">
    <h2>{b(language, "lookupTitle")}</h2>
    <p className="bk-muted">{b(language, "lookupLead")}</p>
    {error ? <p className="bk-error" role="alert">{error}</p> : null}
    <form onSubmit={submit}>
      <label className="bk-field"><span>{b(language, "lookupReference")}</span>
        <input id="bookingLookupReference" value={reference} onChange={(event) => setReference(event.target.value.toUpperCase())} autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={14} /></label>
      <label className="bk-field"><span>{b(language, "lookupContact")}</span>
        <input id="bookingLookupContact" value={contact} onChange={(event) => setContact(event.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={254} placeholder={b(language, "contactHint")} /></label>
      <button type="submit" className="bk-primary" disabled={!ready || busy}>{b(language, busy ? "lookupSubmitting" : "lookupSubmit")}</button>
    </form>
  </section>;
}

/** The signed-in guest's own bookings, each cancellable while it still may be. */
function MyBookings({ language, bookings, info, onChange }: { language: BookingLanguage; bookings: ApiGuestReservation[]; info: ApiBookingInfo | null; onChange: () => void }) {
  const [error, setError] = useState("");
  async function cancel(booking: ApiGuestReservation) {
    if (!window.confirm(b(language, "cancelConfirm"))) return;
    setError("");
    try {
      await api.cancelReservation(booking.id, "");
      onChange();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.code === "TOO_LATE" ? b(language, "cannotCancel") : refusal(language, failure, info));
    }
  }
  return <section className="bk-card" id="myBookings">
    <h2>{b(language, "myBookings")}</h2>
    {error ? <p className="bk-error" role="alert">{error}</p> : null}
    <ul className="bk-mine">{bookings.map((booking) => <li key={booking.id} data-reference={booking.reference} data-status={booking.status}>
      <span>
        <strong>{formatDay(language, booking.date)} · {booking.time}</strong>
        <small>{[b(language, "partyOf", { n: booking.party }), booking.diningType?.names[language] ?? "", booking.table ? b(language, "tableName", { table: booking.table }) : "", booking.reference, booking.status === "cancelled" ? b(language, "cancelled") : b(language, booking.status)].filter(Boolean).join(" · ")}</small>
      </span>
      {booking.cancellable ? <button type="button" className="bk-danger" onClick={() => void cancel(booking)}>{b(language, "cancel")}</button> : null}
    </li>)}</ul>
  </section>;
}

/**
 * Proving the account's email before the first booking: a six-digit code
 * sent to it, typed back. Once proved, it stays so for that address.
 */
function VerifyEmailCard({ language, customer, onVerified }: { language: BookingLanguage; customer: ApiCustomer; onVerified: (customer: ApiCustomer, bonus?: number, limited?: boolean) => void }) {
  const [sentTo, setSentTo] = useState("");
  const [wait, setWait] = useState(0);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((left) => left - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  async function send() {
    setBusy(true);
    setError("");
    try {
      const answer = await api.requestEmailCode(language);
      setSentTo(answer.sentTo);
      setWait(answer.retryAfter);
      document.getElementById("bookingEmailCode")?.focus();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "ALREADY_VERIFIED") onVerified({ ...customer, emailVerified: true });
      else {
        setError(refusal(language, failure));
        const after = failure instanceof ApiError ? Number((failure.details as { retryAfter?: number } | undefined)?.retryAfter) : 0;
        if (after > 0 && after < 3600) setWait(after);
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const done = await api.verifyEmail(code.replace(/\s/g, ""));
      onVerified(done.customer, done.signupBonus ? done.signupBonusPoints ?? 0 : 0, done.signupBonusLimited);
    } catch (failure) {
      setError(refusal(language, failure));
      if (failure instanceof ApiError && failure.code === "CODE_EXPIRED") setCode("");
    } finally {
      setBusy(false);
    }
  }

  return <section className="bk-card" id="bookingVerify">
    <h2>{b(language, "verifyTitle")}</h2>
    <p className="bk-muted">{sentTo ? b(language, "codeSent", { email: sentTo }) : b(language, "verifyLead", { email: customer.email })}</p>
    {sentTo ? <form className="bk-verify" onSubmit={(event) => void verify(event)}>
      <label className="bk-field"><span>{b(language, "codeLabel")}</span>
        <input id="bookingEmailCode" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} value={code} onChange={(event) => setCode(event.target.value.replace(/[^0-9 ]/g, ""))} />
      </label>
      <button type="submit" className="bk-primary" id="bookingVerifySubmit" disabled={busy || code.replace(/\s/g, "").length !== 6}>{b(language, "verify")}</button>
    </form> : null}
    {error ? <p className="bk-error" role="alert" id="bookingVerifyError">{error}</p> : null}
    <button type="button" className="bk-secondary" id="bookingSendCode" disabled={busy || wait > 0} onClick={() => void send()}>
      {wait > 0 ? b(language, "resendIn", { s: wait }) : sentTo ? b(language, "resend") : b(language, "sendCode")}
    </button>
  </section>;
}

/** Signing in, or registering, before a booking: a booking someone has to stand behind. */
/** The booking points rules in one line, only those the restaurant has switched on: each booking, a missed one. (Sign-up and first-visit points are said elsewhere.) */
function pointsRules(language: BookingLanguage, info: ApiBookingInfo): string {
  return [
    info.bookingPoints ? b(language, "ruleBooking", { n: info.bookingPoints }) : "",
    info.noShowPoints && (info.minPoints || info.bookingPoints) ? b(language, "ruleNoShow", { n: info.noShowPoints }) : ""
  ].filter(Boolean).join(" · ");
}

function SignInCard({ language, info, onSignedIn }: { language: BookingLanguage; info: ApiBookingInfo; onSignedIn: (session: { token: string; customer: ApiCustomer }) => void }) {
  const [mode, setMode] = useState<"signIn" | "register">("signIn");
  const [notice, setNotice] = useState("");
  const [dialCode, setDialCode] = useState("43");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A submit that found something missing: those fields are marked until they are filled.
  const [tried, setTried] = useState(false);
  const [repeat, setRepeat] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const noContact = email.trim().length === 0;
  const noPassword = password.length === 0;
  const noRepeat = mode === "register" && repeat.length === 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (noContact || noPassword || noRepeat) {
      const missing = [noContact ? b(language, "missContact") : "", noPassword ? b(language, "missPassword") : "", noRepeat ? b(language, "missRepeat") : ""].filter(Boolean);
      setTried(true);
      setError(b(language, "fillPrefix") + missing.join(b(language, "listJoin")));
      document.getElementById(noContact ? "bookingEmailLogin" : noPassword ? "bookingPassword" : "bookingPasswordRepeat")?.focus();
      return;
    }
    if (mode === "register" && password.length < 8) {
      setError(b(language, "passwordHint"));
      document.getElementById("bookingPassword")?.focus();
      return;
    }
    if (mode === "register" && password !== repeat) {
      setTried(true);
      setError(b(language, "passwordMismatch"));
      document.getElementById("bookingPasswordRepeat")?.focus();
      return;
    }
    // Registering: an email or a mobile number that could be real, said before the guest waits for the server.
    const check = validateEmailOrPhone(email, dialCode);
    if (mode === "register" && !check.ok) {
      setError(check.reason === "EMAIL_FORMAT" ? b(language, "emailInvalid") : check.reason === "NOT_MOBILE" ? b(language, "phoneNotMobile") : b(language, "loginInvalid"));
      return;
    }
    if (mode === "register" && isCommonPassword(password)) { setError(b(language, "passwordCommon")); return; }
    const resolved = check.ok ? check.value : email.trim();
    setBusy(true);
    setError("");
    try {
      onSignedIn(mode === "signIn"
        ? await api.signInCustomer(resolved, password)
        : await api.registerCustomer({ email: resolved, password }));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) setError(b(language, "wrongLogin"));
      else if (failure instanceof ApiError && failure.code === "EMAIL_TAKEN") setError(b(language, "emailTaken"));
      else if (failure instanceof ApiError && failure.status === 429) setError(bookingError(language, "RATE"));
      else setError(refusal(language, failure));
    } finally {
      setBusy(false);
    }
  }

  return <section className="bk-card" id="bookingSignIn">
    <h2>{b(language, "signInTitle")}</h2>
    <p className="bk-muted">{b(language, "signInLead")}</p>
    {info.signupPoints ? <p className="bk-signup-bonus" id="bookingSignupBonus">{b(language, info.emailVerification ? "signupBonusVerify" : "signupBonus", { n: info.signupPoints })}</p> : null}
    <div className="bk-tabs" role="tablist">
      {(["signIn", "register"] as const).map((key) => <button key={key} type="button" role="tab" aria-selected={mode === key} className={mode === key ? "active" : ""} onClick={() => { setMode(key); setError(""); }}>{b(language, key)}</button>)}
    </div>
    <form className="bk-signin" noValidate onSubmit={(event) => void submit(event)}>
      <label className="bk-field"><span>{b(language, "loginEmail")}</span>
        <div className="phone-input-group">
          <select className="dial-code-select" aria-label={b(language, "dialCode")} value={dialCode} onChange={(event) => { setDialCode(event.target.value); setError(""); }}>
            {COUNTRY_DIAL_CODES.map((entry) => <option key={entry.code} value={entry.code}>{entry.flag} {entry.label}</option>)}
          </select>
          <input id="bookingEmailLogin" type="text" required aria-invalid={(tried && noContact) || undefined} aria-describedby={tried && noContact ? "bookingSignInError" : undefined} maxLength={254} autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder={b(language, "contactHint")} value={email} onChange={(event) => { setEmail(event.target.value); if (error) setError(""); }} />
        </div>
      </label>
      <label className="bk-field"><span>{b(language, "password")}</span><input id="bookingPassword" type={showPassword ? "text" : "password"} required aria-invalid={(tried && noPassword) || undefined} aria-describedby={tried && noPassword ? "bookingSignInError" : undefined} maxLength={200} autoComplete={mode === "register" ? "new-password" : "current-password"} value={password} onChange={(event) => { setPassword(event.target.value); if (error) setError(""); }} />{mode === "register" ? <small>{b(language, "passwordHint")}</small> : null}</label>
      {mode === "register" ? <label className="bk-field"><span>{b(language, "passwordRepeat")}</span><input id="bookingPasswordRepeat" type={showPassword ? "text" : "password"} required aria-invalid={(tried && noRepeat) || (tried && repeat.length > 0 && repeat !== password) || undefined} aria-describedby={(tried && noRepeat) || (tried && repeat.length > 0 && repeat !== password) ? "bookingSignInError" : undefined} maxLength={200} autoComplete="new-password" value={repeat} onChange={(event) => { setRepeat(event.target.value); if (error) setError(""); }} /></label> : null}
      <label className="bk-check"><input type="checkbox" id="bookingShowPassword" checked={showPassword} onChange={(event) => setShowPassword(event.target.checked)} /> <span>{b(language, "showPassword")}</span></label>
      {error ? <p className="bk-error" role="alert" id="bookingSignInError">{error}</p> : null}
      <button type="submit" className="bk-secondary" id="bookingSignInSubmit" disabled={busy}>{b(language, mode)}</button>
    </form>
    {mode === "signIn" ? <ForgotPassword api={api} language={language} initialEmail={email} className="bk-forgot" labels={{ link: b(language, "forgotLink"), title: b(language, "forgotTitle"), email: b(language, "forgotEmail"), send: b(language, "forgotSend"), sent: b(language, "forgotSent"), code: b(language, "forgotCode"), password: b(language, "forgotPassword"), save: b(language, "forgotSave"), done: b(language, "forgotDone"), off: b(language, "forgotOff"), wrong: b(language, "forgotWrong"), expired: b(language, "forgotExpired"), resend: b(language, "forgotResend"), resendIn: b(language, "forgotResendIn"), wait: b(language, "forgotWait"), short: b(language, "passwordHint"), common: b(language, "passwordCommon"), failed: b(language, "forgotFailed"), back: b(language, "forgotBack") }} onDone={(address, bonus) => { setEmail(address); setPassword(""); setError(""); setNotice(b(language, "forgotDone") + (bonus ? ` ${b(language, "signupBonusGot", { n: bonus })}` : "")); }} /> : null}
    {notice ? <p className="bk-muted" role="status">{notice}</p> : null}
  </section>;
}

/** Party sizes offered as one tap each; a list holds the rest, where there are more. */
const PARTY_CHIPS = 8;
const DINNER_FROM_HOUR = 16;

/** iOS shows a select as a wheel that stays open while it turns (iPads that look like Macs included). */
const WHEEL_PICKER = typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/** The day's times split into lunch and dinner, each group kept only when it has times. */
function groupSlots(slots: ApiReservationSlot[]): Array<{ key: "lunch" | "dinner"; slots: ApiReservationSlot[] }> {
  const lunch = slots.filter((slot) => Number(slot.time.slice(0, 2)) < DINNER_FROM_HOUR);
  const dinner = slots.filter((slot) => Number(slot.time.slice(0, 2)) >= DINNER_FROM_HOUR);
  return [
    ...(lunch.length ? [{ key: "lunch" as const, slots: lunch }] : []),
    ...(dinner.length ? [{ key: "dinner" as const, slots: dinner }] : [])
  ];
}

/**
 * What is wrong with how the guest left to be reached, or "": an email (it
 * has an @) or a mobile number (the server's own check, shared/phone.mjs).
 */
function contactProblem(language: BookingLanguage, value: string, dialCode = "43"): string {
  const check = validateEmailOrPhone(value, dialCode);
  if (check.ok) return "";
  if (check.reason === "EMPTY") return b(language, "contactMissing");
  if (check.reason === "EMAIL_FORMAT") return b(language, "emailInvalid");
  if (check.reason === "NOT_MOBILE") return b(language, "phoneNotMobile");
  return b(language, "phoneInvalid");
}

/** The name and mobile number (or email) a guest booked with last, kept on this phone only. */
const CONTACT_KEY = "zy_book_contact";

function rememberedContact(): { name: string; phone: string } {
  try {
    const value = JSON.parse(localStorage.getItem(CONTACT_KEY) ?? "null") as { name?: unknown; phone?: unknown } | null;
    if (value && typeof value.name === "string" && typeof value.phone === "string") return { name: value.name, phone: value.phone };
  } catch { /* A private tab, or nothing kept yet. */ }
  return { name: "", phone: "" };
}

function rememberContact(name: string, phone: string): void {
  try { localStorage.setItem(CONTACT_KEY, JSON.stringify({ name, phone })); } catch { /* Kept for this visit only. */ }
}

/** The month `delta` months from `yearMonth` ("YYYY-MM"), as the same string. */
function shiftMonth(yearMonth: string, delta: number): string {
  const parts = yearMonth.split("-");
  const moved = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1 + delta, 1));
  return `${moved.getUTCFullYear()}-${String(moved.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * A month of days to pick from, a calendar rather than a dropdown: the days
 * the restaurant takes bookings for are buttons, the rest are dimmed, and the
 * arrows move within the window it books — no further back than today, no
 * further forward than the last open day. Monday first, in the guest's
 * language.
 */
function BookingCalendar({ language, value, onPick, bookable, today, lastDate }: {
  language: BookingLanguage; value: string; onPick: (date: string) => void;
  bookable: (date: string) => boolean; today: string; lastDate: string;
}) {
  const firstMonth = today.slice(0, 7);
  const lastMonth = lastDate.slice(0, 7);
  const clamp = (month: string) => (month < firstMonth ? firstMonth : month > lastMonth ? lastMonth : month);
  const [month, setMonth] = useState(() => clamp(value.slice(0, 7)));
  // Follow the chosen day when a tap elsewhere (the default pick, a new party) moves it to another month.
  useEffect(() => {
    const picked = value.slice(0, 7);
    if (picked >= firstMonth && picked <= lastMonth) setMonth(picked);
  }, [value, firstMonth, lastMonth]);

  const parts = month.split("-");
  const daysInMonth = new Date(Date.UTC(Number(parts[0]), Number(parts[1]), 0)).getUTCDate();
  // Monday-first blanks before the first of the month (weekdayOf is 1–7, Mon–Sun).
  const lead = weekdayOf(`${month}-01`) - 1;

  return <div className="bk-cal" id="bookingCalendar">
    <div className="bk-cal-head">
      <button type="button" className="bk-cal-nav" aria-label={b(language, "prevMonth")} disabled={month <= firstMonth} onClick={() => setMonth((current) => shiftMonth(current, -1))}>‹</button>
      <strong className="bk-cal-title" aria-live="polite">{formatMonth(language, month)}</strong>
      <button type="button" className="bk-cal-nav" aria-label={b(language, "nextMonth")} disabled={month >= lastMonth} onClick={() => setMonth((current) => shiftMonth(current, 1))}>›</button>
    </div>
    <div className="bk-cal-grid" role="grid">
      {weekdayInitials(language).map((initial, index) => <span key={`wd${index}`} className="bk-cal-wd" aria-hidden="true">{initial}</span>)}
      {Array.from({ length: lead }).map((_, index) => <span key={`blank${index}`} className="bk-cal-blank" aria-hidden="true" />)}
      {Array.from({ length: daysInMonth }, (_, index) => {
        const day = index + 1;
        const date = `${month}-${String(day).padStart(2, "0")}`;
        const open = bookable(date);
        const chosen = date === value;
        return <button key={date} type="button" data-date={date} disabled={!open} aria-pressed={chosen}
          className={`bk-cal-day ${chosen ? "active" : ""}`} aria-label={formatDay(language, date, { weekday: "long", day: "numeric", month: "long" })}
          onClick={() => onPick(date)}>{day}</button>;
      })}
    </div>
    <p className="bk-cal-foot">{b(language, "bookUntil", { date: formatDay(language, lastDate, { weekday: "short", day: "numeric", month: "long" }) })}</p>
  </div>;
}

/**
 * The booking, quickest first: every choice is one tap — the party, the day,
 * the time, the table — and each one brings the next step up the screen. Then
 * the one card that is left: signing in, proving the email, or the name and
 * mobile number, filled in from the last booking on this phone.
 */
/**
 * A table seen from above, its chairs the number it seats: a little plan the
 * guest reads at a glance — round for a two-top, a longer bench as the party
 * grows — so the choice is a seating map, not a list. Decorative: the table's
 * name and its seat count stay in the text beside it, and the SVG inherits the
 * tile's colour so the chosen (and the greyed-out) tile carry straight over.
 */
function TableSeating({ seats }: { seats: number }) {
  const shown = Math.max(1, Math.min(seats, 10));
  const top = Math.ceil(shown / 2);
  const bottom = shown - top;
  const chairW = 11;
  const chairGap = 4;
  const cols = Math.max(top, bottom, 1);
  const tableW = cols * chairW + (cols - 1) * chairGap;
  const width = tableW + 12;
  const height = 52;
  const cx = width / 2;
  const round = shown <= 2;
  const row = (count: number, y: number) => {
    const rowW = count * chairW + (count - 1) * chairGap;
    const x0 = cx - rowW / 2;
    return Array.from({ length: count }, (_, i) =>
      <rect key={i} x={x0 + i * (chairW + chairGap)} y={y} width={chairW} height={8} rx={3} className="bk-seat-chair" />);
  };
  return <svg className="bk-seat-plan" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-hidden="true" focusable="false">
    {top ? row(top, 2) : null}
    {round
      ? <circle cx={cx} cy={height / 2} r={13} className="bk-seat-table" />
      : <rect x={cx - tableW / 2} y={16} width={tableW} height={20} rx={7} className="bk-seat-table" />}
    {bottom ? row(bottom, height - 10) : null}
  </svg>;
}

function BookingForm({ language, info, customer, recent, onSignedIn, onVerified, onBooked }: {
  language: BookingLanguage; info: ApiBookingInfo; customer: ApiCustomer | null;
  recent: { name: string; phone: string } | null;
  onSignedIn: (session: { token: string; customer: ApiCustomer }) => void;
  onVerified: (customer: ApiCustomer, bonus?: number, limited?: boolean) => void;
  onBooked: (reservation: ApiGuestReservation, token: string) => void;
}) {
  const [party, setParty] = useState(2);
  // What the guest typed for the party, kept as typed while they change it; `party` is the last whole number in range.
  const [partyText, setPartyText] = useState("2");
  const bookable = (date: string) => date >= info.today && date <= info.lastDate && info.days.includes(weekdayOf(date)) && !info.closedDates.includes(date);
  const [date, setDate] = useState(() => {
    for (let offset = 0; offset <= 60; offset += 1) {
      const day = addDays(info.today, offset);
      if (bookable(day)) return day;
    }
    return info.today;
  });
  const [slots, setSlots] = useState<ApiReservationSlot[] | null>(null);
  const [time, setTime] = useState("");
  // The guest's own table, where the restaurant lets them pick one.
  // A party larger than every table books seats; the floor puts tables together (shared/reservations.mjs, picksTable).
  const seatSelection = Boolean(info.seatSelection) && (info.tables ?? []).some((choice) => choice.seats >= party);
  const [tables, setTables] = useState<ApiTableChoice[] | null>(null);
  const [table, setTable] = useState("");
  const [name, setName] = useState("");
  const [dialCode, setDialCode] = useState("43");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState("");
  // Where mail goes out, a guest proves their email before booking (shared/email-verify.mjs).
  // An account by mobile number has no email to prove (and no code to wait for).
  const mustVerify = Boolean(info.emailVerification && customer && !customer.emailVerified && !customer.phone);
  // Booking is for members: short of the points it takes, the page shows how to get them (MemberCard) and the button waits.
  const short = Boolean(customer && shortOfPoints(info, customer));
  const [notes, setNotes] = useState("");
  // What the booking is for: a pick from the owner's list, required while any is on offer.
  const [goneDining, setGoneDining] = useState<string[]>([]);
  const diningTypes = (info.diningTypes ?? []).filter((type) => !goneDining.includes(type.id));
  const [dining, setDining] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The step to bring up the screen once it is there.
  const [bringUp, setBringUp] = useState<string | null>(null);

  // Name and number from the last booking — on this phone, or on the account — then the account's name.
  useEffect(() => {
    const kept = rememberedContact();
    setName((current) => current || recent?.name || kept.name || customer?.name || "");
    setPhone((current) => current || recent?.phone || kept.phone || customer?.phone || customer?.email || "");
  }, [customer, recent]);

  useEffect(() => {
    if (!bringUp) return;
    const element = document.getElementById(bringUp);
    if (!element) return;
    const smooth = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    setBringUp(null);
  }, [bringUp, slots, tables]);

  const loadSlots = useCallback(async () => {
    setSlots(null);
    try {
      const answer = await api.availability(date, party);
      setSlots(answer.slots);
      setTime((current) => (answer.slots.some((slot) => slot.time === current && slot.available) ? current : ""));
    } catch (failure) {
      setSlots([]);
      setError(refusal(language, failure));
    }
  }, [date, party, language]);
  useEffect(() => {
    setError("");
    void loadSlots();
  }, [loadSlots]);

  // The tables free at the time picked, for a party this size.
  const loadTables = useCallback(async () => {
    if (!seatSelection || !time) {
      setTables(null);
      return;
    }
    setTables(null);
    try {
      const answer = await api.availability(date, party, time);
      const choices = answer.tables ?? [];
      setTables(choices);
      setTable((current) => (choices.some((choice) => choice.table === current && choice.available) ? current : ""));
    } catch (failure) {
      setTables([]);
      setError(refusal(language, failure));
    }
  }, [seatSelection, date, party, time, language]);
  useEffect(() => { void loadTables(); }, [loadTables]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (diningTypes.length && !diningTypes.some((type) => type.id === dining)) {
      setError(b(language, "pickDining"));
      setBringUp("bookingDining");
      return;
    }
    if (!time) {
      setError(b(language, "pickTime"));
      setBringUp("bookingTimes");
      return;
    }
    if (seatSelection && !table) {
      setError(b(language, "pickTable"));
      setBringUp("bookingSeats");
      return;
    }
    // The same check the server makes, before the guest waits for it.
    const problem = contactProblem(language, phone, dialCode);
    if (problem) {
      setPhoneError(problem);
      document.getElementById("bookingContact")?.focus();
      return;
    }
    const checked = validateEmailOrPhone(phone, dialCode);
    const contact = checked.ok ? checked.value : phone.trim();
    const byEmail = contact.includes("@");
    setBusy(true);
    setError("");
    try {
      // The account's email goes with it, for the floor: the guest is not asked for it again.
      // A mobile number or an email: either reaches the guest. With a number, the account's email goes along for the floor.
      const email = byEmail ? contact : customer?.phone ? undefined : customer?.email;
      const { reservation, token } = await api.book({ date, time, party, name, ...(byEmail ? {} : { phone: contact }), ...(email ? { email } : {}), ...(notes ? { notes } : {}), ...(seatSelection ? { table } : {}), ...(diningTypes.length ? { diningType: dining } : {}), language });
      rememberContact(name.trim(), contact);
      onBooked(reservation, token);
    } catch (failure) {
      setError(refusal(language, failure, info));
      // The time or the table may have just gone: show what is left.
      if (failure instanceof ApiError && failure.code === "SLOT_FULL") void loadSlots();
      if (failure instanceof ApiError && failure.code === "TABLE_TAKEN") void loadTables();
      // The owner switched the pick off meanwhile: drop it from the row and ask again.
      if (failure instanceof ApiError && failure.code === "DINING_UNAVAILABLE") { setGoneDining((gone) => [...gone, dining]); setDining(""); }
    } finally {
      setBusy(false);
    }
  }

  const anyFree = slots?.some((slot) => slot.available);
  const mealGroups = groupSlots(slots ?? []);

  return <div className="bk-form">
    {/* How many, which day, what time: a count, a calendar, then the times. */}
    <section className="bk-card bk-pick" id="bookingTimes">
      <div className="bk-party-bar">
        <label className="bk-party-label" htmlFor="bookingParty">
          <span>{b(language, "party")}</span>
        </label>
        <div className="bk-party-stepper">
          <button type="button" className="bk-party-btn" aria-label="-" disabled={party <= 1}
            onClick={() => { const next = Math.max(1, party - 1); setParty(next); setPartyText(String(next)); }}>−</button>
          <input id="bookingParty" type="number" inputMode="numeric" min={1} max={info.maxParty} step={1} value={partyText}
            onChange={(event) => {
              setPartyText(event.target.value);
              const count = Number(event.target.value);
              if (Number.isInteger(count) && count >= 1 && count <= info.maxParty) setParty(count);
            }}
            onBlur={() => setPartyText(String(party))} />
          <button type="button" className="bk-party-btn" aria-label="+" disabled={party >= info.maxParty}
            onClick={() => { const next = Math.min(info.maxParty, party + 1); setParty(next); setPartyText(String(next)); }}>+</button>
        </div>
      </div>
      {[2, 4, 6, 8].filter((n) => n <= info.maxParty).length > 0 && <div className="bk-party-presets" role="group" aria-label={b(language, "party")}>
        {[2, 4, 6, 8].filter((n) => n <= info.maxParty).map((n) => <button key={n} type="button" className={party === n ? "active" : ""} aria-pressed={party === n}
          onClick={() => { setParty(n); setPartyText(String(n)); }}>{b(language, "partyOf", { n })}</button>)}
      </div>}
      {diningTypes.length > 0 && <div id="bookingDining">
        <div className="bk-dining" role="radiogroup" aria-label={b(language, "dining")}>
        {diningTypes.map((type) => <button key={type.id} type="button" role="radio" aria-checked={dining === type.id} data-dining={type.id}
          className={dining === type.id ? "active" : ""} onClick={() => { setDining(type.id); setError(""); }}>{type.names[language]}</button>)}
        </div>
      </div>}
      {info.signInRequired && !customer ? <p className="bk-muted bk-signin-first" id="bookingSignInFirst"><button type="button" className="bk-link" onClick={() => document.getElementById("bookingSignIn")?.scrollIntoView({ behavior: "smooth", block: "center" })}>{b(language, "goSignIn")}</button></p> : null}
      <BookingCalendar language={language} value={date} onPick={(day) => { setDate(day); setError(""); }} bookable={bookable} today={info.today} lastDate={info.lastDate} />
      <div className="bk-times">
        {slots === null
          ? <><p className="bk-times-label">{b(language, "time")}</p><p className="bk-muted">{b(language, "timesLoading")}</p></>
          : !slots.length
            ? <><p className="bk-times-label">{b(language, "time")}</p><p className="bk-muted" id="bookingNoTimes">{b(language, "noTimes")}</p></>
            // One compact select instead of a wall of buttons: only the valid half-hour slots are listed, lunch and
            // dinner as groups, a full one greyed out. On a phone it opens the system's own wheel/list.
            : <label className="bk-field" htmlFor="bookingTime">
              <span>{b(language, "time")}</span>
              <select id="bookingTime" value={time}
                onChange={(event) => {
                  setTime(event.target.value); setError("");
                  // iPhone's wheel fires a change at every stop while it is still open: scroll on closing it, not under it.
                  if (event.target.value && !WHEEL_PICKER) setBringUp(seatSelection ? "bookingSeats" : "bookingFinish");
                }}
                onBlur={() => { if (WHEEL_PICKER && time) setBringUp(seatSelection ? "bookingSeats" : "bookingFinish"); }}>
                <option value="" disabled>{b(language, "pickTime")}</option>
                {mealGroups.map((group) => {
                  const options = group.slots.map((slot) => <option key={slot.time} value={slot.time} disabled={!slot.available}>{slot.available ? slot.time : `${slot.time} · ${b(language, "full")}`}</option>);
                  return mealGroups.length > 1 ? <optgroup key={group.key} label={b(language, group.key)}>{options}</optgroup> : options;
                })}
              </select>
            </label>}
        {slots?.length && !anyFree ? <p className="bk-muted" id="bookingFullDay">{b(language, "fullDay")}</p> : null}
      </div>
    </section>

    {/* Only once there is a time: an empty card before it said nothing. */}
    {seatSelection && time ? <section className="bk-card" id="bookingSeats">
      <h2>{b(language, "seat")} <span className="bk-muted">· {time}</span></h2>
      {tables === null
          ? <p className="bk-muted">{b(language, "tablesLoading")}</p>
          : !tables.some((choice) => choice.available)
            ? <p className="bk-muted" id="bookingNoTables">{b(language, "noTables", { n: party })}</p>
            : null}
      {tables?.length ? <div className="bk-tables" role="radiogroup" aria-label={b(language, "seat")}>
        {tables.map((choice) => <button key={choice.table} type="button" role="radio" aria-checked={choice.table === table} data-table={choice.table}
          disabled={!choice.available} className={`bk-table ${choice.table === table ? "active" : ""}`} onClick={() => { setTable(choice.table); setError(""); setBringUp("bookingFinish"); }}>
          <strong>{b(language, "tableName", { table: choice.table })}</strong>
          <TableSeating seats={choice.seats} />
          <small>{choice.available ? b(language, "tableSeats", { seats: choice.seats }) : choice.seats < party ? b(language, "tableSmall") : b(language, "tableBooked")}</small>
        </button>)}
      </div> : null}
    </section> : null}

    {/* The one card left: who is booking. */}
    <div id="bookingFinish" className="bk-finish">
      {!customer ? <SignInCard language={language} info={info} onSignedIn={onSignedIn} /> : null}
      {customer && mustVerify ? <VerifyEmailCard language={language} customer={customer} onVerified={onVerified} /> : null}
      {customer && !mustVerify ? <form className="bk-card bk-details" id="bookingForm" onSubmit={(event) => void submit(event)}>
        <h2>{b(language, "details")}</h2>
        <label className="bk-field"><span>{b(language, "name")}</span><input id="bookingName" required maxLength={80} autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="bk-field"><span>{b(language, "contact")}</span>
          <div className="phone-input-group">
            <select className="dial-code-select" aria-label={b(language, "dialCode")} value={dialCode} onChange={(event) => { setDialCode(event.target.value); setPhoneError(""); }}>
              {COUNTRY_DIAL_CODES.map((entry) => <option key={entry.code} value={entry.code}>{entry.flag} {entry.label}</option>)}
            </select>
            <input id="bookingContact" required maxLength={254} autoComplete="tel email" placeholder={b(language, "contactHint")} aria-invalid={phoneError ? true : undefined} value={phone}
              onChange={(event) => { setPhone(event.target.value); setPhoneError(""); }}
              onBlur={() => setPhoneError(phone.trim() ? contactProblem(language, phone, dialCode) : "")} />
          </div>
          {phoneError ? <small className="bk-field-error" id="bookingContactError" role="alert">{phoneError}</small> : null}
        </label>
        <label className="bk-field"><span>{b(language, "notes")}</span><textarea id="bookingNotes" maxLength={500} rows={2} placeholder={b(language, "notesHint")} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
        {info.note ? <p className="bk-note">{info.note}</p> : null}
        {error ? <p className="bk-error" role="alert" id="bookingError">{error}</p> : null}
        {!short && time ? <p className="bk-submit-summary" id="bookingSummaryLine">{`${formatDay(language, date)} · ${time} · ${b(language, "partyOf", { n: party })}${diningTypes.find((type) => type.id === dining) ? ` · ${diningTypes.find((type) => type.id === dining)!.names[language]}` : ""}${table ? ` · ${b(language, "tableName", { table })}` : ""}${customer && balancePays(info, customer) ? ` · ${b(language, "bookingCostBalance", { amount: euro(info.bookingBalanceCents ?? 0) })}` : info.bookingPoints ? ` · ${b(language, "bookingCost", { n: info.bookingPoints })}` : ""}`}</p> : null}
        {/* Short of the points it takes, the button stays, greyed, and says how many are missing (the card above says how to get them). */}
        <button type="submit" className="bk-primary" id="bookingSubmit" disabled={busy || short}>
          {short ? b(language, "needPoints", { missing: Math.max(0, (info.minPoints ?? 0) - (customer?.points ?? 0)) }) : busy ? b(language, "submitting") : b(language, "submit")}
        </button>
      </form> : null}
    </div>
  </div>;
}

/** Whether a signed-in guest (their email proved, where it must be) has fewer points than booking takes. */
function shortOfPoints(info: ApiBookingInfo, customer: ApiCustomer): boolean {
  const mustVerify = Boolean(info.emailVerification && !customer.emailVerified && !customer.phone);
  return !mustVerify && Boolean(info.minPoints) && customer.points < (info.minPoints ?? 0) && !balancePays(info, customer);
}

/** Points fall short, but the stored balance covers the booking fee. */
function balancePays(info: ApiBookingInfo, customer: ApiCustomer): boolean {
  const fee = info.bookingBalanceCents ?? 0;
  return fee > 0 && Boolean(info.minPoints) && customer.points < (info.minPoints ?? 0) && (customer.balanceCents ?? 0) >= fee;
}

/** Cents as "€5" or "€5.50". */
function euro(cents: number): string {
  return `€${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;
}

/**
 * Booking for members, short of the points: what it takes, what they have,
 * and the member code the waiter scans when they pay at the restaurant —
 * their first visit's points (POS, apps/pos-web/src/BookingScanner.tsx).
 */
function MemberCard({ language, info, customer, onRefreshed }: { language: BookingLanguage; info: ApiBookingInfo; customer: ApiCustomer; onRefreshed: (customer: ApiCustomer) => void }) {
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    try {
      onRefreshed((await api.customer()).customer);
    } catch { /* Still short: the card stays. */ } finally {
      setBusy(false);
    }
  }
  return <section className="bk-card bk-member" id="bookingMember">
    <p className="bk-member-short">{(info.bookingBalanceCents ?? 0) > 0 ? b(language, "pointsShortLineBalance", { min: info.minPoints ?? 0, fee: euro(info.bookingBalanceCents ?? 0), points: customer.points, left: euro(customer.balanceCents ?? 0) }) : b(language, "pointsShortLine", { min: info.minPoints ?? 0, points: customer.points })}{info.welcomePoints ? ` ${b(language, "pointsHowWelcome", { welcome: info.welcomePoints })}` : ""}</p>
    <div className="bk-member-actions">
      <MemberCode language={language} customer={customer} id="bookingMemberQr" />
      <button type="button" className="bk-text-button" id="bookingRefreshPoints" disabled={busy} onClick={() => void refresh()}><RefreshIcon />{b(language, "memberRefresh")}</button>
    </div>
  </section>;
}

/**
 * The booking's QR code, for the waiter to scan at the door (the POS reads
 * "ZYRES:" and the number, apps/pos-web/src/BookingScanner.tsx). Drawn as
 * SVG, black on white for any camera, by a library fetched only once there is
 * a booking to show.
 */
function useBookingQr(reference: string): string {
  return useQr(reference ? `ZYRES:${reference}` : "");
}

/** A QR code for `text` as an SVG data URL; "" while it is drawn, or for no text. */
function useQr(text: string): string {
  const [qr, setQr] = useState("");
  useEffect(() => {
    setQr("");
    if (!text) return;
    let current = true;
    void import("qrcode").then(({ default: QRCode }) =>
      QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } })
    ).then((svg) => {
      if (current) setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    }).catch(() => { /* The number is on the ticket to read out. */ });
    return () => { current = false; };
  }, [text]);
  return qr;
}

/** A calendar day+time as an ICS floating-local stamp "YYYYMMDDTHHMMSS", `addHours` later. */
function icsStamp(date: string, time: string, addHours: number): string {
  const when = new Date(`${date}T${time}:00Z`);
  when.setUTCHours(when.getUTCHours() + addHours);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${when.getUTCFullYear()}${pad(when.getUTCMonth() + 1)}${pad(when.getUTCDate())}T${pad(when.getUTCHours())}${pad(when.getUTCMinutes())}00`;
}

/** Commas, semicolons, backslashes and newlines are escaped in an ICS text value. */
function escapeIcs(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\r?\n/g, "\\n");
}

/**
 * The booking as an .ics event the guest adds to their own calendar. The time
 * is floating — no timezone — so a guest who read "19:00" keeps 19:00, as the
 * restaurant means it; the table is held two hours, the usual sitting.
 */
function bookingIcs(summary: string, location: string, description: string, date: string, time: string, reference: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//zhaoyun//booking//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${reference}@zhaoyun`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${icsStamp(date, time, 0)}`,
    `DTEND:${icsStamp(date, time, 2)}`,
    `SUMMARY:${escapeIcs(summary)}`,
    ...(location ? [`LOCATION:${escapeIcs(location)}`] : []),
    `DESCRIPTION:${escapeIcs(description)}`,
    "END:VEVENT", "END:VCALENDAR"
  ].join("\r\n");
}

function BookingDetails({ language, booking, held, info, customer, onChange, onAnother }: {
  language: BookingLanguage; booking: ApiGuestReservation; held: Held; info: ApiBookingInfo | null; customer: ApiCustomer | null;
  onChange: (booking: ApiGuestReservation) => void; onAnother: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const link = linkFor(held);

  // The booking saved to the guest's own calendar: a file their phone opens
  // into Apple/Google Calendar, for a reminder the restaurant need not send.
  function addToCalendar() {
    const summary = info?.restaurantName ? `${info.restaurantName} · ${b(language, "calendarTitle")}` : b(language, "calendarTitle");
    const description = [b(language, "partyOf", { n: booking.party }), booking.table ? b(language, "tableName", { table: booking.table }) : "", `${b(language, "reference")}: ${booking.reference}`].filter(Boolean).join(" · ");
    const ics = bookingIcs(summary, info?.restaurantName ?? "", description, booking.date, booking.time, booking.reference);
    const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `booking-${booking.reference}.ics`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function cancel() {
    if (!window.confirm(b(language, "cancelConfirm"))) return;
    setBusy(true);
    setError("");
    try {
      onChange((await api.cancelReservation(held.id, held.token)).reservation);
    } catch (failure) {
      setError(failure instanceof ApiError && failure.code === "TOO_LATE" ? b(language, "cannotCancel") : refusal(language, failure));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch { /* The link is on screen to copy by hand. */ }
  }

  const active = booking.status === "pending" || booking.status === "confirmed";
  const [flipped, setFlipped] = useState(false);
  const qr = useBookingQr(active ? booking.reference : "");
  return <section className="bk-card bk-booking" id="bookingDetails" data-status={booking.status}>
    <p className={`bk-status bk-status-${booking.status}`} id="bookingStatus">{booking.status === "cancelled" ? b(language, "cancelDone") : b(language, booking.status)}</p>
    {/* The time and the day first and large, as a ticket reads; the rest under
        it. ② Flip to reveal: a tap turns the ticket over to the booking number,
        large, to show at the door; another tap turns it back. */}
    <button type="button" className={`bk-when bk-pass ${flipped ? "flipped" : ""}`} id="bookingPass" aria-pressed={flipped}
      aria-label={flipped ? b(language, "backToTime") : b(language, "showPass")} onClick={() => setFlipped((value) => !value)}>
      <span className="bk-pass-inner">
        <span className="bk-pass-face bk-pass-front" aria-hidden={flipped}>
          <span className="bk-pass-stub">
            <strong>{booking.time}</strong>
            <span>{formatDay(language, booking.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span>
          </span>
          <small className="bk-pass-hint">{b(language, "showPass")} ↻</small>
        </span>
        <span className="bk-pass-face bk-pass-back" aria-hidden={!flipped}>
          {/* One white rectangle, like a boarding pass: the code large in the
              middle, the number and who under it, for the door to read or type. */}
          <span className="bk-pass-code">
            {qr && <img className="bk-pass-qr" id="bookingQr" src={qr} alt={b(language, "qrAlt", { reference: booking.reference })} width="240" height="240" />}
            <small>{b(language, "reference")}</small>
            <strong>{booking.reference}</strong>
            <span>{[b(language, "partyOf", { n: booking.party }), booking.table ? b(language, "tableName", { table: booking.table }) : "", booking.name].filter(Boolean).join(" · ")}</span>
          </span>
          <small className="bk-pass-hint">{b(language, "backToTime")} ↻</small>
        </span>
      </span>
    </button>
    <dl className="bk-summary">
      <div><dt>{b(language, "reference")}</dt><dd id="bookingReference">{booking.reference}</dd></div>
      <div><dt>{b(language, "party")}</dt><dd>{b(language, "partyOf", { n: booking.party })}</dd></div>
      {booking.diningType ? <div><dt>{b(language, "dining")}</dt><dd id="bookingDiningType">{booking.diningType.names[language]}</dd></div> : null}
      {booking.table ? <div><dt>{b(language, "yourTable")}</dt><dd id="bookingTable">{b(language, "tableName", { table: booking.table })}</dd></div> : null}
      <div><dt>{b(language, "name")}</dt><dd>{booking.name}</dd></div>
      {booking.notes ? <div><dt>{b(language, "notes")}</dt><dd>{booking.notes}</dd></div> : null}
      {/* What the booking cost, and what is left; a cancel says the points came back. */}
      {booking.feeCents && customer && (active || booking.status === "cancelled") ? <div><dt>{b(language, "balanceLabel")}</dt><dd id="bookingBalanceLeft">{b(language, active ? "balanceSpent" : "balanceBack", { amount: euro(booking.feeCents), left: euro(customer.balanceCents ?? 0) })}</dd></div> : null}
      {!booking.feeCents && info?.bookingPoints && customer && (active || booking.status === "cancelled") ? <div><dt>{b(language, "pointsLabel")}</dt><dd id="bookingPointsLeft">{b(language, active ? "pointsSpent" : "pointsBack", { n: info.bookingPoints, points: customer.points })}</dd></div> : null}
    </dl>
    {error ? <p className="bk-error" role="alert">{error}</p> : null}
    <div className="bk-actions">
      {active ? <button type="button" className="bk-secondary bk-add-cal" id="bookingAddCalendar" onClick={addToCalendar}><CalendarIcon />{b(language, "addToCalendar")}</button> : null}
      {active ? <button type="button" className="bk-secondary" id="bookingCopyLink" onClick={() => void copy()}>{copied ? b(language, "copied") : b(language, "copy")}</button> : null}
      {active && booking.cancellable !== false ? <button type="button" className="bk-danger" id="bookingCancel" disabled={busy} onClick={() => void cancel()}>{b(language, "cancel")}</button> : null}
      {active && booking.cancellable === false ? <p className="bk-muted">{b(language, "cannotCancel")}</p> : null}
      {info?.enabled ? <button type="button" className="bk-secondary" id="bookingAnother" onClick={onAnother}>{b(language, "another")}</button> : null}
    </div>
  </section>;
}
