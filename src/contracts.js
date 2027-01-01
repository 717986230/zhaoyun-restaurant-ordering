import { Type } from "@sinclair/typebox";
import { ALLERGEN_CODES } from "./allergens.js";
import { FEATURED_TEMPLATES } from "../shared/settings.mjs";

/**
 * The wire contract, defined once.
 *
 * The Fastify server validates against these and the browser clients derive
 * their request types from them. It lives in plain JavaScript because the
 * server runs straight from source with `node server/index.mjs` — a build step
 * between a restaurant and its ordering API is one more thing to get wrong.
 */

// A table number is at most 8 characters everywhere: the registry, the guard
// and the kiosk link all agree, so the schema must not promise more.
const TableNo = Type.String({ minLength: 1, maxLength: 8 });
const ProductId = Type.String({ minLength: 1, maxLength: 128 });

const Names = Type.Object({
  zh: Type.String({ maxLength: 160 }),
  de: Type.String({ maxLength: 160 }),
  en: Type.String({ maxLength: 160 })
});

const Details = Type.Object({
  ingredients: Type.String({ maxLength: 1000 }),
  time: Type.String({ maxLength: 64 }),
  people: Type.String({ maxLength: 64 }),
  level: Type.String({ maxLength: 64 })
});

const ModifierOption = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 64 }),
  names: Names,
  priceCents: Type.Integer({ minimum: 0, maximum: 100000 })
});

const ModifierGroup = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 64 }),
  names: Names,
  selection: Type.Union([Type.Literal("single"), Type.Literal("multi")]),
  options: Type.Array(ModifierOption, { maxItems: 32 })
});

const BundleItem = Type.Object({
  productId: ProductId,
  quantity: Type.Integer({ minimum: 1, maximum: 99 })
});

export const ORDER_STATUSES = ["new", "preparing", "ready", "completed", "cancelled"];
export const SERVICE_STATUSES = ["open", "acknowledged", "completed", "cancelled"];
export const PRINT_STATIONS = ["kitchen", "bar", "sushi", "front"];
export const PRINT_JOB_STATUSES = ["queued", "claimed", "printing", "printed", "retry-wait", "failed"];
export const VAT_PERCENTS = [10, 13, 20];
// The colour hexes for each id live in packages/domain/src/themes.ts, next to
// the guest app that renders them; the wire contract only needs the ids.
export const MENU_THEMES = ["jade", "teal", "terracotta", "spring-festival", "valentine", "easter", "back-to-school", "mid-autumn", "national-day", "christmas", "halloween"];

const literals = (values) => Type.Union(values.map((value) => Type.Literal(value)));

export const OrderStatusSchema = literals(ORDER_STATUSES);
export const ServiceStatusSchema = literals(SERVICE_STATUSES);
export const PrintStationSchema = literals(PRINT_STATIONS);

export const CreateOrderBody = Type.Object({
  clientRequestId: Type.String({ minLength: 8, maxLength: 128 }),
  table: TableNo,
  note: Type.String({ maxLength: 500 }),
  items: Type.Array(Type.Object({
    id: ProductId,
    qty: Type.Integer({ minimum: 1, maximum: 99 }),
    modifiers: Type.Optional(Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }), { maxItems: 32 })),
    // 逐菜备注: a free note for this line, printed under the dish.
    note: Type.Optional(Type.String({ maxLength: 120 })),
    // 等叫: hold this dish — recorded on the bill now, printed to the kitchen only when 叫起.
    hold: Type.Optional(Type.Boolean())
  }), { minItems: 1, maxItems: 100 })
});

// A guest's own order from the menu (shared/ordering.mjs): at their table, or
// for pickup. A reward is a dish ordered for points. What may be ordered, when
// and how much is the shared rule's to say; the wire only bounds sizes.
export const GUEST_CHANNELS = ["dine-in", "pickup"];
export const GUEST_PAYMENTS = ["in-store", "online"];
export const GuestOrderBody = Type.Object({
  clientRequestId: Type.String({ minLength: 8, maxLength: 128 }),
  channel: literals(GUEST_CHANNELS),
  table: Type.Optional(TableNo),
  note: Type.String({ maxLength: 500 }),
  payment: Type.Optional(literals(GUEST_PAYMENTS)),
  items: Type.Array(Type.Object({
    id: ProductId,
    qty: Type.Integer({ minimum: 1, maximum: 99 }),
    modifiers: Type.Optional(Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }), { maxItems: 32 })),
    reward: Type.Optional(Type.Boolean()),
    note: Type.Optional(Type.String({ maxLength: 120 }))
  }), { minItems: 1, maxItems: 100 })
}, { additionalProperties: false });

export const ServiceRequestBody = Type.Object({
  table: TableNo,
  type: Type.String({ minLength: 1, maxLength: 64 })
});

export const OrderStatusBody = Type.Object({ status: OrderStatusSchema });
export const ServiceStatusBody = Type.Object({ status: ServiceStatusSchema });

// When a page is on the menu; src/schedule.js has the rules and checks them
// again (a from/to pattern here, the rest there), null is "always".
const Clock = Type.String({ pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" });
const Schedule = Type.Object({
  days: Type.Array(Type.Integer({ minimum: 1, maximum: 7 }), { minItems: 1, maxItems: 7 }),
  from: Clock,
  to: Clock
});

export const ProductBody = Type.Object({
  sku: Type.String({ maxLength: 64 }),
  kind: Type.Union([Type.Literal("food"), Type.Literal("drink"), Type.Literal("sushi")]),
  // Seven seeded categories contain a space (HOT POT, MAIN DISHES, WINE APERITIF …).
  // Without one here the seed goes in through the database layer and then 45 of the
  // 111 products cannot be saved again from the admin console.
  category: Type.String({ minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9 _-]*$" }),
  names: Names,
  description: Type.Optional(Type.String({ maxLength: 2000 })),
  price: Type.Number({ minimum: 0, maximum: 100000 }),
  details: Type.Optional(Details),
  allergens: Type.Optional(Type.Array(literals(ALLERGEN_CODES), { maxItems: ALLERGEN_CODES.length })),
  vatPercent: Type.Optional(literals(VAT_PERCENTS)),
  printStation: PrintStationSchema,
  available: Type.Optional(Type.Boolean()),
  published: Type.Optional(Type.Boolean()),
  sortOrder: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  appearance: Type.Optional(Type.Object({
    art: Type.String({ maxLength: 400 }),
    pattern: Type.String({ maxLength: 32 })
  })),
  // 颜色标签: a palette colour, or "" / null to follow the category colour.
  // normalizeTagColor (shared/products.mjs) keeps only real palette values.
  tagColor: Type.Optional(Type.Union([Type.String({ maxLength: 16 }), Type.Null()])),
  modifiers: Type.Optional(Type.Array(ModifierGroup, { maxItems: 16 })),
  // A combo: the existing dishes it packages, so it is otherwise a normal
  // product with its own name, price and photo, not a distinct product kind.
  bundleItems: Type.Optional(Type.Array(BundleItem, { maxItems: 32 }))
});

// The languages a menu can offer, in flag order; shared/settings.mjs holds the
// same list, and parity.test.ts holds the two to each other.
export const MENU_LANGUAGES = ["zh", "en", "de"];

export const COLOR_SCHEMES = ["dark", "light"];

// Any subset may be saved; an empty body is a mistake, not a save. The text
// limits are the ones shared/settings.mjs enforces after trimming, stated here too
// so an oversized value is a 400 at the edge.
const DeliveryPlatformSettings = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  autoAccept: Type.Optional(Type.Boolean()),
  prepMinutes: Type.Optional(Type.Number()),
  storeId: Type.Optional(Type.String({ maxLength: 64 }))
}, { additionalProperties: false });

export const SettingsBody = Type.Object({
  menuTheme: Type.Optional(literals(MENU_THEMES)),
  menuLanguages: Type.Optional(Type.Array(literals(MENU_LANGUAGES), { minItems: 1, maxItems: MENU_LANGUAGES.length, uniqueItems: true })),
  restaurantName: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  menuTitle: Type.Optional(Type.String({ minLength: 1, maxLength: 24 })),
  // Who issues the receipts, and the register's id (shared/settings.mjs checks the form).
  reviewUrl: Type.Optional(Type.String({ maxLength: 500 })),
  closingEmail: Type.Optional(Type.String({ maxLength: 120 })),
  companyName: Type.Optional(Type.String({ maxLength: 80 })),
  companyAddress: Type.Optional(Type.String({ maxLength: 160 })),
  companyUid: Type.Optional(Type.String({ maxLength: 16 })),
  cashRegisterId: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  // The SEPA account for the POS GiroCode; shared/giro.mjs checks the form.
  sepaPayment: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    beneficiary: Type.Optional(Type.String({ maxLength: 70 })),
    iban: Type.Optional(Type.String({ maxLength: 40 })),
    bic: Type.Optional(Type.String({ maxLength: 11 }))
  }, { maxProperties: 8 })),
  takeawayDiscountPercent: Type.Optional(Type.Number()),
  floorTables: Type.Optional(Type.Integer({ minimum: 0, maximum: 200 })),
  menuDefaultScheme: Type.Optional(literals(COLOR_SCHEMES)),
  showTableNumber: Type.Optional(Type.Boolean()),
  seasonalTheme: Type.Optional(Type.Boolean()),
  showOrdering: Type.Optional(Type.Boolean()),
  featuredEnabled: Type.Optional(Type.Boolean()),
  featuredTitle: Type.Optional(Type.String({ maxLength: 32 })),
  featuredProductIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 40 })),
  cartSuggestions: Type.Optional(Type.Object({ enabled: Type.Boolean(), productIds: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 6 }) })),
  featuredTemplate: Type.Optional(literals(FEATURED_TEMPLATES)),
  // An IANA zone ("Europe/Vienna"); which ones exist is Intl's to say.
  timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  // The promotions and set menus pages' hours; null: always on.
  featuredSchedule: Type.Optional(Type.Union([Schedule, Type.Null()])),
  setsSchedule: Type.Optional(Type.Union([Schedule, Type.Null()])),
  // Guests' accounts, ordering from the menu and points. The inner objects are
  // the shared rules' to check (shared/ordering.mjs, shared/customer.mjs),
  // unknown fields included; the wire bounds what can be sent.
  customerAccounts: Type.Optional(Type.Boolean()),
  guestOrdering: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    dineIn: Type.Optional(Type.Boolean()),
    pickup: Type.Optional(Type.Boolean()),
    hours: Type.Optional(Type.Array(Schedule, { maxItems: 7 })),
    requireOpenTable: Type.Optional(Type.Boolean()),
    tableSessionHours: Type.Optional(Type.Number()),
    maxItems: Type.Optional(Type.Number()),
    maxOrderCents: Type.Optional(Type.Number()),
    minIntervalSeconds: Type.Optional(Type.Number()),
    maxOpenPickups: Type.Optional(Type.Number())
  }, { maxProperties: 16 })),
  loyalty: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    pointsPerEuro: Type.Optional(Type.Number()),
    eurosPerPoint: Type.Optional(Type.Number()),
    topUpPoints: Type.Optional(Type.Boolean()), // retired, accepted and ignored so an old admin tab still saves
    maxRewardsPerOrder: Type.Optional(Type.Number()),
    rewards: Type.Optional(Type.Array(Type.Object({ productId: ProductId, points: Type.Number() }), { maxItems: 30 }))
  }, { maxProperties: 8 })),
  // Members' stored value: the bonus tiers are shared/customer.mjs's to check.
  membership: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    tiers: Type.Optional(Type.Array(Type.Object({ thresholdCents: Type.Number(), bonusCents: Type.Number() }), { maxItems: 200 }))
  }, { maxProperties: 4 })),
  // 会员等级 + 会员价: the levels are shared/customer.mjs's to check.
  memberTiers: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    tiers: Type.Optional(Type.Array(Type.Object({ name: Type.String({ maxLength: 40 }), thresholdCents: Type.Number(), discountPercent: Type.Number() }), { maxItems: 8 }))
  }, { maxProperties: 4 })),
  // 生日营销: the birthday discount is shared/customer.mjs's to check.
  birthdayPerk: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    discountPercent: Type.Optional(Type.Number()),
    greetByEmail: Type.Optional(Type.Boolean())
  }, { maxProperties: 3 })),
  // Online table bookings; the rules are shared/reservations.mjs's to check.
  reservations: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    hours: Type.Optional(Type.Array(Schedule, { maxItems: 14 })),
    intervalMinutes: Type.Optional(Type.Number()),
    durationMinutes: Type.Optional(Type.Number()),
    capacity: Type.Optional(Type.Number()),
    maxParty: Type.Optional(Type.Number()),
    leadMinutes: Type.Optional(Type.Number()),
    daysAhead: Type.Optional(Type.Number()),
    autoConfirm: Type.Optional(Type.Boolean()),
    closedDates: Type.Optional(Type.Array(Type.String({ maxLength: 10 }), { maxItems: 200 })),
    note: Type.Optional(Type.String({ maxLength: 300 })),
    tables: Type.Optional(Type.Array(Type.Object({ table: Type.String({ minLength: 1, maxLength: 8 }), seats: Type.Number() }), { maxItems: 200 })),
    maxActivePerGuest: Type.Optional(Type.Number()),
    maxPerDayPerGuest: Type.Optional(Type.Number()),
    noShowLimit: Type.Optional(Type.Number()),
    // What a booking may be for; shared/reservations.mjs checks the ids and names.
    diningTypes: Type.Optional(Type.Array(Type.Object({
      id: Type.String({ minLength: 1, maxLength: 24 }),
      enabled: Type.Boolean(),
      names: Type.Object({
        zh: Type.Optional(Type.String({ maxLength: 24 })),
        de: Type.Optional(Type.String({ maxLength: 24 })),
        en: Type.Optional(Type.String({ maxLength: 24 }))
      }, { additionalProperties: false })
    }, { additionalProperties: false }), { maxItems: 12 }))
  }, { maxProperties: 40 })),
  // The delivery platforms, one switch board each (shared/delivery.mjs checks the rest).
  delivery: Type.Optional(Type.Object({
    lieferando: Type.Optional(DeliveryPlatformSettings),
    foodora: Type.Optional(DeliveryPlatformSettings)
  }, { additionalProperties: false })),
  // The guest menu's first three tabs, in order; the rest keep their usual order.
  navPinned: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 3 })),
  // What the tabs are called, per language: "ALLE", "__sets__" or a category.
  navLabels: Type.Optional(Type.Record(
    Type.String({ minLength: 1, maxLength: 64 }),
    // A language other than zh, en or de is refused by the settings rule
    // (shared/settings.mjs), not stripped here: Fastify would drop it quietly
    // where the Worker refuses it, and the two must answer alike.
    Type.Object({
      zh: Type.Optional(Type.String({ maxLength: 24 })),
      en: Type.Optional(Type.String({ maxLength: 24 })),
      de: Type.Optional(Type.String({ maxLength: 24 }))
    }),
    { maxProperties: 80 }
  )),
  // 出单顺序: a category's dishes print "first" or "last" on a kitchen ticket.
  printCourses: Type.Optional(Type.Record(
    Type.String({ minLength: 1, maxLength: 64 }),
    Type.Integer({ minimum: 1, maximum: 4 }),
    { maxProperties: 80 }
  )),
  // 公告弹窗: on/off, title and body per language, and when it shows (null:
  // always). The text is trimmed and bounded by shared/settings.mjs; the wire
  // only caps the length so an oversized value is a 400 at the edge.
  announcement: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
    title: Type.Optional(Type.Object({
      zh: Type.Optional(Type.String({ maxLength: 240 })),
      en: Type.Optional(Type.String({ maxLength: 240 })),
      de: Type.Optional(Type.String({ maxLength: 240 }))
    })),
    body: Type.Optional(Type.Object({
      zh: Type.Optional(Type.String({ maxLength: 4000 })),
      en: Type.Optional(Type.String({ maxLength: 4000 })),
      de: Type.Optional(Type.String({ maxLength: 4000 }))
    })),
    schedule: Type.Optional(Type.Union([Schedule, Type.Null()]))
  }, { maxProperties: 4 }))
}, { minProperties: 1, additionalProperties: false });

// Every dish in one category moved to another name — a new one, or an
// existing one to merge the two.
// What makes a category is normalizeCategoryName's to say (it trims and
// upper-cases first), so the wire only bounds the length.
const Category = Type.String({ minLength: 1, maxLength: 80 });
export const CategoryRenameBody = Type.Object({ from: Category, to: Category }, { additionalProperties: false });

// A sale at the register: which order lines (and how many of each), vouchers
// sold, and how it is paid. What adds up and what may be paid how is
// shared/register.mjs's to say (planCheckout); the wire only bounds sizes.
// Inner objects take no additionalProperties rule: Fastify would strip what
// the Worker refuses, and the two must answer alike.
export const CheckoutBody = Type.Object({
  clientRequestId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  table: Type.Optional(Type.String({ maxLength: 8 })),
  items: Type.Optional(Type.Array(Type.Object({
    orderItemId: Type.String({ minLength: 1, maxLength: 128 }),
    quantity: Type.Integer({ minimum: 1, maximum: 99 }),
    // 单品折扣: this line only, 1–100%. The receipt gets a scoped discount
    // line off this dish's VAT rates; needs a discountReason on the checkout.
    discountPercent: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
    // 赠菜: this line is comped (free). A scoped negative line at this dish's
    // VAT rates takes its whole price off; needs a discountReason (the gift's).
    comp: Type.Optional(Type.Boolean()),
    // 单品改价: a new unit price (cents) for this dish on this bill; single-rate
    // dishes only, needs a discountReason. 0–1000 euros.
    overridePriceCents: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 }))
  }), { maxItems: 200 })),
  vouchers: Type.Optional(Type.Array(Type.Object({ amount: Type.Number() }), { maxItems: 10 })),
  discountPercent: Type.Optional(Type.Number()),
  // 满减: a whole-bill fixed cut in cents, off the dishes only (never vouchers),
  // capped to the dish subtotal. No reason needed, like discountPercent.
  discountCents: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  // The member identified at the till: earns points on dishes no signed-in guest ordered.
  pointsMemberId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  // 分品类折扣: a percentage off every dish in a category, from a category promo.
  categoryDiscounts: Type.Optional(Type.Array(Type.Object({
    category: Type.String({ minLength: 1, maxLength: 80 }),
    percent: Type.Integer({ minimum: 1, maximum: 100 })
  }), { maxItems: 20 })),
  // Why a line was reduced (per-dish discount or a comp) — or a whole-bill
  // discount; required when any dish is discounted or comped, kept in the
  // journal for the audit (like a void's reason).
  discountReason: Type.Optional(Type.String({ maxLength: 200 })),
  payments: Type.Array(Type.Object({
    type: Type.String({ maxLength: 16 }),
    amount: Type.Number(),
    tendered: Type.Optional(Type.Number()),
    voucherCode: Type.Optional(Type.String({ maxLength: 32 })),
    // Whose stored value a `balance` payment spends (planCheckout).
    memberId: Type.Optional(Type.String({ maxLength: 128 })),
    // Trinkgeld, beside the amount: the staff's, not in the total (planCheckout).
    tip: Type.Optional(Type.Number())
  // None only for a receipt of nothing to pay: a reward bought with points (planCheckout).
  }), { minItems: 0, maxItems: 10 })
}, { additionalProperties: false });

// A member putting money in (会员储值充值): who, how much, and how it is paid
// (cash or card). The bonus is the house's to work out from the tiers, not the
// till's to send, so it is not here. See shared/register.mjs, planTopUp.
export const TopUpBody = Type.Object({
  clientRequestId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  memberId: Type.String({ minLength: 1, maxLength: 128 }),
  amount: Type.Number(),
  // Why the top-up is booked: required on the wire and again server-side
  // (shared/customer.mjs, normalizeTopUpReason), so no free credit slips in.
  reason: Type.String({ minLength: 1, maxLength: 120 }),
  payments: Type.Array(Type.Object({
    type: Type.String({ maxLength: 16 }),
    amount: Type.Number(),
    tendered: Type.Optional(Type.Number())
  }), { minItems: 1, maxItems: 4 })
}, { additionalProperties: false });

// The manager's hand-change of a member's balance (退款 / 调整): an amount in
// euros, not zero, and why (shared/customer.mjs, normalizeBalanceAdjustment).
export const BalanceAdjustBody = Type.Object({
  amount: Type.Number(),
  note: Type.String({ minLength: 1, maxLength: 120 })
}, { additionalProperties: false });

// The POS (shared/pos.mjs). The rules on names, roles and PINs are the
// shared module's, so both backends refuse the same way; the wire bounds sizes.
export const StaffBody = Type.Object({
  name: Type.Optional(Type.String({ maxLength: 64 })),
  role: Type.Optional(Type.String({ maxLength: 16 })),
  pin: Type.Optional(Type.String({ maxLength: 12 })),
  active: Type.Optional(Type.Boolean())
}, { additionalProperties: false });
export const DeviceBody = Type.Object({ name: Type.String({ maxLength: 64 }) }, { additionalProperties: false });
export const PosSignInBody = Type.Object(
  {
    staffId: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    pin: Type.Optional(Type.String({ maxLength: 12 }))
  },
  { additionalProperties: false }
);
export const MoveTableBody = Type.Object(
  {
    to: Type.String({ minLength: 1, maxLength: 8 }),
    merge: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export const SettlementBody = Type.Object({ staffId: Type.Optional(Type.String({ maxLength: 64 })) }, { additionalProperties: false });

// The cash drawer (shared/drawer.mjs): opened with a float, money in and out with why, counted at the end.
export const DrawerOpenBody = Type.Object({ float: Type.Number({ minimum: 0 }) }, { additionalProperties: false });
export const DrawerMoveBody = Type.Object({
  kind: Type.Union([Type.Literal("in"), Type.Literal("out")]),
  amount: Type.Number(),
  reason: Type.String({ minLength: 1, maxLength: 120 })
}, { additionalProperties: false });
// The count: note by note (cents of the denomination → how many), or the sum alone.
export const DrawerCloseBody = Type.Object({
  counts: Type.Optional(Type.Record(Type.String({ pattern: "^[0-9]{1,5}$" }), Type.Integer({ minimum: 0, maximum: 10000 }))),
  amount: Type.Optional(Type.Number({ minimum: 0 })),
  note: Type.Optional(Type.String({ maxLength: 200 }))
}, { additionalProperties: false });

// A dish taken off a bill after it went to the kitchen; a void always says why.
export const VoidBody = Type.Object({
  orderItemId: Type.String({ minLength: 1, maxLength: 64 }),
  quantity: Type.Integer({ minimum: 1, maximum: 999 }),
  reason: Type.String({ minLength: 1, maxLength: 200 })
}, { additionalProperties: false });
// 催菜: a reminder ticket to the kitchen to hurry a dish already sent.
export const UrgeBody = Type.Object({
  orderItemId: Type.String({ minLength: 1, maxLength: 64 })
}, { additionalProperties: false });
// 叫起: fire a held (等叫) dish — print it to the kitchen now.
export const FireBody = Type.Object({
  orderItemId: Type.String({ minLength: 1, maxLength: 64 })
}, { additionalProperties: false });
/** A dish's portions (每日限量; shared/stock.mjs): each day's, today's, or both; null for no limit. */
const Portions = Type.Union([Type.Integer({ minimum: 0, maximum: 9999 }), Type.Null()]);
export const StockBody = Type.Object({ dailyLimit: Type.Optional(Portions), leftToday: Type.Optional(Portions) }, { additionalProperties: false, minProperties: 1 });

/**
 * 营销活动 (shared/promotions.mjs): a promotion the console creates or edits.
 * The edge check is loose on purpose — the shared `normalizePromotion` is the
 * real rule, so both backends refuse the same way — but the shapes and bounds
 * are pinned here. Dates are ISO calendar days; the time band is minutes from
 * midnight; weekdays are 0=Sun..6=Sat.
 */
const PromotionDay = Type.Union([Type.String({ maxLength: 10 }), Type.Null()]);
const PromotionMinute = Type.Union([Type.Integer({ minimum: 0, maximum: 1439 }), Type.Null()]);
export const PromotionBody = Type.Object({
  id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  name: Names,
  kind: Type.Optional(Type.Union([Type.Literal("percent"), Type.Literal("amount")])),
  percent: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  // 满减: a fixed cut and its threshold, in cents (0–1000 euros).
  amountCents: Type.Optional(Type.Integer({ minimum: 1, maximum: 100000 })),
  minSpendCents: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
  scope: Type.Optional(Type.Union([Type.Literal("order"), Type.Literal("category")])),
  category: Type.Optional(Type.Union([Category, Type.Null()])),
  activeFrom: Type.Optional(PromotionDay),
  activeTo: Type.Optional(PromotionDay),
  weekdays: Type.Optional(Type.Array(Type.Integer({ minimum: 0, maximum: 6 }), { maxItems: 7 })),
  startMin: Type.Optional(PromotionMinute),
  endMin: Type.Optional(PromotionMinute),
  enabled: Type.Optional(Type.Boolean()),
  priority: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000 }))
}, { additionalProperties: false });

// 会员分群 (shared/segments.mjs): the rules that pick a broadcast's audience.
// Every condition is optional; the engine bounds and cleans the values.
const Segment = Type.Object({
  tiers: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 12 })),
  minPoints: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 100000000 }), Type.Null()])),
  minBalanceCents: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 100000000 }), Type.Null()])),
  minLifetimeCents: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 100000000 }), Type.Null()])),
  birthdayThisMonth: Type.Optional(Type.Boolean()),
  joinedWithinDays: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 3650 }), Type.Null()])),
  inactiveDays: Type.Optional(Type.Union([Type.Integer({ minimum: 0, maximum: 3650 }), Type.Null()]))
}, { additionalProperties: false });

// Previewing a segment's reach: just the rules.
export const SegmentBody = Type.Object({ segment: Type.Optional(Segment) }, { additionalProperties: false });

// 群发营销 (shared/store.mjs): a broadcast the manager composes for a segment.
export const BroadcastBody = Type.Object({
  subject: Type.String({ minLength: 1, maxLength: 150 }),
  body: Type.String({ minLength: 1, maxLength: 5000 }),
  segment: Type.Optional(Segment)
}, { additionalProperties: false });

// 会员营销授权 (GDPR opt-in): the member's own marketing-email switch.
export const MarketingBody = Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false });

// 员工排班 (shared/roster.mjs): one rostered shift. Times are minutes of the
// day; the engine checks the date, the window and that the staff member exists.
export const ShiftBody = Type.Object({
  id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  staffId: Type.String({ minLength: 1, maxLength: 128 }),
  date: Type.String({ minLength: 10, maxLength: 10 }),
  startMin: Type.Integer({ minimum: 0, maximum: 1439 }),
  endMin: Type.Integer({ minimum: 0, maximum: 1439 }),
  note: Type.Optional(Type.String({ maxLength: 120 }))
}, { additionalProperties: false });

// A storno always says why.
export const StornoBody = Type.Object({ reason: Type.String({ minLength: 1, maxLength: 200 }) }, { additionalProperties: false });

// Every dish of a category at one VAT rate. The rate itself is checked by the
// shared rule (normalizeVatPercent), so both backends refuse the same way.
export const CategoryVatBody = Type.Object({ category: Category, vatPercent: Type.Number() }, { additionalProperties: false });

// The restaurant's account (shared/account.mjs). The password floor is the
// one `assertPassword` enforces — stated twice on purpose, so a too-short
// password is refused at the edge with a 400 rather than further in. The
// account name's own pattern is the shared rule's (normalizeLogin).
const Password = Type.String({ minLength: 8, maxLength: 200 });
// The console's accounts hold the restaurant's books: three at least, the owner's choice (ADMIN_PASSWORD_MIN, shared/password-rules.mjs).
const AdminPassword = Type.String({ minLength: 10, maxLength: 200 });
const Login = Type.String({ minLength: 3, maxLength: 64 });
const AccountName = Type.String({ maxLength: 40 });

export const RegisterBody = Type.Object({ login: Login, name: Type.Optional(AccountName), password: AdminPassword }, { additionalProperties: false });
export const AccountSignInBody = Type.Object({ login: Type.String({ maxLength: 64 }), password: Type.String({ maxLength: 200 }) }, { additionalProperties: false });
// Every change is made against the password in force.
export const AccountUpdateBody = Type.Object({
  currentPassword: Type.String({ maxLength: 200 }),
  login: Type.Optional(Login),
  name: Type.Optional(AccountName),
  password: Type.Optional(AdminPassword)
}, { additionalProperties: false });
// ADMIN_TOKEN's way back in: a new password, and a new account name if wanted.
export const AccountRecoverBody = Type.Object({ login: Type.Optional(Login), name: Type.Optional(AccountName), password: AdminPassword }, { additionalProperties: false });

// The owner's invitation: a new admin for a tenant, who sets their own
// password through the one-time link (shared/tenant.mjs, account_tokens).
export const InviteBody = Type.Object({ tenantId: Type.Optional(Type.String({ maxLength: 64 })), login: Login, name: Type.Optional(AccountName), email: Type.Optional(Type.String({ maxLength: 254 })) }, { additionalProperties: false });
// Spending a one-time link: the token it carries, and the password it sets.
export const SetPasswordBody = Type.Object({ token: Type.String({ minLength: 1, maxLength: 512 }), password: AdminPassword }, { additionalProperties: false });
export const ForgotPasswordBody = Type.Object({ login: Type.String({ maxLength: 64 }) }, { additionalProperties: false });
// The owner changing a user's password directly.
export const OwnerPasswordBody = Type.Object({ password: AdminPassword }, { additionalProperties: false });
// The owner turns a restaurant off or on, or renames it.
export const TenantUpdateBody = Type.Object({ status: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("disabled")])), name: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })), signing: Type.Optional(Type.Object({ signer: Type.Optional(Type.String({ maxLength: 20 })), kassenId: Type.Optional(Type.String({ maxLength: 36 })), cashRegisterId: Type.Optional(Type.String({ maxLength: 36 })) }, { additionalProperties: false })) }, { additionalProperties: false });

// A new restaurant: its slug, name and per-tenant config (shared/tenant.mjs).
export const TenantBody = Type.Object({ slug: Type.String({ minLength: 1, maxLength: 64 }), name: Type.Optional(Type.String({ maxLength: 40 })), config: Type.Optional(Type.Any()) }, { additionalProperties: false });

export const PrinterBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 120 }),
  transport: Type.Union([Type.Literal("lan"), Type.Literal("bluetooth"), Type.Literal("usb")]),
  address: Type.String({ minLength: 1, maxLength: 255 }),
  port: Type.Union([Type.Integer({ minimum: 1, maximum: 65535 }), Type.Null()]),
  role: PrintStationSchema,
  enabled: Type.Boolean(),
  capabilities: Type.Optional(Type.Record(Type.String({ maxLength: 80 }), Type.Unknown()))
});

// The print bridge in the restaurant (server/print-agent.mjs): who it is, the
// stations it serves, and what it found at each printer.
const BridgeWorker = Type.String({ minLength: 1, maxLength: 80 });
export const PrintBridgeClaimBody = Type.Object({
  workerId: BridgeWorker,
  roles: Type.Array(PrintStationSchema, { minItems: 1, maxItems: 4, uniqueItems: true }),
  max: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  leaseMs: Type.Optional(Type.Integer({ minimum: 5_000, maximum: 120_000 }))
}, { additionalProperties: false });
export const PrintBridgeDoneBody = Type.Object({ workerId: BridgeWorker, printerId: Type.Optional(Type.String({ maxLength: 80 })) }, { additionalProperties: false });
export const PrintBridgeFailBody = Type.Object({ workerId: BridgeWorker, error: Type.String({ maxLength: 1000 }) }, { additionalProperties: false });
export const PrintBridgeReportBody = Type.Object({
  bridgeId: BridgeWorker,
  name: Type.Optional(Type.String({ maxLength: 80 })),
  version: Type.Optional(Type.String({ maxLength: 40 })),
  printers: Type.Array(Type.Object({
    id: Type.String({ minLength: 1, maxLength: 80 }),
    ok: Type.Boolean(),
    error: Type.Optional(Type.String({ maxLength: 300 }))
  }, { additionalProperties: false }), { maxItems: 50 }),
  discovered: Type.Optional(Type.Array(Type.Object({
    address: Type.String({ minLength: 1, maxLength: 64 }),
    port: Type.Integer({ minimum: 1, maximum: 65535 }),
    escpos: Type.Boolean()
  }, { additionalProperties: false }), { maxItems: 50 }))
}, { additionalProperties: false });

export const TableLockBody = Type.Object({
  locked: Type.Boolean()
});

// A table opened for its guests to order from their phones (开台), or closed.
export const TableOrderingBody = Type.Object({ open: Type.Boolean() }, { additionalProperties: false });

// Tables 1 to count set up at once, each with a code of its own; those already there keep theirs.
/** An error on a guest's phone, a tablet or the console, for the server's log. */
export const ClientErrorBody = Type.Object({
  app: Type.Union([Type.Literal("menu"), Type.Literal("admin"), Type.Literal("pos")]),
  message: Type.String({ minLength: 1, maxLength: 500 }),
  stack: Type.Optional(Type.String({ maxLength: 4000 })),
  path: Type.Optional(Type.String({ maxLength: 200 }))
}, { additionalProperties: false });

// A table booking (shared/reservations.mjs checks the rest: the form of the
// phone and email, the time against the owner's hours).
const ReservationFields = {
  date: Type.String({ minLength: 10, maxLength: 10 }),
  time: Type.String({ minLength: 5, maxLength: 5 }),
  party: Type.Integer({ minimum: 1, maximum: 500 }),
  name: Type.String({ minLength: 1, maxLength: 80 }),
  phone: Type.Optional(Type.String({ maxLength: 30 })),
  email: Type.Optional(Type.String({ maxLength: 254 })),
  notes: Type.Optional(Type.String({ maxLength: 500 }))
};
/** From the booking page. */
export const ReservationBody = Type.Object({
  ...ReservationFields,
  // A mobile number or an email (ReservationFields), either will do: shared/reservations.mjs checks one is there.
  language: Type.Optional(Type.Union([Type.Literal("zh"), Type.Literal("en"), Type.Literal("de")])),
  // The guest's own table, where the restaurant lets guests pick one.
  table: Type.Optional(Type.String({ maxLength: 8 })),
  // One of the owner's dining types (required of a guest while any is on offer; shared/reservations.mjs).
  diningType: Type.Optional(Type.String({ maxLength: 24 }))
}, { additionalProperties: false });
/** Taken by the staff, over the phone or at the door. */
export const StaffReservationBody = Type.Object({
  ...ReservationFields,
  table: Type.Optional(Type.String({ maxLength: 8 }))
}, { additionalProperties: false });
export const RESERVATION_STATUSES = ["pending", "confirmed", "seated", "completed", "cancelled", "declined", "no_show"];
/** A booking changed by the staff: only what is sent changes. */
export const ReservationUpdateBody = Type.Object({
  date: Type.Optional(ReservationFields.date),
  time: Type.Optional(ReservationFields.time),
  party: Type.Optional(ReservationFields.party),
  name: Type.Optional(ReservationFields.name),
  phone: Type.Optional(Type.String({ maxLength: 30 })),
  email: Type.Optional(Type.String({ maxLength: 254 })),
  notes: Type.Optional(Type.String({ maxLength: 500 })),
  status: Type.Optional(literals(RESERVATION_STATUSES)),
  table: Type.Optional(Type.String({ maxLength: 8 }))
}, { additionalProperties: false, minProperties: 1 });

// A party on the walk-in waitlist (shared/waitlist.mjs checks the rest: the
// form of the phone and email). Only name and size are required.
const WaitlistFields = {
  name: Type.String({ minLength: 1, maxLength: 80 }),
  party: Type.Integer({ minimum: 1, maximum: 500 }),
  phone: Type.Optional(Type.String({ maxLength: 30 })),
  email: Type.Optional(Type.String({ maxLength: 254 })),
  notes: Type.Optional(Type.String({ maxLength: 500 })),
  language: Type.Optional(Type.Union([Type.Literal("zh"), Type.Literal("en"), Type.Literal("de")]))
};
/** A party the floor adds at the door. */
export const WaitlistBody = Type.Object({ ...WaitlistFields }, { additionalProperties: false });
export const WAITLIST_STATUSES = ["waiting", "notified", "seated", "left"];
/** A party on the waitlist changed by the floor: only what is sent changes. */
export const WaitlistUpdateBody = Type.Object({
  name: Type.Optional(WaitlistFields.name),
  party: Type.Optional(WaitlistFields.party),
  phone: Type.Optional(Type.String({ maxLength: 30 })),
  email: Type.Optional(Type.String({ maxLength: 254 })),
  notes: Type.Optional(Type.String({ maxLength: 500 })),
  language: Type.Optional(WaitlistFields.language),
  status: Type.Optional(literals(WAITLIST_STATUSES))
}, { additionalProperties: false, minProperties: 1 });

/** The floor's answer to a delivery platform's order (shared/delivery.mjs). */
export const DeliveryActionBody = Type.Object({
  prepMinutes: Type.Optional(Type.Integer({ minimum: 5, maximum: 180 })),
  reason: Type.Optional(Type.Union(["TOO_BUSY", "CLOSED", "ITEM_UNAVAILABLE", "OUTSIDE_DELIVERY_AREA", "OTHER"].map((reason) => Type.Literal(reason))))
}, { additionalProperties: false });

/** A table given another number or label; its card keeps the same code. */
export const TableRenameBody = Type.Object({
  table: Type.Optional(TableNo),
  label: Type.Optional(Type.String({ maxLength: 64 }))
}, { additionalProperties: false });
export const NumberedTablesBody = Type.Object({ count: Type.Integer({ minimum: 1, maximum: 200 }) }, { additionalProperties: false });
export const LetteredTablesBody = Type.Object({ letters: Type.Integer({ minimum: 1, maximum: 26 }), perLetter: Type.Integer({ minimum: 1, maximum: 99 }) }, { additionalProperties: false });

export const TableBody = Type.Object({
  table: TableNo,
  label: Type.Optional(Type.String({ maxLength: 64 })),
  enabled: Type.Optional(Type.Boolean()),
  rotateToken: Type.Optional(Type.Boolean())
});

// Guests' own accounts (shared/customer.mjs). At least a mobile number or an email and a password;
// their form and the password floor are the shared rules'.
const OptionalEmail = Type.Optional(Type.String({ maxLength: 254 }));
const OptionalPhone = Type.Optional(Type.String({ maxLength: 40 }));
// `table`: the table whose code the guest scanned before signing up (with its token in x-table-token): the sign-up bonus.
export const CustomerRegisterBody = Type.Object({ email: OptionalEmail, phone: OptionalPhone, name: Type.Optional(Type.String({ maxLength: 40 })), password: Password, table: Type.Optional(Type.String({ maxLength: 8 })) }, { additionalProperties: false });
// 代客开会员: the till opens a member for a guest who has no smartphone: a name and a mobile number or an email, nothing else.
export const StaffMemberBody = Type.Object({ email: OptionalEmail, phone: OptionalPhone, name: Type.Optional(Type.String({ maxLength: 40 })) }, { additionalProperties: false });
export const CustomerSignInBody = Type.Object({ email: OptionalEmail, phone: OptionalPhone, password: Type.String({ maxLength: 200 }) }, { additionalProperties: false });
// A code to the guest's email, and the code back (shared/email-verify.mjs).
export const EmailCodeBody = Type.Object({ language: Type.Optional(Type.String({ maxLength: 8 })) }, { additionalProperties: false });
// A guest who forgot their password: an email for the code, then the code and a new password (shared/customer-store.mjs).
export const PasswordResetBody = Type.Object({ email: Type.String({ minLength: 3, maxLength: 254 }), language: Type.Optional(Type.String({ maxLength: 8 })) }, { additionalProperties: false });
export const PasswordResetConfirmBody = Type.Object({ email: Type.String({ minLength: 3, maxLength: 254 }), code: Type.String({ maxLength: 12 }), password: Password }, { additionalProperties: false });
// 生日营销: a member sets their birth month and day, or clears it (shared/customer.mjs checks the date).
export const BirthdayBody = Type.Object({
  clear: Type.Optional(Type.Boolean()),
  month: Type.Optional(Type.Integer({ minimum: 1, maximum: 12 })),
  day: Type.Optional(Type.Integer({ minimum: 1, maximum: 31 }))
}, { additionalProperties: false });
export const EmailVerifyBody = Type.Object({ code: Type.String({ minLength: 1, maxLength: 12 }) }, { additionalProperties: false });
// The console's test email to the owner's own address.
export const MailTestBody = Type.Object({ to: Type.String({ minLength: 3, maxLength: 254 }), language: Type.Optional(Type.String({ maxLength: 8 })) }, { additionalProperties: false });
// Every change is made against the password in force.
export const CustomerUpdateBody = Type.Object({
  currentPassword: Type.String({ maxLength: 200 }),
  name: Type.Optional(Type.String({ maxLength: 40 })),
  email: OptionalEmail,
  phone: OptionalPhone,
  password: Type.Optional(Password)
}, { additionalProperties: false });
export const CustomerDeleteBody = Type.Object({ password: Type.String({ maxLength: 200 }) }, { additionalProperties: false });
// The manager's side: points changed by hand, always with a reason; a new password set at the counter.
export const PointsAdjustBody = Type.Object({ delta: Type.Integer({ minimum: -1000000, maximum: 1000000 }), note: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false });
export const CustomerPasswordBody = Type.Object({ password: Password }, { additionalProperties: false });
