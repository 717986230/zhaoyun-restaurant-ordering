import { useEffect, useState } from "react";
import type { RestaurantApi } from "@zhaoyun/api-client";

/** Renew this long before the code runs out, so a scan never meets a stale one. */
const RENEW_BEFORE_MS = 30_000;
const RETRY_MS = 8_000;

/**
 * The member's QR as an SVG data URL, while `active`: a fresh short-lived code
 * (ZYMT:…) from the server each time it is opened, renewed before it expires
 * and dropped when the QR is hidden. "" until the first code is drawn.
 */
export function useMemberCodeQr(api: Pick<RestaurantApi, "customerMemberCode">, active: boolean): string {
  const [qr, setQr] = useState("");
  useEffect(() => {
    setQr("");
    if (!active) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let wait = RETRY_MS;
      try {
        const { code, expiresInMs } = await api.customerMemberCode();
        const { default: QRCode } = await import("qrcode");
        const svg = await QRCode.toString(code, { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } });
        if (!current) return;
        setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        wait = Math.max(10_000, expiresInMs - RENEW_BEFORE_MS);
      } catch { /* Offline or rate-limited: try again shortly; the old code stays until it expires. */ }
      if (current) timer = setTimeout(() => void load(), wait);
    };
    void load();
    return () => { current = false; if (timer) clearTimeout(timer); };
  }, [api, active]);
  return qr;
}
