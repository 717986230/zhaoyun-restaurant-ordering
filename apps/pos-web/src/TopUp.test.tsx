// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  member: vi.fn(),
  topUp: vi.fn(),
  memberVisit: vi.fn()
}));
vi.mock("./App", () => ({ api }));
vi.mock("./BookingScanner", () => ({ BookingScanner: () => null }));

import { ConfirmHost } from "./Confirm";
import { bonusOf, TopUp } from "./TopUp";

const t = ((key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key)) as never;
const pos = { t, money: (cents: number) => `€${(cents / 100).toFixed(2)}`, notify: vi.fn(), failed: vi.fn() } as never;

beforeEach(() => {
  api.member.mockResolvedValue({ member: { id: "m1", name: "Lena", email: "", phone: "", points: 0, balanceCents: 10000 }, topUp: { enabled: true, tiers: [{ thresholdCents: 50000, bonusCents: 5000 }, { thresholdCents: 100000, bonusCents: 20000 }] } });
  api.topUp.mockResolvedValue({ receipt: { lines: [{ kind: "topup", bonusCents: 5000 }] }, member: { id: "m1", name: "Lena", balanceCents: 0, points: 0 } });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function fill(amount: string) {
  render(<><TopUp pos={pos} go={() => undefined} /><ConfirmHost okLabel="OK" cancelLabel="NO" /></>);
  fireEvent.change(screen.getByPlaceholderText("memberLoginHint"), { target: { value: "lena@example.at" } });
  fireEvent.click(screen.getByText("memberFind"));
  await screen.findByText("Lena", { exact: false });
  fireEvent.change(screen.getAllByPlaceholderText("0.00")[0]!, { target: { value: amount } });
  fireEvent.click(screen.getByText("topUpReasonNormal"));
}
const submit = () => document.querySelector(".pos-primary") as HTMLButtonElement;

describe("a large top-up asks once, and never books twice", () => {
  it("picks the best bonus tier the amount reaches", () => {
    const tiers = [{ thresholdCents: 50000, bonusCents: 5000 }, { thresholdCents: 100000, bonusCents: 20000 }];
    expect([bonusOf(tiers, 49999), bonusOf(tiers, 60000), bonusOf(tiers, 100000)]).toEqual([0, 5000, 20000]);
  });
  it("a small top-up books at once, with no question", async () => {
    await fill("100");
    fireEvent.click(submit());
    await waitFor(() => expect(api.topUp).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("a big one shows the bonus and the balance afterwards, and a double tap books once", async () => {
    await fill("600");
    fireEvent.click(submit());
    fireEvent.click(submit());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain('"amount":"€600.00"');
    expect(dialog.textContent).toContain('"bonus":"€50.00"');
    expect(dialog.textContent).toContain('"balance":"€750.00"');
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    expect(api.topUp).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: /topUpConfirm/ })); });
    await waitFor(() => expect(api.topUp).toHaveBeenCalledTimes(1));
  });
  it("cancelling books nothing and frees the button again", async () => {
    await fill("600");
    fireEvent.click(submit());
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "NO" })); });
    expect(api.topUp).not.toHaveBeenCalled();
    await waitFor(() => expect((submit() as HTMLButtonElement).disabled).toBe(false));
  });
});
