import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Product } from "@zhaoyun/domain";
import { ProductMedia } from "./CatalogScreen";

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
  it("thumbnails carry no name", () => {
    const { container } = render(<ProductMedia product={noPhoto} language="en" size="thumb" />);
    expect(container.querySelector(".art-name")).toBeNull();
  });
});
