import { describe, expect, it } from "vitest";
import { categoryName, matchCategory } from "./categoryName";

describe("categoryName", () => {
  it("prefers the shop's own name, then the built-in translation, then the value", () => {
    expect(categoryName("RAMEN", "zh")).toBe("拉面");
    expect(categoryName("RAMEN", "zh", { RAMEN: { zh: "招牌面" } })).toBe("招牌面");
    expect(categoryName("RAMEN", "de", { RAMEN: { zh: "招牌面" } })).toBe("RAMEN");
    expect(categoryName("CHEFS PICK", "zh")).toBe("CHEFS PICK");
  });
  it("matches a typed translated or custom name to the existing category", () => {
    expect(matchCategory("拉面", ["SUSHI", "RAMEN"])).toBe("RAMEN");
    expect(matchCategory("ramen", ["RAMEN"])).toBe("RAMEN");
    expect(matchCategory("招牌面", ["RAMEN"], { RAMEN: { zh: "招牌面" } })).toBe("RAMEN");
    expect(matchCategory("新品", ["RAMEN"])).toBeNull();
  });
});
