import { ADMIN_PASSWORD_MIN } from "../../../../../shared/password-rules.mjs";
import type { AdminApi } from "@zhaoyun/api-client";
import type { AccountUpdateCommand, ApiAccount, ApiTenant, ApiTenantAccount, ApiTenantInvite, ApiTenantSigning } from "@zhaoyun/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { askConfirm } from "../../components/Confirm";
import { PasswordInput } from "../../components/PasswordInput";
import { formatMoney, useI18n } from "../../app/i18n";

/**
 * A link to hand over: a field that selects itself on a tap, and a button that copies it.
 * The clipboard API is not there in every installed window, so the button falls back to
 * selecting the field and asking the browser to copy the selection.
 */
function CopyField({ value, notify }: { value: string; notify: (message: string) => void }) {
  const { t } = useI18n();
  const field = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      notify(t("dlCopied"));
      return;
    } catch { /* fall back to the selection below */ }
    field.current?.focus();
    field.current?.select();
    if (document.execCommand("copy")) notify(t("dlCopied"));
    else notify(t("ownerCopyManual"));
  };
  return <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
    <input ref={field} readOnly value={value} aria-label={value} onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.currentTarget.select()} style={{ flex: 1, minWidth: 0, userSelect: "all" }} />
    <button type="button" className="ghost-action" onClick={() => void copy()}>{t("resCopyLink")}</button>
  </div>;
}

/**
 * 总控: the platform owner's view of the restaurants this system serves —
 * numbers only (orders, sales, dishes, accounts, guests), never an order, a
 * guest or a price. Open a restaurant (empty menu, its admin gets a link to
 * set their own password), turn one off or on.
 */
export function OwnerPanel({ api, notify, failed, account, onUpdateAccount }: { api: AdminApi; notify: (message: string) => void; failed: (error: unknown) => void; account: ApiAccount | null; onUpdateAccount: (command: AccountUpdateCommand) => Promise<boolean> }) {
  const { t, language } = useI18n();
  const [tenants, setTenants] = useState<ApiTenant[]>([]);
  const [opening, setOpening] = useState(false);
  const [invite, setInvite] = useState<(ApiTenantInvite & { menu: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [signingFor, setSigningFor] = useState<ApiTenant | null>(null);
  const [accountFor, setAccountFor] = useState<ApiTenant | null>(null);
  const [note, setNote] = useState("");
  const [accountsOf, setAccountsOf] = useState<{ tenant: ApiTenant; accounts: ApiTenantAccount[] } | null>(null);
  const [resetting, setResetting] = useState<ApiTenantAccount | null>(null);

  const load = useCallback(() => api.tenants().then(({ tenants: rows }) => setTenants(rows)).catch(failed), [api, failed]);
  useEffect(() => { void load(); }, [load]);

  const toggle = async (tenant: ApiTenant) => {
    const turnOff = tenant.status === "active";
    const ok = await askConfirm(turnOff
      ? { message: t("ownerOffConfirm", { name: tenant.name }), details: [t("ownerOffDetail")], confirmLabel: t("ownerOff"), danger: true }
      : { message: t("ownerOnConfirm", { name: tenant.name }), confirmLabel: t("ownerOn") });
    if (!ok) return;
    try {
      await api.setTenantStatus(tenant.id, turnOff ? "disabled" : "active");
      notify(t(turnOff ? "ownerOffDone" : "ownerOnDone", { name: tenant.name }));
      await load();
    } catch (error) { failed(error); }
  };

  const open = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const slug = String(form.get("slug") ?? "").trim().toLowerCase();
    setBusy(true);
    try {
      const result = await api.openTenant({ slug, name: String(form.get("name") ?? "").trim(), login: String(form.get("login") ?? "").trim(), email: String(form.get("email") ?? "").trim() || undefined });
      setInvite({ ...result, menu: `${window.location.origin}/?restaurant=${slug}` });
      setOpening(false);
      await load();
    } catch (error) { failed(error); } finally { setBusy(false); }
  };

  const saveSigning = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!signingFor) return;
    const form = new FormData(event.currentTarget);
    const signer = String(form.get("signer")) === "fiskaly" ? "fiskaly" : "none";
    const signing: ApiTenantSigning = { signer, kassenId: String(form.get("kassenId") ?? "").trim(), cashRegisterId: String(form.get("cashRegisterId") ?? "").trim() };
    setBusy(true);
    try {
      await api.setTenantSigning(signingFor.id, signing);
      notify(t("ownerSigningSaved", { name: signingFor.name }));
      setSigningFor(null);
      await load();
    } catch (error) { failed(error); } finally { setBusy(false); }
  };

  /** The restaurant's own login, next to the owner's: the link lets its holder choose a password. */
  const addShopAccount = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!accountFor) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const result = await api.inviteAccount({ tenantId: accountFor.id, login: String(form.get("login") ?? "").trim(), email: String(form.get("email") ?? "").trim() || undefined });
      setInvite({ ...result, menu: `${window.location.origin}/?restaurant=${accountFor.slug}` });
      setAccountFor(null);
      await load();
    } catch (error) { failed(error); } finally { setBusy(false); }
  };

  const changePassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!account) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get("nextPassword") ?? "");
    if (next !== String(data.get("repeatPassword") ?? "")) { setNote(t("gateMismatch")); return; }
    setNote("");
    if (await onUpdateAccount({ currentPassword: String(data.get("currentPassword") ?? ""), password: next })) form.reset();
  };

  const showAccounts = async (tenant: ApiTenant) => {
    try {
      const { accounts } = await api.tenantAccounts(tenant.id);
      // The owner's own login has its own password form below.
      setAccountsOf({ tenant, accounts: accounts.filter((row) => row.role !== "owner") });
      setResetting(null);
    } catch (error) { failed(error); }
  };

  const resetPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!resetting) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get("nextPassword") ?? "");
    if (next !== String(data.get("repeatPassword") ?? "")) { setNote(t("gateMismatch")); return; }
    setNote("");
    setBusy(true);
    try {
      await api.setAccountPassword(resetting.id, next);
      notify(t("ownerResetDone", { login: resetting.login }));
      setResetting(null);
      if (accountsOf) await showAccounts(accountsOf.tenant);
    } catch (error) { failed(error); } finally { setBusy(false); }
  };

  const money = (cents: number) => formatMoney(cents, language);
  return <section id="ownerPanel" className="admin-panel active">
    <div className="settings-page">
      <div className="report-card-head">
        <h1 className="settings-title">{t("tabOwner")}</h1>
        <button type="button" className="primary-action" onClick={() => setOpening((value) => !value)}>{t("ownerOpen")}</button>
      </div>
      <p className="settings-hint">{t("ownerHint")}</p>

      {account?.role === "owner" && !account.platformOnly && <section className="report-card" role="note">
        <p className="settings-hint">{t("ownerSplitHint")}</p>
      </section>}

      {opening && <section className="report-card">
        <form className="editor-form" onSubmit={open}>
          <label><span>{t("ownerSlug")}</span><input name="slug" required minLength={3} maxLength={64} pattern="[a-z0-9][a-z0-9\-]{2,63}" placeholder="golden-dragon" /></label>
          <label><span>{t("ownerName")}</span><input name="name" required maxLength={40} /></label>
          <label><span>{t("ownerLogin")}</span><input name="login" required maxLength={64} autoComplete="off" /></label>
          <label><span>{t("ownerEmail")}</span><input name="email" type="email" maxLength={254} autoComplete="off" /><small className="settings-hint">{t("ownerEmailHint")}</small></label>
          <button className="primary-action" type="submit" disabled={busy}>{t("ownerOpenSubmit")}</button>
        </form>
      </section>}

      {invite && <section className="report-card" aria-live="polite">
        <h2>{t("ownerInviteTitle")}</h2>
        <p className="settings-hint">{invite.token ? t("ownerInviteLink") : t("ownerInviteSent")}</p>
        <CopyField value={invite.inviteUrl} notify={notify} />
        <p className="settings-hint">{t("ownerMenuLink")}</p>
        <CopyField value={invite.menu} notify={notify} />
        <button type="button" className="ghost-action" onClick={() => setInvite(null)}>{t("close")}</button>
      </section>}

      {accountFor && <section className="report-card">
        <h2>{t("ownerShopAccountTitle", { name: accountFor.name })}</h2>
        <p className="settings-hint">{t("ownerShopAccountHint")}</p>
        <form className="editor-form" key={accountFor.id} onSubmit={addShopAccount}>
          <label><span>{t("ownerLogin")}</span><input name="login" required maxLength={64} autoComplete="off" /></label>
          <label><span>{t("ownerEmail")}</span><input name="email" type="email" maxLength={254} autoComplete="off" /></label>
          <button className="primary-action" type="submit" disabled={busy}>{t("ownerShopAccountSubmit")}</button>
          <button type="button" className="ghost-action" onClick={() => setAccountFor(null)}>{t("close")}</button>
        </form>
      </section>}

      {accountsOf && <section className="report-card">
        <h2>{t("ownerAccountsTitle", { name: accountsOf.tenant.name })}</h2>
        <table className="report-table">
          <tbody>{accountsOf.accounts.map((row) => <tr key={row.id}>
            <td><strong>{row.login}</strong>{row.name && row.name !== row.login ? <><br /><small>{row.name}</small></> : null}</td>
            <td>{row.passwordSet ? "" : t("ownerAccountNoPassword")}</td>
            <td>{row.passwordSet && <button type="button" className="ghost-action" onClick={() => { setNote(""); setResetting(row); }}>{t("ownerResetPassword")}</button>}</td>
          </tr>)}</tbody>
        </table>
        {resetting && <form className="editor-form" key={resetting.id} onSubmit={resetPassword}>
          <h3 className="settings-subtitle" style={{ fontSize: 16, margin: 0 }}>{t("ownerResetFor", { login: resetting.login })}</h3>
          <p className="settings-hint">{t("ownerResetHint")}</p>
          <label><span>{t("ownerNewPassword")}</span><PasswordInput name="nextPassword" required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          <label><span>{t("gateRepeat")}</span><PasswordInput name="repeatPassword" required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          {note && <p className="settings-hint" role="alert">{note}</p>}
          <button className="primary-action" type="submit" disabled={busy}>{t("ownerResetPassword")}</button>
          </form>}
        <button type="button" className="ghost-action" onClick={() => setAccountsOf(null)}>{t("close")}</button>
      </section>}

      {signingFor && <section className="report-card">
        <h2>{t("ownerSigningTitle", { name: signingFor.name })}</h2>
        <p className="settings-hint">{t("ownerSigningHint")}</p>
        <form className="editor-form" key={signingFor.id} onSubmit={saveSigning}>
          <label><span>{t("ownerSigner")}</span>
            <select name="signer" defaultValue={signingFor.config?.signing?.signer ?? "none"}>
              <option value="none">{t("ownerSignerNone")}</option>
              <option value="fiskaly">fiskaly SIGN AT</option>
            </select></label>
          <label><span>{t("signingKassen")}</span><input name="kassenId" maxLength={36} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,35}" defaultValue={signingFor.config?.signing?.kassenId ?? ""} autoComplete="off" /></label>
          <label><span>{t("ownerCashRegisterId")}</span><input name="cashRegisterId" maxLength={36} pattern="[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}" defaultValue={signingFor.config?.signing?.cashRegisterId ?? ""} autoComplete="off" /></label>
          <button className="primary-action" type="submit" disabled={busy}>{t("save")}</button>
          <button type="button" className="ghost-action" onClick={() => setSigningFor(null)}>{t("close")}</button>
        </form>
      </section>}

      <section className="report-card">
        <table className="report-table">
          <thead><tr><th>{t("ownerColRestaurant")}</th><th>{t("ownerColStatus")}</th><th>{t("ownerColOrders")}</th><th>{t("ownerColSales")}</th><th>{t("ownerColLast")}</th><th>{t("ownerColDishes")}</th><th>{t("ownerColAccounts")}</th><th>{t("ownerColGuests")}</th><th /></tr></thead>
          <tbody>{tenants.map((tenant) => <tr key={tenant.id} style={tenant.status === "active" ? undefined : { opacity: 0.55 }}>
            <td><strong>{tenant.name}</strong><br /><small>{tenant.slug}</small></td>
            <td>{t(tenant.status === "active" ? "ownerActive" : "ownerDisabled")}</td>
            <td>{tenant.stats.orders24h}</td>
            <td>{money(tenant.stats.salesCents24h)}</td>
            <td>{tenant.stats.lastOrderAt ? new Date(tenant.stats.lastOrderAt).toLocaleString(language) : "—"}</td>
            <td>{tenant.stats.products}</td>
            <td>{tenant.stats.accounts}</td>
            <td>{tenant.stats.guests}</td>
            <td><div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button type="button" className="ghost-action" onClick={() => void showAccounts(tenant)}>{t("ownerAccounts")}</button><button type="button" className="ghost-action" onClick={() => setAccountFor(tenant)}>{t("ownerShopAccount")}</button><button type="button" className="ghost-action" onClick={() => setSigningFor(tenant)}>{t("ownerSigning")}</button>{tenant.id !== "t_default" && <button type="button" className="ghost-action" onClick={() => void toggle(tenant)}>{t(tenant.status === "active" ? "ownerOff" : "ownerOn")}</button>}</div></td>
          </tr>)}</tbody>
        </table>
      </section>

      {account && <section className="report-card">
        <h2>{t("ownerMyPassword")}</h2>
        <form className="editor-form" onSubmit={changePassword}>
          <label><span>{t("gateLogin")}</span><input value={account.login} readOnly autoComplete="username" /></label>
          <label><span>{t("currentPassword")}</span><input name="currentPassword" type="password" required autoComplete="current-password" /></label>
          <label><span>{t("newPassword")}</span><PasswordInput name="nextPassword" required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          <label><span>{t("gateRepeat")}</span><PasswordInput name="repeatPassword" required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          {note && <p className="settings-hint" role="alert">{note}</p>}
          <button className="primary-action" type="submit">{t("changePassword")}</button>
        </form>
      </section>}
    </div>
  </section>;
}
