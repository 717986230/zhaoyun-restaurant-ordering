import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminProductInput } from "@zhaoyun/api-client";
import type { PrinterProfile, Product } from "@zhaoyun/domain";
import { ConfirmHost } from "../../components/Confirm";
import { PrintTargets } from "./SettingsPanel";

afterEach(cleanup);

const dish = (id: string, category: string, printStation: string, printPrinterId: string | null = null) => ({
  id, sku: id, kind: "food", category, names: { zh: id, de: "", en: "" }, description: "", priceCents: 1250,
  vatPercent: 10, allergens: ["A"], details: { time: "", people: "", level: "", ingredients: "" }, appearance: { art: "", pattern: "" },
  media: [], modifiers: [], available: false, published: true, printStation, printPrinterId
}) as unknown as Product;
const printers = [{ id: "p1", name: "酒水打印机", transport: "lan", address: "", port: 9100, role: "bar", enabled: true }] as unknown as PrinterProfile[];
const products = [dish("1", "MAIN", "kitchen"), dish("2", "MAIN", "sushi"), dish("3", "DRINKS", "bar", "p1")];
type Updates = Array<{ id: string; input: AdminProductInput }>;

function open() {
  const onSave = vi.fn(async (_updates: Updates) => true);
  const view = render(<><PrintTargets products={products} printers={printers} onSave={onSave} /><ConfirmHost /></>);
  const row = (category: string) => view.container.querySelector(`li[data-category="${category}"]`)!;
  const pick = (category: string, value: string) => fireEvent.change(row(category).querySelector("select")!, { target: { value } });
  const answer = async (yes: boolean) => {
    const buttons = await waitFor(() => view.getByRole("alertdialog").querySelectorAll("button"));
    fireEvent.click(buttons[yes ? buttons.length - 1 : 0]!);
  };
  return { onSave, row, pick, answer };
}

describe("Printer by category", () => {
  it("shows where a category prints now, exceptions included, and saves nothing by itself", () => {
    const { onSave, row } = open();
    expect(row("MAIN").textContent).toContain("厨房 × 1");
    expect(row("MAIN").textContent).toContain("寿司台 × 1");
    expect(row("MAIN").textContent).not.toContain("税率");
    expect(row("DRINKS").textContent).toContain("酒水打印机 × 1");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("pins only the picked category, with the printer's own station, and keeps the rest of the dish", async () => {
    const { onSave, pick, answer } = open();
    pick("MAIN", "printer:p1");
    await answer(true);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const updates = onSave.mock.calls[0]![0];
    expect(updates.map((update) => update.id)).toEqual(["1", "2"]);
    expect(updates[0]!.input).toMatchObject({ printStation: "bar", printPrinterId: "p1", price: 12.5, allergens: ["A"], available: false });
  });

  it("a station takes the pin off, and only dishes that change are saved", async () => {
    const { onSave, pick, answer } = open();
    pick("DRINKS", "station:bar");
    await answer(true);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave.mock.calls[0]![0][0]!.input).toMatchObject({ printStation: "bar", printPrinterId: null });
    pick("MAIN", "station:kitchen");
    await answer(true);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
    expect(onSave.mock.calls[1]![0].map((update) => update.id)).toEqual(["2"]);
  });

  it("does nothing when the question is answered with no", async () => {
    const { onSave, pick, answer } = open();
    pick("MAIN", "station:bar");
    await answer(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onSave).not.toHaveBeenCalled();
  });
});
