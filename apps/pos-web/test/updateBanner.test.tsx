import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UpdateBanner, updateNeedsConfirm } from "../src/UpdateBanner";

afterEach(() => { cleanup(); document.body.innerHTML = ""; });
const t = (key: string) => key;

describe("update banner", () => {
  it("decides: bare floor reloads, anything else asks", () => {
    expect(updateNeedsConfirm("floor", false)).toBe(false);
    expect(updateNeedsConfirm("order", false)).toBe(true);
    expect(updateNeedsConfirm("floor", true)).toBe(true);
  });
  it("reloads at once from the bare floor", () => {
    const reload = vi.fn();
    render(<UpdateBanner screenName="floor" t={t} reload={reload} />);
    fireEvent.click(screen.getByText(/appUpdateReady/));
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("asks on the order screen; cancel does not reload, confirm does", () => {
    const reload = vi.fn();
    render(<UpdateBanner screenName="order" t={t} reload={reload} />);
    fireEvent.click(screen.getByText(/appUpdateReady/));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("cancel"));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByText(/appUpdateReady/));
    fireEvent.click(screen.getAllByText("appUpdateReady").find((el) => el.closest("[role=alertdialog]")) as HTMLElement);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("asks on the floor when a dialog is open", () => {
    const reload = vi.fn();
    const dialog = document.createElement("div"); dialog.setAttribute("role", "dialog"); document.body.appendChild(dialog);
    render(<UpdateBanner screenName="floor" t={t} reload={reload} />);
    fireEvent.click(screen.getByText(/appUpdateReady/));
    expect(reload).not.toHaveBeenCalled();
  });
});
