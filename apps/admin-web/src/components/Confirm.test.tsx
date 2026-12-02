import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { askConfirm, ConfirmHost } from "./Confirm";
import { closeDayFlow, closingFiguresChanged } from "../features/reports/ReportsPanel";

afterEach(() => { cleanup(); });

describe("in-page confirmation", () => {
  it("resolves true on confirm, false on cancel and on Escape", async () => {
    render(<ConfirmHost />);
    let result: Promise<boolean>;
    act(() => { result = askConfirm({ message: "Delete it?", details: ["Cannot be undone."], danger: true }); });
    expect(screen.getByRole("alertdialog").textContent).toContain("Cannot be undone.");
    const buttons = screen.getAllByRole("button");
    fireEvent.click(buttons[buttons.length - 1]!);
    expect(await result!).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => { result = askConfirm({ message: "Again?" }); });
    fireEvent.click(screen.getAllByRole("button")[0]!);
    expect(await result!).toBe(false);

    act(() => { result = askConfirm({ message: "Esc?" }); });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await result!).toBe(false);
  });
  it("asks one question at a time, in order", async () => {
    render(<ConfirmHost />);
    let first: Promise<boolean>; let second: Promise<boolean>;
    act(() => { first = askConfirm({ message: "one" }); second = askConfirm({ message: "two" }); });
    expect(screen.getByRole("alertdialog").getAttribute("aria-label")).toBe("one");
    fireEvent.click(screen.getAllByRole("button").at(-1)!);
    expect(await first!).toBe(true);
    expect(screen.getByRole("alertdialog").getAttribute("aria-label")).toBe("two");
    fireEvent.click(screen.getAllByRole("button")[0]!);
    expect(await second!).toBe(false);
  });
  it("a queued second danger question starts on Cancel, not on the first one's Confirm", async () => {
    render(<ConfirmHost />);
    let first: Promise<boolean>; let second: Promise<boolean>;
    act(() => { first = askConfirm({ message: "one", danger: true }); second = askConfirm({ message: "two", danger: true }); });
    expect(document.activeElement).toBe(screen.getAllByRole("button")[0]);
    fireEvent.click(screen.getAllByRole("button").at(-1)!);
    expect(await first!).toBe(true);
    expect(screen.getByRole("alertdialog").getAttribute("aria-label")).toBe("two");
    expect(document.activeElement).toBe(screen.getAllByRole("button")[0]);
    fireEvent.click(screen.getAllByRole("button")[0]!);
    expect(await second!).toBe(false);
  });
});

describe("day closing figures", () => {
  const was = { grossCents: 1000, sales: 2, stornos: 0 };
  it("flags a change since the page opened, not an identical or first read", () => {
    expect(closingFiguresChanged(was, { ...was })).toBe(false);
    expect(closingFiguresChanged(was, { ...was, grossCents: 1500, sales: 3 })).toBe(true);
    expect(closingFiguresChanged(was, { ...was, stornos: 1 })).toBe(true);
    expect(closingFiguresChanged(null, was)).toBe(false);
  });
});

describe("day closing flow", () => {
  const totals = { grossCents: 5000, sales: 3, stornos: 0, firstReceiptNo: 1, lastReceiptNo: 3, vat: [], payments: {}, vouchersSoldCents: 0, cashCents: 0 } as never;
  const text = (key: string) => key;
  const money = (cents: number) => `€${cents / 100}`;
  const base = () => ({ shown: null, preview: async () => totals, text, money, closeDay: async () => ({ closing: { closingNo: 7 } }) });

  it("never asks, nor closes, when today's figures cannot be fetched", async () => {
    let asked = 0; let closed = 0;
    const outcome = await closeDayFlow({ ...base(), preview: async () => { throw new Error("offline"); }, ask: async () => { asked += 1; return true; }, closeDay: async () => { closed += 1; return { closing: { closingNo: 1 } }; } });
    expect(outcome.status).toBe("unavailable");
    expect(asked + closed).toBe(0);
  });
  it("closes once on confirm, not at all on cancel", async () => {
    let closed = 0;
    const closeDay = async () => { closed += 1; return { closing: { closingNo: 7 } }; };
    expect(await closeDayFlow({ ...base(), closeDay, ask: async () => false })).toMatchObject({ status: "cancelled" });
    expect(closed).toBe(0);
    expect(await closeDayFlow({ ...base(), closeDay, ask: async () => true })).toEqual({ status: "closed", closingNo: 7 });
    expect(closed).toBe(1);
  });
  it("tells the manager when the figures moved since the page opened", async () => {
    let details: string[] = [];
    await closeDayFlow({ ...base(), shown: { ...(totals as object), grossCents: 100 } as never, ask: async (request) => { details = request.details; return false; } });
    expect(details[0]).toBe("closingFiguresUpdated");
  });
});
