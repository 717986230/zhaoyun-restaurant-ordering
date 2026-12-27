import { describe, expect, it } from "vitest";
import { normalizeRestaurantSlug, resolveRestaurantSlug } from "./restaurant";

describe("which restaurant a phone orders from", () => {
  it("takes the link's address over the stored one", () => {
    expect(resolveRestaurantSlug("?restaurant=Golden-Dragon", "old-place")).toBe("golden-dragon");
  });
  it("keeps the stored address when the link has none", () => {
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
