import { useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "../app/i18n";

/**
 * The details of one row, beside the list it came from: a panel at the right,
 * a sheet from the bottom on a phone. On a wide screen (900px and up) the list
 * stays in use and another row swaps the content; below that the page behind
 * is dimmed, and a tap on it closes. ✕ and Escape always close.
 */
export function Drawer({ label, title, onClose, footer, children }: {
  /** The accessible name of the panel. */
  label: string;
  title: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    // A form in the drawer may already have taken the focus itself.
    if (!panel.current?.contains(before)) panel.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A question on top answers first; of two drawers, the upper one closes.
      if (document.querySelector(".res-dialog")) return;
      if ([...document.querySelectorAll(".drawer")].at(-1) === panel.current) close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (document.activeElement === document.body && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  return <>
    <div className="drawer-scrim" onClick={onClose} />
    <aside ref={panel} className="drawer" role="dialog" aria-label={label} tabIndex={-1}>
      <header className="drawer-head">
        <div className="drawer-title">{title}</div>
        <button type="button" className="drawer-close" aria-label={t("close")} onClick={onClose}>✕</button>
      </header>
      <div className="drawer-body">{children}</div>
      {footer && <footer className="drawer-foot">{footer}</footer>}
    </aside>
  </>;
}
