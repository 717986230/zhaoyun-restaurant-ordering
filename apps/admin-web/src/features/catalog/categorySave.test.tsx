import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Product } from "@zhaoyun/domain";
import { CatalogPanel } from "./CatalogPanel";

afterEach(cleanup);

function dish(id: string, category: string): Product {
  return {
    id, sku: `SKU-${id}`, kind: "food", category,
    names: { zh: `菜${id}`, de: "", en: "" }, description: "", priceCents: 1000, vatPercent: 10,
    allergens: [], details: { ingredients: "", time: "", people: "", level: "" },
    appearance: { art: "", pattern: "lines" }, modifiers: [], bundleItems: [],
    available: true, published: true, sortOrder: 0, printStation: "kitchen", media: [],
    createdAt: "", updatedAt: ""
  } as unknown as Product;
}

function open(products: Product[], onSave: ReturnType<typeof vi.fn>, navLabels = {}) {
  return render(<CatalogPanel
    products={products} printers={[]} editing={products[0]!} filter="all" mediaUrl={(path) => path}
    onFilter={() => undefined} query="" onQuery={() => undefined} onEdit={() => undefined}
    onSave={onSave as never} onBulkSave={async () => undefined}
    onDelete={async () => undefined} onRefresh={async () => undefined} onDuplicate={async () => undefined}
    featuredIds={[]} navLabels={navLabels} onToggleFeatured={() => undefined}
  />);
}

function typeNewCategory(container: HTMLElement, value: string) {
  fireEvent.change(container.querySelector("select[name=category]") as HTMLSelectElement, { target: { value: "__new__" } });
  fireEvent.change(container.querySelector("input[name=category]") as HTMLInputElement, { target: { value } });
  fireEvent.submit(container.querySelector("input[name=category]")!.closest("form") as HTMLFormElement);
}

describe("saving a dish under a typed category name", () => {
  it("files 拉面 under the existing RAMEN code, not as a new category", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const { container } = open([dish("a", "SUSHI"), dish("b", "RAMEN")], onSave);
    typeNewCategory(container, "拉面");
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0].category).toBe("RAMEN");
  });

  it("blocks the save when two categories share the typed name", async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    const labels = { RAMEN: { zh: "招牌" }, SUSHI: { zh: "招牌" } };
    const { container, findByRole } = open([dish("a", "SUSHI"), dish("b", "RAMEN")], onSave, labels);
    typeNewCategory(container, "招牌");
    expect((await findByRole("alert")).textContent).toContain("下拉");
    expect(onSave).not.toHaveBeenCalled();
  });
});
