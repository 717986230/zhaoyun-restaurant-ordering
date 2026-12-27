/**
 * Which restaurant this phone is ordering from, when the server hosts more
 * than one (docs/multi-tenancy.md). A restaurant's menu link carries its
 * address, `?restaurant=<slug>`. The address is kept for this browsing
 * session only (a refresh, a move between the menu and the booking page), so
 * a link without one — the default restaurant's own address and its old QR
 * codes — always lands on the default restaurant, whatever the phone visited
 * before. An empty slug sends nothing.
 *
 * The guest's sign-in and table belong to one restaurant: the phone notes
 * whose they are, and drops them when it is now somewhere else.
 */
const sessionKey = "zy_restaurant";
const ownerKey = "zy_restaurant_of_guest";
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;

export function normalizeRestaurantSlug(value: string | null | undefined): string {
  const slug = String(value ?? "").trim().toLowerCase();
  return SLUG.test(slug) ? slug : "";
}

/** Pure resolution: the link's address wins over this session's. */
export function resolveRestaurantSlug(search: string, sessionSlug: string | null): string {
  return normalizeRestaurantSlug(new URLSearchParams(search).get("restaurant")) || normalizeRestaurantSlug(sessionSlug);
}

function readSession(): string | null {
  try { return sessionStorage.getItem(sessionKey); } catch { return null; }
}

export function restaurantSlug(): string {
  const slug = resolveRestaurantSlug(location.search, readSession());
  try {
    if (slug) sessionStorage.setItem(sessionKey, slug);
    // A guest session or table that belongs to another restaurant means nothing here.
    const owner = normalizeRestaurantSlug(localStorage.getItem(ownerKey));
    if (owner !== slug) {
      localStorage.removeItem("zy_customer_token");
      localStorage.removeItem("zy_table_no");
      localStorage.removeItem("zy_table_token");
      localStorage.removeItem("zy_table_at");
      if (slug) localStorage.setItem(ownerKey, slug);
      else localStorage.removeItem(ownerKey);
    }
  } catch { /* Private browsing keeps it for this visit only. */ }
  return slug;
}

/** The header every request carries; empty for the default restaurant. */
export function restaurantHeaders(): Record<string, string> {
  const slug = restaurantSlug();
  return slug ? { "x-restaurant": slug } : {};
}
