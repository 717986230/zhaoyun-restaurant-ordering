import { describe, expect, it, vi } from "vitest";
import { normalizeRestaurantSlug, resolveRestaurantSlug } from "./restaurant";

describe("which restaurant a phone orders from", () => {
  it("takes the link's address over the stored one", () => {
    expect(resolveRestaurantSlug("?restaurant=Golden-Dragon", "old-place")).toBe("golden-dragon");
  });
  it("keeps this session's address when the link has none (a refresh, a move to the booking page)", () => {
    expect(resolveRestaurantSlug("?table=05", "old-place")).toBe("old-place");
  });
  it("is the default restaurant when there is nothing", () => {
    expect(resolveRestaurantSlug("", null)).toBe("");
  });
  it("ignores an address that is not a restaurant's", () => {
    expect(normalizeRestaurantSlug("../x")).toBe("");
    expect(resolveRestaurantSlug("?restaurant=%3Cscript%3E", null)).toBe("");
  });
});

describe("a phone that visited another restaurant", () => {
  const store = (): Storage => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), clear: () => map.clear(), key: () => null, length: 0 } as Storage;
  };
  it("lands on the default restaurant from a plain link, with the other one's sign-in dropped", async () => {
    const local = store();
    const session = store();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("location", { search: "?restaurant=zweites" });
    const { restaurantSlug, restaurantHeaders } = await import("./restaurant");
    expect(restaurantSlug()).toBe("zweites");
    local.setItem("zy_customer_token", "guest-of-zweites");
    expect(restaurantHeaders()).toEqual({ "x-restaurant": "zweites" });
    // Later: a new browsing session opens the default restaurant's own address.
    session.clear();
    vi.stubGlobal("location", { search: "" });
    expect(restaurantSlug()).toBe("");
    expect(restaurantHeaders()).toEqual({});
    expect(local.getItem("zy_customer_token")).toBeNull();
    vi.unstubAllGlobals();
  });
});
