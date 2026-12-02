import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Product } from "@zhaoyun/domain";
import { ProductMedia, artInitial } from "./CatalogScreen";

afterEach(() => { cleanup(); });

const noPhoto = {
  id: "p1", names: { zh: "牛肉拉面", de: "Rindfleisch-Ramen", en: "Beef ramen" },
  appearance: { art: "#223", pattern: "lines" }, media: []
} as unknown as Product;

describe("dish with no picture", () => {
  it.each([["zh", "牛肉拉面"], ["de", "Rindfleisch-Ramen"], ["en", "Beef ramen"]] as const)("shows its name in %s", (language, name) => {
    const { container } = render(<ProductMedia product={noPhoto} language={language} />);
    expect(container.querySelector(".art-name")?.textContent).toBe(name);
  });
  it("a thumbnail holds its place with the first letter, not the whole name", () => {
    const { container } = render(<ProductMedia product={noPhoto} language="en" size="thumb" />);
    expect(container.querySelector(".art-name")).toBeNull();
    expect(container.querySelector(".art-initial")?.textContent).toBe("B");
  });
  it("a dish inside a set collage draws no name (they would pile up)", () => {
    const { container } = render(<ProductMedia product={noPhoto} language="en" named={false} />);
    expect(container.querySelector(".art-name, .art-initial")).toBeNull();
  });
});

describe("placeholder initial", () => {
  it("takes the first letter, not a digit or a symbol", () => {
    expect(artInitial("牛肉拉面")).toBe("牛");
    expect(artInitial("12 · Beef ramen")).toBe("B");
    expect(artInitial("Éclair")).toBe("É");
    expect(artInitial("🍜 Ramen")).toBe("R");
    expect(artInitial("123")).toBe("");
  });
});
