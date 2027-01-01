import { useState } from "react";
import type { InputHTMLAttributes } from "react";
import { useI18n } from "../app/i18n";

/**
 * A password field you can look into: hidden at first, one tap shows what is being typed.
 * Only for choosing a password; a field that asks for the one already in use stays plain.
 */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  return <div className="gate-password-wrap">
    <input {...props} type={shown ? "text" : "password"} />
    <button type="button" className="ghost-action gate-password-toggle" aria-pressed={shown} aria-label={t(shown ? "passwordHide" : "passwordShow")} onClick={() => setShown((on) => !on)}>{shown ? "🙈" : "👁"}</button>
  </div>;
}
