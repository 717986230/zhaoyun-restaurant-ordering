import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModifierGroup, Product } from "@zhaoyun/domain";
import { ConfirmHost } from "../../components/Confirm";
import { SharedModifiersPanel } from "./CatalogPanel";

afterEach(cleanup);

const group = (id: string, zh: string, option: string, priceCents = 0): ModifierGroup => ({
  id, names: { zh, de: zh, en: zh }, selection: "single",
  options: [{ id: `${id}-o`, names: { zh: option, de: option, en: option }, priceCents }]
});
const dish = (id: string, modifiers: ModifierGroup[]) => ({
  id, sku: id, kind: "food", category: "MAIN", names: { zh: `菜${id}`, de: "", en: "" }, description: "", priceCents: 1000,
  vatPercent: 10, allergens: [], details: { time: "", people: "", level: "", ingredients: "" }, appearance: { art: "", pattern: "" },
  media: [], modifiers, available: true, published: true, printStation: "kitchen"
}) as unknown as Product;

describe("SharedModifiersPanel", () => {
  it("shows the shared groups of dishes that arrive after it is on screen, so saving never strips them", () => {
    const onSave = vi.fn(async () => true);
    const { rerender, getAllByDisplayValue } = render(<SharedModifiersPanel products={[]} onSave={onSave} />);
    rerender(<SharedModifiersPanel products={[dish("1", [group("shared-a", "辣度", "加辣", 50)])]} onSave={onSave} />);
    expect(getAllByDisplayValue("辣度").length).toBe(3);
    expect(getAllByDisplayValue("0.5").length).toBe(1);
  });

  it("folds only identical groups, keeps their price, and leaves the dish that differs alone", async () => {
    const onSave = vi.fn(async (_updates: Array<{ id: string; input: { modifiers?: ModifierGroup[] } }>) => true);
    const products = [dish("1", [group("a", "辣度", "加辣", 50)]), dish("2", [group("b", "辣度", "加辣", 50)]), dish("3", [group("c", "辣度", "加辣", 80)])];
    const { getByText, getByRole } = render(<><SharedModifiersPanel products={products} onSave={onSave} /><ConfirmHost /></>);
    fireEvent.click(getByText(/合并为共用/));
    fireEvent.click(getByText("保存并同步到所选菜品"));
    const buttons = await waitFor(() => getByRole("alertdialog").querySelectorAll("button"));
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const updates = onSave.mock.calls[0]![0];
    expect(updates.map((update) => update.id)).toEqual(["1", "2"]);
    expect(updates[0]!.input.modifiers![0]!.options[0]!.priceCents).toBe(50);
  });

  it("says so when a shared group is ticked for no dish, instead of dropping it silently", () => {
    const onSave = vi.fn(async () => true);
    const { getByText, getByRole } = render(<SharedModifiersPanel products={[dish("1", [])]} onSave={onSave} />);
    fireEvent.click(getByText("＋ 新建规格组"));
    fireEvent.click(getByText("保存并同步到所选菜品"));
    expect(getByRole("alert").textContent).toContain("没有勾选");
    expect(onSave).not.toHaveBeenCalled();
  });
});
