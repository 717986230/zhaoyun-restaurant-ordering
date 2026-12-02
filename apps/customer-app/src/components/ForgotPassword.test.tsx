import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@zhaoyun/api-client";
import { ForgotPassword } from "./ForgotPassword";
import type { ForgotLabels } from "./ForgotPassword";

afterEach(cleanup);

const labels: ForgotLabels = { link: "忘记密码？", title: "重设", email: "邮箱", send: "发送", sent: "已发出", code: "验证码", password: "新密码", save: "保存", done: "完成", off: "到前台", wrong: "码不对", expired: "过期", resend: "重发", resendIn: "{n} 秒后重发", wait: "太频繁", short: "太短", common: "太常见", failed: "失败", back: "返回" };

describe("forgot password", () => {
  it("asks for the code, then sets the new password and tells the page", async () => {
    const api = { requestPasswordReset: vi.fn().mockResolvedValue({}), confirmPasswordReset: vi.fn().mockResolvedValue({}) };
    const onDone = vi.fn();
    render(<ForgotPassword api={api} labels={labels} language="zh" initialEmail="a@b.at" onDone={onDone} />);
    fireEvent.click(screen.getByText("忘记密码？"));
    fireEvent.click(screen.getByText("发送"));
    await screen.findByText("已发出");
    expect(api.requestPasswordReset).toHaveBeenCalledWith("a@b.at", "zh");
    fireEvent.change(screen.getByLabelText("验证码"), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "12345678" } });
    fireEvent.click(screen.getByText("保存"));
    await screen.findByText("太常见");
    expect(api.confirmPasswordReset).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("新密码"), { target: { value: "blau7Fenster" } });
    fireEvent.click(screen.getByText("保存"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("a@b.at", undefined, undefined));
    expect(api.confirmPasswordReset).toHaveBeenCalledWith({ email: "a@b.at", code: "123456", password: "blau7Fenster" });
  });
  it("points to the counter when the restaurant has no mail set up", async () => {
    const api = { requestPasswordReset: vi.fn().mockRejectedValue(new ApiError("off", 409, "RESET_OFF")), confirmPasswordReset: vi.fn() };
    render(<ForgotPassword api={api} labels={labels} language="zh" initialEmail="a@b.at" onDone={() => undefined} />);
    fireEvent.click(screen.getByText("忘记密码？"));
    fireEvent.click(screen.getByText("发送"));
    await screen.findByText("到前台");
  });
});
