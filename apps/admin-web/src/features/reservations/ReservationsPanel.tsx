import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError } from "@zhaoyun/api-client";
import type { AdminApi, ReservationList, StaffRole } from "@zhaoyun/api-client";
import type { ApiMailStatus, ApiReservation, ApiReservationSettings, ApiSettings, ReservationStatus, ReservationUpdateCommand } from "@zhaoyun/contracts";
import { useI18n } from "../../app/i18n";
import { downloadCsv } from "../../app/csv";
import type { AdminLanguage, CopyKey } from "../../app/i18n";
import { Drawer } from "../../components/Drawer";
import { askConfirm } from "../../components/Confirm";

interface Props {
  api: AdminApi;
  role: StaffRole | null;
  /** The manager's settings, for the rules; null for the floor staff. */
  settings: ApiSettings | null;
  notify: (message: string, kind?: "success" | "warning" | "error") => void;
  failed: (error: unknown) => void;
  onSaveSettings: (change: Partial<ApiSettings>, done: CopyKey) => Promise<void>;
  /** Changes on the floor, live: the list reloads when it moves. */
  liveTick: number;
  /** A booking the 今日 page pointed at: scroll to it and mark it, once. */
  focusReference?: string | null;
  onFocusDone?: () => void;
}

const DAY_MS = 86_400_000;
const DAY_LABELS: Record<AdminLanguage, string[]> = {
  zh: ["一", "二", "三", "四", "五", "六", "日"],
  en: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
  de: ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]
};
const LOCALES: Record<AdminLanguage, string> = { zh: "zh-CN", en: "en-GB", de: "de-AT" };
type SeatedTable = { table: string; seats: number };
const NEW_TIME = "19:00";
const NEW_PARTY = 2;
const ACTIVE: ReservationStatus[] = ["pending", "confirmed", "seated"];

function todayIn(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const statusKey = (status: ReservationStatus) => `resStatus_${status}` as CopyKey;

/** What can happen next to a booking, as the floor sees it. */
function nextSteps(status: ReservationStatus): Array<[ReservationStatus, CopyKey, string]> {
  switch (status) {
    case "pending": return [["confirmed", "resConfirm", "primary-action"], ["declined", "resDecline", "ghost-action"]];
    case "confirmed": return [["seated", "resSeat", "primary-action"], ["no_show", "resNoShow", "ghost-action"], ["cancelled", "resCancel", "ghost-action"]];
    case "seated": return [["completed", "resFinish", "ghost-action"]];
    // A finished visit stays finished: reopening it would throw off the day's counts and tables.
    case "completed": return [];
    default: return [["confirmed", "resReopen", "ghost-action"]];
  }
}

/**
 * Table bookings: the day's list for the floor — seat, finish, mark a
 * no-show, give a table — a booking taken by phone, and for the manager the
 * rules the booking page (/book.html) works to.
 */
export function ReservationsPanel({ api, role, settings, notify, failed, onSaveSettings, liveTick, focusReference = null, onFocusDone }: Props) {
  const { t, language } = useI18n();
  const timeZone = settings?.timeZone ?? "Europe/Vienna";
  const [day, setDay] = useState(() => todayIn(timeZone));
  const [list, setList] = useState<ReservationList | null>(null);
  const [busy, setBusy] = useState(false);
  // What the new booking asks for so far: its table list follows it.
  const [wanted, setWanted] = useState({ date: "", time: NEW_TIME, party: NEW_PARTY });
  const [created, setCreated] = useState(0);
  // The day's list for the floor, or the records across days.
  const [view, setView] = useState<"day" | "records">("day");

  const load = useCallback(async () => {
    try {
      setList(await api.reservations(day, day));
    } catch (error) { failed(error); }
  }, [api, day, failed]);

  useEffect(() => { void load(); }, [load, liveTick]);
  // The net under the live channel.
  useEffect(() => {
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  // Coming from 今日: bring that booking into view and mark it for a moment.
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!focusReference || !list) return;
    const row = document.querySelector(`.res-row[data-reference="${CSS.escape(focusReference)}"]`);
    if (row) {
      row.scrollIntoView({ block: "center", behavior: "smooth" });
      setFlash(focusReference);
      window.setTimeout(() => setFlash((current) => (current === focusReference ? null : current)), 2500);
    }
    onFocusDone?.();
  }, [focusReference, list, onFocusDone]);

  async function change(reservation: ApiReservation, command: ReservationUpdateCommand, done: CopyKey = "resSaved") {
    setBusy(true);
    try {
      await api.updateReservation(reservation.id, command);
      const targetTable = command.table ?? reservation.table;
      if (command.status === "seated" && targetTable) {
        await api.setTableOrdering(targetTable, true).catch(() => undefined);
      }
      notify(t(done));
      await load();
    } catch (error) {
      failed(error);
      // Someone else took the table, or moved the booking, while this page was open: show how it stands now.
      await load();
    } finally { setBusy(false); }
  }

  /** No-show and cancel (and bringing a closed booking back) are asked first: a stray tap would mark a guest absent. */
  async function step(reservation: ApiReservation, status: ReservationStatus) {
    const who = `${reservation.name} · ${reservation.time} · ${t("resPartyN", { n: reservation.party })}`;
    if (status === "no_show") {
      if (!await askConfirm({ message: t("resNoShowConfirm", { who }), details: [t("resNoShowCounts")], danger: true })) return;
    } else if (status === "completed") {
      if (!await askConfirm({ message: t("resFinishConfirm", { who }), details: [t("resFinishNote")] })) return;
    } else if (status === "cancelled") {
      if (!await askConfirm({ message: t("resCancelConfirm", { who }), danger: true })) return;
    } else if (status === "seated" && !reservation.table) {
      if (!await askConfirm({ message: t("resSeatNoTable", { who }), details: [t("resSeatNoTableNote")], confirmLabel: t("resSeatAnyway") })) return;
    } else if (status === "confirmed" && reservation.status !== "pending") {
      if (!await askConfirm({ message: t("resReopenConfirm", { who }) })) return;
    }
    await change(reservation, { status });
  }

  async function slotIsFull(date: string, time: string, party: number) {
    try {
      const { slots } = await api.reservationSlots(date, party);
      const slot = slots.find((entry) => entry.time === time);
      return slot ? !slot.available : false;
    } catch { return false; }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    // The counter may take a walk-in without a contact, but a booking made ahead needs a way to reach the guest.
    if (!text("phone") && !text("email")) { notify(t("resContactNeeded"), "error"); return; }
    // A full slot may still be filled by the counter (a regular, a walk-in), but never by accident.
    if (await slotIsFull(text("date"), text("time"), Number(text("party")))
      && !await askConfirm({ message: t("resSlotFullConfirm", { time: text("time") }) })) return;
    setBusy(true);
    try {
      const { reservation } = await api.createReservation({
        date: text("date"), time: text("time"), party: Number(text("party")), name: text("name"),
        ...(text("phone") ? { phone: text("phone") } : {}), ...(text("email") ? { email: text("email") } : {}), ...(text("notes") ? { notes: text("notes") } : {}), ...(text("table") ? { table: text("table") } : {})
      });
      notify(t("resCreated"));
      form.reset();
      setWanted({ date: "", time: NEW_TIME, party: NEW_PARTY });
      setCreated((count) => count + 1);
      if (reservation.date !== day) setDay(reservation.date); else await load();
    } catch (error) { failed(error); } finally { setBusy(false); }
  }

  const reservations = list?.reservations ?? [];
  const holding = reservations.filter((reservation) => ACTIVE.includes(reservation.status));
  const guests = holding.reduce((total, reservation) => total + reservation.party, 0);
  const dayLabel = new Intl.DateTimeFormat(LOCALES[language], { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  const rules = settings?.reservations;
  const duration = list?.durationMinutes ?? rules?.durationMinutes ?? 120;
  const newDate = day < todayIn(timeZone) ? todayIn(timeZone) : day;

  return <section id="reservationsPanel" className="admin-panel active"><div className="settings-page">
    <div className="list-head">
      <div>
        <h1>{t("resTitle")}</h1>
      </div>
    </div>

    {rules && !rules.enabled && <p className="admin-banner res-off" role="note">{t("resOff")}</p>}

    <div className="res-views" role="tablist">
      {(["day", "records"] as const).map((key) => <button key={key} type="button" role="tab" aria-selected={view === key} className={view === key ? "on" : ""} onClick={() => setView(key)}>{t(key === "day" ? "resViewDay" : "resViewRecords")}</button>)}
    </div>

    {view === "records" ? <ReservationRecords api={api} role={role} notify={notify} timeZone={timeZone} failed={failed} liveTick={liveTick} /> : <>
    <div className="res-day">
      <div className="res-day-nav">
        <button type="button" className="ghost-action" aria-label={t("resPrev")} onClick={() => setDay(shift(day, -1))}>‹</button>
        <button type="button" className={`ghost-action ${day === todayIn(timeZone) ? "on" : ""}`} aria-pressed={day === todayIn(timeZone)} onClick={() => setDay(todayIn(timeZone))}>{t("resToday")}</button>
        <button type="button" className="ghost-action" aria-label={t("resNext")} onClick={() => setDay(shift(day, 1))}>›</button>
        <input type="date" aria-label={t("reportDate")} value={day} onChange={(event) => { if (event.target.value) setDay(event.target.value); }} />
      </div>
      <p className="res-summary"><strong>{dayLabel}</strong> · <span id="resSummary">{t("resSummary", { count: holding.length, guests })}</span></p>
    </div>

    {!reservations.length ? <div className="admin-empty">{t("resEmpty")}</div> : <div className="res-list">
      {reservations.map((reservation) => <article key={reservation.id} className={`res-row ${ACTIVE.includes(reservation.status) ? "" : "res-done"} ${flash === reservation.reference ? "res-flash" : ""}`} data-status={reservation.status} data-reference={reservation.reference}>
        <div className="res-when"><b>{reservation.time}</b><small>{reservation.reference}</small></div>
        <div className="res-who">
          <strong>{reservation.name || "—"} <span className="res-party">· {reservation.party} 👤</span>{reservation.customerId && <span className="res-member-badge">★ {t("resMember")}</span>}</strong>
          <span className="res-contact">
            {reservation.phone && <a href={`tel:${reservation.phone.replace(/[^+\d]/g, "")}`}>{reservation.phone}</a>}
            {reservation.email && <a href={`mailto:${reservation.email}`}>{reservation.email}</a>}
            {reservation.accountEmail && reservation.accountEmail !== reservation.email && <span title={t("resAccount")}>👤 {reservation.accountEmail}</span>}
          </span>
          {(reservation.guestNoShows ?? 0) > 0 && <em className="res-warn">{t("resNoShows", { n: reservation.guestNoShows ?? 0 })}</em>}
          {reservation.diningType && <em className="res-dining-tag">{reservation.diningType.names[language]}</em>}
          {reservation.notes && <em className="res-notes">{reservation.notes}</em>}
        </div>
        <div className="res-state">
          <span className={`res-pill res-pill-${reservation.status}`}>{t(statusKey(reservation.status))}</span>
          <small>{t(reservation.source === "online" ? "resOnline" : "resByStaff")}</small>
        </div>
        <div className="res-controls">
          <TablePicker reservation={reservation} day={reservations} seats={rules?.tables ?? []} duration={duration} busy={busy} onPick={(table) => void change(reservation, { table })} />
          <div className="res-actions">
            {nextSteps(reservation.status).map(([status, label, className]) => <button key={status} type="button" className={className} data-action={status} disabled={busy} onClick={() => void step(reservation, status)}>{t(label)}</button>)}
          </div>
        </div>
      </article>)}
    </div>}

    <details className="settings-card settings-section res-new">
      <summary><h2>{t("resNew")}</h2></summary>
      <form className="editor-form settings-body" id="resNewForm" onSubmit={(event) => void create(event)}>
        <div className="field-grid three">
          <label><span>{t("reportDate")}</span><input name="date" type="date" required min={todayIn(timeZone)} defaultValue={newDate} key={day} onChange={(event) => { const date = event.target.value; setWanted((now) => ({ ...now, date })); }} /></label>
          <label><span>{t("resTime")}</span><input name="time" type="time" required step={300} defaultValue={NEW_TIME} onChange={(event) => { const time = event.target.value; setWanted((now) => ({ ...now, time })); }} /></label>
          <label><span>{t("resParty")}</span><input name="party" type="number" min={1} max={100} required defaultValue={NEW_PARTY} onChange={(event) => { const party = Number(event.target.value); setWanted((now) => ({ ...now, party })); }} /></label>
        </div>
        <div className="field-grid">
          <label><span>{t("resName")}</span><input name="name" required maxLength={80} /></label>
          <label><span>{t("resPhone")}</span><input name="phone" type="tel" maxLength={30} /></label>
        </div>
        <div className="field-grid">
          <label><span>{t("resEmail")}</span><input name="email" type="email" maxLength={254} /></label>
          <p className="settings-hint">{t("resContactNeeded")}</p>
        </div>
        <div className="field-grid">
          <label><span>{t("resNotes")}</span><input name="notes" maxLength={500} /></label>
          <NewBookingTable key={created} api={api} seats={rules?.tables ?? []} duration={duration} shown={{ day, reservations }} wanted={{ ...wanted, date: wanted.date || newDate }} />
        </div>
        <button type="submit" className="primary-action" disabled={busy}>{t("resCreate")}</button>
      </form>
    </details>
    </>}

    {role === "manager" && <MailCard api={api} notify={notify} failed={failed} />}

    {role === "manager" && rules && <ReservationRules rules={rules} onSave={(reservations) => onSaveSettings({ reservations }, "resSettingsSaved")} notify={notify}
      onImportTables={async () => {
        try {
          // The floor's own tables (not the takeaways), in the waiters' order.
          return (await api.tableOverview()).tables.map((table) => table.table).filter((table) => !/^TA-/i.test(table));
        } catch (error) {
          failed(error);
          return [];
        }
      }} />}
  </div></section>;
}

const MANUAL = "__manual__";
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** The room's tables for one booking: free and big enough, and the rest with what stands in the way. */
function tableChoices(seats: SeatedTable[], day: ApiReservation[], booking: { id?: string; time: string; party: number }, duration: number) {
  const start = minutesOf(booking.time);
  const takenAt = new Map<string, string>();
  for (const other of day) {
    if (other.id === booking.id || !other.table || !ACTIVE.includes(other.status)) continue;
    if (Math.abs(minutesOf(other.time) - start) < duration) takenAt.set(other.table, other.time);
  }
  const fits = seats.filter((entry) => entry.seats >= booking.party && !takenAt.has(entry.table));
  return { fits, others: seats.filter((entry) => !fits.includes(entry)), takenAt };
}

function TableOptions({ fits, others, takenAt, current }: ReturnType<typeof tableChoices> & { current: string }) {
  const { t } = useI18n();
  return <>
    {fits.length > 0 && <optgroup label={t("resTableFits")}>
      {fits.map((entry) => <option key={entry.table} value={entry.table}>{entry.table} · {t("resSeatsShort", { n: entry.seats })}</option>)}
    </optgroup>}
    {others.length > 0 && <optgroup label={t("resTableOther")}>
      {others.map((entry) => <option key={entry.table} value={entry.table} disabled={takenAt.has(entry.table) && entry.table !== current}>
        {entry.table} · {t("resSeatsShort", { n: entry.seats })} · {takenAt.has(entry.table) ? t("resTableTaken", { time: takenAt.get(entry.table)! }) : t("resTableSmall")}
      </option>)}
    </optgroup>}
  </>;
}

/**
 * The table of a booking being taken by phone: the same list as on the day's
 * bookings, for the date, time and party typed so far.
 */
function NewBookingTable({ api, seats, duration, shown, wanted }: {
  api: AdminApi;
  seats: SeatedTable[];
  duration: number;
  /** The day on screen, already loaded. */
  shown: { day: string; reservations: ApiReservation[] };
  wanted: { date: string; time: string; party: number };
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState("");
  const [other, setOther] = useState<{ day: string; reservations: ApiReservation[] } | null>(null);
  const listed = seats.length > 0;
  const elsewhere = listed && wanted.date !== shown.day ? wanted.date : "";
  useEffect(() => {
    if (!elsewhere) return;
    let stale = false;
    // Without that day's bookings the list still shows; the server refuses a table that is taken.
    api.reservations(elsewhere, elsewhere).then(({ reservations }) => { if (!stale) setOther({ day: elsewhere, reservations }); }, () => undefined);
    return () => { stale = true; };
  }, [api, elsewhere]);

  if (!listed || picked === MANUAL) return <label><span>{t("resTable")}</span><input name="table" maxLength={8} autoFocus={listed} /></label>;
  const bookings = elsewhere ? (other?.day === elsewhere ? other.reservations : []) : shown.reservations;
  const choices = tableChoices(seats, bookings, wanted, duration);
  // Moved to a time when the table is taken: the choice is dropped where it can be seen, not at saving.
  const value = choices.takenAt.has(picked) ? "" : picked;
  return <label><span>{t("resTable")}</span>
    <select name="table" value={value} onChange={(event) => setPicked(event.target.value)}>
      <option value="">{t("resTableUnset")}</option>
      <TableOptions {...choices} current={value} />
      <option value={MANUAL}>{t("resTableManual")}</option>
    </select>
  </label>;
}

/**
 * The table of one booking. With the room's tables known (the manager's
 * settings) it is a list of the tables that are free for the booking's time
 * and big enough for the party — the floor never has to count seats or look
 * for a clash. Tables that are too small or already booked stay listed under
 * them (a regular may be moved to a bigger table); a spare table that is not
 * on the list is typed in. Without the list (floor staff) it is a plain box.
 */
function TablePicker({ reservation, day, seats, duration, busy, onPick }: {
  reservation: ApiReservation;
  day: ApiReservation[];
  seats: SeatedTable[];
  duration: number;
  busy: boolean;
  onPick: (table: string) => void;
}) {
  const { t } = useI18n();
  const [typing, setTyping] = useState(false);
  const current = reservation.table ?? "";
  const box = <form className="res-table" onSubmit={(event) => {
    event.preventDefault();
    const table = String(new FormData(event.currentTarget).get("table") ?? "").trim();
    if (table !== current) onPick(table);
  }}>
    <label><span>{t("resTable")}</span><input name="table" maxLength={8} autoFocus={typing} defaultValue={current} key={`${reservation.id}-${current}`} onBlur={(event) => event.currentTarget.form?.requestSubmit()} /></label>
  </form>;
  if (!seats.length || typing) return box;

  const choices = tableChoices(seats, day, reservation, duration);
  const known = new Set(seats.map((entry) => entry.table));
  return <div className="res-table"><label><span>{t("resTable")}</span>
    <select value={current} disabled={busy} aria-label={t("resTable")} onChange={(event) => {
      if (event.target.value === MANUAL) setTyping(true);
      else onPick(event.target.value);
    }}>
      <option value="">{t("resTableUnset")}</option>
      {current && !known.has(current) && <option value={current}>{current}</option>}
      <TableOptions {...choices} current={current} />
      <option value={MANUAL}>{t("resTableManual")}</option>
    </select>
  </label></div>;
}

/**
 * The booking records: every booking over a run of days, found by its number,
 * the guest's name, phone or email, by status; each one's record to read or
 * print, and the lot as CSV.
 */
function ReservationRecords({ api, role, notify, timeZone, failed, liveTick }: { api: AdminApi; role: StaffRole | null; notify: Props["notify"]; timeZone: string; failed: (error: unknown) => void; liveTick: number }) {
  const { t, language } = useI18n();
  const today = todayIn(timeZone);
  const [filter, setFilter] = useState({ from: shift(today, -30), to: shift(today, 60), q: "", status: "" });
  const [list, setList] = useState<ReservationList | null>(null);
  const [open, setOpen] = useState<ApiReservation | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api.reservations(filter.from, filter.to, { q: filter.q, status: filter.status }));
    } catch (error) { failed(error); }
  }, [api, filter, failed]);
  useEffect(() => { void load(); }, [load, liveTick]);

  /** For a guest who asks for their data to go: rare and final, so it sits in the record, not among the floor's buttons. */
  async function erase(reservation: ApiReservation) {
    if (!await askConfirm({ message: t("resDeleteConfirm"), danger: true })) return;
    try {
      await api.deleteReservation(reservation.id);
      notify(t("resDeleted"));
      setOpen(null);
      await load();
    } catch (error) { failed(error); }
  }

  const stamp = (iso: string) => new Intl.DateTimeFormat(LOCALES[language], { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
  const records = list?.reservations ?? [];
  const exportCsv = () => downloadCsv(`reservations_${filter.from}_${filter.to}.csv`, [
    [t("resReference"), t("reportDate"), t("resTime"), t("resParty"), t("resTable"), t("resName"), t("resPhone"), t("resEmail"), t("resAccount"), t("resSource"), t("resStatusCol"), t("resDiningCol"), t("resNotes"), t("resCreatedAt")],
    ...records.map((record) => [record.reference, record.date, record.time, record.party, record.table ?? "", record.name, record.phone, record.email, record.accountEmail ?? "", record.source, t(statusKey(record.status)), record.diningType?.names[language] ?? "", record.notes, record.createdAt])
  ]);

  function print() {
    document.documentElement.classList.add("res-printing");
    const done = () => { document.documentElement.classList.remove("res-printing"); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
  }

  return <div className="res-records" id="resRecords">
    <form className="report-dates res-filter" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      setFilter({ from: String(data.get("from")), to: String(data.get("to")), q: String(data.get("q") ?? "").trim(), status: String(data.get("status") ?? "") });
    }}>
      <label><span>{t("reportFrom")}</span><input name="from" type="date" required defaultValue={filter.from} /></label>
      <label><span>{t("reportTo")}</span><input name="to" type="date" required defaultValue={filter.to} /></label>
      <label className="res-search"><span>{t("resSearch")}</span><input name="q" type="search" maxLength={64} defaultValue={filter.q} id="resSearch" /></label>
      <label><span>{t("resStatusCol")}</span><select name="status" defaultValue={filter.status} id="resStatusFilter">
        <option value="">{t("resAllStatuses")}</option>
        <option value="active">{t("resActiveOnly")}</option>
        {(["pending", "confirmed", "seated", "completed", "cancelled", "declined", "no_show"] as ReservationStatus[]).map((status) => <option key={status} value={status}>{t(statusKey(status))}</option>)}
      </select></label>
      <div className="filter-actions">
        <button type="submit" className="ghost-action">{t("resShow")}</button>
        <button type="button" className="ghost-action" disabled={!records.length} onClick={exportCsv}>⬇ {t("resExport")}</button>
      </div>
    </form>
    <p className="res-summary">{t("resRecordsCount", { count: records.length })}</p>
    {!records.length ? <div className="admin-empty">{t("resEmpty")}</div> : <div className="res-table-wrap"><table className="report-table res-records-table">
      <thead><tr><th>{t("resReference")}</th><th>{t("reportDate")}</th><th>{t("resTime")}</th><th>{t("resParty")}</th><th>{t("resTable")}</th><th>{t("resName")}</th><th>{t("resPhone")}</th><th>{t("resSource")}</th><th>{t("resStatusCol")}</th><th /></tr></thead>
      <tbody>{records.map((record) => <tr key={record.id} data-reference={record.reference} className={open?.id === record.id ? "picked" : ""} onClick={() => setOpen(record)}>
        <td className="res-ref">{record.reference}</td><td>{record.date}</td><td>{record.time}</td><td>{record.party}</td><td>{record.table ?? "—"}</td>
        <td>{record.name || "—"}{(record.guestNoShows ?? 0) > 0 ? <em className="res-warn"> ⚠{record.guestNoShows}</em> : null}</td>
        <td>{record.phone || "—"}</td><td>{t(record.source === "online" ? "resOnline" : "resByStaff")}</td>
        <td><span className={`res-pill res-pill-${record.status}`}>{t(statusKey(record.status))}</span></td>
        <td><button type="button" className="ghost-action" onClick={() => setOpen(record)}>{t("resDetail")}</button></td>
      </tr>)}</tbody>
    </table></div>}

    {open && <Drawer label={t("resDetail")} onClose={() => setOpen(null)}
      title={<><b>{open.name || open.reference}</b><span className={`res-pill res-pill-${open.status}`}>{t(statusKey(open.status))}</span></>}
      footer={<div className="board-actions"><button type="button" className="primary-action" onClick={print}>{t("resPrint")}</button>{role === "manager" && <button type="button" className="ghost-action danger" onClick={() => void erase(open)}>{t("resDelete")}</button>}</div>}>
      <article className="res-print" id="resRecord">
        <h2>{t("resDetail")} · {open.reference}</h2>
        <dl>
          <dt>{t("reportDate")}</dt><dd>{open.date} {open.time}</dd>
          <dt>{t("resParty")}</dt><dd>{open.party}</dd>
          <dt>{t("resTable")}</dt><dd>{open.table ?? "—"}</dd>
          <dt>{t("resStatusCol")}</dt><dd>{t(statusKey(open.status))}</dd>
          <dt>{t("resName")}</dt><dd>{open.name || "—"}</dd>
          <dt>{t("resPhone")}</dt><dd>{open.phone || "—"}</dd>
          <dt>{t("resEmail")}</dt><dd>{open.email || "—"}</dd>
          <dt>{t("resAccount")}</dt><dd>{open.accountEmail ?? "—"}{(open.guestNoShows ?? 0) > 0 ? ` · ${t("resNoShows", { n: open.guestNoShows ?? 0 })}` : ""}</dd>
          <dt>{t("resSource")}</dt><dd>{t(open.source === "online" ? "resOnline" : "resByStaff")}</dd>
          <dt>{t("resDiningCol")}</dt><dd>{open.diningType?.names[language] ?? "—"}</dd>
          <dt>{t("resNotes")}</dt><dd>{open.notes || "—"}</dd>
          <dt>{t("resCreatedAt")}</dt><dd>{stamp(open.createdAt)}</dd>
          <dt>{t("resUpdatedAt")}</dt><dd>{stamp(open.updatedAt)}</dd>
        </dl>
      </article>
    </Drawer>}
  </div>;
}

/** The manager's rules for the booking page. Nothing is saved until "save". */

/**
 * The guests' email codes (shared/mail.mjs): on once Brevo is set up, and a
 * test email the owner sends themselves to see it arrive.
 */
function MailCard({ api, notify, failed }: { api: AdminApi; notify: Props["notify"]; failed: Props["failed"] }) {
  const { t, language } = useI18n();
  const [status, setStatus] = useState<ApiMailStatus | null>(null);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.mailStatus().then(setStatus).catch(() => setStatus(null)); }, [api]);
  if (!status) return null;
  async function sendTest(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.sendTestMail(to.trim(), language);
      notify(t("mailTestSent"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) notify(t("mailTestWait"), "error");
      else if (error instanceof ApiError && error.code === "MAIL_FAILED") {
        const brevo = Number(error.details.brevoStatus ?? 0);
        const key = ([0, 400, 401, 402, 403, 429].includes(brevo) ? `mailFail${brevo}` : "mailFailOther") as CopyKey;
        // No Brevo answer at all (status 0): just say the network failed.
        notify(brevo === 0 ? t(key) : t("mailTestFailed", { reason: t(key), status: String(brevo), detail: String(error.details.brevoDetail ?? "") }), "error");
      } else failed(error);
    } finally {
      setBusy(false);
    }
  }
  return <details className="settings-card settings-section" id="mailCard">
    <summary><h2>{t("mailTitle")}</h2><span className={status.smtpKey ? "settings-summary settings-warning" : "settings-summary"}>{t(status.smtpKey ? "mailKeyWrong" : status.configured ? "orderingOn" : "orderingOff")}</span></summary>
    <div className="settings-body editor-form">
      {status.smtpKey ? null : <p className={status.configured ? "settings-hint" : "settings-warning"} id="mailStatus">
        {!status.configured ? t("mailOff") : status.provider === "outbox" ? t("mailOutbox") : t("mailOn", { sender: status.sender ?? "" })}
      </p>}
      {status.smtpKey ? <p className="settings-warning" id="mailKeyWarning">{t("mailSmtpKey")}</p> : null}
      {status.configured ? <form className="res-inline" onSubmit={(event) => void sendTest(event)}>
        <label><span>{t("mailTestTo")}</span><input type="email" required maxLength={254} value={to} onChange={(event) => setTo(event.target.value)} /></label>
        <button type="submit" className="ghost-action" disabled={busy || !to.trim()}>{t("mailTestSend")}</button>
      </form> : null}
    </div>
  </details>;
}

function ReservationRules({ rules, onSave, notify, onImportTables }: { rules: ApiReservationSettings; onSave: (rules: ApiReservationSettings) => Promise<void>; notify: Props["notify"]; onImportTables: () => Promise<string[]> }) {
  const { t, language } = useI18n();
  const [draft, setDraft] = useState<ApiReservationSettings>(rules);
  const [closedDay, setClosedDay] = useState("");
  useEffect(() => { setDraft(rules); }, [rules]);
  const set = <K extends keyof ApiReservationSettings>(key: K, value: ApiReservationSettings[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const setPeriod = (index: number, change: Partial<ApiReservationSettings["hours"][number]>) =>
    set("hours", draft.hours.map((period, at) => (at === index ? { ...period, ...change } : period)));
  const link = `${location.origin}${location.pathname.replace(/[^/]*$/, "")}book.html`;
  const hoursOk = draft.hours.every((period) => period.days.length && period.from < period.to);
  const tablesOk = draft.tables.every((entry) => /^[A-Z0-9][A-Z0-9-]{0,7}$/.test(entry.table) && entry.seats >= 1 && entry.seats <= 50)
    && new Set(draft.tables.map((entry) => entry.table)).size === draft.tables.length;
  const diningOk = draft.diningTypes.every((type) => Object.values(type.names).some((name) => name.trim()));
  const valid = hoursOk && tablesOk && diningOk;
  const setDining = (index: number, change: Partial<ApiReservationSettings["diningTypes"][number]>) =>
    set("diningTypes", draft.diningTypes.map((item, at) => (at === index ? { ...item, ...change } : item)));
  const moveDining = (index: number, by: number) => {
    const next = [...draft.diningTypes];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(index + by, 0, moved);
    set("diningTypes", next);
  };

  return <details className="settings-card settings-section res-rules" open={!rules.enabled}>
    <summary><h2>{t("resSettings")}</h2><span className="settings-summary">{t(rules.enabled ? "orderingOn" : "orderingOff")}</span></summary>
    <div className="settings-body editor-form">
    <label className="settings-switch"><input type="checkbox" id="resEnabled" checked={draft.enabled} onChange={(event) => set("enabled", event.target.checked)} /><span>{t("resEnabled")}</span></label>
    <label className="settings-switch"><input type="checkbox" checked={draft.autoConfirm} onChange={(event) => set("autoConfirm", event.target.checked)} /><span>{t("resAutoConfirm")}</span></label>

    <div className="field-grid three">
      <label><span>{t("resCapacity")}</span><input type="number" id="resCapacity" min={1} max={2000} value={draft.capacity} onChange={(event) => set("capacity", Number(event.target.value))} /></label>
      <label><span>{t("resDuration")}</span><input type="number" min={30} max={360} step={15} value={draft.durationMinutes} onChange={(event) => set("durationMinutes", Number(event.target.value))} /></label>
      <label><span>{t("resInterval")}</span><select value={draft.intervalMinutes} onChange={(event) => set("intervalMinutes", Number(event.target.value) as 15 | 30 | 60)}>
        {[15, 30, 60].map((minutes) => <option key={minutes} value={minutes}>{t("resMinutes", { n: minutes })}</option>)}
      </select></label>
      <label><span>{t("resLeadTime")}</span><input type="number" min={0} max={10080} step={15} value={draft.leadMinutes} onChange={(event) => set("leadMinutes", Number(event.target.value))} /></label>
      <label><span>{t("resDaysAhead")}</span><input type="number" min={1} max={365} value={draft.daysAhead} onChange={(event) => set("daysAhead", Number(event.target.value))} /></label>
    </div>

    <p className="settings-label">{t("resHold")}</p>
    <div className="field-grid three">
      <label><span>{t("resHoldBefore")}</span><input type="number" id="resHoldBefore" min={0} max={720} step={5} value={draft.holdBeforeMinutes} onChange={(event) => set("holdBeforeMinutes", Number(event.target.value))} /></label>
      <label><span>{t("resReleaseAfter")}</span><input type="number" id="resReleaseAfter" min={0} max={720} step={5} value={draft.releaseAfterMinutes} onChange={(event) => set("releaseAfterMinutes", Number(event.target.value))} /></label>
    </div>
    <p className="settings-hint">{t("resHoldHint", { before: draft.holdBeforeMinutes, after: draft.releaseAfterMinutes })}</p>

    <p className="settings-label">{t("resLimits")}</p>
    <div className="field-grid three">
      <label><span>{t("resMaxActive")}</span><input type="number" id="resMaxActive" min={1} max={20} value={draft.maxActivePerGuest} onChange={(event) => set("maxActivePerGuest", Number(event.target.value))} /></label>
      <label><span>{t("resMaxPerDay")}</span><input type="number" min={1} max={10} value={draft.maxPerDayPerGuest} onChange={(event) => set("maxPerDayPerGuest", Number(event.target.value))} /></label>
      <label><span>{t("resNoShowLimit")}</span><input type="number" min={0} max={20} value={draft.noShowLimit} onChange={(event) => set("noShowLimit", Number(event.target.value))} /></label>
    </div>

    <p className="settings-label">{t("resMembership")}</p>
    <div className="field-grid three">
      <label><span>{t("resSignupPoints")}</span><input type="number" id="resSignupPoints" min={0} max={100000} value={draft.signupPoints} onChange={(event) => set("signupPoints", Number(event.target.value))} /></label>
      <label><span>{t("resBookingPoints")}</span><input type="number" id="resBookingPoints" min={0} max={100000} value={draft.bookingPoints} onChange={(event) => set("bookingPoints", Number(event.target.value))} /></label>
      <label><span>{t("resMinPoints")}</span><input type="number" id="resMinPoints" min={0} max={100000} value={draft.minPoints} onChange={(event) => set("minPoints", Number(event.target.value))} /></label>
      <label><span>{t("resWelcomePoints")}</span><input type="number" id="resWelcomePoints" min={0} max={100000} value={draft.welcomePoints} onChange={(event) => set("welcomePoints", Number(event.target.value))} /></label>
      <label><span>{t("resNoShowPoints")}</span><input type="number" id="resNoShowPoints" min={0} max={100000} value={draft.noShowPoints} onChange={(event) => set("noShowPoints", Number(event.target.value))} /></label>
      <label><span>{t("resNoShowAfter")}</span><input type="number" id="resNoShowAfter" min={0} max={720} step={5} value={draft.noShowAfterMinutes} onChange={(event) => set("noShowAfterMinutes", Number(event.target.value))} /></label>
    </div>
    {/* What a guest sees, in one line, and the guard against made-up numbers. */}
    <p className="settings-hint" id="resPointsSummary">{t("resPointsSummary", { signup: draft.signupPoints, booking: draft.bookingPoints, bookings: draft.bookingPoints ? Math.floor(draft.signupPoints / draft.bookingPoints) : 0 })}</p>

    <p className="settings-label">{t("resHours")}</p>
    {draft.hours.map((period, index) => <div className="res-period" key={index}>
      <div className="schedule-days" role="group">{[1, 2, 3, 4, 5, 6, 7].map((weekday) => <button key={weekday} type="button" className={period.days.includes(weekday) ? "on" : ""} aria-pressed={period.days.includes(weekday)}
        onClick={() => setPeriod(index, { days: period.days.includes(weekday) ? period.days.filter((item) => item !== weekday) : [...period.days, weekday].sort((a, b) => a - b) })}>{DAY_LABELS[language][weekday - 1]}</button>)}</div>
      <input type="time" step={900} value={period.from} aria-label={t("scheduleFrom")} onChange={(event) => setPeriod(index, { from: event.target.value })} />
      <span>–</span>
      <input type="time" step={900} value={period.to} aria-label={t("scheduleTo")} onChange={(event) => setPeriod(index, { to: event.target.value })} />
      <button type="button" className="ghost-action danger" onClick={() => set("hours", draft.hours.filter((_, at) => at !== index))}>{t("resRemove")}</button>
    </div>)}
    <button type="button" className="ghost-action" disabled={draft.hours.length >= 14} onClick={() => set("hours", [...draft.hours, { days: [1, 2, 3, 4, 5, 6, 7], from: "17:30", to: "21:00" }])}>+ {t("resAddPeriod")}</button>

    <p className="settings-label">{t("resClosedDates")}</p>
    <div className="res-closed">
      {draft.closedDates.map((date) => <button key={date} type="button" className="ghost-action" onClick={() => set("closedDates", draft.closedDates.filter((item) => item !== date))}>{date} ×</button>)}
      <input type="date" value={closedDay} onChange={(event) => setClosedDay(event.target.value)} />
      <button type="button" className="ghost-action" disabled={!closedDay} onClick={() => { set("closedDates", [...new Set([...draft.closedDates, closedDay])].sort()); setClosedDay(""); }}>{t("resAddClosed")}</button>
    </div>

    <p className="settings-label">{t("resTables")}</p>
    <div className="res-tables" id="resTables">
      {draft.tables.map((entry, index) => <div className="res-table-row" key={index}>
        <label><span>{t("resTable")}</span><input maxLength={8} value={entry.table} onChange={(event) => set("tables", draft.tables.map((item, at) => (at === index ? { ...item, table: event.target.value.toUpperCase() } : item)))} /></label>
        <label><span>{t("resSeats")}</span><input type="number" min={1} max={50} value={entry.seats} onChange={(event) => set("tables", draft.tables.map((item, at) => (at === index ? { ...item, seats: Number(event.target.value) } : item)))} /></label>
        <button type="button" className="ghost-action danger" onClick={() => set("tables", draft.tables.filter((_, at) => at !== index))}>{t("resRemove")}</button>
        {draft.diningTypes.length > 0 && <span className="res-meals" role="group" aria-label={t("resDining")}>
          {draft.diningTypes.map((type) => {
            const on = entry.dining?.includes(type.id) ?? false;
            return <button key={type.id} type="button" aria-pressed={on} data-meal={type.id} className={`res-meal ${on ? "active" : ""}`}
              onClick={() => set("tables", draft.tables.map((item, at) => {
                if (at !== index) return item;
                const next = on ? (item.dining ?? []).filter((id) => id !== type.id) : [...(item.dining ?? []), type.id];
                const { dining: _old, ...rest } = item;
                return next.length ? { ...rest, dining: next } : rest;
              }))}>{type.names[language] || type.names.zh || type.id}</button>;
          })}
        </span>}
      </div>)}
    </div>
    <div className="res-closed">
      <button type="button" className="ghost-action" disabled={draft.tables.length >= 200} onClick={() => set("tables", [...draft.tables, { table: "", seats: 4 }])}>+ {t("resAddTable")}</button>
      <button type="button" className="ghost-action" id="resImportTables" onClick={() => void onImportTables().then((numbers) => {
        const known = new Set(draft.tables.map((entry) => entry.table));
        set("tables", [...draft.tables, ...numbers.filter((number) => !known.has(number)).map((number) => ({ table: number, seats: 4 }))].slice(0, 200));
      })}>{t("resImportTables")}</button>
    </div>

    <p className="settings-label">{t("resDining")}</p>
    <div className="res-dining" id="resDining">
      {draft.diningTypes.map((type, index) => <div className="res-dining-row" key={type.id} data-dining={type.id}>
        <label className="settings-switch" title={t("resDiningOn")}><input type="checkbox" checked={type.enabled} aria-label={t("resDiningOn")} onChange={(event) => setDining(index, { enabled: event.target.checked })} /></label>
        {(["zh", "de", "en"] as const).map((code) => <input key={code} maxLength={24} value={type.names[code]} placeholder={{ zh: "中文", de: "Deutsch", en: "English" }[code]} aria-label={code}
          onChange={(event) => setDining(index, { names: { ...type.names, [code]: event.target.value } })} />)}
        <span className="res-dining-ctl">
          <button type="button" className="ghost-action" aria-label={t("resDiningUp")} disabled={index === 0} onClick={() => moveDining(index, -1)}>↑</button>
          <button type="button" className="ghost-action" aria-label={t("resDiningDown")} disabled={index === draft.diningTypes.length - 1} onClick={() => moveDining(index, 1)}>↓</button>
          <button type="button" className="ghost-action danger" aria-label={t("resRemove")} onClick={() => set("diningTypes", draft.diningTypes.filter((_, at) => at !== index))}>×</button>
        </span>
      </div>)}
    </div>
    <div className="res-closed">
      <button type="button" className="ghost-action" disabled={draft.diningTypes.length >= 12} onClick={() => set("diningTypes", [...draft.diningTypes, { id: `type-${Math.random().toString(36).slice(2, 8)}`, enabled: true, names: { zh: "", de: "", en: "" } }])}>+ {t("resDiningAdd")}</button>
    </div>
    <p className="settings-hint">{t("resDiningHint")}</p>
    {draft.diningTypes.some((type) => Object.values(type.names).some((name) => !name.trim()) && Object.values(type.names).some((name) => name.trim())) && <p className="settings-warning" id="resDiningFallback">{t("resDiningFallback")}</p>}

    <label className="res-note-field"><span>{t("resNote")}</span><input maxLength={300} value={draft.note} placeholder={t("resNotePlaceholder")} onChange={(event) => set("note", event.target.value)} /></label>

    <p className="settings-label">{t("resLink")}</p>
    <div className="res-link">
      <input readOnly value={link} id="resLink" onFocus={(event) => event.target.select()} />
      <button type="button" className="ghost-action" onClick={() => void navigator.clipboard?.writeText(link).then(() => notify(t("resCopied")), () => undefined)}>{t("resCopyLink")}</button>
    </div>

    {!hoursOk && <p className="settings-warning" role="alert">{t("resRulesFixHours")}</p>}
    {!tablesOk && <p className="settings-warning" role="alert">{t("resRulesFixTables")}</p>}
    {!diningOk && <p className="settings-warning" role="alert">{t("resDiningFix")}</p>}
    <button type="button" className="primary-action" id="resSaveRules" disabled={!valid} onClick={() => void onSave(draft)}>{t("resSaveSettings")}</button>
    </div>
  </details>;
}
