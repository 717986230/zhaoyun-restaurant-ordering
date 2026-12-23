/**
 * Table reservations: what the owner allows, which times a guest may pick,
 * and whether a time still has room.
 *
 * A reservation is kept as the restaurant's own calendar day and wall-clock
 * time ("2026-10-03", "19:30"), never as a UTC instant: a booking for half
 * past seven is half past seven in Vienna whatever the clocks do in between,
 * and the day's list is one lookup by date. "Now" is read in the restaurant's
 * time zone (settings.timeZone).
 *
 * Room is counted in guests, not tables: every booking holds its seats for
 * `durationMinutes`, and a time has room while the most guests seated at any
 * moment of the new booking's stay, the new party included, stays within
 * `capacity`. Which table they get is the floor's decision on the day.
 *
 * Nothing here may import `node:` anything, so it runs unchanged on Workers.
 */
import { normalizeSchedule } from "../src/schedule.js";
import { checkMobile } from "./phone.mjs";

export const RESERVATION_INTERVALS = [15, 30, 60];
export const RESERVATION_STATUSES = ["pending", "confirmed", "seated", "completed", "cancelled", "declined", "no_show"];
/** The bookings that hold seats. */
export const ACTIVE_RESERVATION_STATUSES = ["pending", "confirmed", "seated"];
/**
 * How far back a guest's own list of bookings reaches. The details of a
 * booking (name, phone, email, note) are kept: the restaurant keeps its guests'
 * records (2026-10); an account removed on request takes its own with it.
 */
export const RESERVATION_RETENTION_DAYS = 30;
export const MAX_RESERVATION_HOURS = 14;
export const MAX_CLOSED_DATES = 200;

export const MAX_DINING_TYPES = 12;
const DINING_ID = /^[a-z0-9][a-z0-9-]{0,23}$/;
/** Shipped off: the booking page changes only once the owner switches one on. */
export const DEFAULT_DINING_TYPES = [
  { id: "a-la-carte", enabled: false, names: { zh: "点餐", de: "À la carte", en: "À la carte" } },
  { id: "hotpot", enabled: false, names: { zh: "火锅", de: "Hot Pot", en: "Hot pot" } },
  { id: "buffet", enabled: false, names: { zh: "自助餐", de: "Buffet", en: "Buffet" } },
  { id: "bbq", enabled: false, names: { zh: "烧烤", de: "BBQ", en: "BBQ" } }
];

export const RESERVATION_DEFAULTS = {
  enabled: false,
  hours: [
    { days: [1, 2, 3, 4, 5, 6, 7], from: "11:30", to: "14:00" },
    { days: [1, 2, 3, 4, 5, 6, 7], from: "17:30", to: "21:00" }
  ],
  intervalMinutes: 30,
  durationMinutes: 120,
  capacity: 40,
  maxParty: 8,
  leadMinutes: 60,
  daysAhead: 60,
  autoConfirm: true,
  closedDates: [],
  note: "",
  // The tables a guest may pick online, with their seats. Empty: the guest
  // books seats and the floor picks the table on the day (`capacity`).
  tables: [],
  // Against bookings made to be broken: per guest account (and per phone
  // number, so a second account does not get round it), how many bookings
  // still to come at once and how many on one day; and how many no-shows
  // (in NO_SHOW_WINDOW_DAYS) before the guest has to call instead. 0: no limit.
  maxActivePerGuest: 2,
  maxPerDayPerGuest: 1,
  noShowLimit: 2,
  // Booking is for members, paid in points (shared/customer.mjs): signing up
  // after scanning a table's code brings `signupPoints`, once; each booking
  // costs `bookingPoints` (back if it is cancelled or declined); a booking not
  // kept costs `noShowPoints` more — marked by the floor, or by itself once
  // `noShowAfterMinutes` past its time without the guest checked in (0: only
  // the floor marks it). `minPoints`: a balance a guest must hold to book at
  // all, besides the booking's cost; `welcomePoints`: for the first paid visit,
  // once. 0 points: off.
  minPoints: 0,
  welcomePoints: 0,
  signupPoints: 20,
  bookingPoints: 5,
  noShowPoints: 5,
  noShowAfterMinutes: 30,
  // A booking with a table assigned holds that table on the floor: from
  // `holdBeforeMinutes` before its time, no walk-in (scanning the table's code)
  // and no waiter on a POS may take it — only a manager may open it over the
  // hold. The guest arriving (scanning the table's own code, or the floor
  // checking them in) takes the hold as theirs; `releaseAfterMinutes` past the
  // booking's time with nobody checked in, the hold lifts and the table is free
  // again. 0 for either: that edge of the window is off.
  holdBeforeMinutes: 30,
  releaseAfterMinutes: 10,
  // What the guest is booking for (点餐 / 火锅 / 自助餐 / 烧烤 …): the owner's
  // list, in the order the guest sees it. Only the enabled ones are offered;
  // with none enabled the booking page shows nothing of it. Name only — no price.
  diningTypes: DEFAULT_DINING_TYPES
};
export const NO_SHOW_WINDOW_DAYS = 180;
export const MAX_BOOKABLE_TABLES = 200;
const TABLE = /^[A-Z0-9][A-Z0-9-]{0,7}$/;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const PHONE = /^\+?[0-9][0-9 ()/.-]{4,28}[0-9]$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LANGUAGES = ["zh", "en", "de"];

export function reservationError(message, code, status = 400, extra = {}) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  Object.assign(error, extra);
  return error;
}

function integer(label, value, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label} is ${min} to ${max}`);
  return number;
}

export function isDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function toMinutes(time) {
  const [, hours, minutes] = TIME.exec(time);
  return Number(hours) * 60 + Number(minutes);
}

export function toClock(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** ISO weekday, 1 = Monday … 7 = Sunday. */
export function weekdayOf(date) {
  return new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
}

/** The restaurant's calendar day and minute of the day at `at`. */
export function localNow(timeZone, at = new Date()) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: (Number(parts.hour) % 24) * 60 + Number(parts.minute) };
}

/**
 * The owner's rules as stored. Anything left out keeps its default, so a
 * console that only sends the switch does not wipe the hours.
 */
export function normalizeReservationSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Reservation settings must be an object");
  const input = { ...RESERVATION_DEFAULTS, ...value };
  if (typeof input.enabled !== "boolean") throw new Error("Reservations are switched on or off");
  if (typeof input.autoConfirm !== "boolean") throw new Error("Automatic confirmation is on or off");
  if (!Array.isArray(input.hours)) throw new Error("Reservation hours must be a list");
  if (input.hours.length > MAX_RESERVATION_HOURS) throw new Error(`At most ${MAX_RESERVATION_HOURS} reservation periods`);
  const hours = input.hours.map((range) => {
    const schedule = normalizeSchedule(range);
    if (!schedule) throw new Error("A reservation period needs days and times");
    // The last table is seated by `to`; a period past midnight belongs to the next day's list.
    if (toMinutes(schedule.from) >= toMinutes(schedule.to)) throw new Error("A reservation period ends after it starts, on the same day");
    return schedule;
  });
  const intervalMinutes = Number(input.intervalMinutes);
  if (!RESERVATION_INTERVALS.includes(intervalMinutes)) throw new Error("Reservations are every 15, 30 or 60 minutes");
  if (!Array.isArray(input.closedDates)) throw new Error("Closed days must be a list");
  const closedDates = [...new Set(input.closedDates.map((date) => String(date ?? "").trim()))].sort();
  if (closedDates.some((date) => !isDate(date))) throw new Error("Closed days are dates: YYYY-MM-DD");
  if (closedDates.length > MAX_CLOSED_DATES) throw new Error(`At most ${MAX_CLOSED_DATES} closed days`);
  const note = String(input.note ?? "").trim();
  if (note.length > 300) throw new Error("The reservation note is at most 300 characters");
  if (!Array.isArray(input.tables)) throw new Error("Bookable tables must be a list");
  if (input.tables.length > MAX_BOOKABLE_TABLES) throw new Error(`At most ${MAX_BOOKABLE_TABLES} bookable tables`);
  const tables = [];
  for (const entry of input.tables) {
    const table = String(entry?.table ?? "").trim().toUpperCase();
    if (!TABLE.test(table)) throw new Error("Table number must be 1-8 letters or digits");
    if (tables.some((known) => known.table === table)) throw new Error(`Table ${table} is listed twice`);
    // The kinds of meal the table suits (ids of dining types); none listed: it suits any, as before.
    const dining = [...new Set((Array.isArray(entry.dining) ? entry.dining : []).map((id) => String(id ?? "").trim()))];
    if (dining.length > MAX_DINING_TYPES || dining.some((id) => !DINING_ID.test(id))) throw new Error(`Table ${table}: the meal kinds are dining type ids`);
    tables.push({ table, seats: integer(`Seats at table ${table}`, entry.seats, 1, 50), ...(dining.length ? { dining } : {}) });
  }
  return {
    enabled: input.enabled,
    hours,
    intervalMinutes,
    durationMinutes: integer("A table is held for", input.durationMinutes, 30, 360),
    capacity: integer("Seats for reservations", input.capacity, 1, 2000),
    // Kept for settings stored before 2026-10; online, any party books now (ONLINE_MAX_PARTY).
    maxParty: integer("The largest party booked online", input.maxParty, 1, 100),
    leadMinutes: integer("The notice a booking needs, in minutes,", input.leadMinutes, 0, 7 * 24 * 60),
    daysAhead: integer("Bookings open this many days ahead:", input.daysAhead, 1, 365),
    autoConfirm: input.autoConfirm,
    closedDates,
    note,
    tables,
    maxActivePerGuest: integer("Bookings still to come per guest", input.maxActivePerGuest, 1, 20),
    maxPerDayPerGuest: integer("Bookings per guest on one day", input.maxPerDayPerGuest, 1, 10),
    noShowLimit: integer("No-shows before a guest must call", input.noShowLimit, 0, 20),
    minPoints: integer("Points a guest needs to book", input.minPoints, 0, 100_000),
    welcomePoints: integer("Points for a guest's first visit", input.welcomePoints, 0, 100_000),
    signupPoints: integer("Points for signing up after scanning a table's code", input.signupPoints, 0, 100_000),
    bookingPoints: integer("Points a booking costs", input.bookingPoints, 0, 100_000),
    noShowPoints: integer("Points a missed booking costs", input.noShowPoints, 0, 100_000),
    noShowAfterMinutes: integer("Minutes before a booking not checked in counts as missed", input.noShowAfterMinutes, 0, 720),
    holdBeforeMinutes: integer("Minutes before a booking its table is held", input.holdBeforeMinutes, 0, 720),
    releaseAfterMinutes: integer("Minutes past a booking before its table is freed", input.releaseAfterMinutes, 0, 720),
    diningTypes: normalizeDiningTypes(input.diningTypes)
  };
}

/** The owner's dining types: an id, a name in each language (a blank one takes the first written), on or off. */
export function normalizeDiningTypes(value) {
  if (!Array.isArray(value)) throw new Error("Dining types must be a list");
  if (value.length > MAX_DINING_TYPES) throw new Error(`At most ${MAX_DINING_TYPES} dining types`);
  const seen = new Set();
  return value.map((entry) => {
    const id = String(entry?.id ?? "").trim().toLowerCase();
    if (!DINING_ID.test(id)) throw new Error("A dining type's id is 1-24 lowercase letters, digits or dashes");
    if (seen.has(id)) throw new Error(`Dining type ${id} is listed twice`);
    seen.add(id);
    if (typeof entry.enabled !== "boolean") throw new Error("A dining type is on or off");
    const written = ["zh", "de", "en"].map((lang) => String(entry.names?.[lang] ?? "").trim());
    if (written.some((name) => name.length > 24)) throw new Error("A dining type's name is at most 24 characters");
    const first = written.find(Boolean);
    if (!first) throw new Error("A dining type needs a name");
    const [zh, de, en] = written.map((name) => name || first);
    return { id, enabled: entry.enabled, names: { zh, de, en } };
  });
}

/** The guest's pick, as the enabled type it names — or null when none is on offer (a guest must pick when any is). A made-up or switched-off id is refused. */
export function resolveDiningType(rules, id, { required = false } = {}) {
  const wanted = String(id ?? "").trim();
  if (!wanted) {
    if (required && (rules?.diningTypes ?? []).some((type) => type.enabled)) throw reservationError("Please choose what the booking is for", "DINING_REQUIRED");
    return null;
  }
  const found = (rules?.diningTypes ?? []).find((type) => type.enabled && type.id === wanted);
  if (!found) throw reservationError("That dining type is not offered", "DINING_UNAVAILABLE", 409);
  return { id: found.id, names: { ...found.names } };
}

/**
 * Whether `booking` holds its assigned table at `clock` (the restaurant's day
 * and minute): a booking still waiting for its guest (pending or confirmed,
 * not yet seated), with a table, on today, inside [time - holdBeforeMinutes,
 * time + releaseAfterMinutes]. A seated booking no longer holds — its guest is
 * there, so the table is simply in use.
 */
export function holdsTableNow(booking, rules, clock) {
  if (!booking?.table_no || booking.date !== clock.date) return false;
  if (!["pending", "confirmed"].includes(booking.status)) return false;
  const at = toMinutes(booking.time);
  return clock.minute >= at - rules.holdBeforeMinutes && clock.minute <= at + rules.releaseAfterMinutes;
}

/**
 * Why a guest may not book again, or null. `mine` are the guest's bookings
 * (by account, or by the phone number given) that hold seats from today on,
 * as { date }; `noShows` how many times they did not come lately; `points`
 * their balance, against the points a booking needs.
 */
/** The points a guest needs to book: the balance asked for, and at least what the booking costs. */
export function pointsToBook(rules) {
  return Math.max(rules.minPoints ?? 0, rules.bookingPoints ?? 0);
}

export function guestLimit(rules, date, mine, noShows, points = Infinity) {
  const needed = pointsToBook(rules);
  if (needed && points < needed) {
    return reservationError(`Booking needs ${needed} points; you have ${points}`, "NOT_ENOUGH_POINTS", 403, { minPoints: needed, points });
  }
  if (rules.noShowLimit && noShows >= rules.noShowLimit) {
    return reservationError("After missed bookings, please call us to book", "NO_SHOW_BLOCKED", 403);
  }
  if (mine.filter((booking) => booking.date === date).length >= rules.maxPerDayPerGuest) {
    return reservationError(`At most ${rules.maxPerDayPerGuest} booking${rules.maxPerDayPerGuest > 1 ? "s" : ""} per day`, "DAY_LIMIT", 409, { limit: rules.maxPerDayPerGuest });
  }
  if (mine.length >= rules.maxActivePerGuest) {
    return reservationError(`At most ${rules.maxActivePerGuest} bookings at once — cancel one to book another`, "TOO_MANY_BOOKINGS", 409, { limit: rules.maxActivePerGuest });
  }
  return null;
}

/** A phone number as digits only, so "+43 660 1 234" and "0043660 1234" meet. */
export function phoneKey(phone) {
  const digits = String(phone ?? "").replace(/\D/g, "").replace(/^00/, "");
  return digits.length >= 6 ? digits.slice(-9) : "";
}

/**
 * Whether `contact` is the phone number or email a booking was made with, so a
 * guest with no account and no saved link can still prove a booking is theirs
 * by its reference and the way they can be reached. An entry with an "@" is
 * matched as an email (same text, lower-cased); anything else as a mobile
 * number by its digits (phoneKey). An empty contact, or a booking missing that
 * field, never matches.
 */
export function reservationContactMatches(row, contact) {
  const value = String(contact ?? "").trim();
  if (!value) return false;
  if (value.includes("@")) return Boolean(row.email) && value.toLowerCase() === String(row.email).toLowerCase();
  const key = phoneKey(value);
  return Boolean(key) && key === phoneKey(row.phone);
}

/** Whether the guest picks their table (the owner listed bookable tables). */
export function seatSelection(rules) {
  return rules.tables.length > 0;
}

/** The largest party a guest may type in: online, a party of any size books (2026-10), up to what a booking holds. */
export const ONLINE_MAX_PARTY = 500;

/** The tables a booking for `dining` may take: those marked for it, and those marked for nothing in particular. No kind named: all. */
export function tablesFor(rules, dining = null) {
  const wanted = dining ? String(dining) : "";
  return rules.tables.filter((table) => !wanted || !table.dining?.length || table.dining.includes(wanted));
}

/**
 * How a party of `party` booking `dining` is placed: "table" (the guest picks
 * one of the tables that suit the meal and are big enough), "seats" (the
 * party is larger than every table, so seats are counted and the floor puts
 * tables together on the day), or "none" (some table is big enough, but not
 * one that suits this meal — it is never quietly taken as seats, the guest is
 * asked to call).
 */
export function seatingMode(rules, party, dining = null) {
  if (!seatSelection(rules)) return "seats";
  if (tablesFor(rules, dining).some((table) => table.seats >= party)) return "table";
  return rules.tables.some((table) => table.seats >= party) ? "none" : "seats";
}

/** Whether this party picks a table: where the owner lists tables and one that suits the meal is big enough. */
export function picksTable(rules, party, dining = null) {
  return seatingMode(rules, party, dining) === "table";
}

/** Whether `table` is free for a whole stay from `minute`: no booking on it overlaps. */
export function tableFree(bookings, table, minute, duration) {
  return !bookings.some((booking) => booking.table === table && booking.minute < minute + duration && minute < booking.minute + duration);
}

/**
 * The tables offered at `minute`, each with whether it is free: only those
 * that suit the meal and are big enough, and only the smallest size that still
 * has a free table — the next size up opens when that one is full.
 */
export function tablesAt(rules, bookings, minute, party, dining = null) {
  const fits = tablesFor(rules, dining)
    .filter((table) => table.seats >= party)
    .map(({ table, seats }) => ({ table, seats, available: tableFree(bookings, table, minute, rules.durationMinutes) }));
  const sizes = [...new Set(fits.map((entry) => entry.seats))].sort((a, b) => a - b);
  const open = sizes.find((size) => fits.some((entry) => entry.seats === size && entry.available)) ?? sizes[0];
  return fits.filter((entry) => entry.seats === open);
}

/** What the booking page reads: the rules a guest meets, never the capacity. */
export function bookingView(rules, { timeZone, restaurantName, languages }, at = new Date()) {
  const today = localNow(timeZone, at).date;
  return {
    enabled: rules.enabled,
    restaurantName,
    timeZone,
    // The menu's languages, in its flag order: the booking page offers the same.
    ...(Array.isArray(languages) && languages.length ? { languages } : {}),
    // Any party books online: the guest types the number, up to this.
    maxParty: ONLINE_MAX_PARTY,
    today,
    lastDate: addDays(today, rules.daysAhead),
    // Weekdays with any period, so the date picker can grey out the rest.
    days: [...new Set(rules.hours.flatMap((range) => range.days))].sort((a, b) => a - b),
    closedDates: rules.closedDates.filter((date) => date >= today),
    durationMinutes: rules.durationMinutes,
    note: rules.note,
    // The guest picks a table: which there are, and how many sit at each.
    seatSelection: seatSelection(rules),
    tables: rules.tables.map(({ table, seats }) => ({ table, seats })),
    // A guest books signed in, within these.
    signInRequired: true,
    maxActivePerGuest: rules.maxActivePerGuest,
    maxPerDayPerGuest: rules.maxPerDayPerGuest,
    // Booking for members: the points it needs, what the first visit brings, what a missed booking costs.
    minPoints: pointsToBook(rules),
    welcomePoints: rules.welcomePoints,
    signupPoints: rules.signupPoints,
    bookingPoints: rules.bookingPoints,
    noShowPoints: rules.noShowPoints,
    // Only what is switched on, in the owner's order: empty, the booking page shows no such choice.
    diningTypes: (rules.diningTypes ?? []).filter((type) => type.enabled).map(({ id, names }) => ({ id, names }))
  };
}

/** Every time on `date` the owner takes bookings for, in minutes of the day. */
export function slotMinutes(rules, date) {
  if (rules.closedDates.includes(date)) return [];
  const day = weekdayOf(date);
  const minutes = new Set();
  for (const range of rules.hours) {
    if (!range.days.includes(day)) continue;
    for (let minute = toMinutes(range.from); minute <= toMinutes(range.to); minute += rules.intervalMinutes) minutes.add(minute);
  }
  return [...minutes].sort((a, b) => a - b);
}

/** Why a guest may not book `date` at `minute` now, or null: too soon, too far ahead, or in the past. */
export function outsideWindow(rules, date, minute, now) {
  const ahead = daysBetween(now.date, date);
  if (ahead < 0) return "PAST";
  if (ahead > rules.daysAhead) return "TOO_FAR";
  if (ahead * 1440 + minute < now.minute + rules.leadMinutes) return "TOO_SOON";
  return null;
}

/**
 * The most guests seated at any moment of [start, start + duration), from
 * the day's bookings that hold seats ({ minute, party }). The load only rises
 * where a booking starts, so those are the only moments worth counting.
 */
export function peakGuests(bookings, start, duration) {
  const end = start + duration;
  const moments = [start, ...bookings.map((booking) => booking.minute).filter((minute) => minute > start && minute < end)];
  let peak = 0;
  for (const moment of moments) {
    let seated = 0;
    for (const booking of bookings) if (booking.minute <= moment && moment < booking.minute + duration) seated += booking.party;
    peak = Math.max(peak, seated);
  }
  return peak;
}

/**
 * The day's times for a party of `party`: each with whether it can still be
 * booked — some table big enough and free for the whole stay when the guest
 * picks a table, room among the seats otherwise.
 */
export function availability(rules, date, party, bookings, now, dining = null) {
  const mode = seatingMode(rules, party, dining);
  // A time already past, or too soon to book online, is not offered at all:
  // "full" is for a time that has no room, not for one that has gone.
  return slotMinutes(rules, date).filter((minute) => !outsideWindow(rules, date, minute, now)).map((minute) => ({
    time: toClock(minute),
    available: mode === "table"
      ? tablesAt(rules, bookings, minute, party, dining).some((table) => table.available)
      : mode === "seats" && peakGuests(bookings, minute, rules.durationMinutes) + party <= rules.capacity
  }));
}

function text(label, value, max, { required = false } = {}) {
  const clean = String(value ?? "").trim().replace(/\s+/g, " ");
  if (required && !clean) throw reservationError(`${label} is required`, "INVALID");
  if (clean.length > max) throw reservationError(`${label} is at most ${max} characters`, "INVALID");
  return clean;
}

/**
 * A booking as a guest or the staff send it. Any party size; the staff may
 * leave the phone out (a walk-in who booked at the counter); a guest leaves a
 * mobile number or an email the restaurant can reach them at.
 */
export function normalizeReservationInput(input, rules, { staff = false } = {}) {
  const date = String(input.date ?? "").trim();
  if (!isDate(date)) throw reservationError("The date is YYYY-MM-DD", "INVALID");
  const time = String(input.time ?? "").trim();
  if (!TIME.test(time)) throw reservationError("The time is HH:MM", "INVALID");
  const party = Number(input.party);
  if (!Number.isInteger(party) || party < 1 || party > 500) throw reservationError("The party is 1 or more guests", "INVALID");
  const name = text("The name", input.name, 80, { required: true });
  let phone = text("The phone number", input.phone, 30);
  // A guest leaves a mobile number that could be real, written one way
  // (shared/phone.mjs). The staff may write down a landline at the counter.
  const mobile = phone ? checkMobile(phone) : null;
  if (mobile?.ok) phone = mobile.display;
  else if (phone && !staff) throw reservationError(mobile?.reason === "NOT_MOBILE" ? "Please give a mobile number" : "That is not a mobile number", mobile?.reason === "NOT_MOBILE" ? "NOT_MOBILE" : "BAD_PHONE", 400);
  else if (phone && !PHONE.test(phone)) throw reservationError("That is not a phone number", "INVALID");
  const email = text("The email", input.email, 254).toLowerCase();
  if (email && !EMAIL.test(email)) throw reservationError("That is not an email address", "INVALID");
  // A guest leaves a way to be reached: a mobile number or an email, either will do.
  if (!staff && !phone && !email) throw reservationError("Please leave a mobile number or an email", "CONTACT_REQUIRED", 400);
  const notes = text("The note", input.notes, 500);
  const language = LANGUAGES.includes(input.language) ? input.language : "";
  // Only a guest's own booking carries one: a staff edit leaves it as it was.
  // With any type on offer a guest must pick one; the staff may leave it out.
  const dining = rules ? resolveDiningType(rules, input.diningType, { required: !staff }) : null;
  return { date, time, minute: toMinutes(time), party, name, phone, email, notes, language, dining };
}

/** A reservation's short code, for the phone: no 0/O, 1/I/L. */
const REFERENCE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newReference() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((byte) => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length]).join("");
}

/** What the staff see. */
export function reservationView(row) {
  return {
    id: row.id,
    reference: row.reference,
    date: row.date,
    time: row.time,
    party: row.party,
    name: row.name,
    phone: row.phone,
    email: row.email,
    notes: row.notes,
    diningType: row.dining_type ? JSON.parse(row.dining_type) : null,
    // What it cost from the stored balance (cents), when the points fell short; 0: paid in points or free.
    feeCents: Number(row.fee_cents ?? 0),
    status: row.status,
    table: row.table_no || null,
    source: row.source,
    language: row.language || null,
    // The account it was made from; its email and recent no-shows when the query read them.
    customerId: row.customer_id || null,
    ...(row.account_email !== undefined ? { accountEmail: row.account_email || null } : {}),
    ...(row.guest_no_shows !== undefined ? { guestNoShows: Number(row.guest_no_shows) || 0 } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/** What the guest holding the booking's link sees: their own booking, their table included, no staff fields. */
export function guestReservationView(row) {
  const { source: _source, customerId: _customer, accountEmail: _email, guestNoShows: _noShows, ...view } = reservationView(row);
  return view;
}

/** Whether a guest may still cancel online: before the time, and only a booking still holding seats. */
export function guestMayCancel(row, now) {
  if (!["pending", "confirmed"].includes(row.status)) return false;
  const ahead = daysBetween(now.date, row.date);
  return ahead * 1440 + toMinutes(row.time) > now.minute;
}

/**
 * Where a booking may go from each status. A finished visit stays finished
 * (the day's counts and the tables hang on it); a cancelled or declined one may only be brought back to confirmed;
 * a no-show may also be set right when the guest turned up after all.
 */
export const RESERVATION_TRANSITIONS = {
  pending: ["confirmed", "declined", "cancelled", "seated", "no_show"],
  confirmed: ["pending", "seated", "no_show", "cancelled", "declined"],
  seated: ["confirmed", "completed"],
  completed: [],
  cancelled: ["confirmed"],
  declined: ["confirmed"],
  no_show: ["confirmed", "seated", "completed"],
};

/** Changes the staff make to a booking; only what is sent changes. */
export function normalizeReservationUpdate(input, current) {
  const merged = {
    date: input.date ?? current.date,
    time: input.time ?? current.time,
    party: input.party ?? current.party,
    name: input.name ?? current.name,
    phone: input.phone ?? current.phone,
    email: input.email ?? current.email,
    notes: input.notes ?? current.notes,
    language: current.language
  };
  const clean = normalizeReservationInput(merged, null, { staff: true });
  let status = current.status;
  if (input.status !== undefined) {
    if (!RESERVATION_STATUSES.includes(input.status)) throw reservationError("Unknown reservation status", "INVALID");
    status = input.status;
    if (status !== current.status && !(RESERVATION_TRANSITIONS[current.status] ?? []).includes(status))
      throw reservationError(`A ${current.status} booking cannot become ${status}`, "BAD_TRANSITION", 409);
  }
  const table = input.table !== undefined ? reservationTable(input.table) : current.table_no || "";
  return { ...clean, status, table };
}

/** The table a booking is given, or "" for none yet. */
export function reservationTable(value) {
  const table = String(value ?? "").trim().toUpperCase();
  if (table && !/^[A-Z0-9][A-Z0-9-]{0,7}$/.test(table)) throw reservationError("Table number must be 1-8 letters or digits", "INVALID");
  return table;
}
