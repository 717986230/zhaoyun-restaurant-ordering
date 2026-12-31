import assert from "node:assert/strict";
import test from "node:test";
import { pickupDayStart } from "../../shared/ordering.mjs";

test("pickup numbers restart at the restaurant's midnight, not UTC's", () => {
  // Winter: Vienna is UTC+1, so its day starts 23:00 UTC the evening before.
  assert.equal(pickupDayStart(new Date("2027-01-01T00:30:00+01:00"), "Europe/Vienna"), "2026-12-31T23:00:00.000Z");
  assert.equal(pickupDayStart(new Date("2027-01-01T23:30:00+01:00"), "Europe/Vienna"), "2026-12-31T23:00:00.000Z");
  // Summer: UTC+2.
  assert.equal(pickupDayStart(new Date("2026-07-01T00:30:00+02:00"), "Europe/Vienna"), "2026-06-30T22:00:00.000Z");
  // A day after the clocks changed.
  assert.equal(pickupDayStart(new Date("2026-03-29T12:00:00+02:00"), "Europe/Vienna"), "2026-03-28T23:00:00.000Z");
  assert.equal(pickupDayStart(new Date("2026-10-25T12:00:00+01:00"), "Europe/Vienna"), "2026-10-24T22:00:00.000Z");
});

test("without a usable time zone the UTC day is used", () => {
  assert.equal(pickupDayStart(new Date("2027-01-01T00:30:00+01:00")), "2026-12-31T00:00:00.000Z");
  assert.equal(pickupDayStart(new Date("2027-01-01T00:30:00+01:00"), "Bad/Zone"), "2026-12-31T00:00:00.000Z");
});
