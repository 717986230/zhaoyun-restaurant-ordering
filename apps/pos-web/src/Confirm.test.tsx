// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { askConfirm, askText, ConfirmHost } from "./Confirm";

afterEach(cleanup);
const host = () => render(<ConfirmHost okLabel="确定" cancelLabel="取消" />);

describe("POS in-page confirm", () => {
  it("resolves true on confirm and false on cancel / Esc", async () => {
    host();
    let result: Promise<boolean> | undefined;
    act(() => { result = askConfirm({ message: "离开吗？" }); });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await expect(result).resolves.toBe(true);
    act(() => { result = askConfirm({ message: "离开吗？" }); });
    fireEvent.keyDown(document, { key: "Escape" });
    await expect(result).resolves.toBe(false);
  });
  it("asks for a required reason and returns trimmed text; cancel gives null", async () => {
    host();
    let result: Promise<string | null> | undefined;
    act(() => { result = askText({ message: "原因", input: {} }); });
    const ok = screen.getByRole("button", { name: "确定" });
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  写错  " } });
    fireEvent.click(ok);
    await expect(result).resolves.toBe("写错");
    act(() => { result = askText({ message: "原因", input: {} }); });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await expect(result).resolves.toBeNull();
  });
  it("a danger question puts the focus on Cancel, a plain one on confirm", () => {
    host();
    act(() => { void askConfirm({ message: "丢弃？", danger: true }); });
    expect(document.activeElement?.textContent).toBe("取消");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    act(() => { void askConfirm({ message: "继续？" }); });
    expect(document.activeElement?.textContent).toBe("确定");
  });
  it("queues two questions in order", async () => {
    host();
    let a: Promise<boolean> | undefined; let b: Promise<boolean> | undefined;
    act(() => { a = askConfirm({ message: "一" }); b = askConfirm({ message: "二" }); });
    expect(screen.getByRole("alertdialog").getAttribute("aria-label")).toBe("一");
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await expect(a).resolves.toBe(true);
    expect(screen.getByRole("alertdialog").getAttribute("aria-label")).toBe("二");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await expect(b).resolves.toBe(false);
  });
});
