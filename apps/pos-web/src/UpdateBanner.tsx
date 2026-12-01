import { useState } from "react";
import type { PosKey } from "./i18n";

/** Reloading drops whatever is half-entered: so off the bare floor, or with a
 *  dialog open on it, the update asks first. */
export function updateNeedsConfirm(screenName: string, dialogOpen: boolean): boolean {
  return screenName !== "floor" || dialogOpen;
}

const dialogIsOpen = () => typeof document !== "undefined" && Boolean(document.querySelector('[role="dialog"]'));

interface Props {
  screenName: string;
  t: (key: PosKey) => string;
  reload?: () => void;
}

/** "New version ready", with an in-page confirmation — window.confirm is
 *  silenced in some WebViews, which would make the tap do nothing. */
export function UpdateBanner({ screenName, t, reload = () => window.location.reload() }: Props) {
  const [asking, setAsking] = useState(false);
  return <>
    <button type="button" className="pos-update-banner" onClick={() => { if (updateNeedsConfirm(screenName, dialogIsOpen())) setAsking(true); else reload(); }}>↻ {t("appUpdateReady")}</button>
    {asking && <div className="pos-modal" role="alertdialog" aria-label={t("appUpdateReady")}>
      <div className="pos-card pos-move">
        <p>{t("appUpdateConfirm")}</p>
        <div className="pos-modal-actions">
          <button type="button" onClick={() => setAsking(false)}>{t("cancel")}</button>
          <button type="button" onClick={reload}>{t("appUpdateReady")}</button>
        </div>
      </div>
    </div>}
  </>;
}
