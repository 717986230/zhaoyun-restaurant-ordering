import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError } from "@zhaoyun/api-client";
import { isCommonPassword, PASSWORD_MIN } from "../../../../shared/password-rules.mjs";

export interface ForgotLabels {
  link: string; title: string; email: string; send: string; sent: string; code: string; password: string; save: string; done: string;
  off: string; wrong: string; expired: string; resend: string; resendIn: string; wait: string; short: string; common: string; failed: string; back: string;
}

interface Api {
  requestPasswordReset(email: string, language?: string): Promise<{ retryAfter?: number } | unknown>;
  confirmPasswordReset(command: { email: string; code: string; password: string }): Promise<{ signupBonusPoints?: number; signupBonusLimited?: boolean } | unknown>;
}

/**
 * "Forgot your password?": the guest's email gets a six-digit code, the code
 * and a new password come back. Large and plain — a button, not fine print —
 * and where the restaurant has no mail set up, it says so and points to the
 * counter instead of failing.
 */
export function ForgotPassword({ api, labels, language, initialEmail = "", onDone, className = "" }: { api: Api; labels: ForgotLabels; language: string; initialEmail?: string; onDone: (email: string, bonusPoints?: number, limited?: boolean) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);
  const [error, setError] = useState("");

  const explain = (failure: unknown) => {
    if (failure instanceof ApiError) {
      if (failure.code === "RESET_OFF") return labels.off;
      // One answer for a wrong, spent or expired code: the server does not say which, nor who has an account.
      if (failure.code === "CODE_INVALID" || failure.code === "WRONG_CODE" || failure.code === "CODE_EXPIRED") return labels.expired;
      if (failure.status === 429) return labels.wait;
    }
    return labels.failed;
  };

  async function send(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (busy || !email.trim()) return;
    setBusy(true);
    setError("");
    try {
      const answer = await api.requestPasswordReset(email.trim(), language) as { retryAfter?: number } | undefined;
      setStep("code");
      setMessage(labels.sent);
      setWait(Math.max(0, Math.min(Number(answer?.retryAfter ?? 60), 300)));
    } catch (failure) {
      setError(explain(failure));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    if (password.length < PASSWORD_MIN) { setError(labels.short); return; }
    if (isCommonPassword(password)) { setError(labels.common); return; }
    setBusy(true);
    setError("");
    try {
      const result = await api.confirmPasswordReset({ email: email.trim(), code: code.trim(), password });
      setOpen(false);
      setStep("email");
      setCode("");
      setPassword("");
      const outcome = result as { signupBonusPoints?: number; signupBonusLimited?: boolean } | undefined;
      onDone(email.trim(), outcome?.signupBonusPoints, outcome?.signupBonusLimited);
    } catch (failure) {
      setError(explain(failure));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <button type="button" className={`forgot-link ${className}`.trim()} onClick={() => setOpen(true)}>{labels.link}</button>;
  return <div className={`forgot-box ${className}`.trim()} role="group" aria-label={labels.title}>
    <strong>{labels.title}</strong>
    {step === "email"
      ? <form onSubmit={(event) => void send(event)}>
          <label>{labels.email}<input type="email" autoComplete="email" required value={email} onChange={(event) => { setEmail(event.target.value); setError(""); }} /></label>
          {error && <p className="forgot-error" role="alert">{error}</p>}
          <div className="forgot-actions">
            <button type="button" onClick={() => setOpen(false)}>{labels.back}</button>
            <button type="submit" className="primary" disabled={busy || !email.trim()}>{busy ? "…" : labels.send}</button>
          </div>
        </form>
      : <form onSubmit={(event) => void save(event)}>
          <p className="forgot-note">{message}</p>
          <label>{labels.code}<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} required value={code} onChange={(event) => { setCode(event.target.value.replace(/\D/g, "")); setError(""); }} /></label>
          <label>{labels.password}<input type="password" autoComplete="new-password" minLength={PASSWORD_MIN} required value={password} onChange={(event) => { setPassword(event.target.value); setError(""); }} /></label>
          {error && <p className="forgot-error" role="alert">{error}</p>}
          <div className="forgot-actions">
            <button type="button" onClick={() => { setStep("email"); setError(""); }}>{labels.back}</button>
            <button type="submit" className="primary" disabled={busy || code.length !== 6 || !password}>{busy ? "…" : labels.save}</button>
          </div>
          <button type="button" className="forgot-resend" disabled={busy || wait > 0} onClick={() => void send({ preventDefault() {}, stopPropagation() {} } as unknown as FormEvent)}>{wait > 0 ? labels.resendIn.replace("{n}", String(wait)) : labels.resend}</button>
        </form>}
  </div>;
}
