// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@zhaoyun/api-client";
import { useMemberCodeQr } from "./memberCode";

vi.mock("qrcode", () => ({ default: { toString: async (text: string) => `<svg>${text}</svg>` } }));

const code = (n: number) => ({ code: `ZYMT:${String(n).padStart(32, "0")}`, expiresAt: "", expiresInMs: 300_000 });
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); });

describe("the member's QR code", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows loading first, then the code, and renews it before it expires", async () => {
    const api = { customerMemberCode: vi.fn().mockResolvedValueOnce(code(1)).mockResolvedValueOnce(code(2)) };
    const { result } = renderHook(() => useMemberCodeQr(api, true));
    expect(result.current).toMatchObject({ qr: "", status: "loading" });
    await settle();
    expect(result.current.status).toBe("ready");
    expect(result.current.qr).toContain("data:image/svg+xml");
    await act(async () => { await vi.advanceTimersByTimeAsync(270_000); });
    expect(api.customerMemberCode).toHaveBeenCalledTimes(2);
  });

  it("never leaves an expired code on screen when renewing keeps failing", async () => {
    const api = { customerMemberCode: vi.fn().mockResolvedValueOnce(code(1)).mockRejectedValue(new Error("offline")) };
    const { result } = renderHook(() => useMemberCodeQr(api, true));
    await settle();
    expect(result.current.qr).not.toBe("");
    await act(async () => { await vi.advanceTimersByTimeAsync(299_000); });
    expect(result.current.qr).not.toBe("");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(result.current).toMatchObject({ qr: "", status: "failed" });
  });

  it("waits out a 429 for as long as the server says, and offers a retry when there is no code", async () => {
    const api = { customerMemberCode: vi.fn().mockRejectedValueOnce(new ApiError("slow down", 429, undefined, 40)).mockResolvedValue(code(3)) };
    const { result } = renderHook(() => useMemberCodeQr(api, true));
    await settle();
    expect(result.current.status).toBe("failed");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(api.customerMemberCode).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(api.customerMemberCode).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe("ready");
  });
});
