import { useEffect, useRef, useState } from "react";
import type { ApiCustomer } from "@zhaoyun/contracts";
import { useI18n } from "../../app/i18n";

/** What the manager must type to delete an account: its e-mail or phone, never an internal id. */
export function deleteKeyOf(customer: Pick<ApiCustomer, "email" | "phone">): string {
  return (customer.email || customer.phone || "").trim();
}

/** Case-insensitive, trimmed match of the typed confirmation. */
export function deleteConfirmed(typed: string, key: string): boolean {
  return typed.trim().toLowerCase() === key.toLowerCase();
}

interface Props {
  customer: ApiCustomer;
  onCancel: () => void;
  onConfirm: () => void;
}

/** In-page confirmation for the irreversible account delete. With no e-mail or
 *  phone to type, the word "delete" (in the console's language) stands in. */
export function DeleteMemberDialog({ customer, onCancel, onConfirm }: Props) {
  const { t } = useI18n();
  const key = deleteKeyOf(customer) || t("deleteWord");
  const [typed, setTyped] = useState("");
  const label = customer.email || customer.phone || customer.name || t("deleteWord");
  const ok = deleteConfirmed(typed, key);
  const opener = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") cancelRef.current(); };
    document.addEventListener("keydown", onKey);
    const back = opener.current;
    return () => { document.removeEventListener("keydown", onKey); if (back instanceof HTMLElement) back.focus(); };
  }, []);
  return <div className="res-dialog" role="dialog" aria-modal="true" aria-label={t("deleteCustomer")} onClick={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
    <form className="res-dialog-card" onSubmit={(event) => { event.preventDefault(); if (ok) onConfirm(); }}>
      <p>{t("deleteCustomerConfirm", { email: label })}</p>
      <label><span>{t("deleteCustomerTypeHint", { email: key })}</span>
        <input type="text" value={typed} autoFocus autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
      </label>
      <div className="member-adjust-actions">
        <button type="button" className="ghost-action" onClick={onCancel}>{t("cancel")}</button>
        <button type="submit" className="ghost-action danger" disabled={!ok}>{t("deleteCustomer")}</button>
      </div>
    </form>
  </div>;
}
