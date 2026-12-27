const KEY = "zy_return_to_cart";

/** The guest left the cart to sign in or register to order: bring them back to it afterwards. */
export function markReturnToCart(): void {
  try { sessionStorage.setItem(KEY, "1"); } catch { /* private mode */ }
}

/** True once, after a sign-in that began in the cart. */
export function takeReturnToCart(): boolean {
  try {
    const on = sessionStorage.getItem(KEY) === "1";
    if (on) sessionStorage.removeItem(KEY);
    return on;
  } catch { return false; }
}
