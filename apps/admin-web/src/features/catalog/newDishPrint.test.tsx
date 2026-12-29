import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrinterProfile, Product } from "@zhaoyun/domain";
import { CatalogPanel } from "./CatalogPanel";

afterEach(cleanup);

const dish = (id: string, category: string, printStation: string, printPrinterId: string | null = null) => ({
  id, sku: id, kind: "food", category, names: { zh: `菜${id}`, de: "", en: "" }, description: "", priceCents: 1000, vatPercent: 10,
  allergens: [], details: { ingredients: "", time: "", people: "", level: "" }, appearance: { art: "", pattern: "lines" },
  modifiers: [], bundleItems: [], available: true, published: true, sortOrder: 0, printStation, printPrinterId, media: []
}) as unknown as Product;
const printers = [{ id: "p1", name: "酒水打印机", transport: "lan", address: "", port: 9100, role: "bar", enabled: true }] as unknown as PrinterProfile[];

function open(products: Product[], editing: Product | null = null) {
  const onSave = vi.fn().mockResolvedValue(true);
  const { container } = render(<CatalogPanel
    products={products} printers={printers} editing={editing} filter="all" mediaUrl={(path) => path}
    onFilter={() => undefined} query="" onQuery={() => undefined} onEdit={() => undefined} onSave={onSave as never} onBulkSave={async () => undefined}
    onDelete={async () => undefined} onRefresh={async () => undefined} onDuplicate={async () => undefined}
    featuredIds={[]} navLabels={{}} onToggleFeatured={() => undefined}
  />);
  const target = () => container.querySelector<HTMLSelectElement>("select[name=printTarget]");
  const category = (value: string) => fireEvent.change(container.querySelector("select[name=category]")!, { target: { value } });
  const submit = async () => {
    fireEvent.submit(container.querySelector("#productForm")!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    return onSave.mock.calls[0]![0];
  };
  return { container, target, category, submit };
}

describe("where a new dish prints", () => {
  const menu = [dish("1", "MAIN", "kitchen"), dish("2", "DRINKS", "bar", "p1"), dish("3", "DRINKS", "bar", "p1"), dish("4", "DRINKS", "front"), dish("5", "MIXED", "bar"), dish("6", "MIXED", "sushi")];

  it("follows most of its category, printer included", async () => {
    const { target, category, submit } = open(menu);
    category("MAIN");
    expect(target()!.value).toBe("station:kitchen");
    category("DRINKS");
    expect(target()!.value).toBe("printer:p1");
    expect(await submit()).toMatchObject({ category: "DRINKS", printStation: "bar", printPrinterId: "p1" });
  });

  it("has to be chosen when the category is split or new", () => {
    const { container, target, category } = open(menu);
    category("MIXED");
    expect(target()!.value).toBe("");
    expect(target()!.required).toBe(true);
    category("__new__");
    fireEvent.change(container.querySelector("input[name=category]")!, { target: { value: "DESSERT" } });
    expect(target()!.value).toBe("");
  });

  it("keeps a choice made by hand", async () => {
    const { target, category, submit } = open(menu);
    category("DRINKS");
    fireEvent.change(target()!, { target: { value: "station:front" } });
    expect(await submit()).toMatchObject({ printStation: "front", printPrinterId: null });
  });

  it("goes where the whole menu prints when that is one place", () => {
    const { container, target, category } = open([dish("1", "MAIN", "kitchen")]);
    category("__new__");
    fireEvent.change(container.querySelector("input[name=category]")!, { target: { value: "DESSERT" } });
    expect(target()!.value).toBe("station:kitchen");
  });

  it("never moves a saved dish, even into another category", async () => {
    const { container, category, submit } = open(menu, menu[0]!);
    category("DRINKS");
    expect(container.querySelectorAll("select[name=printTarget]")).toHaveLength(1);
    expect(await submit()).toMatchObject({ category: "DRINKS", printStation: "kitchen", printPrinterId: null });
  });
});
