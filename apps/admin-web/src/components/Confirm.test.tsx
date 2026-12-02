import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { askConfirm, ConfirmHost } from "./Confirm";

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
});
