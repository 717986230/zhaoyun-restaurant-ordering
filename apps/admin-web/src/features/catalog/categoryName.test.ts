import { describe, expect, it } from "vitest";
import { categoryName, resolveCategory } from "./categoryName";

describe("categoryName", () => {
  it("prefers the shop's own name, then the built-in translation, then the value", () => {
    expect(categoryName("RAMEN", "zh")).toBe("拉面");
    expect(categoryName("RAMEN", "zh", { RAMEN: { zh: "招牌面" } })).toBe("招牌面");
    expect(categoryName("RAMEN", "de", { RAMEN: { zh: "招牌面" } })).toBe("RAMEN");
    expect(categoryName("CHEFS PICK", "zh")).toBe("CHEFS PICK");
  });
  it("matches a typed translated or custom name to the existing category", () => {
    expect(resolveCategory("拉面", ["SUSHI", "RAMEN"])).toEqual({ kind: "existing", code: "RAMEN" });
    expect(resolveCategory("ramen", ["RAMEN"])).toEqual({ kind: "existing", code: "RAMEN" });
    expect(resolveCategory("招牌面", ["RAMEN"], { RAMEN: { zh: "招牌面" } })).toEqual({ kind: "existing", code: "RAMEN" });
    expect(resolveCategory("新品", ["RAMEN"])).toEqual({ kind: "new" });
  });
  it("never picks silently when two categories share a name", () => {
    const labels = { RAMEN: { zh: "招牌" }, SUSHI: { zh: "招牌" } };
    expect(resolveCategory("招牌", ["RAMEN", "SUSHI"], labels)).toEqual({ kind: "conflict", codes: ["RAMEN", "SUSHI"] });
    // an exact stored code still wins over a shared display name
    expect(resolveCategory("SUSHI", ["RAMEN", "SUSHI"], { RAMEN: { zh: "SUSHI" } })).toEqual({ kind: "existing", code: "SUSHI" });
  });
});
