import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminProductInput } from "@zhaoyun/api-client";
import type { PrinterProfile, Product } from "@zhaoyun/domain";
import { PrintTargets } from "./SettingsPanel";

afterEach(cleanup);

const dish = (id: string, category: string, printStation: string, printPrinterId: string | null = null) => ({
  id, sku: id, kind: "food", category, names: { zh: id, de: "", en: "" }, description: "", priceCents: 1250,
  vatPercent: 10, allergens: ["A"], details: { time: "", people: "", level: "", ingredients: "" }, appearance: { art: "", pattern: "" },
  media: [], modifiers: [], available: false, published: true, printStation, printPrinterId
}) as unknown as Product;
const printers = [{ id: "p1", name: "酒水打印机", transport: "lan", address: "", port: 9100, role: "bar", enabled: true }] as unknown as PrinterProfile[];
const products = [dish("1", "MAIN", "kitchen"), dish("2", "MAIN", "kitchen"), dish("3", "MAIN", "sushi"), dish("4", "DRINKS", "bar", "p1")];
type Updates = Array<{ id: string; input: AdminProductInput }>;

function open(menu = products) {
  const onSave = vi.fn(async (_updates: Updates) => true);
  const { container } = render(<PrintTargets products={menu} printers={printers} onSave={onSave} />);
  const row = (category: string) => container.querySelector(`li[data-category="${category}"]`)!;
  const pick = (category: string, value: string) => fireEvent.change(row(category).querySelector("select")!, { target: { value } });
  const apply = (category: string) => row(category).querySelector<HTMLButtonElement>(".primary-action");
  return { onSave, row, pick, apply };
}

describe("Printer by category", () => {
  it("shows where a category prints now and saves nothing by itself", () => {
    const { onSave, row, pick } = open();
    expect(row("MAIN").textContent).toContain("厨房 × 2");
    expect(row("MAIN").textContent).toContain("寿司台 × 1");
    expect(row("DRINKS").textContent).toContain("酒水打印机 × 1");
    pick("MAIN", "printer:p1");
    fireEvent.click(row("MAIN").querySelector(".ghost-action")!);
    expect(row("MAIN").querySelector(".print-target-review")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("names the exceptions and leaves them alone unless ticked", async () => {
    const { onSave, row, pick, apply } = open();
    pick("MAIN", "printer:p1");
    const review = row("MAIN").querySelector("fieldset")!;
    expect(review.querySelectorAll("label")).toHaveLength(1);
    expect(review.textContent).toContain("3");
    fireEvent.click(apply("MAIN")!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0].map((update) => update.id)).toEqual(["1", "2"]);
    expect(onSave.mock.calls[0]![0][0]!.input).toMatchObject({ printStation: "bar", printPrinterId: "p1", price: 12.5, allergens: ["A"], available: false });
  });

  it("takes a ticked exception along", async () => {
    const { onSave, row, pick, apply } = open();
    pick("MAIN", "station:bar");
    fireEvent.click(row("MAIN").querySelector("input[type=checkbox]")!);
    fireEvent.click(apply("MAIN")!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0].map((update) => update.id)).toEqual(["1", "2", "3"]);
  });

  it("a station takes a printer pin off", async () => {
    const { onSave, pick, apply } = open();
    pick("DRINKS", "station:bar");
    fireEvent.click(apply("DRINKS")!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0][0]!.input).toMatchObject({ printStation: "bar", printPrinterId: null });
  });

  it("with no usual place every dish is asked about, and nothing is changed until one is ticked", () => {
    const { row, pick, apply } = open([dish("1", "MAIN", "kitchen"), dish("2", "MAIN", "sushi")]);
    pick("MAIN", "station:bar");
    expect(row("MAIN").querySelectorAll("fieldset label")).toHaveLength(2);
    expect(apply("MAIN")!.disabled).toBe(true);
  });
});
