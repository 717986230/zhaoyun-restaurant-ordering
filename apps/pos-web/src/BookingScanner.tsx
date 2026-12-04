import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { ApiReservation } from "@zhaoyun/contracts";
import type { Pos } from "./App";

/**
 * What a guest's booking QR code holds: "ZYRES:" and the booking number
 * (BookingPage.tsx). A number typed or scanned bare is taken as well.
 */
export function bookingReferenceFrom(text: string): string | null {
  const value = text.trim().toUpperCase().replace(/^ZYRES:/, "").replace(/\s+/g, "");
  return /^[A-Z0-9]{4,12}$/.test(value) ? value : null;
}

/** What a code read at the door is: a booking to check in, or a member's code ("ZYMEM:" and their account) for the first visit's points. */
export type Scanned = { kind: "booking"; reference: string } | { kind: "member"; id: string } | { kind: "memberToken"; code: string };

export function scannedFrom(text: string): Scanned | null {
  // The member's current QR: a short-lived token, "ZYMT:" and 32 hex digits.
  const token = /^ZYMT:([0-9a-f]{32})$/i.exec(text.trim());
  if (token) return { kind: "memberToken", code: `ZYMT:${token[1]!.toLowerCase()}` };
  const member = /^ZYMEM:([A-Za-z0-9-]{8,64})$/.exec(text.trim());
  if (member) return { kind: "member", id: member[1]! };
  const reference = bookingReferenceFrom(text);
  return reference ? { kind: "booking", reference } : null;
}

type Detect = (video: HTMLVideoElement) => Promise<string | null>;

/** The browser's own barcode reader where it has one (Chrome on Android); jsQR otherwise. */
async function detector(): Promise<Detect> {
  const Native = (window as unknown as { BarcodeDetector?: new (options: { formats: string[] }) => { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
  if (Native) {
    const reader = new Native({ formats: ["qr_code"] });
    return async (video) => (await reader.detect(video))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return async (video) => {
    if (!context || !video.videoWidth) return null;
    // A third of full size reads a phone screen's QR code and costs a ninth.
    const scale = Math.min(1, 480 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

/**
 * Checking a booking in at the door: the camera reads the QR code on the
 * guest's phone, or the waiter types the booking number under it. Either way
 * the number goes to `onFound`; the floor does the rest. A member's code
 * (the booking page shows it to a guest short of points) goes there too.
 */
export function BookingScanner({ pos, bookings, mode = "booking", onFound, onMemberLogin, onClose }: { pos: Pos; bookings: ApiReservation[]; mode?: "booking" | "member"; onFound: (scanned: Scanned) => void; onMemberLogin?: (login: string) => void; onClose: () => void }) {
  const { t } = pos;
  const video = useRef<HTMLVideoElement>(null);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const found = useRef(false);

  // A guest who says they have a booking but has no code: the waiter types a
  // name or a mobile number and seats the match, the same way a scan does.
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return [] as ApiReservation[];
    const digits = query.replace(/\D/g, "");
    return bookings.filter((booking) =>
      booking.name.toLowerCase().includes(query) || (digits.length >= 3 && (booking.phone ?? "").replace(/\D/g, "").includes(digits))
    ).slice(0, 8);
  }, [bookings, search]);
  // The latest handler, without restarting the camera when the floor re-renders.
  const handler = useRef(onFound);
  handler.current = onFound;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (stopped) return;
        const element = video.current;
        if (!element) return;
        element.srcObject = stream;
        await element.play();
        const read = await detector();
        const tick = async () => {
          if (stopped || found.current) return;
          const text = await read(element).catch(() => null);
          const scanned = text ? scannedFrom(text) : null;
          if (scanned && !found.current) {
            found.current = true;
            navigator.vibrate?.(60);
            handler.current(scanned);
            return;
          }
          frame = window.setTimeout(() => void tick(), 180);
        };
        void tick();
      } catch {
        if (!stopped) setCameraFailed(true);
      }
    })();
    return () => {
      stopped = true;
      window.clearTimeout(frame);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const scanned = scannedFrom(typed);
    if (scanned) return onFound(scanned);
    if (mode === "booking") {
      const reference = bookingReferenceFrom(typed);
      if (reference) onFound({ kind: "booking", reference });
    }
  }

  const manualReady = Boolean(scannedFrom(typed) || (mode === "booking" && bookingReferenceFrom(typed)));

  return <div className="pos-scan" role="dialog" aria-modal="true" aria-label={t(mode === "member" ? "scanMember" : "scanBooking")} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="pos-scan-card">
      <header>
        <h2>{t(mode === "member" ? "scanMember" : "scanBooking")}</h2>
        <button type="button" className="pos-quiet" onClick={onClose} aria-label={t("close")}>×</button>
      </header>
      {cameraFailed
        ? <p className="pos-scan-note">{t("scanNoCamera")}</p>
        : <div className="pos-scan-view"><video ref={video} muted playsInline /><i aria-hidden="true" /></div>}
      {!cameraFailed && <p className="pos-scan-note">{t(mode === "member" ? "scanMemberHint" : "scanHint")}</p>}
      <form className="pos-scan-manual" onSubmit={submit}>
        <input id="posScanReference" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={mode === "member" ? "ZYMT:..." : t("scanTypeReference")}
          autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={80} aria-label={mode === "member" ? t("scanMember") : t("scanTypeReference")} />
        <button type="submit" className="pos-primary" disabled={!manualReady}>{t(mode === "member" ? "memberScanUse" : "scanCheckIn")}</button>
      </form>
      {mode === "member" && onMemberLogin
        ? <form className="pos-scan-manual" onSubmit={(event) => { event.preventDefault(); if (search.trim()) onMemberLogin(search.trim()); }}>
          <input id="posScanSearch" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("memberLoginHint")}
            autoComplete="off" spellCheck={false} maxLength={80} aria-label={t("memberLogin")} />
          <button type="submit" className="pos-primary" disabled={!search.trim()}>{t("memberLogin")}</button>
        </form>
        : <div className="pos-scan-find">
          <input id="posScanSearch" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("scanSearchName")}
            autoComplete="off" spellCheck={false} maxLength={40} aria-label={t("scanSearchName")} />
          {search.trim()
            ? matches.length
              ? <ul className="pos-scan-matches">{matches.map((booking) => <li key={booking.id}>
                  <button type="button" data-reference={booking.reference} onClick={() => onFound({ kind: "booking", reference: booking.reference.toUpperCase() })}>
                    <span><b>{booking.time}</b> · {booking.name} · {booking.party} 👤{booking.table ? ` · ${t("table", { table: booking.table })}` : ""}</span>
                    <em>{t("scanSeat")}</em>
                  </button>
                </li>)}</ul>
              : <p className="pos-scan-note">{t("scanSearchNone")}</p>
            : null}
        </div>}
    </section>
  </div>;
}
