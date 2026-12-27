import { describe, expect, it } from "vitest";
import type { ModifierGroup } from "@zhaoyun/domain";
import { applyShared } from "./CatalogPanel";

const group = (id: string, zh: string, price = 0): ModifierGroup => ({ id, names: { zh, de: "", en: "" }, selection: "single", options: [{ id: `${id}-o`, names: { zh: "加辣", de: "", en: "" }, priceCents: price }] });

describe("applyShared", () => {
  const library = [group("shared-spice", "辣度", 50)];
  it("replaces a dish's own same-named group in place, keeping the order", () => {
    const next = applyShared([group("a", "配料"), group("b", "辣度"), group("c", "大小")], library, () => true);
    expect(next.map((g) => g.id)).toEqual(["a", "shared-spice", "c"]);
    expect(next[1]!.options[0]!.priceCents).toBe(50);
  });
  it("adds at the end, rewrites an old shared copy, and drops it when unused", () => {
    expect(applyShared([group("a", "配料")], library, () => true).map((g) => g.id)).toEqual(["a", "shared-spice"]);
    expect(applyShared([group("shared-spice", "辣度", 10)], library, () => true)[0]!.options[0]!.priceCents).toBe(50);
    expect(applyShared([group("a", "配料"), group("shared-spice", "辣度")], library, () => false).map((g) => g.id)).toEqual(["a"]);
  });
});
