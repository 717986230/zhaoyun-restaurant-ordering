import { useEffect, useRef, useState } from "react";
import { useI18n } from "../app/i18n";

export interface ConfirmRequest {
  /** The question; may carry several lines. */
  message: string;
  /** Extra consequence lines, shown under the question (amounts, "cannot be undone"). */
  details?: string[];
  confirmLabel?: string;
  /** A destructive action: the confirm button is red and cancel has the focus. */
  danger?: boolean;
}

interface Pending extends ConfirmRequest { resolve: (ok: boolean) => void; id: number }

let nextId = 0;

let show: ((request: Pending) => void) | null = null;

/**
 * Ask in the page, not in the browser: window.confirm is silenced in some
 * WebViews (the tap then does nothing) and looks like a different app.
 * Resolves true on confirm, false on cancel, Esc or a tap beside the card.
 * Needs <ConfirmHost /> mounted once; without one it falls back to the native box.
 */
export function askConfirm(request: ConfirmRequest): Promise<boolean> {
  if (!show) return Promise.resolve(typeof window !== "undefined" && window.confirm([request.message, ...(request.details ?? [])].join("\n")));
  return new Promise((resolve) => show!({ ...request, resolve, id: ++nextId }));
}

export function ConfirmHost() {
  const { t } = useI18n();
  const [queue, setQueue] = useState<Pending[]>([]);
  const opener = useRef<Element | null>(null);
  const current = queue[0];
  useEffect(() => {
    show = (request) => { if (!queue.length) opener.current = document.activeElement; setQueue((items) => [...items, request]); };
    return () => { show = null; };
  });
  const answer = (ok: boolean) => {
    if (!current) return;
    current.resolve(ok);
    setQueue((items) => items.slice(1));
    const back = opener.current;
    if (back instanceof HTMLElement && queue.length === 1) window.setTimeout(() => back.focus(), 0);
  };
  const answerRef = useRef(answer);
  answerRef.current = answer;
  useEffect(() => {
    if (!current) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") answerRef.current(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [current]);
  if (!current) return null;
  return <div key={current.id} className="res-dialog" role="alertdialog" aria-modal="true" aria-label={current.message} onClick={(event) => { if (event.target === event.currentTarget) answer(false); }}>
    <div className="res-dialog-card confirm-card">
      <p className="confirm-message">{current.message}</p>
      {current.details?.map((line) => <p key={line} className="settings-hint">{line}</p>)}
      <div className="member-adjust-actions">
        <button type="button" className="ghost-action" autoFocus={current.danger} onClick={() => answer(false)}>{t("cancel")}</button>
        <button type="button" className={current.danger ? "danger-action" : "primary-action"} autoFocus={!current.danger} onClick={() => answer(true)}>{current.confirmLabel ?? t("confirmOk")}</button>
      </div>
    </div>
  </div>;
}
