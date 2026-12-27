import { useCallback, useEffect, useRef, useState } from "react";
import { askConfirm } from "./Confirm";
import type { FormEvent } from "react";
import { ApiError } from "@zhaoyun/api-client";
import type { TableOverview } from "@zhaoyun/api-client";
import type { ApiDeliveryOrder, ApiGuestApproval, ApiPrintJob, ApiReservation, ApiServiceRequest, HeldTable, PosClaim, ReservationUpdateCommand } from "@zhaoyun/contracts";
import { api, useLiveReload } from "./App";
import type { Pos, Screen } from "./App";
import type { PosKey } from "./i18n";
import { DeliveryOrders } from "./Delivery";
import { BookingScanner } from "./BookingScanner";
import type { Scanned } from "./BookingScanner";
import { playAlertChime, useFloorAlerts } from "./sound";

const TAKEAWAY = /^TA-/i;
/** The poll under the live channel: quick while it is down, slow while it is up. */
const REFRESH_MS = 8000;
const REFRESH_LIVE_MS = 30_000;

/**
 * Opens a table on this device: locked to it (shared/pos.mjs) until it is
 * closed or left alone. Held by another device, it says who has it; the
 * manager may take it over.
 */
export async function openTable(pos: Pos, table: string, go: (screen: Screen) => void, claims: PosClaim[] = []) {
  try {
    await api.claim(table);
    go({ name: "order", table: table.toUpperCase() });
  } catch (error) {
    // A booking holds this table: only a manager opens it over the hold (and a
    // manager's own claim never lands here, since the server lets them through).
    if ((error as { code?: string })?.code === "TABLE_RESERVED") {
      const at = (error as { details?: { reservedFor?: string } })?.details?.reservedFor ?? "";
      return pos.notify(pos.t("reservedHeld", { table: table.toUpperCase(), time: at }), "error");
    }
    const held = (error as { status?: number })?.status === 409;
    // Locked to the device that has it open: a waiter is told whose it is; the manager may take it over.
    if (!held) return pos.failed(error);
    const holderOf = (list: PosClaim[]) => list.find((claim) => claim.table === table.toUpperCase())?.staffName;
    // A number typed in may be one the floor on screen did not know was taken yet.
    const holder = holderOf(claims) ?? holderOf(await api.floor().then((floor) => floor.claims, () => [])) ?? "?";
    if (pos.staff.role !== "manager" || !(await askConfirm({ message: pos.t("forceConfirm", { name: holder }), danger: true }))) {
      return pos.notify(pos.t("claimedBy", { table: table.toUpperCase(), name: holder }), "error");
    }
    try {
      await api.release(table, true);
      await api.claim(table);
      go({ name: "order", table: table.toUpperCase() });
    } catch (failure) { pos.failed(failure); }
  }
}

/** Tickets given up on this long ago are the manager's to look into, not the floor's. */
const FAILED_PRINT_WINDOW_MS = 12 * 60 * 60 * 1000;
const STATION_KEYS: Record<string, PosKey> = { kitchen: "stationKitchen", bar: "stationBar", sushi: "stationSushi", front: "stationFront" };

/** Why a ticket did not print, in words, from what the print bridge said. */
function printReason(error: string | null): PosKey {
  const text = error ?? "";
  if (text.includes("paper-out")) return "printWhyPaperOut";
  if (text.includes("cover-open")) return "printWhyCoverOpen";
  if (/offline|error/.test(text) && !/timed out|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH/.test(text)) return "printWhyOffline";
  if (text.startsWith("No enabled network printer")) return "printWhyNone";
  return "printWhyUnreachable";
}

/**
 * The tickets that did not print, where the waiters look: a kitchen that never
 * got an order is the one failure a restaurant cannot absorb quietly. Each
 * can be sent again once the paper is in.
 */
function FailedPrints({ pos }: { pos: Pos }) {
  const { t } = pos;
  const [jobs, setJobs] = useState<ApiPrintJob[]>([]);
  const load = useCallback(async () => {
    try {
      const since = Date.now() - FAILED_PRINT_WINDOW_MS;
      setJobs((await api.failedPrints()).jobs.filter((job) => Date.parse(job.updatedAt ?? job.createdAt) >= since));
    } catch { /* The floor says what went wrong with the floor; this waits for the next round. */ }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_LIVE_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  useLiveReload(pos, (event) => event.type === "floor.changed", () => void load());

  async function retry(job: ApiPrintJob) {
    try {
      await api.retryPrint(job.id);
      pos.notify(t("printRetried"));
      await load();
    } catch (error) { pos.failed(error); }
  }

  if (!jobs.length) return null;
  const tableOf = (job: ApiPrintJob) => String((job.payload as { table?: string; receipt?: { table?: string } }).table ?? (job.payload as { receipt?: { table?: string } }).receipt?.table ?? "");
  return <section className="pos-print-failed" role="alert">
    <h2>⚠ {t("printFailed", { count: jobs.length })}</h2>
    <ul>{jobs.map((job) => <li key={job.id}>
      <span><b>{t(STATION_KEYS[job.printerRole] ?? "stationFront")}{tableOf(job) ? ` · ${tableOf(job)}` : ""}</b><small>{t(printReason(job.error))}</small></span>
      <button type="button" onClick={() => void retry(job)}>{t("printRetry")}</button>
    </li>)}</ul>
  </section>;
}

const CALL_KEYS: Record<string, PosKey> = { waiter: "callWaiter", pay: "callPay", bill: "callPay", water: "callWater", utensils: "callUtensils", napkin: "callNapkin", takeaway: "callTakeaway", clear: "callClear" };

/**
 * Guests calling from their table's menu, oldest first, on every waiter's
 * floor at once. Whoever goes deals with it, and it is gone from all of them.
 */
function ServiceCalls({ pos, requests, onDone, onOpen }: { pos: Pos; requests: ApiServiceRequest[]; onDone: () => void; onOpen: (table: string) => void }) {
  const { t } = pos;
  if (!requests.length) return null;
  async function claim(items: ApiServiceRequest[]) {
    try {
      await Promise.all(items.filter((req) => req.status === "open").map((req) => api.acknowledgeServiceRequest(req.id)));
      onDone();
    } catch (error) { pos.failed(error); }
  }
  async function done(items: ApiServiceRequest[]) {
    try {
      await Promise.all(items.map((req) => api.finishServiceRequest(req.id)));
      onDone();
    } catch (error) { pos.failed(error); }
  }
  const minutes = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  const byTable = new Map<string, ApiServiceRequest[]>();
  for (const req of requests) {
    const key = req.table.toUpperCase();
    byTable.set(key, [...(byTable.get(key) ?? []), req]);
  }
  const groups = [...byTable.values()].map((items) => {
    const oldest = items.reduce((min, req) => (Date.parse(req.createdAt) < Date.parse(min.createdAt) ? req : min), items[0]!);
    const wait = minutes(oldest.createdAt);
    const urgent = wait >= 2 || items.some((req) => req.type === "bill");
    const claimed = items.every((req) => req.status === "acknowledged");
    return { table: items[0]!.table, items, oldest, wait, urgent, claimed };
  }).sort((a, b) => Number(b.urgent) - Number(a.urgent) || Date.parse(a.oldest.createdAt) - Date.parse(b.oldest.createdAt));

  return <section className="pos-calls" role="alert" aria-label={t("calls")}>
    <h2>{t("calls")}</h2>
    <ul>{groups.map((group) => {
      const labels = [...new Set(group.items.map((req) => (CALL_KEYS[req.type] ? t(CALL_KEYS[req.type]!) : req.type)))].join("、");
      return <li key={group.table} data-call={group.oldest.id} className={group.urgent ? "urgent" : ""}>
        <span><span className="pos-call-line"><b><button type="button" className="pos-task-table" onClick={() => onOpen(group.table)}>{t("table", { table: group.table })}</button></b> · {labels}</span><small>{t("minutesAgo", { n: group.wait })}{group.claimed ? ` · ${t("callClaimed")}` : ""}</small></span>
        <div className="pos-calls-actions">
          {!group.claimed && <button type="button" className="secondary" onClick={() => void claim(group.items)}>{t("callClaim")}</button>}
          <button type="button" onClick={() => void done(group.items)}>{t("callDone")}</button>
        </div>
      </li>;
    })}</ul>
  </section>;
}

/**
 * Guests' large orders waiting for a waiter (shared/guest-approval.mjs): not
 * in the kitchen yet. Confirming places the order as the guest sent it;
 * turning it down means it never becomes one. Needs the network: a tablet
 * that is offline says so and the order stays waiting for the next try.
 */
function GuestApprovals({ pos, approvals, onDone, onOpen }: { pos: Pos; approvals: ApiGuestApproval[]; onDone: () => void; onOpen: (table: string) => void }) {
  const { t, money } = pos;
  const [busy, setBusy] = useState("");
  if (!approvals.length) return null;
  async function approve(approval: ApiGuestApproval) {
    if (busy) return;
    setBusy(approval.id);
    try {
      await api.approveGuestOrder(approval.id);
      pos.notify(t("approvalSent"));
      onDone();
    } catch (error) { pos.failed(error); onDone(); } finally { setBusy(""); }
  }
  async function reject(approval: ApiGuestApproval) {
    if (busy || !(await askConfirm({ message: t("approvalRejectAsk", { table: approval.table || t("approvalPickup") }), danger: true }))) return;
    setBusy(approval.id);
    try {
      await api.rejectGuestOrder(approval.id);
      pos.notify(t("approvalRejected"));
      onDone();
    } catch (error) { pos.failed(error); onDone(); } finally { setBusy(""); }
  }
  const minutes = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return <section className="pos-calls pos-approvals" role="alert" aria-label={t("approvals")}>
    <h2>{t("approvals")}</h2>
    <ul>{approvals.map((approval) => <li key={approval.id} data-approval={approval.id} className={minutes(approval.createdAt) >= 2 ? "urgent" : ""}>
      <span>
        <span className="pos-call-line"><b>{approval.table
          ? <button type="button" className="pos-task-table" onClick={() => onOpen(approval.table)}>{t("table", { table: approval.table })}</button>
          : t("approvalPickup")}</b>{approval.guestName ? ` · ${approval.guestName}` : ""} · {money(approval.totalCents)}</span>
        <small className="pos-approval-why">{approval.reason === "dish"
          ? t("approvalWhyDish", { dish: approval.detail.dish ?? "", qty: approval.detail.quantity ?? 0, limit: approval.detail.limit ?? 0 })
          : t("approvalWhyTable", { total: money(approval.detail.tableTotalCents ?? approval.totalCents), max: money(approval.detail.limitCents ?? 0) })}</small>
        <small className="pos-approval-items">{approval.items.map((item) => `${item.quantity}× ${item.name}`).join("、")}{approval.note ? ` · ${approval.note}` : ""}</small>
        <small>{t("minutesAgo", { n: minutes(approval.createdAt) })}</small>
      </span>
      <div className="pos-calls-actions">
        <button type="button" className="secondary" disabled={busy === approval.id} onClick={() => void reject(approval)}>{t("approvalReject")}</button>
        <button type="button" disabled={busy === approval.id} onClick={() => void approve(approval)}>{t("approvalApprove")}</button>
      </div>
    </li>)}</ul>
  </section>;
}

/** A booking changed by the floor; false when it could not be (said already). */
async function changeBooking(pos: Pos, booking: ApiReservation, command: ReservationUpdateCommand, onDone: () => void): Promise<boolean> {
  try {
    await api.updateReservation(booking.id, command);
    onDone();
    return true;
  } catch (error) {
    pos.failed(error);
    return false;
  }
}

/**
 * A code read at the door. A booking's: today's booking with that number is
 * seated — at the table they picked straight away, or, with no table yet, the
 * waiter is shown the free tables to seat them at (`onNeedTable`). A member's:
 * their first visit's points, if they never had them, so they can book from then on.
 */
async function scanned(pos: Pos, code: Scanned, bookings: ApiReservation[], onDone: () => void, onNeedTable: (booking: ApiReservation) => void) {
  const { t } = pos;
  if (code.kind === "member" || code.kind === "memberToken") {
    try {
      const visit = code.kind === "member" ? await api.memberVisit(code.id) : await api.memberVisitByCode(code.code);
      const name = visit.customer.name || visit.customer.email;
      pos.notify(visit.granted
        ? t("memberWelcome", { name, points: visit.welcomePoints, total: visit.customer.points })
        : t("memberAlready", { name, total: visit.customer.points }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) pos.notify(t(code.kind === "memberToken" ? "memberCodeExpired" : "memberUnknown"), "error");
      else pos.failed(error);
    }
    return;
  }
  const { reference } = code;
  const booking = bookings.find((entry) => entry.reference.toUpperCase() === reference);
  if (!booking) return pos.notify(t("scanNotToday", { reference }), "error");
  if (booking.status === "seated") return pos.notify(t("scanAlready", { name: booking.name }), "error");
  if (booking.status !== "confirmed" && booking.status !== "pending") return pos.notify(t("scanCancelled", { reference }), "error");
  if (booking.table) {
    if (await changeBooking(pos, booking, { status: "seated", table: booking.table }, onDone)) {
      pos.notify(t("checkedIn", { name: booking.name, party: booking.party, table: t("table", { table: booking.table }) }));
    }
    return;
  }
  onNeedTable(booking);
}

/**
 * Today's bookings still to come or at the table: who, how many, when, and
 * where they sit. Seating one asks for the table; the console has the rest.
 */
function TodayBookings({ pos, bookings, onDone, onSeat }: { pos: Pos; bookings: ApiReservation[]; onDone: () => void; onSeat: (booking: ApiReservation) => void }) {
  const { t } = pos;
  const [open, setOpen] = useState<string | null>(null);
  if (!bookings.length) return null;
  const change = (booking: ApiReservation, command: ReservationUpdateCommand) => changeBooking(pos, booking, command, onDone);
  // The count is the ones still to seat, as on the tab and in the strip; those already seated follow, muted, to be finished.
  const waiting = bookings.filter((booking) => booking.status !== "seated");
  const ordered = [...waiting, ...bookings.filter((booking) => booking.status === "seated")];
  const guests = waiting.reduce((total, booking) => total + booking.party, 0);
  return <section className="pos-bookings" aria-label={t("bookingsTitle")}>
    <h2>{t("bookings", { count: waiting.length, guests })}</h2>
    <ul>{ordered.map((booking) => <li key={booking.id} data-booking={booking.reference} data-status={booking.status}>
      <button type="button" className="pos-booking-main" aria-expanded={open === booking.id} onClick={() => setOpen(open === booking.id ? null : booking.id)}>
        <span className="pos-booking-line"><b>{booking.time}</b> · {booking.name} · <span className="pos-nowrap">{booking.party} 👤</span>{booking.table ? ` · ${t("table", { table: booking.table })}` : ""}{booking.diningType ? ` · ${booking.diningType.names[pos.language as "zh" | "de" | "en"] ?? booking.diningType.names.zh}` : ""}
          {booking.status !== "confirmed" && <em>{t(booking.status === "seated" ? "bookingSeated" : "bookingPending")}</em>}</span>
        {booking.notes && open !== booking.id && <small className="pos-booking-note">📝 {booking.notes}</small>}
        {open === booking.id && <small className="pos-booking-detail">
          {booking.phone && <span>{t("bookingPhone")} {booking.phone}</span>}
          <span>#{booking.reference}</span>
          {booking.notes && <span>📝 {booking.notes}</span>}
        </small>}
      </button>
      <div className="pos-booking-actions">
        {booking.status === "seated"
          ? <button type="button" onClick={() => void change(booking, { status: "completed" })}>{t("bookingFinish")}</button>
          : <>
            <button type="button" onClick={() => onSeat(booking)}>{t("bookingSeat")}</button>
            <button type="button" className="pos-quiet" onClick={() => void change(booking, { status: "no_show" })}>{t("bookingNoShow")}</button>
          </>}
        {booking.phone && open === booking.id && <a className="pos-quiet pos-booking-call" href={`tel:${booking.phone.replace(/[^+\d]/g, "")}`}>{t("bookingCall")}</a>}
      </div>
    </li>)}</ul>
  </section>;
}

/**
 * 安排桌号: where to seat a booking — the free tables to tap (the one they
 * booked, if any and still free, is marked and first), instead of typing a
 * number blind. "Seat now" seats them with the table left for later.
 */
function SeatDialog({ pos, booking, tables, onSeat, onCancel }: { pos: Pos; booking: ApiReservation; tables: TableOverview[]; onSeat: (table: string) => void; onCancel: () => void }) {
  const { t } = pos;
  const [other, setOther] = useState("");
  const booked = booking.table ? booking.table.toUpperCase() : "";
  const room = tables.filter((entry) => !TAKEAWAY.test(entry.table));
  const free = room.filter((entry) => entry.state === "free");
  // The booked table first (if still free), then the rest of the free tables.
  const ordered = [...free.filter((entry) => entry.table.toUpperCase() === booked), ...free.filter((entry) => entry.table.toUpperCase() !== booked)];
  return <div className="pos-modal" role="dialog" aria-label={t("seatTitle", { name: booking.name, party: booking.party })}>
    <div className="pos-card pos-move">
      <h2>{t("seatTitle", { name: booking.name, party: booking.party })}</h2>
      {ordered.length
        ? <div className="pos-move-grid">{ordered.map((entry) => <button key={entry.table} type="button" className={entry.table.toUpperCase() === booked ? "pos-seat-booked" : ""} onClick={() => onSeat(entry.table)}>
          {entry.table}{entry.table.toUpperCase() === booked && <small>{t("seatBooked")}</small>}
        </button>)}</div>
        : <p className="pos-muted">{t("moveNoFree")}</p>}
      <form className="pos-move-other" onSubmit={(event) => { event.preventDefault(); if (other.trim()) onSeat(other); }}>
        <input value={other} maxLength={8} autoCapitalize="characters" placeholder={t("moveOther")} aria-label={t("moveOther")} onChange={(event) => setOther(event.target.value)} />
        <button type="submit" disabled={!other.trim()}>{t("bookingSeat")}</button>
      </form>
      <div className="pos-modal-actions">
        <button type="button" onClick={onCancel}>{t("cancel")}</button>
        <button type="button" onClick={() => onSeat("")}>{t("seatNoTable")}</button>
      </div>
    </div>
  </div>;
}

/** The room: every table and what is open on it, and the takeaways waiting. */
export function Floor({ pos, go, view = "tables" }: { pos: Pos; go: (screen: Screen) => void; view?: "tables" | "tasks" }) {
  const { t, money } = pos;
  const [tables, setTables] = useState<TableOverview[]>([]);
  const [claims, setClaims] = useState<PosClaim[]>([]);
  const [requests, setRequests] = useState<ApiServiceRequest[]>([]);
  const [approvals, setApprovals] = useState<ApiGuestApproval[]>([]);
  const [bookings, setBookings] = useState<ApiReservation[]>([]);
  const [delivery, setDelivery] = useState<ApiDeliveryOrder[]>([]);
  // Tables a booking is holding right now (reserved, waiting for the guest).
  const [held, setHeld] = useState<HeldTable[]>([]);
  // The camera at the door: a booking's code or a member's.
  const [scanning, setScanning] = useState(false);
  // A booking being seated: the free-table picker is open for it.
  const [seating, setSeating] = useState<ApiReservation | null>(null);
  const [tableFilter, setTableFilter] = useState<"all" | "seated" | "attention">("all");
  const [zoneFilter, setZoneFilter] = useState<string>("all");
  // This device: the tables it has open are its own, every other device's are locked to it.
  const [deviceId, setDeviceId] = useState("");
  // The first floor load is the baseline for "new booking" — nothing rings before it.
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const floor = await api.floor();
      setTables(floor.tables);
      setClaims(floor.claims);
      setDeviceId(floor.deviceId ?? "");
      setRequests(floor.requests ?? []);
      setApprovals(floor.approvals ?? []);
      setBookings(floor.reservations ?? []);
      setHeld(floor.held ?? []);
      setDelivery(floor.delivery ?? []);
      setLoaded(true);
    } catch (error) { pos.failed(error); }
  }, [pos.failed]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), pos.live ? REFRESH_LIVE_MS : REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load, pos.live]);
  useLiveReload(pos, (event) => event.type !== "catalog.changed" && event.type !== "print.queued", () => void load());
  useFloorAlerts(requests, tables, pos.language);
  // A new booking while the floor is open: a chime and a line, once.
  const seenBookings = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const todo = bookings.filter((booking) => booking.status === "confirmed" || booking.status === "pending");
    if (seenBookings.current) {
      const fresh = todo.filter((booking) => !seenBookings.current!.has(booking.id));
      if (fresh.length) {
        playAlertChime();
        if (view === "tables") pos.notify(t("bookingNew", { time: fresh[0]!.time, name: fresh[0]!.name, party: fresh[0]!.party }));
      }
    }
    seenBookings.current = new Set(todo.map((booking) => booking.id));
  }, [bookings, loaded]);

  // A guest's large order waiting: a chime and a line, once each, from the second load on.
  const seenApprovals = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    if (seenApprovals.current) {
      const fresh = approvals.filter((approval) => !seenApprovals.current!.has(approval.id));
      if (fresh.length) {
        playAlertChime(true);
        if (view === "tables") pos.notify(t("approvalNew", { table: fresh[0]!.table || t("approvalPickup") }));
      }
    }
    seenApprovals.current = new Set(approvals.map((approval) => approval.id));
  }, [approvals, loaded]);

  const claimOf = (table: string) => claims.find((claim) => claim.table === table.toUpperCase());
  // Open work for the 任务 tab: unclaimed-or-claimed call groups (one per table) and bookings still to seat.
  const taskCount = new Set(requests.map((request) => request.table.toUpperCase())).size
    + bookings.filter((booking) => booking.status === "confirmed" || booking.status === "pending").length
    + approvals.length;
  const callGroups = new Set(requests.map((request) => request.table.toUpperCase())).size;
  const bookingsToSeat = taskCount - callGroups - approvals.length;
  // The tab strip sticks under the (variable-height) header: tell the CSS how tall it is.
  useEffect(() => {
    const head = document.querySelector<HTMLElement>(".pos-head");
    if (!head) return undefined;
    const set = () => document.documentElement.style.setProperty("--pos-head-h", `${head.offsetHeight}px`);
    set();
    window.addEventListener("resize", set);
    return () => window.removeEventListener("resize", set);
  }, [view]);
  // Tables held by a booking right now (locked to walk-ins and the floor): shown
  // with a lock, and the time the table is reserved for.
  const heldAt = new Map<string, string>();
  for (const entry of held) heldAt.set(entry.table.toUpperCase(), entry.time);
  const room = tables.filter((table) => !TAKEAWAY.test(table.table));
  const takeaways = tables.filter((table) => TAKEAWAY.test(table.table) && table.state !== "free");
  const zoneOf = (name: string) => {
    const trimmed = name.trim().toUpperCase();
    const match = /^([A-Z]+)\d/.exec(trimmed);
    if (match) return match[1]!;
    if (/^\d+$/.test(trimmed)) return "#";
    return trimmed.slice(0, 1) || "#";
  };
  const zones = [...new Set(room.map((table) => zoneOf(table.table)))].sort((a, b) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
  const activeZone = zoneFilter !== "all" && zones.includes(zoneFilter) ? zoneFilter : "all";
  const isAttention = (table: TableOverview) => {
    const code = table.table.toUpperCase();
    return table.state === "locked" || heldAt.has(code);
  };
  const seatedRoom = room.filter((table) => table.state !== "free");
  const seatedTotalCents = seatedRoom.reduce((sum, table) => sum + Math.round(table.total * 100), 0);
  const attentionRoom = room.filter(isAttention);
  const stateRoom = tableFilter === "seated" ? seatedRoom : tableFilter === "attention" ? attentionRoom : room;
  const shownRoom = activeZone === "all" ? stateRoom : stateRoom.filter((table) => zoneOf(table.table) === activeZone);

  async function newTakeaway() {
    try {
      const { table, pickupNo } = await api.takeaway();
      go({ name: "order", table, pickupNo });
    } catch (error) { pos.failed(error); }
  }

  /** Seat the booking at the chosen table (empty = seat now, table later). */
  async function doSeat(booking: ApiReservation, table: string) {
    const chosen = table.trim().toUpperCase();
    if (await changeBooking(pos, booking, { status: "seated", table: chosen }, () => void load())) {
      pos.notify(chosen
        ? t("checkedIn", { name: booking.name, party: booking.party, table: t("table", { table: chosen }) })
        : t("checkedInNoTable", { name: booking.name, party: booking.party }));
    }
    setSeating(null);
  }

  function openTyped(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const table = String(new FormData(event.currentTarget).get("table") || "").trim().toUpperCase();
    if (table) void openTable(pos, table, go, claims);
  }

  const tile = (table: TableOverview) => {
    const claim = claimOf(table.table);
    const mine = claim && (deviceId ? claim.deviceId === deviceId : claim.staffId === pos.staff.id);
    // A collaborative table (多人同桌) is open to every device, so it is never
    // "busy" — any waiter may tap it to join and work it alongside the others.
    const busy = claim && !mine && !claim.shared;
    // Held by a booking now: the floor cannot open it (only a manager can).
    const reservedAt = !claim && table.state === "free" ? heldAt.get(table.table.toUpperCase()) : undefined;
    return <button key={table.table} type="button" data-table={table.table}
      className={`pos-table ${table.state} ${busy ? "claimed" : ""} ${reservedAt ? "reserved" : ""} ${claim?.shared ? "shared" : ""}`}
      title={busy ? t("claimedBy", { table: table.table, name: claim.staffName ?? "?" }) : reservedAt ? t("reservedHeld", { table: table.table, time: reservedAt }) : undefined}
      onClick={() => void openTable(pos, table.table, go, claims)}>
      <b>{busy && <i className="pos-lock" aria-label={t("lockedHere")}>🔒</i>}{table.table}</b>
      <span>{table.total > 0 ? money(Math.round(table.total * 100)) : t(table.state === "locked" ? "lockedByGuest" : "free")}</span>
      {claim?.shared && <em className="pos-qr-badge pos-shared-badge">{t("sharedBadge")}</em>}
      {busy && <small>{t("openOn", { name: claim.staffName ?? "?" })}</small>}
      {table.orderingUntil && <em className="pos-qr-badge">{t("qrBadge")}</em>}
      {reservedAt && <em className="pos-qr-badge pos-held-badge">{t("heldBadge", { time: reservedAt })}</em>}
      {table.orders.some((order) => order.channel === "pickup") && <em className="pos-qr-badge">{t("pickupBadge")}</em>}
    </button>;
  };

  const tabs = <nav className="pos-tabs" aria-label={t("tabsLabel")}>
    <button type="button" className={view === "tables" ? "on" : ""} aria-current={view === "tables" ? "page" : undefined} onClick={() => go({ name: "floor" })}>{t("tabTables")}</button>
    <button type="button" id="posTabTasks" className={view === "tasks" ? "on" : ""} aria-current={view === "tasks" ? "page" : undefined} onClick={() => go({ name: "tasks" })}>
      {t("tabTasks")}{taskCount > 0 && <i className="pos-tab-count" aria-label={t("tasksOpen", { count: taskCount })}>{taskCount > 99 ? "99+" : taskCount}</i>}
    </button>
  </nav>;

  if (view === "tasks") return <section className="pos-floor pos-tasks">
    <div className="pos-tasks-bar">
      {tabs}
      <div className="pos-tasks-stats">
        <span>{t("statCalls")} <b>{callGroups > 99 ? "99+" : callGroups}</b></span>
        <span>{t("statApprovals")} <b>{approvals.length > 99 ? "99+" : approvals.length}</b></span>
        <span>{t("statBookings")} <b>{bookingsToSeat > 99 ? "99+" : bookingsToSeat}</b></span>
        <button type="button" className="pos-scan-open" id="posScanBooking" onClick={() => setScanning(true)}>{t("scanBooking")}</button>
      </div>
    </div>
    {requests.length === 0 && bookings.length === 0 && approvals.length === 0 && <p className="pos-muted pos-tasks-empty">{t("tasksEmpty")}</p>}
    <GuestApprovals pos={pos} approvals={approvals} onDone={() => void load()} onOpen={(table) => void openTable(pos, table, go, claims)} />
    <ServiceCalls pos={pos} requests={requests} onDone={() => void load()} onOpen={(table) => void openTable(pos, table, go, claims)} />
    <TodayBookings pos={pos} bookings={bookings} onDone={() => void load()} onSeat={setSeating} />
    {scanning && <BookingScanner pos={pos} bookings={bookings} onFound={(code) => { setScanning(false); void scanned(pos, code, bookings, () => void load(), setSeating); }} onClose={() => setScanning(false)} />}
    {seating && <SeatDialog pos={pos} booking={seating} tables={tables} onCancel={() => setSeating(null)} onSeat={(table) => void doSeat(seating, table)} />}
  </section>;

  return <section className="pos-floor">
    {tabs}
    <FailedPrints pos={pos} />
    <DeliveryOrders pos={pos} orders={delivery} onDone={() => void load()} />
    <div className="pos-floor-bar">
      <form onSubmit={openTyped} className="pos-open-table">
        <input name="table" placeholder={t("openTable")} aria-label={t("openTable")} maxLength={8} autoCapitalize="characters" />
        <button type="submit">{t("open")}</button>
      </form>
      <button type="button" className="pos-topup-open" onClick={() => go({ name: "topup" })}>{t("topUp")}</button>
      <button type="button" className="pos-records-open" onClick={() => go({ name: "records" })}>{t("records")}</button>
      <button type="button" className="pos-primary" onClick={() => void newTakeaway()}>{t("newTakeaway")}</button>
    </div>
    <div className="pos-floor-head">
      <h2>{t("tables")}{seatedRoom.length > 0 && <small className="pos-floor-summary">{t("floorSeatedSum", { count: seatedRoom.length, amount: money(seatedTotalCents) })}</small>}</h2>
      <div className="pos-floor-filters" role="group" aria-label={t("tables")}>
        <button type="button" className={tableFilter === "all" ? "on" : ""} aria-pressed={tableFilter === "all"} onClick={() => setTableFilter("all")}>{t("filterAll")} ({room.length})</button>
        <button type="button" className={tableFilter === "seated" ? "on" : ""} aria-pressed={tableFilter === "seated"} onClick={() => setTableFilter("seated")}>{t("filterSeated")} ({seatedRoom.length})</button>
        <button type="button" className={tableFilter === "attention" ? "on" : ""} aria-pressed={tableFilter === "attention"} onClick={() => setTableFilter("attention")}>{t("filterAttention")} ({attentionRoom.length})</button>
      </div>
    </div>
    {zones.length > 1 && <div className="pos-floor-zones" role="group" aria-label={t("tables")}>
      <button type="button" className={activeZone === "all" ? "on" : ""} aria-pressed={activeZone === "all"} onClick={() => setZoneFilter("all")}>{t("filterAll")} ({stateRoom.length})</button>
      {zones.map((zone) => {
        const count = stateRoom.filter((table) => zoneOf(table.table) === zone).length;
        if (!count) return null;
        const label = zone === "#"
          ? (pos.language === "zh" ? "数字区" : pos.language === "de" ? "Nummern" : "Numbers")
          : (pos.language === "zh" ? `${zone}区` : pos.language === "de" ? `Bereich ${zone}` : `Zone ${zone}`);
        return <button key={zone} type="button" className={activeZone === zone ? "on" : ""} aria-pressed={activeZone === zone} onClick={() => setZoneFilter(zone)}>{label} ({count})</button>;
      })}
    </div>}
    <div className="pos-table-grid">{shownRoom.map(tile)}</div>
    {takeaways.length > 0 && <>
      <h2>{t("takeaways")}</h2>
      <div className="pos-table-grid">{takeaways.map(tile)}</div>
    </>}
  </section>;
}
