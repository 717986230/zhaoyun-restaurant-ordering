import { RestaurantApi, toProduct } from "@zhaoyun/api-client";
import { restaurantHeaders, restaurantSlug } from "./restaurant";
import { tableNo, tableToken } from "./table";

export function apiBaseUrl(): string {
  // A device configured by hand wins; then the address baked in at build time;
  // then the origin, which inside the Capacitor shell is localhost and has
  // nothing listening on it.
  const built = import.meta.env.VITE_API_BASE?.replace(/\/+$/, "");
  const fallback = location.port === "5173" ? "http://127.0.0.1:8787" : built || location.origin;
  return localStorage.getItem("zy_api_base") || fallback;
}

const customerKey = "zy_customer_token";

/** The signed-in guest's session token (shared/customer.mjs), or "". */
export function customerToken(): string {
  try {
    return localStorage.getItem(customerKey) || "";
  } catch {
    return "";
  }
}

export function setCustomerToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(customerKey, token);
    else localStorage.removeItem(customerKey);
  } catch { /* Private browsing: signed in for this visit only. */ }
}

// Settle which restaurant this phone is ordering from before anything reads the table or the guest's session.
restaurantSlug();

export const restaurantApi = new RestaurantApi({
  baseUrl: apiBaseUrl,
  headers: () => ({ ...restaurantHeaders(), "x-table-token": tableToken(), "x-customer-token": customerToken() }),
  socketParams: () => ({ table: tableNo(), ...(restaurantSlug() ? { restaurant: restaurantSlug() } : {}) })
});

/** Kept as a name for the callers here; the mapping itself is shared with the admin console. */
export const mapApiProduct = toProduct;
