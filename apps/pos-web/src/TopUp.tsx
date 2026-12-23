import { TierChip } from "./TierChip";
import { useRef, useState } from "react";
import { ApiError } from "@zhaoyun/api-client";
import type { ApiCustomer } from "@zhaoyun/contracts";
import { api } from "./App";
import type { Pos, Screen } from "./App";
import { askConfirm } from "./Confirm";
import { BookingScanner } from "./BookingScanner";
import type { Scanned } from "./BookingScanner";

const toCents = (text: string) => {
  const value = Math.round(Number(String(text).replace(",", ".")) * 100);
  return Number.isFinite(value) && value > 0 ? value : 0;
};
const PRESETS_EURO = [50, 100, 200] as const;
/** A top-up above this asks "is this the amount?" once: a stray extra zero is the one costly slip. */
const CONFIRM_ABOVE_CENTS = 50_000;
/** The bonus the till shows in its question: the tiers' best one the amount reaches (the server books the real one). */
export const bonusOf = (tiers: Array<{ thresholdCents: number; bonusCents: number }>, cents: number) => tiers.reduce((bonus, tier) => (cents >= tier.thresholdCents ? tier.bonusCents : bonus), 0);

/**
 * 会员储值充值: a member puts money on their account at the counter. The staff
 * finds them by mobile number or email, takes cash or a card, and the balance
 * goes up by the amount plus whatever bonus the tiers give. The principal is a
 * multi-purpose voucher (0% USt at sale, taxed when it is spent on food); the
 * bonus is the house's gift — booked to the ledger, never taxed.
 */
export function TopUp({ pos, go }: { pos: Pos; go: (screen: Screen) => void }) {
  const { t, money } = pos;
  const [login, setLogin] = useState("");
  const [member, setMember] = useState<ApiCustomer | null>(null);
  const [amount, setAmount] = useState("");
  const [tendered, setTendered] = useState("");
  const [method, setMethod] = useState<"cash" | "card">("cash");
  const [scanning, setScanning] = useState(false);
  // 充值原因必填（防止绕过）: a preset reason, or free text under「其他」. Kept with
  // the balance ledger so no credit is ever booked without a recorded why.
  const [reasonKey, setReasonKey] = useState<"topUpReasonNormal" | "topUpReasonPromo" | "topUpReasonRefund" | "topUpReasonOther" | "">("");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  // 代客开会员: a number or email nobody has an account for yet can be opened right here, then topped up.
  const [missing, setMissing] = useState(false);
  const [newName, setNewName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [tiers, setTiers] = useState<Array<{ thresholdCents: number; bonusCents: number }>>([]);
  const requestId = useRef(crypto.randomUUID());
  const inFlight = useRef(false);

  const reasonText = reasonKey === "topUpReasonOther" ? custom.trim() : reasonKey ? t(reasonKey) : "";

  async function find(targetLogin = login) {
    const value = targetLogin.trim();
    if (!value) return;
    try {
      const { member: found, topUp } = await api.member(value);
      setMember(found);
      setMissing(false);
      setTiers(topUp?.enabled ? topUp.tiers : []);
      setEnabled(topUp?.enabled !== false);
    } catch (error) {
      setMember(null);
      // Unknown: the "open a membership" card says it, so no error toast as well.
      if (error instanceof ApiError && error.status === 404) setMissing(true);
      else pos.failed(error);
    }
  }

  async function openMember() {
    const value = login.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const { member: opened, existed, topUp } = await api.openMember({ ...(newName.trim() ? { name: newName.trim() } : {}), ...(value.includes("@") ? { email: value } : { phone: value }) });
      setMember(opened);
      setMissing(false);
      setNewName("");
      setTiers(topUp?.enabled ? topUp.tiers : []);
      setEnabled(topUp?.enabled !== false);
      pos.notify(t(existed ? "memberAddExists" : "memberAddDone", { who: opened.name || opened.phone || opened.email }));
    } catch (error) { pos.failed(error); } finally { setBusy(false); }
  }

  async function scanMemberCode(code: Scanned) {
    setScanning(false);
    if (code.kind === "memberToken") {
      try {
        const { member } = await api.resolveMember(code.code);
        const nextLogin = member.phone || member.email;
        setLogin(nextLogin);
        await find(nextLogin);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) pos.notify(t("memberCodeExpired"), "error");
        else pos.failed(error);
      }
      return;
    }
    if (code.kind !== "member") {
      pos.notify(t("memberUnknown"), "error");
      return;
    }
    try {
      const visit = await api.memberVisit(code.id);
      const nextLogin = visit.customer.phone || visit.customer.email;
      setLogin(nextLogin);
      await find(nextLogin);
    } catch (error) { pos.failed(error); }
  }

  async function confirm() {
    // Taken at once, so a second tap while the question is open books nothing twice.
    if (!member || inFlight.current) return;
    const cents = toCents(amount);
    if (cents <= 0) return;
    const tenderedCents = method === "cash" ? toCents(tendered) : 0;
    inFlight.current = true;
    setBusy(true);
    try {
      if (cents > CONFIRM_ABOVE_CENTS) {
        const bonus = bonusOf(tiers, cents);
        const ok = await askConfirm({
          message: t("topUpBigConfirm", { amount: money(cents), name: member.name || member.phone || member.email, bonus: money(bonus), balance: money((member.balanceCents ?? 0) + cents + bonus) }),
          confirmLabel: t("topUpConfirm")
        });
        if (!ok) return;
      }
      const { receipt, member: updated } = await api.topUp({
        clientRequestId: requestId.current,
        memberId: member.id,
        amount: cents / 100,
        reason: reasonText,
        payments: [{ type: method, amount: cents / 100, ...(tenderedCents > cents ? { tendered: tenderedCents / 100 } : {}) }]
      });
      const bonus = receipt.lines.find((line) => line.kind === "topup")?.bonusCents ?? 0;
      const change = tenderedCents > cents ? tenderedCents - cents : 0;
      pos.notify(
        t("toppedUp", { name: updated.name || updated.phone || updated.email, balance: money(updated.balanceCents ?? 0) })
        + (bonus ? t("topUpBonus", { amount: money(bonus) }) : "")
        + (change ? ` · ${t("topUpChange", { amount: money(change) })}` : "")
      );
      requestId.current = crypto.randomUUID();
      // Re-read the member: the top-up may have lifted their level, and the
      // top-up's answer carries the balance but not their standing.
      setMember(updated);
      api.member(login.trim()).then(({ member: fresh }) => setMember(fresh)).catch(() => undefined);
      setAmount("");
      setTendered("");
      setReasonKey("");
      setCustom("");
    } catch (error) {
      pos.failed(error);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const cents = toCents(amount);
  const tenderedCents = method === "cash" ? toCents(tendered) : 0;
  const changeCents = method === "cash" && tenderedCents > cents && cents > 0 ? tenderedCents - cents : 0;
  const canConfirm = Boolean(member) && enabled && cents > 0 && reasonText.length > 0 && !busy;
  const REASONS = ["topUpReasonNormal", "topUpReasonPromo", "topUpReasonRefund", "topUpReasonOther"] as const;

  return <section className="pos-card pos-topup">
    <div className="pos-ticket-head">
      <button type="button" onClick={() => go({ name: "floor" })}>← {t("back")}</button>
      <h1>{t("topUpTitle")}</h1>
      <button type="button" onClick={() => setScanning(true)}>⊡ {t("scanMember")}</button>
    </div>
    <p className="pos-muted">{t("topUpLead")}</p>
    <p className="pos-unsigned" role="note">{t("unsigned")}</p>

    <form className="pos-topup-find" onSubmit={(event) => { event.preventDefault(); void find(); }}>
      <label><span>{t("memberLogin")}</span><input value={login} inputMode="email" autoCapitalize="none" spellCheck={false} placeholder={t("memberLoginHint")} onChange={(event) => { setLogin(event.target.value); setMember(null); setMissing(false); }} /></label>
      <button type="submit">{t("memberFind")}</button>
    </form>

    {missing && !member && <div className="pos-topup-new">
      <b>{t("memberAdd")}</b>
      <p className="pos-muted">{t("memberAddHint")}</p>
      <label><span>{t("memberAddName")}</span><input value={newName} maxLength={40} onChange={(event) => setNewName(event.target.value)} /></label>
      <button type="button" className="pos-primary" disabled={busy} onClick={() => void openMember()}>{busy ? t("memberAddBusy") : `${t("memberAddSubmit")} ${login.trim()}`}</button>
    </div>}

    {member && <>
      <div className="pos-topup-member">
        <b>{(member.membership?.tierLevel ?? 0) > 0 && <TierChip level={member.membership?.tierLevel ?? 0} t={t} />} {member.name || member.phone || member.email}</b>
        <span>{t("balance", { amount: money(member.balanceCents ?? 0) })} · {t("memberPoints", { points: member.points })}</span>
      </div>
      {!enabled && <p className="pos-unsigned" role="alert">{t("topUpOff")}</p>}
      <div className="pos-pay-presets" role="group" aria-label={t("topUpAmount")}>
        {PRESETS_EURO.map((preset) => <button key={preset} type="button" className={cents === preset * 100 ? "on" : ""} onClick={() => setAmount(String(preset))}>€{preset}</button>)}
      </div>
      <label className="pos-topup-amount"><span>{t("topUpAmount")}</span><input inputMode="decimal" value={amount} placeholder="0.00" onChange={(event) => setAmount(event.target.value)} /></label>
      <div className="pos-pay-types" role="group">
        <button type="button" className={method === "cash" ? "on" : ""} aria-pressed={method === "cash"} onClick={() => setMethod("cash")}>{t("cash")}</button>
        <button type="button" className={method === "card" ? "on" : ""} aria-pressed={method === "card"} onClick={() => setMethod("card")}>{t("card")}</button>
      </div>
      {method === "cash" && <label className="pos-topup-amount"><span>{t("topUpCashTendered")}</span><input inputMode="decimal" value={tendered} placeholder="0.00" onChange={(event) => setTendered(event.target.value)} /></label>}
      {changeCents > 0 && <p className="pos-change">{t("topUpChange", { amount: money(changeCents) })}</p>}
      <p className="pos-topup-reason-label">{t("topUpReason")}</p>
      <div className="pos-pay-types pos-topup-reasons" role="group">
        {REASONS.map((key) => <button key={key} type="button" className={reasonKey === key ? "on" : ""} aria-pressed={reasonKey === key} onClick={() => setReasonKey(key)}>{t(key)}</button>)}
      </div>
      {reasonKey === "topUpReasonOther" && <label className="pos-topup-amount"><span>{t("topUpReasonCustom")}</span><input value={custom} maxLength={120} placeholder={t("topUpReasonCustomHint")} onChange={(event) => setCustom(event.target.value)} /></label>}
      <button type="button" className="pos-primary" disabled={!canConfirm} onClick={() => void confirm()}>{busy ? t("topUpBusy") : t("topUpConfirm")}</button>
    </>}
    {scanning && <BookingScanner pos={pos} bookings={[]} mode="member" onFound={(code) => void scanMemberCode(code)} onMemberLogin={(val) => { setScanning(false); setLogin(val); void find(val); }} onClose={() => setScanning(false)} />}
  </section>;
}
