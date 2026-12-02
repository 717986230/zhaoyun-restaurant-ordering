import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

export interface AskRequest {
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Present: a one-line text box; the answer is the trimmed text, empty is not allowed. */
  input?: { label?: string; maxLength?: number };
}

interface Pending extends AskRequest { resolve: (answer: string | boolean | null) => void; id: number }

let nextId = 0;
let show: ((request: Pending) => void) | null = null;

function ask(request: AskRequest): Promise<string | boolean | null> {
  if (!show) {
    // No host mounted (should not happen in the app): fall back to the native box.
    if (request.input) return Promise.resolve(window.prompt(request.message)?.trim() || null);
    return Promise.resolve(window.confirm(request.message));
  }
  return new Promise((resolve) => show!({ ...request, resolve, id: ++nextId }));
}

/** Ask yes/no in the page: window.confirm is silenced in some WebViews. */
export function askConfirm(request: Omit<AskRequest, "input">): Promise<boolean> {
  return ask(request) as Promise<boolean>;
}

/** Ask for a required line of text; null when cancelled. */
export function askText(request: AskRequest & { input: NonNullable<AskRequest["input"]> }): Promise<string | null> {
  return ask(request) as Promise<string | null>;
}

export function ConfirmHost({ okLabel, cancelLabel }: { okLabel: string; cancelLabel: string }) {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [text, setText] = useState("");
  const opener = useRef<Element | null>(null);
  const current = queue[0];
  useEffect(() => {
    show = (request) => { if (!queue.length) opener.current = document.activeElement; setQueue((items) => [...items, request]); };
    return () => { show = null; };
  });
  const answer = (value: string | boolean | null) => {
    if (!current) return;
    current.resolve(value);
    setText("");
    setQueue((items) => items.slice(1));
    const back = opener.current;
    if (back instanceof HTMLElement && queue.length === 1) window.setTimeout(() => back.focus(), 0);
  };
  const cancel = () => answer(current?.input ? null : false);
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    if (!current) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") cancelRef.current(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [current]);
  if (!current) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (current.input) { if (text.trim()) answer(text.trim()); } else answer(true);
  };
  return <div key={current.id} className="pos-modal" role="alertdialog" aria-modal="true" aria-label={current.message} onClick={(event) => { if (event.target === event.currentTarget) cancel(); }}>
    <form className="pos-card pos-confirm" onSubmit={submit}>
      <p className="pos-confirm-message">{current.message}</p>
      {current.input && <input autoFocus aria-label={current.input.label ?? current.message} value={text} maxLength={current.input.maxLength ?? 200} onChange={(event) => setText(event.target.value)} />}
      <div className="pos-modal-actions">
        <button type="button" autoFocus={current.danger && !current.input} onClick={cancel}>{current.cancelLabel ?? cancelLabel}</button>
        <button type="submit" className={current.danger ? "pos-primary pos-danger" : "pos-primary"} autoFocus={!current.danger && !current.input} disabled={!!current.input && !text.trim()}>{current.confirmLabel ?? okLabel}</button>
      </div>
    </form>
  </div>;
}
