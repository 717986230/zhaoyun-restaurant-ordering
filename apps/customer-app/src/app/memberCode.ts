import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@zhaoyun/api-client";
import type { RestaurantApi } from "@zhaoyun/api-client";

/** Renew this long before the code runs out, so a scan never meets a stale one. */
const RENEW_BEFORE_MS = 30_000;
const RETRY_MS = 8_000;

export type MemberCodeQr = {
  /** The QR as an SVG data URL; "" whenever there is no valid code to show. */
  qr: string;
  /** "loading" until the first code (or while a lapsed one is replaced), "failed" when none could be had. */
  status: "loading" | "ready" | "failed";
  retry: () => void;
};

/**
 * The member's QR while `active`: a fresh short-lived code (ZYMT:…) from the
 * server each time it is opened, renewed before it expires and dropped when the
 * QR is hidden. An expired code is never left on screen — if a renewal fails
 * the QR is cleared at the code's expiry, and a pause from the server (429) is
 * waited out rather than hammered.
 */
export function useMemberCodeQr(api: Pick<RestaurantApi, "customerMemberCode">, active: boolean): MemberCodeQr {
  const [state, setState] = useState<{ qr: string; status: MemberCodeQr["status"] }>({ qr: "", status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  useEffect(() => {
    setState({ qr: "", status: "loading" });
    if (!active) return;
    let current = true;
    let renew: ReturnType<typeof setTimeout> | undefined;
    let lapse: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let wait = RETRY_MS;
      try {
        const { code, expiresInMs } = await api.customerMemberCode();
        const { default: QRCode } = await import("qrcode");
        const svg = await QRCode.toString(code, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } });
        if (!current) return;
        setState({ qr: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, status: "ready" });
        // Whatever happens to the renewal, this code is gone when it expires.
        if (lapse) clearTimeout(lapse);
        lapse = setTimeout(() => { if (current) setState({ qr: "", status: "failed" }); }, expiresInMs);
        wait = Math.max(10_000, expiresInMs - RENEW_BEFORE_MS);
      } catch (error) {
        if (!current) return;
        if (error instanceof ApiError && error.status === 429 && error.retryAfter) wait = Math.max(1, error.retryAfter) * 1000;
        // A code still in date stays; with none, say so and offer a retry.
        setState((now) => now.qr ? now : { qr: "", status: "failed" });
      }
      if (current) renew = setTimeout(() => void load(), wait);
    };
    void load();
    return () => { current = false; if (renew) clearTimeout(renew); if (lapse) clearTimeout(lapse); };
  }, [api, active, attempt]);
  return { ...state, retry };
}
