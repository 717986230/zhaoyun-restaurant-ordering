import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiCustomer } from "@zhaoyun/contracts";
import { DeleteMemberDialog, deleteConfirmed, deleteKeyOf } from "./DeleteMemberDialog";
import { realTableCount } from "../reports/TodayPanel";

afterEach(() => { cleanup(); });
const member = (over: Partial<ApiCustomer>) => ({ id: "0b6f2c1e-uuid", email: "", phone: "", name: "", ...over }) as ApiCustomer;

describe("delete confirmation", () => {
  it("types the e-mail, else the phone, never the id", () => {
    expect(deleteKeyOf(member({ email: "A@b.at", phone: "123" }))).toBe("A@b.at");
    expect(deleteKeyOf(member({ phone: "123" }))).toBe("123");
    expect(deleteKeyOf(member({}))).toBe("");
  });
  it("matches case-insensitively and trimmed", () => {
    expect(deleteConfirmed(" A@B.at ", "a@b.AT")).toBe(true);
    expect(deleteConfirmed("a@b.a", "a@b.at")).toBe(false);
  });
  it("confirms only on the right input; cancel never confirms", () => {
    const onConfirm = vi.fn(); const onCancel = vi.fn();
    render(<DeleteMemberDialog customer={member({ email: "guest@x.at" })} onCancel={onCancel} onConfirm={onConfirm} />);
    const input = screen.getByRole("textbox");
    const submit = screen.getAllByRole("button").find((button) => (button as HTMLButtonElement).type === "submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "wrong@x.at" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "GUEST@x.at" } });
    expect(submit.disabled).toBe(false);
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole("button").find((button) => (button as HTMLButtonElement).type === "button") as HTMLElement);
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("go-live table check", () => {
  it("pickup orders are not tables", () => {
    expect(realTableCount([{ table: "TA-12" }])).toBe(0);
    expect(realTableCount([{ table: "ta-3" }, { table: "5" }])).toBe(1);
  });
});
