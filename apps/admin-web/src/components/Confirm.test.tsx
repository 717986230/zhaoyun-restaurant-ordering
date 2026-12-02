import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { askConfirm, ConfirmHost } from "./Confirm";
import { closingFiguresChanged } from "../features/reports/ReportsPanel";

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
