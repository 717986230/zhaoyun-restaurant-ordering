/**
 * Which restaurant this phone is ordering from, when the server hosts more
 * than one (docs/multi-tenancy.md). A restaurant's menu link carries its
 * address, `?restaurant=<slug>`; the phone keeps it, so the menu, a booking
 * and a sign-in all ask for the same restaurant afterwards. A link without one
 * keeps whatever the phone had, and a phone that never had one is the
 * server's default restaurant (an empty slug sends nothing).
 */
const storageKey = "zy_restaurant";
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;

export function normalizeRestaurantSlug(value: string | null | undefined): string {
  const slug = String(value ?? "").trim().toLowerCase();
  return SLUG.test(slug) ? slug : "";
}

/** Pure resolution: the link's address wins over the stored one. */
export function resolveRestaurantSlug(search: string, stored: string | null): string {
  return normalizeRestaurantSlug(new URLSearchParams(search).get("restaurant")) || normalizeRestaurantSlug(stored);
}

function read(): string | null {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}

export function restaurantSlug(): string {
  const stored = read();
  const slug = resolveRestaurantSlug(location.search, stored);
  if (slug !== normalizeRestaurantSlug(stored)) {
    try {
      localStorage.setItem(storageKey, slug);
      // Another restaurant's guest session and table mean nothing here.
      localStorage.removeItem("zy_customer_token");
      localStorage.removeItem("zy_table_no");
      localStorage.removeItem("zy_table_token");
      localStorage.removeItem("zy_table_at");
    } catch { /* Private browsing keeps it for this visit only. */ }
  }
  return slug;
}

/** The header every request carries; empty for the default restaurant. */
export function restaurantHeaders(): Record<string, string> {
  const slug = restaurantSlug();
  return slug ? { "x-restaurant": slug } : {};
}
