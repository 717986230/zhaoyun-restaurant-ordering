import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiLoyalty } from "@zhaoyun/contracts";
import type { Product } from "@zhaoyun/domain";
import { RewardsForm } from "./MemberSettings";

afterEach(() => { cleanup(); });
const dish = (id: string, zh: string, published = true) => ({ id, sku: id, kind: "food", published, names: { zh, de: zh, en: zh } }) as unknown as Product;
const loyalty: ApiLoyalty = { enabled: true, pointsPerEuro: 2, eurosPerPoint: 5, rewards: [{ productId: "a", points: 50 }], maxRewardsPerOrder: 1 };

describe("reward dishes form", () => {
  it("adds a dish and saves it with the rate and the switch untouched", () => {
    const onSave = vi.fn();
    render(<RewardsForm loyalty={loyalty} products={[dish("a", "拉面"), dish("b", "饺子"), dish("c", "隐藏", false)]} onSave={onSave} />);
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(["", "b"]);
    fireEvent.change(select, { target: { value: "b" } });
    fireEvent.click(screen.getAllByRole("button").find((button) => (button as HTMLButtonElement).type === "button" && !(button as HTMLButtonElement).disabled && button.textContent?.includes("+"))!);
    fireEvent.click(screen.getAllByRole("button").find((button) => (button as HTMLButtonElement).type === "submit")!);
    expect(onSave).toHaveBeenCalledWith({ ...loyalty, rewards: [{ productId: "a", points: 50 }, { productId: "b", points: 100 }] });
  });
  it("refuses a dish that costs 0 points", () => {
    render(<RewardsForm loyalty={loyalty} products={[dish("a", "拉面")]} onSave={vi.fn()} />);
    const points = screen.getAllByRole("textbox")[0] as HTMLInputElement;
    fireEvent.change(points, { target: { value: "" } });
    expect((screen.getAllByRole("button").find((button) => (button as HTMLButtonElement).type === "submit") as HTMLButtonElement).disabled).toBe(true);
  });
});
