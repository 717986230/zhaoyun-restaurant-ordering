import assert from "node:assert/strict";
import test from "node:test";
import { availability, bookingView, seatingMode, tablesAt, holdsTableNow, normalizeReservationSettings, reservationContactMatches } from "../../shared/reservations.mjs";

const rules = normalizeReservationSettings({ enabled: true, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: "11:00", to: "14:00" }], intervalMinutes: 30, leadMinutes: 60, capacity: 10 });

test("a time already past, or too soon to book, is not offered: only a time with no room is 'full'", () => {
  // 12:57 on the day: 11:00 to 13:30 are gone or too soon (an hour's notice), 14:00 is the first left.
  const slots = availability(rules, "2026-10-07", 2, [], { date: "2026-10-07", minute: 12 * 60 + 57 });
  assert.deepEqual(slots.map((slot) => slot.time), ["14:00"]);
  assert.equal(slots[0].available, true);
  // Another day: every time, and one with no room says so.
  const full = availability(rules, "2026-10-08", 2, [{ minute: 12 * 60, party: 10, table: "" }], { date: "2026-10-07", minute: 12 * 60 + 57 });
  assert.equal(full.length, 7);
  assert.equal(full.find((slot) => slot.time === "12:00").available, false);
  assert.equal(full.find((slot) => slot.time === "14:00").available, true, "free again once the ten have left");
});

test("a booking is found again by the phone or email it was made with, however written", () => {
  const row = { phone: "+43 660 9090909", email: "Anna@Example.com" };
  // The same mobile number written any of the ways a guest might type it.
  assert.equal(reservationContactMatches(row, "0043 660 9090909"), true);
  assert.equal(reservationContactMatches(row, "0660 9090909"), true);
  assert.equal(reservationContactMatches(row, "+43 660 9090909"), true);
  // The email, in any case.
  assert.equal(reservationContactMatches(row, "anna@example.com"), true);
  // Another number, another email, or nothing at all: no match.
  assert.equal(reservationContactMatches(row, "0660 0000000"), false);
  assert.equal(reservationContactMatches(row, "ben@example.com"), false);
  assert.equal(reservationContactMatches(row, ""), false);
  assert.equal(reservationContactMatches(row, "  "), false);
  // A booking missing the field the guest gives never matches on it.
  assert.equal(reservationContactMatches({ phone: "", email: "" }, "0660 9090909"), false);
  assert.equal(reservationContactMatches({ phone: "+43 660 9090909", email: "" }, "a@b.com"), false);
});

test("a booking holds its table from holdBeforeMinutes before its time until releaseAfterMinutes past it", () => {
  const held = normalizeReservationSettings({ enabled: true, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: "11:00", to: "22:00" }], intervalMinutes: 30, holdBeforeMinutes: 30, releaseAfterMinutes: 10 });
  const booking = { date: "2026-11-18", time: "19:00", table_no: "7", status: "confirmed" };
  const at = (minute) => ({ date: "2026-11-18", minute });
  // 19:00 = 1140. The window is [18:30, 19:10].
  assert.equal(holdsTableNow(booking, held, at(18 * 60 + 29)), false, "a minute before the hold opens: free");
  assert.equal(holdsTableNow(booking, held, at(18 * 60 + 30)), true, "the hold opens 30 minutes before");
  assert.equal(holdsTableNow(booking, held, at(19 * 60)), true, "at the booking's time");
  assert.equal(holdsTableNow(booking, held, at(19 * 60 + 10)), true, "the grace is still on at +10");
  assert.equal(holdsTableNow(booking, held, at(19 * 60 + 11)), false, "the table is freed past the grace");
  // Only a booking still waiting for its guest holds a table.
  assert.equal(holdsTableNow({ ...booking, status: "seated" }, held, at(19 * 60)), false, "a seated booking is an occupancy, not a hold");
  assert.equal(holdsTableNow({ ...booking, status: "cancelled" }, held, at(19 * 60)), false, "a cancelled booking holds nothing");
  assert.equal(holdsTableNow({ ...booking, table_no: "" }, held, at(19 * 60)), false, "no table assigned, nothing to hold");
  assert.equal(holdsTableNow(booking, held, { date: "2026-11-19", minute: 19 * 60 }), false, "another day does not hold today's table");
});

test("the booking page offers the menu's languages, in its order", () => {
  assert.deepEqual(bookingView(rules, { timeZone: "Europe/Vienna", restaurantName: "X", languages: ["de", "zh"] }).languages, ["de", "zh"]);
  assert.equal(bookingView(rules, { timeZone: "Europe/Vienna", restaurantName: "X" }).languages, undefined);
});

test("a booking's status only moves along the allowed steps: a finished visit stays finished", async () => {
  const { normalizeReservationUpdate } = await import("../../shared/reservations.mjs");
  const row = (status) => ({ date: "2026-12-05", time: "19:00", party: 2, name: "Anna", phone: "+43 660 9090909", email: "", notes: "", language: "de", status, table_no: "" });
  assert.equal(normalizeReservationUpdate({ status: "seated" }, row("confirmed")).status, "seated");
  assert.equal(normalizeReservationUpdate({ status: "confirmed" }, row("cancelled")).status, "confirmed", "a cancelled booking can be brought back");
  assert.equal(normalizeReservationUpdate({ status: "completed" }, row("completed")).status, "completed", "staying put is no change");
  for (const to of ["confirmed", "pending", "seated", "cancelled", "no_show"]) {
    assert.throws(() => normalizeReservationUpdate({ status: to }, row("completed")), { code: "BAD_TRANSITION" }, `completed -> ${to}`);
  }
  assert.throws(() => normalizeReservationUpdate({ status: "completed" }, row("cancelled")), { code: "BAD_TRANSITION" });
  assert.equal(normalizeReservationUpdate({ status: "completed" }, row("no_show")).status, "completed", "a no-show set right: the guest came after all");
  assert.throws(() => normalizeReservationUpdate({ status: "seated" }, row("cancelled")), { code: "BAD_TRANSITION" });
});

test("dining types: ids, names and the guest's pick are checked", async () => {
  const { normalizeDiningTypes, resolveDiningType, RESERVATION_DEFAULTS, normalizeReservationSettings } = await import("../../shared/reservations.mjs");
  assert.ok(RESERVATION_DEFAULTS.diningTypes.every((type) => type.enabled === false), "shipped off");
  assert.deepEqual(normalizeReservationSettings({ ...RESERVATION_DEFAULTS, enabled: true }).diningTypes.map((type) => type.id), ["a-la-carte", "hotpot", "buffet", "bbq"]);
  const type = (id, extra = {}) => ({ id, enabled: true, names: { zh: "火锅", de: "", en: "" }, ...extra });
  assert.deepEqual(normalizeDiningTypes([type("hotpot")])[0].names, { zh: "火锅", de: "火锅", en: "火锅" });
  assert.throws(() => normalizeDiningTypes([type("Hot Pot")]), /id/);
  assert.throws(() => normalizeDiningTypes([type("a"), type("a")]), /twice/);
  assert.throws(() => normalizeDiningTypes([type("a", { names: { zh: "", de: " ", en: "" } })]), /name/);
  assert.throws(() => normalizeDiningTypes([type("a", { names: { zh: "x".repeat(25) } })]), /24/);
  assert.throws(() => normalizeDiningTypes(Array.from({ length: 13 }, (_, i) => type(`t${i}`))), /At most/);
  const rules = { diningTypes: normalizeDiningTypes([type("hotpot"), type("bbq", { enabled: false })]) };
  assert.equal(resolveDiningType(rules, "hotpot").id, "hotpot");
  assert.throws(() => resolveDiningType(rules, "bbq"), /not offered/);
  assert.throws(() => resolveDiningType(rules, "", { required: true }), /choose/, "a guest must pick while one is on offer");
  assert.equal(resolveDiningType(rules, ""), null, "staff may leave it out");
  assert.equal(resolveDiningType({ diningTypes: [] }, "", { required: true }), null, "nothing on offer, nothing to pick");
  assert.deepEqual(bookingView({ ...RESERVATION_DEFAULTS, diningTypes: rules.diningTypes }, { timeZone: "Europe/Vienna", restaurantName: "x" }).diningTypes.map((entry) => entry.id), ["hotpot"], "the guest sees only enabled types");
});

// The restaurant's own tables: a hot-pot round table (6), hot-pot 4-tops, plain 4-tops and 2-tops.
const shop = normalizeReservationSettings({
  enabled: true, hours: [{ days: [1, 2, 3, 4, 5, 6, 7], from: "11:00", to: "14:00" }], intervalMinutes: 30, leadMinutes: 0, capacity: 40, durationMinutes: 120,
  tables: [
    { table: "H6", seats: 6, dining: ["hotpot"] },
    { table: "H4A", seats: 4, dining: ["hotpot"] }, { table: "H4B", seats: 4, dining: ["hotpot"] },
    { table: "P4", seats: 4, dining: ["alacarte"] },
    { table: "P2A", seats: 2, dining: ["alacarte"] }, { table: "P2B", seats: 2, dining: ["alacarte"] },
    { table: "ANY", seats: 2 }
  ]
});
const names = (list) => list.map((table) => table.table).sort();

test("a meal kind sees only its own tables, and the smallest size that fits opens first", () => {
  assert.deepEqual(names(tablesAt(shop, [], 720, 3, "hotpot")), ["H4A", "H4B"]);
  assert.deepEqual(names(tablesAt(shop, [], 720, 2, "alacarte")), ["ANY", "P2A", "P2B"], "a table marked for nothing suits any meal");
  assert.deepEqual(names(tablesAt(shop, [], 720, 5, "hotpot")), ["H6"]);
  // Both 4-tops taken: the round table opens for a party of 2.
  const taken = [{ table: "H4A", minute: 720 }, { table: "H4B", minute: 720 }];
  assert.deepEqual(names(tablesAt(shop, taken, 720, 3, "hotpot")), ["H6"]);
  assert.equal(tablesAt(shop, taken, 720, 3, "hotpot")[0].available, true);
});

test("a party no table of this meal seats is never quietly booked as seats", () => {
  assert.equal(seatingMode(shop, 5, "alacarte"), "none", "5 fit the round table, but not at an à-la-carte table");
  assert.equal(seatingMode(shop, 5, "hotpot"), "table");
  assert.equal(seatingMode(shop, 12, "alacarte"), "seats", "larger than every table: the floor joins tables, as before");
  const slots = availability(shop, "2026-10-08", 5, [], { date: "2026-10-07", minute: 600 }, "alacarte");
  assert.ok(slots.length && slots.every((slot) => slot.available === false));
  // Tables with no meal marked behave as before.
  const old = normalizeReservationSettings({ ...shop, tables: [{ table: "1", seats: 4 }, { table: "2", seats: 6 }] });
  assert.equal(seatingMode(old, 5, "hotpot"), "table");
  assert.deepEqual(names(tablesAt(old, [], 720, 2, "hotpot")), ["1"]);
});
