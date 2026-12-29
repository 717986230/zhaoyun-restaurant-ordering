import { useEffect, useState } from "react";
import type { AdminApi, SigningStatus } from "@zhaoyun/api-client";
import { useI18n } from "../../app/i18n";

/**
 * Whether this till signs its receipts (RKSV), in one line, and the DEP7
 * export for a tax audit. Read-only: the platform account switches signing on
 * for a restaurant. Until a latest receipt is signed, the card says the till
 * must not trade.
 */
export function signingSummaryKey(status: SigningStatus | null) {
  switch (status?.state) {
    case "incomplete": return "signingSummaryIncomplete" as const;
    case "waiting": return "signingSummaryWaiting" as const;
    case "ok": return "signingSummaryOk" as const;
    case "problem": return "signingSummaryProblem" as const;
    default: return "signingSummaryOff" as const;
  }
}

export function SigningCard({ api, notify, status }: { api: AdminApi; notify: (message: string) => void; status: SigningStatus | null }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const state = status?.state ?? "off";
  const message = {
    off: t("signingOff"), incomplete: t("signingIncomplete"), waiting: t("signingWaiting"),
    ok: t("signingOk"), problem: t("signingProblem", { reason: status?.reason ?? "" })
  }[state];

  async function dep7() {
    setBusy(true);
    try {
      const { blob, fileName } = await api.exportDep7();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { notify(t("signingDep7Failed")); } finally { setBusy(false); }
  }

  return <div className="signing-card">
    <p className={`signing-state ${state}`} role="status">{message}</p>
    {status?.kassenId && <p className="settings-hint">{t("signingKassen")}: {status.kassenId}</p>}
    {state !== "off" && <button type="button" className="ghost-action" disabled={busy} onClick={() => void dep7()}>{t("signingDep7")}</button>}
  </div>;
}

/** The card's status, read once when the settings open. */
export function useSigningStatus(api: AdminApi) {
  const [status, setStatus] = useState<SigningStatus | null>(null);
  useEffect(() => { void api.signingStatus().then(setStatus).catch(() => setStatus(null)); }, [api]);
  return status;
}
