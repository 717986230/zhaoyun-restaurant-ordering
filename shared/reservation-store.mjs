/**
 * Table reservations over any SQLite: one implementation for both backends,
 * over the same small driver as the guests' accounts (shared/customer-store.mjs):
 *
 *   first(sql, ...params) → row | null
 *   all(sql, ...params)   → rows
 *   run(sql, ...params)   → number of rows changed
 *
 * The rules are shared/reservations.mjs. `settings()` is the store's own
 * getSettings: the owner's reservation rules, the time zone and the name.
 *
 * A guest books from their account (signed in), and the booking is theirs
 * there and through a link: the id and a secret token only their phone was
 * given (kept here as a hash), the way a session is.
 */
import { hashSessionToken, newSessionToken } from "./auth.mjs";
import { now, uuid } from "./core.mjs";
import {
  bookingAgainStatements,
  bookingBackStatements,
  bookingFeeAgainStatements,
  bookingFeeBackStatements,
  bookingFeeStatements,
  bookingPointsStatements,
  CUSTOMER_BY_ID_SQL,
  customerView,
  isOverdrawn,
  noShowBackStatements,
  noShowPointsStatements,
  signupPointsStatements,
  welcomeAtCounterStatements,
} from "./customer.mjs";
import {
  ACTIVE_RESERVATION_STATUSES,
  addDays,
  availability,
  bookingView,
  guestLimit,
  paysFromBalance,
  pointsToBook,
  guestMayCancel,
  guestReservationView,
  holdsTableNow,
  isDate,
  localNow,
  newReference,
  NO_SHOW_WINDOW_DAYS,
  picksTable,
  normalizeReservationInput,
  normalizeReservationUpdate,
  outsideWindow,
  peakGuests,
  phoneKey,
  RESERVATION_RETENTION_DAYS,
  RESERVATION_STATUSES,
  reservationContactMatches,
  reservationError,
  reservationTable,
  reservationView,
  slotMinutes,
  tableFree,
  tablesAt,
  toMinutes,
} from "./reservations.mjs";
import { DEFAULT_TENANT_ID } from "./tenant.mjs";

const ACTIVE_SQL = ACTIVE_RESERVATION_STATUSES.map(
  (status) => `'${status}'`,
).join(", ");
/** The records: a year at a time at most. */
const MAX_LISTED_DAYS = 366;

/** A booking's dining type as saved with it (a snapshot, so a renamed or removed type leaves old bookings readable). */
const DINING_SQL = `(SELECT dining.snapshot FROM reservation_dining AS dining WHERE dining.reservation_id = reservations.id AND dining.tenant_id = reservations.tenant_id) AS dining_type, (SELECT -fee.delta_cents FROM balance_ledger AS fee WHERE fee.tenant_id = reservations.tenant_id AND fee.id = 'bookingfee-' || reservations.id) AS fee_cents`;

const INSERT_RESERVATION_SQL = `INSERT INTO reservations
  (tenant_id, id, reference, token_hash, date, time, party, name, phone, email, notes, language, status, table_no, source, customer_id, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/**
 * Bookings as the floor sees them: with the account's email and how often that guest did not come lately.
 * The no-show count and the account joined are the tenant's own. The tenant
 * condition itself is added by each use (it is the first WHERE condition);
 * the SELECT list's no-show-since parameter comes before it in the
 * parameter order, because the SELECT list precedes the WHERE.
 */
const LISTED_SQL = `SELECT reservations.*, ${DINING_SQL}, customers.email AS account_email,
    (SELECT COUNT(*) FROM reservations AS missed WHERE missed.tenant_id = reservations.tenant_id AND missed.customer_id = reservations.customer_id AND missed.status = 'no_show' AND missed.date >= ?) AS guest_no_shows
  FROM reservations LEFT JOIN customers ON customers.id = reservations.customer_id AND customers.tenant_id = reservations.tenant_id`;

/**
 * The tenant this store reads and writes: `options.tenantId`, or the default
 * tenant when none is named — the one all data predating tenants lives under,
 * so a store built without a tenant keeps working exactly as before. Every
 * statement below takes that tenant as its first bound parameter (after the
 * SELECT list's no-show-since parameter, where LISTED_SQL is used).
 */
export function createReservationStore(
  driver,
  { settings, tenantId: tenantIdOption } = {},
) {
  const tenantId = tenantIdOption ?? DEFAULT_TENANT_ID;
  async function context() {
    const current = await settings();
    return {
      rules: current.reservations,
      timeZone: current.timeZone,
      restaurantName: current.restaurantName,
      languages: current.menuLanguages,
      now: localNow(current.timeZone),
    };
  }

  /** The bookings on `date` that hold seats, as { minute, party, table }. */
  async function seatedOn(date, exceptId = "") {
    const rows = await driver.all(
      `SELECT id, time, party, table_no FROM reservations WHERE tenant_id = ? AND date = ? AND status IN (${ACTIVE_SQL})`,
      tenantId,
      date,
    );
    return rows
      .filter((row) => row.id !== exceptId)
      .map((row) => ({
        id: row.id,
        minute: toMinutes(row.time),
        party: row.party,
        table: row.table_no || "",
      }));
  }

  const byId = (id) =>
    driver.first(
      `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND id = ?`,
      tenantId,
      String(id),
    );

  /**
   * The guest's bookings still to come and their recent no-shows: by their
   * account, and by the phone number they gave, so a second account with the
   * same number does not start afresh.
   */
  async function guestRecord(customerId, phone, today) {
    const key = phoneKey(phone);
    const theirs = (row) =>
      row.customer_id === customerId || (key && phoneKey(row.phone) === key);
    const upcoming = (
      await driver.all(
        `SELECT id, date, phone, customer_id FROM reservations WHERE tenant_id = ? AND date >= ? AND status IN (${ACTIVE_SQL})`,
        tenantId,
        today,
      )
    ).filter(theirs);
    const missed = (
      await driver.all(
        "SELECT phone, customer_id FROM reservations WHERE tenant_id = ? AND status = 'no_show' AND date >= ?",
        tenantId,
        addDays(today, -NO_SHOW_WINDOW_DAYS),
      )
    ).filter(theirs);
    return { upcoming, noShows: missed.length };
  }

  /**
   * A booking's new status written, with what it does to the guest's points:
   * marked not kept, the points a missed booking costs; taken back from not
   * kept, those given back. One batch, so the two never part.
   */
  async function writeStatus(row, status, rules, extra = []) {
    const at = now();
    const changed = row.customer_id && status !== row.status;
    const points = !changed
      ? []
      : [
          ...(status === "no_show"
            ? noShowPointsStatements(tenantId, row.id, rules.noShowPoints, at)
            : row.status === "no_show"
              ? noShowBackStatements(tenantId, row.id, at)
              : []),
          // Cancelled or declined before it was kept: what the booking cost comes back, once.
          ...(["cancelled", "declined"].includes(status) &&
          ACTIVE_RESERVATION_STATUSES.includes(row.status)
            ? [
                ...bookingBackStatements(tenantId, row.id, at),
                ...bookingFeeBackStatements(tenantId, row.id, row.customer_id, at),
              ]
            : []),
          // Brought back from cancelled or declined: the cost is taken again.
          ...(["cancelled", "declined"].includes(row.status) &&
          ACTIVE_RESERVATION_STATUSES.includes(status)
            ? [
                ...bookingAgainStatements(tenantId, row.id, at),
                ...bookingFeeAgainStatements(tenantId, row.id, row.customer_id, at),
              ]
            : []),
        ];
    // Brought back from cancelled: can the guest pay for it again? Said plainly, not left to a failed write.
    if (
      row.customer_id &&
      ["cancelled", "declined"].includes(row.status) &&
      ACTIVE_RESERVATION_STATUSES.includes(status)
    ) {
      const cost = await driver.first(
        "SELECT delta FROM points_ledger WHERE tenant_id = ? AND id = ?",
        tenantId,
        `booking-${row.id}`,
      );
      const held = await driver.first(
        "SELECT COALESCE(SUM(delta), 0) AS net FROM points_ledger WHERE tenant_id = ? AND ref = ? AND (id = ? OR id LIKE 'bookingback-%' OR id LIKE 'bookingagain-%')",
        tenantId,
        row.id,
        `booking-${row.id}`,
      );
      const guest = await driver.first(
        "SELECT points FROM customers WHERE tenant_id = ? AND id = ?",
        tenantId,
        row.customer_id,
      );
      if (cost && Number(held?.net ?? 0) >= 0 && Number(guest?.points ?? 0) + Number(cost.delta) < 0)
        throw reservationError(
          "The guest does not have enough points to book again",
          "NEED_POINTS",
          409,
        );
    }
    // The same for a booking paid from the balance: said plainly, not left to a failed write.
    if (
      row.customer_id &&
      ["cancelled", "declined"].includes(row.status) &&
      ACTIVE_RESERVATION_STATUSES.includes(status)
    ) {
      const fee = await driver.first(
        "SELECT delta_cents FROM balance_ledger WHERE tenant_id = ? AND id = ?",
        tenantId,
        `bookingfee-${row.id}`,
      );
      if (fee) {
        const held = await driver.first(
          "SELECT COALESCE(SUM(delta_cents), 0) AS net FROM balance_ledger WHERE tenant_id = ? AND ref = ? AND (id = ? OR id LIKE 'bookingfeeback-%' OR id LIKE 'bookingfeeagain-%')",
          tenantId,
          row.id,
          `bookingfee-${row.id}`,
        );
        const have = await driver.first(
          "SELECT balance_cents FROM member_balances WHERE tenant_id = ? AND customer_id = ?",
          tenantId,
          row.customer_id,
        );
        if (
          Number(held?.net ?? 0) >= 0 &&
          Number(have?.balance_cents ?? 0) + Number(fee.delta_cents) < 0
        )
          throw reservationError(
            "The guest does not have enough balance to book again",
            "NEED_BALANCE",
            409,
          );
      }
    }
    await writeBatch(row, status, at, extra, points);
  }

  async function writeBatch(row, status, at, extra, points) {
    await driver.batch([
      ...(extra.length
        ? extra
        : [
            [
              "UPDATE reservations SET status = ?, updated_at = ? WHERE tenant_id = ? AND id = ? AND status = ?",
              [status, at, tenantId, row.id, row.status],
            ],
          ]),
      ...points,
    ]);
  }

  /**
   * Bookings gone past their time by `noShowAfterMinutes` without the guest
   * checked in are marked not kept, and cost their points. Only yesterday's
   * and today's: what happened before is the records', not a new penalty.
   * Run whenever the floor or a guest looks, so no timer is needed.
   */
  async function expireMissed(rules, clock) {
    if (!rules.noShowAfterMinutes) return;
    const rows = await driver.all(
      `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND status IN ('pending', 'confirmed') AND date >= ? AND date <= ?`,
      tenantId,
      addDays(clock.date, -1),
      clock.date,
    );
    for (const row of rows) {
      if (
        row.date === clock.date &&
        toMinutes(row.time) + rules.noShowAfterMinutes > clock.minute
      )
        continue;
      await writeStatus(row, "no_show", rules);
    }
  }

  async function insert(
    booking,
    { status, source, tokenHash, customerId = null },
  ) {
    const at = now();
    const id = uuid();
    for (let attempt = 0; ; attempt += 1) {
      try {
        await driver.run(
          INSERT_RESERVATION_SQL,
          tenantId,
          id,
          newReference(),
          tokenHash,
          booking.date,
          booking.time,
          booking.party,
          booking.name,
          booking.phone,
          booking.email,
          booking.notes,
          booking.language,
          status,
          booking.table || null,
          source,
          customerId,
          at,
          at,
        );
        if (booking.dining)
          await driver.run(
            "INSERT INTO reservation_dining (tenant_id, reservation_id, snapshot) VALUES (?, ?, ?)",
            tenantId,
            id,
            JSON.stringify(booking.dining),
          );
        return id;
      } catch (error) {
        // Two bookings drew the same six-letter code: draw again.
        if (attempt < 4 && /UNIQUE/i.test(String(error?.message))) continue;
        throw error;
      }
    }
  }

  return {
    /** The rules a guest meets on the booking page. */
    async booking() {
      const { rules, timeZone, restaurantName, languages } = await context();
      return bookingView(rules, { timeZone, restaurantName, languages });
    },

    /**
     * The times on `date` and whether each still has room for `party`; with
     * `time`, and the guest picking a table, the tables at that time too.
     */
    async availability(date, partyInput, timeInput = null) {
      const {
        rules,
        timeZone,
        restaurantName,
        languages,
        now: clock,
      } = await context();
      const booking = bookingView(rules, {
        timeZone,
        restaurantName,
        languages,
      });
      if (!rules.enabled) return { booking, date, party: null, slots: [] };
      if (!isDate(date))
        throw reservationError("The date is YYYY-MM-DD", "INVALID");
      const party = Number(partyInput ?? 2);
      if (!Number.isInteger(party) || party < 1)
        throw reservationError("The party is 1 or more guests", "INVALID");
      if (party > 500)
        throw reservationError("The party is 1 to 500 guests", "INVALID");
      const bookings = await seatedOn(date);
      const slots = availability(rules, date, party, bookings, clock);
      const time =
        timeInput && slots.some((slot) => slot.time === timeInput)
          ? timeInput
          : null;
      return {
        booking,
        date,
        party,
        slots,
        ...(time && picksTable(rules, party)
          ? {
              time,
              tables: tablesAt(rules, bookings, toMinutes(time), party).map(
                (table) => ({
                  ...table,
                  available:
                    table.available &&
                    slots.find((slot) => slot.time === time).available,
                }),
              ),
            }
          : {}),
      };
    },

    /**
     * A new booking. From a guest: only at a time the owner offers, far
     * enough ahead, and with room — checked again after it is written, so
     * two guests taking the last seats at once cannot both have them. From
     * the staff: any time and any size, confirmed at once; the floor knows
     * what it can seat.
     */
    async create(input, { staff = false, customer = null } = {}) {
      const { rules, now: clock } = await context();
      if (!staff && !rules.enabled)
        throw reservationError(
          "Online reservations are not available",
          "RESERVATIONS_OFF",
          403,
        );
      // Online, only from a guest's account: a booking someone has to stand behind.
      if (!staff && !customer)
        throw reservationError(
          "Please sign in to book a table",
          "SIGN_IN_REQUIRED",
          401,
        );
      const booking = normalizeReservationInput(
        staff
          ? input
          : {
              ...input,
              name:
                String(input.name ?? "").trim() ||
                customer.name ||
                customer.email.split("@")[0],
              // Nothing typed: how the account reaches them — its email, or its mobile number.
              email:
                String(input.email ?? "").trim() ||
                (customer.phone ? "" : customer.email),
              phone: String(input.phone ?? "").trim() || customer.phone || "",
            },
        rules,
        { staff },
      );
      let feeFromBalance = false;
      if (staff) booking.table = reservationTable(input.table);
      else {
        // The limits against bookings made to be broken (shared/reservations.mjs, guestLimit).
        await expireMissed(rules, clock);
        const record = await guestRecord(
          customer.id,
          booking.phone,
          clock.date,
        );
        // Booking is for members with points enough: read now, not from the session.
        const balance = Number(
          (
            await driver.first(
              "SELECT points FROM customers WHERE tenant_id = ? AND id = ?",
              tenantId,
              customer.id,
            )
          )?.points ?? 0,
        );
        // The stored balance, for a booking the points fall short of.
        const balanceCents = Number(
          (
            await driver.first(
              "SELECT balance_cents FROM member_balances WHERE tenant_id = ? AND customer_id = ?",
              tenantId,
              customer.id,
            )
          )?.balance_cents ?? 0,
        );
        const limited = guestLimit(
          rules,
          booking.date,
          record.upcoming,
          record.noShows,
          balance,
          balanceCents,
        );
        feeFromBalance = paysFromBalance(rules, balance, balanceCents);
        if (limited) throw limited;
        if (!slotMinutes(rules, booking.date).includes(booking.minute))
          throw reservationError(
            "We do not take bookings at that time",
            "SLOT_UNAVAILABLE",
            409,
          );
        const reason = outsideWindow(
          rules,
          booking.date,
          booking.minute,
          clock,
        );
        if (reason)
          throw reservationError(
            reason === "TOO_SOON"
              ? "That time is too soon to book online; please call us"
              : "That day cannot be booked",
            "SLOT_UNAVAILABLE",
            409,
            { reason },
          );
        const bookings = await seatedOn(booking.date);
        if (picksTable(rules, booking.party)) {
          // The guest's own pick: one of the bookable tables, big enough, and free for the whole stay.
          booking.table = reservationTable(input.table);
          const chosen = rules.tables.find(
            (entry) => entry.table === booking.table,
          );
          if (!chosen)
            throw reservationError(
              "Please pick a table",
              "TABLE_REQUIRED",
              400,
            );
          if (chosen.seats < booking.party)
            throw reservationError(
              `Table ${chosen.table} seats ${chosen.seats}`,
              "TABLE_TOO_SMALL",
              400,
            );
          if (
            !tableFree(
              bookings,
              chosen.table,
              booking.minute,
              rules.durationMinutes,
            )
          )
            throw reservationError(
              "That table has just been booked",
              "TABLE_TAKEN",
              409,
            );
        } else if (
          peakGuests(bookings, booking.minute, rules.durationMinutes) +
            booking.party >
          rules.capacity
        ) {
          throw reservationError("That time is fully booked", "SLOT_FULL", 409);
        }
      }
      const token = staff ? null : newSessionToken();
      const id = await insert(booking, {
        status: staff || rules.autoConfirm ? "confirmed" : "pending",
        source: staff ? "staff" : "online",
        tokenHash: token ? await hashSessionToken(token) : null,
        customerId: customer?.id ?? null,
      });
      // Checked again once written: two guests taking the last seats, or the same table, at once cannot both have them.
      if (!staff) {
        const others = await seatedOn(booking.date, id);
        const lost = picksTable(rules, booking.party)
          ? // Both written at once: the one with the lower id keeps the table, whichever checks first.
            !tableFree(
              others.filter((other) => other.id < id),
              booking.table,
              booking.minute,
              rules.durationMinutes,
            )
          : peakGuests(
              await seatedOn(booking.date),
              booking.minute,
              rules.durationMinutes,
            ) > rules.capacity;
        if (lost) {
          await driver.run(
            "DELETE FROM reservations WHERE tenant_id = ? AND id = ?",
            tenantId,
            id,
          );
          throw picksTable(rules, booking.party)
            ? reservationError(
                "That table has just been booked",
                "TABLE_TAKEN",
                409,
              )
            : reservationError("That time is fully booked", "SLOT_FULL", 409);
        }
        // What the booking costs, taken now; two bookings spending the last points at once cannot both have them.
        const takeFee = () =>
          driver.batch(
            bookingFeeStatements(
              tenantId,
              id,
              customer.id,
              rules.bookingBalanceCents,
              now(),
            ),
          );
        try {
          if (feeFromBalance) await takeFee();
          else if (rules.bookingPoints) {
            try {
              await driver.batch(
                bookingPointsStatements(
                  tenantId,
                  id,
                  customer.id,
                  rules.bookingPoints,
                  now(),
                ),
              );
            } catch (error) {
              // The points went to another booking meanwhile: the balance pays, if it can.
              if (!isOverdrawn(error) || !(rules.bookingBalanceCents > 0))
                throw error;
              await takeFee();
            }
          }
        } catch (error) {
          await driver.run(
            "DELETE FROM reservations WHERE tenant_id = ? AND id = ?",
            tenantId,
            id,
          );
          if (isOverdrawn(error)) {
            // What the guest has now, for the message.
            const nowPoints = Number(
              (
                await driver.first(
                  "SELECT points FROM customers WHERE tenant_id = ? AND id = ?",
                  tenantId,
                  customer.id,
                )
              )?.points ?? 0,
            );
            const nowBalance = Number(
              (
                await driver.first(
                  "SELECT balance_cents FROM member_balances WHERE tenant_id = ? AND customer_id = ?",
                  tenantId,
                  customer.id,
                )
              )?.balance_cents ?? 0,
            );
            throw reservationError(
              `Booking needs ${pointsToBook(rules)} points`,
              "NOT_ENOUGH_POINTS",
              403,
              {
                minPoints: pointsToBook(rules),
                points: nowPoints,
                feeCents: rules.bookingBalanceCents ?? 0,
                balanceCents: nowBalance,
              },
            );
          }
          throw error;
        }
      }
      const row = await byId(id);
      return staff
        ? { reservation: reservationView(row) }
        : { reservation: guestReservationView(row), token };
    },

    /** The booking behind a guest's link, or null: a wrong token and no booking look the same. */
    async forGuest(id, token) {
      const row = await byId(id);
      if (
        !row?.token_hash ||
        !token ||
        (await hashSessionToken(token)) !== row.token_hash
      )
        return null;
      const { now: clock } = await context();
      return {
        ...guestReservationView(row),
        cancellable: guestMayCancel(row, clock),
      };
    },

    /**
     * A guest finding their own booking again by its reference and the phone
     * number or email they booked with — no account, no saved link. A fresh
     * management token is drawn and returned, so the booking page shows and
     * cancels it the same way it does a booking just made (an older emailed
     * link stops working, as the newest link is the one that holds). Only a
     * booking still within the records (recent or to come) is found; null where
     * the reference or the contact does not match.
     */
    async lookup(referenceInput, contact) {
      const reference = String(referenceInput ?? "")
        .trim()
        .toUpperCase();
      if (!/^[A-Z0-9]{4,12}$/.test(reference)) return null;
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const row = await driver.first(
        `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND reference = ? AND date >= ?`,
        tenantId,
        reference,
        addDays(clock.date, -RESERVATION_RETENTION_DAYS),
      );
      if (!row || !reservationContactMatches(row, contact)) return null;
      const token = newSessionToken();
      await driver.run(
        "UPDATE reservations SET token_hash = ?, updated_at = ? WHERE tenant_id = ? AND id = ?",
        await hashSessionToken(token),
        now(),
        tenantId,
        row.id,
      );
      return {
        reservation: {
          ...guestReservationView(row),
          cancellable: guestMayCancel(row, clock),
        },
        token,
      };
    },

    /** The guest's own bookings, from a month back on, newest day first. */
    async forCustomer(customerId) {
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const rows = await driver.all(
        `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND customer_id = ? AND date >= ? ORDER BY date DESC, time DESC LIMIT 50`,
        tenantId,
        String(customerId),
        addDays(clock.date, -RESERVATION_RETENTION_DAYS),
      );
      return rows.map((row) => ({
        ...guestReservationView(row),
        cancellable: guestMayCancel(row, clock),
      }));
    },

    /** Cancelled by the guest: through the link's token, or signed in to the account it was made from. */
    async cancelForGuest(id, token, customerId = null) {
      const row = await byId(id);
      const byAccount = Boolean(customerId && row?.customer_id === customerId);
      if (
        !row ||
        (!byAccount &&
          (!row.token_hash ||
            !token ||
            (await hashSessionToken(token)) !== row.token_hash))
      )
        return null;
      if (row.status === "cancelled")
        return { ...guestReservationView(row), cancellable: false };
      const { now: clock } = await context();
      if (!guestMayCancel(row, clock))
        throw reservationError(
          "This booking can no longer be cancelled online; please call us",
          "TOO_LATE",
          409,
        );
      // Cancelled in time: what it cost comes back with it.
      await writeStatus(row, "cancelled", (await context()).rules);
      // justCancelled marks the real transition (not a repeat click above), so
      // the guest is emailed the cancellation once; the HTTP layer strips it.
      return {
        ...guestReservationView(await byId(row.id)),
        cancellable: false,
        justCancelled: true,
      };
    },

    /**
     * The staff's list over days (both included), today by default — the
     * day's list and the records alike. `q` finds a booking by its number,
     * the guest's name, phone or email; `status` is one status, or "active"
     * for those still holding seats.
     */
    async list(fromInput, toInput, { q = "", status = "" } = {}) {
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const from = fromInput || clock.date;
      const to = toInput || from;
      if (!isDate(from) || !isDate(to))
        throw reservationError("from and to are dates: YYYY-MM-DD", "INVALID");
      if (to < from) throw reservationError("to comes before from", "INVALID");
      if (addDays(from, MAX_LISTED_DAYS) < to)
        throw reservationError(
          `At most ${MAX_LISTED_DAYS} days at once`,
          "INVALID",
        );
      if (
        status &&
        status !== "active" &&
        !RESERVATION_STATUSES.includes(status)
      )
        throw reservationError("Unknown reservation status", "INVALID");
      const search = String(q ?? "")
        .trim()
        .toLowerCase()
        .slice(0, 64);
      const statuses =
        status === "active"
          ? ACTIVE_RESERVATION_STATUSES
          : status
            ? [status]
            : RESERVATION_STATUSES;
      const rows = await driver.all(
        `${LISTED_SQL} WHERE reservations.tenant_id = ? AND reservations.date >= ? AND reservations.date <= ? AND reservations.status IN (${statuses.map(() => "?").join(", ")})
           AND (? = '' OR lower(reservations.reference) LIKE '%' || ? || '%' OR lower(reservations.name) LIKE '%' || ? || '%'
             OR reservations.phone LIKE '%' || ? || '%' OR lower(reservations.email) LIKE '%' || ? || '%' OR lower(COALESCE(customers.email, '')) LIKE '%' || ? || '%')
         ORDER BY reservations.date, reservations.time, reservations.created_at LIMIT 2000`,
        addDays(clock.date, -NO_SHOW_WINDOW_DAYS),
        tenantId,
        from,
        to,
        ...statuses,
        search,
        search,
        search,
        search,
        search,
        search,
      );
      return {
        reservations: rows.map(reservationView),
        today: clock.date,
        from,
        to,
        capacity: rules.capacity,
        durationMinutes: rules.durationMinutes,
      };
    },

    /** Today's bookings still to come or at the table, for the POS floor. */
    async today() {
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const rows = await driver.all(
        `${LISTED_SQL} WHERE reservations.tenant_id = ? AND reservations.date = ? AND reservations.status IN (${ACTIVE_SQL}) ORDER BY reservations.time, reservations.created_at LIMIT 500`,
        addDays(clock.date, -NO_SHOW_WINDOW_DAYS),
        tenantId,
        clock.date,
      );
      return rows.map(reservationView);
    },

    /**
     * The bookings whose assigned table is held right now (shared/reservations.mjs
     * holdsTableNow): still waiting for their guest, within the hold window. The
     * floor shows these as reserved, and the lock reads from them.
     */
    async heldTables() {
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const rows = await driver.all(
        `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND date = ? AND table_no IS NOT NULL AND table_no <> '' AND status IN ('pending', 'confirmed') ORDER BY time, created_at`,
        tenantId,
        clock.date,
      );
      return rows
        .filter((row) => holdsTableNow(row, rules, clock))
        .map((row) => ({
          id: row.id,
          reference: row.reference,
          table: row.table_no,
          time: row.time,
          party: row.party,
          name: row.name,
          status: row.status,
        }));
    },

    /** The booking holding `table` now, or null. */
    async holdOn(tableInput) {
      const table = reservationTable(tableInput);
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const rows = await driver.all(
        `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND date = ? AND table_no = ? AND status IN ('pending', 'confirmed') ORDER BY time, created_at`,
        tenantId,
        clock.date,
        table,
      );
      const hold = rows.find((row) => holdsTableNow(row, rules, clock));
      return hold
        ? {
            id: hold.id,
            reference: hold.reference,
            table: hold.table_no,
            time: hold.time,
            party: hold.party,
            name: hold.name,
            status: hold.status,
          }
        : null;
    },

    /**
     * The guest has arrived: the booking holding `table` is seated, so its hold
     * becomes a real occupancy. `customerId` (a guest scanning the table's own
     * code on their phone) only checks in their own booking; `force` (the floor,
     * or a manager opening the table over the hold) checks in whoever holds it.
     * Returns the seated booking, or null when nobody matching holds the table.
     */
    async checkIn(tableInput, { customerId = null, force = false } = {}) {
      const table = reservationTable(tableInput);
      const { now: clock, rules } = await context();
      await expireMissed(rules, clock);
      const rows = await driver.all(
        `SELECT reservations.*, ${DINING_SQL} FROM reservations WHERE tenant_id = ? AND date = ? AND table_no = ? AND status IN ('pending', 'confirmed') ORDER BY time, created_at`,
        tenantId,
        clock.date,
        table,
      );
      const hold = rows.find(
        (row) =>
          holdsTableNow(row, rules, clock) &&
          (force ||
            (customerId && String(row.customer_id) === String(customerId))),
      );
      if (!hold) return null;
      await writeStatus(hold, "seated", rules);
      return reservationView(
        await driver.first(
          `${LISTED_SQL} WHERE reservations.tenant_id = ? AND reservations.id = ?`,
          addDays(clock.date, -NO_SHOW_WINDOW_DAYS),
          tenantId,
          hold.id,
        ),
      );
    },

    /**
     * Confirmed bookings on `date` with an address to reach the guest and no
     * reminder sent yet — for the day-before reminder (shared/reminders.mjs).
     * The address is the one on the booking, or the account's when the booking
     * gave only a phone. A booking already in reservation_reminders is left out.
     */
    async remindableFor(date) {
      const rows = await driver.all(
        `SELECT reservations.*, COALESCE(NULLIF(reservations.email, ''), customers.email) AS reach_email
           FROM reservations
           LEFT JOIN customers ON customers.id = reservations.customer_id AND customers.tenant_id = reservations.tenant_id
           LEFT JOIN reservation_reminders ON reservation_reminders.reservation_id = reservations.id AND reservation_reminders.tenant_id = reservations.tenant_id
          WHERE reservations.tenant_id = ? AND reservations.date = ? AND reservations.status = 'confirmed'
            AND reservation_reminders.reservation_id IS NULL
          ORDER BY reservations.time, reservations.created_at`,
        tenantId,
        String(date),
      );
      return rows
        .filter((row) => row.reach_email)
        .map((row) => ({
          id: row.id,
          reference: row.reference,
          date: row.date,
          time: row.time,
          party: row.party,
          table: row.table_no || "",
          status: row.status,
          language: row.language || "",
          email: row.reach_email,
        }));
    },

    /** This booking has now been reminded; a second reminder never goes out. */
    async markReminded(id, at = now()) {
      await driver.run(
        "INSERT OR IGNORE INTO reservation_reminders (tenant_id, reservation_id, sent_at) VALUES (?, ?, ?)",
        tenantId,
        String(id),
        at,
      );
    },

    async update(id, input) {
      const current = await byId(id);
      if (!current) return null;
      const next = normalizeReservationUpdate(input, current);
      const { now: clock, rules } = await context();
      // Bringing a booking back (or moving it) must not double-book its table.
      const wasActive = ACTIVE_RESERVATION_STATUSES.includes(current.status);
      const isActive = ACTIVE_RESERVATION_STATUSES.includes(next.status);
      const moved = next.table !== (current.table_no || "") || next.date !== current.date || next.time !== current.time;
      if (isActive && next.table && (!wasActive || moved)) {
        const others = await seatedOn(next.date, current.id);
        if (!tableFree(others, next.table, toMinutes(next.time), rules.durationMinutes))
          throw reservationError("That table is booked at that time", "TABLE_TAKEN", 409);
      }
      await writeStatus(current, next.status, rules, [
        [
          "UPDATE reservations SET date = ?, time = ?, party = ?, name = ?, phone = ?, email = ?, notes = ?, status = ?, table_no = ?, updated_at = ? WHERE tenant_id = ? AND id = ?",
          [
            next.date,
            next.time,
            next.party,
            next.name,
            next.phone,
            next.email,
            next.notes,
            next.status,
            next.table || null,
            now(),
            tenantId,
            current.id,
          ],
        ],
      ]);
      return reservationView(
        await driver.first(
          `${LISTED_SQL} WHERE reservations.tenant_id = ? AND reservations.id = ?`,
          addDays(clock.date, -NO_SHOW_WINDOW_DAYS),
          tenantId,
          current.id,
        ),
      );
    },

    /**
     * A member at the counter (the POS scanned the code on their phone):
     * their first visit's bonus, if they never had it. Returns the guest
     * and whether this gave it, or null for no such guest.
     */
    async memberVisit(customerId) {
      const { rules } = await context();
      const before = await driver.first(
        CUSTOMER_BY_ID_SQL,
        tenantId,
        String(customerId),
      );
      if (!before) return null;
      if (rules.welcomePoints)
        await driver.batch(
          welcomeAtCounterStatements(
            tenantId,
            before.id,
            rules.welcomePoints,
            now(),
          ),
        );
      const after = await driver.first(CUSTOMER_BY_ID_SQL, tenantId, before.id);
      return {
        customer: customerView(after),
        granted: after.points > before.points,
        welcomePoints: rules.welcomePoints,
        minPoints: rules.minPoints,
      };
    },

    /**
     * A new account: the sign-up bonus, once per account. Returns true when this gave it, false when
     * there is nothing to give (rule off, no such account, already given) and "limited" when `allow`
     * — asked only once the points are really due, so an account that has them already never costs a
     * share of any quota — said no.
     */
    async signupBonus(customerId, allow) {
      const { rules } = await context();
      if (!rules.signupPoints) return false;
      const given = await driver.first(
        "SELECT 1 AS given FROM points_ledger WHERE tenant_id = ? AND id = ?",
        tenantId,
        `signup-${customerId}`,
      );
      if (given) return false;
      const before = await driver.first(
        "SELECT points FROM customers WHERE tenant_id = ? AND id = ?",
        tenantId,
        String(customerId),
      );
      if (!before) return false;
      if (allow && !(await allow())) return "limited";
      await driver.batch(
        signupPointsStatements(
          tenantId,
          String(customerId),
          rules.signupPoints,
          now(),
        ),
      );
      const after = await driver.first(
        "SELECT points FROM customers WHERE tenant_id = ? AND id = ?",
        tenantId,
        String(customerId),
      );
      return after.points > before.points;
    },

    /** Gone for good: a guest who asks for their data to be erased (GDPR Art. 17). */
    remove: async (id) =>
      (await driver.run(
        "DELETE FROM reservations WHERE tenant_id = ? AND id = ?",
        tenantId,
        String(id),
      )) > 0,
  };
}
