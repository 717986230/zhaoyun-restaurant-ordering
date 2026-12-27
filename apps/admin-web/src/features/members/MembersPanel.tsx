import { useCallback, useEffect, useRef, useState } from "react";
import { isCommonPassword } from "../../../../../shared/password-rules.mjs";
import type { AdminApi, CustomerDetail } from "@zhaoyun/api-client";
import type { Product } from "@zhaoyun/domain";
import type { ApiBirthdayPerk, ApiLoyalty, ApiCustomer, ApiMemberReport, ApiMembership, ApiMemberTiers, ApiSettings, BalanceReason } from "@zhaoyun/contracts";
import { Drawer } from "../../components/Drawer";
import { TierChip } from "./TierChip";
import { DeleteMemberDialog } from "./DeleteMemberDialog";
import { formatMoney, formatTime, useI18n } from "../../app/i18n";
import type { CopyKey } from "../../app/i18n";
import { Section, Toggle } from "../settings/SettingsPanel";

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
type StatPreset = "today" | "week" | "month";
const STAT_PRESETS: Array<[StatPreset, CopyKey]> = [["today", "reportToday"], ["week", "reportWeek"], ["month", "reportMonth"]];

/** The restaurant's today, and a preset's day range, in its own time zone. */
function statRange(preset: StatPreset, timeZone: string): [string, string] {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const at = Date.parse(`${today}T00:00:00Z`);
  if (preset === "today") return [today, today];
  if (preset === "week") return [isoDay(at - 6 * DAY_MS), today];
  return [`${today.slice(0, 8)}01`, today];
}

/**
 * A row's "More" button: the rarely used and destructive actions wait in a small
 * menu instead of sitting on the row as buttons a thumb can hit by mistake.
 * Closes on a tap elsewhere, Escape, or choosing an item.
 */
function RowMore({ label, children }: { label: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  /** Closes the menu; `refocus` hands the focus back to the button that opened it. */
  const close = useCallback((refocus: boolean) => {
    // Focus first, closing after: a dialog opened by the item then takes the button as the one to return to.
    if (refocus) trigger.current?.focus();
    setOpen(false);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    // A menu opened gives its first item the focus, so the arrow keys have somewhere to start.
    wrap.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onDown = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { close(true); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      if (!items.length) return;
      event.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "ArrowDown" ? (at + 1) % items.length : (at <= 0 ? items.length - 1 : at - 1);
      items[next]?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close]);
  return <span className="row-more" ref={wrap}>
    <button type="button" className="ghost-action" ref={trigger} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{label} ▾</button>
    {open && <span className="row-more-menu" role="menu">{children(() => close(true))}</span>}
  </span>;
}

interface Props {
  api: AdminApi;
  products: Product[];
  settings: ApiSettings | null;
  notify: (message: string) => void;
  failed: (error: unknown) => void;
  onSaveSettings: (change: Partial<ApiSettings>, done: CopyKey) => Promise<void> | void;
}

const BALANCE_REASONS: Record<BalanceReason, CopyKey> = { topup: "balanceTopup", bonus: "balanceBonus", spend: "balanceSpend", refund: "balanceRefund", adjust: "balanceAdjust", reverse: "balanceReverse" };

/**
 * 会员储值的管理页，自成一个菜单，方便店员快速打开：上面是储值开关与
 * 赠送档位，下面按手机号 / 邮箱找会员，看余额与储值流水，经理按手改余额
 * （退款 / 更正）。充值本身是收银台的现金 / 刷卡操作，不在这里。
 */
/** A long address may wrap, but only beside its "@" — never in the middle of the name or the domain. */
function breakAtSign(value: string) {
  const at = value.indexOf("@");
  if (at <= 0) return value;
  return <>{value.slice(0, at)}<wbr />@<wbr />{value.slice(at + 1)}</>;
}

export function MembersPanel({ api, products, settings, notify, failed, onSaveSettings }: Props) {
  const { t } = useI18n();
  if (!settings) return null;
  return <section id="membersPanel" className="admin-panel active"><div className="settings-page">
    <h1 className="settings-title">{t("tabMembers")}</h1>
    <div className="settings-grid">
      <section className="settings-card settings-section wide" id="member-list">
        <div className="settings-body">
          <h2 id="member-list-title">{t("membersListTitle")}</h2>
          <MemberList api={api} notify={notify} failed={failed} tierNames={settings.memberTiers.enabled ? settings.memberTiers.tiers.map((tier) => tier.name).filter(Boolean) : []} />
        </div>
      </section>
      <Section id="member-stats" title={t("memberStatsTitle")} wide>
        <MemberStats api={api} timeZone={settings.timeZone} failed={failed} />
      </Section>
      <Section id="member-settings" title={t("sectionMembership")} summary={t(settings.membership.enabled ? "orderingOn" : "orderingOff")}>
        <MembershipForm key={JSON.stringify(settings.membership)} membership={settings.membership} onSave={(membership) => onSaveSettings({ membership }, "membershipSaved")} />
      </Section>
      <Section id="member-tiers" title={t("sectionMemberTiers")} summary={t(settings.memberTiers.enabled ? "orderingOn" : "orderingOff")}>
        <MemberTiersForm key={JSON.stringify(settings.memberTiers)} memberTiers={settings.memberTiers} onSave={(memberTiers) => onSaveSettings({ memberTiers }, "memberTiersSaved")} />
      </Section>
      <Section id="member-points" title={t("sectionPointsRule")} summary={t(settings.loyalty.enabled ? "orderingOn" : "orderingOff")}>
        <PointsRuleForm key={JSON.stringify(settings.loyalty)} loyalty={settings.loyalty} onSave={(loyalty) => onSaveSettings({ loyalty }, "loyaltySaved")} />
      </Section>
      <Section id="member-rewards" title={t("sectionRewards")} summary={t("rewardsCount", { n: settings.loyalty.rewards.length })}>
        <RewardsForm key={JSON.stringify(settings.loyalty)} loyalty={settings.loyalty} products={products} onSave={(loyalty) => onSaveSettings({ loyalty }, "loyaltySaved")} />
      </Section>
      <Section id="member-birthday" title={t("sectionBirthdayPerk")} summary={t(settings.birthdayPerk.enabled ? "orderingOn" : "orderingOff")}>
        <BirthdayPerkForm key={JSON.stringify(settings.birthdayPerk)} perk={settings.birthdayPerk} onSave={(birthdayPerk) => onSaveSettings({ birthdayPerk }, "birthdayPerkSaved")} />
      </Section>
    </div>
  </div></section>;
}

/**
 * 会员概况: a read-only dashboard over a day range — how many members, how much
 * balance and points are outstanding, what moved over the days, the repeat
 * rate, and the top members. Never writes; it only reads /api/admin/reports/members.
 */
function MemberStats({ api, timeZone, failed }: { api: AdminApi; timeZone: string; failed: (error: unknown) => void }) {
  const { t, language } = useI18n();
  const [preset, setPreset] = useState<StatPreset>("month");
  const [report, setReport] = useState<ApiMemberReport | null>(null);
  const [busy, setBusy] = useState(false);
  const money = (cents: number) => formatMoney(cents, language);

  useEffect(() => {
    let live = true;
    const [from, to] = statRange(preset, timeZone);
    setBusy(true);
    api.memberReport(from, to).then((result) => { if (live) setReport(result.report); }).catch((error) => { if (live) failed(error); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [api, preset, timeZone, failed]);

  const named = (row: { name: string; email: string }) => row.name || row.email || t("statMember");
  return <div className="member-stats">
    <div className="report-presets" role="group" aria-label={t("memberStatsTitle")}>
      {STAT_PRESETS.map(([key, label]) => <button key={key} type="button" className={preset === key ? "primary-action" : "ghost-action"} aria-pressed={preset === key} onClick={() => setPreset(key)}>{t(label)}</button>)}
    </div>
    {report && <>
      <div className="report-tiles">
        <div className="report-tile"><small>{t("statMembersTotal")}</small><b>{report.members.total}</b></div>
        <div className="report-tile"><small>{t("statMembersNew")}</small><b>{report.members.new}</b></div>
        <div className="report-tile"><small>{t("statMembersActive")}</small><b>{report.members.active}</b></div>
        <div className="report-tile"><small>{t("statRepeatRate")}</small><b title={t("statRepeatHint")}>{report.repeat.ratePct}%</b></div>
        <div className="report-tile"><small>{t("statBalanceOutstanding")}</small><b>{money(report.balance.outstandingCents)}</b></div>
        {report.balance.topUpCents !== 0 && <div className="report-tile"><small>{t("statBalanceTopUp")}</small><b>{money(report.balance.topUpCents)}</b></div>}
        {report.balance.bonusCents !== 0 && <div className="report-tile"><small>{t("statBalanceBonus")}</small><b>{money(report.balance.bonusCents)}</b></div>}
        {report.balance.spentCents !== 0 && <div className="report-tile"><small>{t("statBalanceSpent")}</small><b>{money(report.balance.spentCents)}</b></div>}
        <div className="report-tile"><small>{t("statPointsOutstanding")}</small><b>{report.points.outstanding}</b></div>
        {report.points.earned !== 0 && <div className="report-tile"><small>{t("statPointsEarned")}</small><b>{report.points.earned}</b></div>}
        {report.points.redeemed !== 0 && <div className="report-tile"><small>{t("statPointsRedeemed")}</small><b>{report.points.redeemed}</b></div>}
      </div>
      {report.members.total === 0 ? <div className="admin-empty">{t("statNoMembers")}</div> : <div className="report-grid">
        {report.topBalance.length > 0 && <section className="report-card">
          <h2>{t("statTopBalance")}</h2>
          <table className="report-table">
            <thead><tr><th>#</th><th>{t("statMember")}</th><th>{t("statBalanceOutstanding")}</th></tr></thead>
            <tbody>{report.topBalance.map((row, index) => <tr key={row.id}><td>{index + 1}</td><td>{named(row)}</td><td>{money(row.balanceCents)}</td></tr>)}</tbody>
          </table>
        </section>}
        {report.topPoints.length > 0 && <section className="report-card">
          <h2>{t("statTopPoints")}</h2>
          <table className="report-table">
            <thead><tr><th>#</th><th>{t("statMember")}</th><th>{t("statPointsOutstanding")}</th></tr></thead>
            <tbody>{report.topPoints.map((row, index) => <tr key={row.id}><td>{index + 1}</td><td>{named(row)}</td><td>{row.points}</td></tr>)}</tbody>
          </table>
        </section>}
      </div>}
    </>}
    {!report && busy && <div className="admin-empty">…</div>}
  </div>;
}

/** 积分规则：每 X 欧元得 Y 积分，只按消费计算（充值不送积分）。兑换菜品列表原样保留、随整体提交。 */
function PointsRuleForm({ loyalty, onSave }: { loyalty: ApiLoyalty; onSave: (value: ApiLoyalty) => Promise<void> | void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(loyalty);
  const changed = JSON.stringify(draft) !== JSON.stringify(loyalty);
  const invalid = draft.eurosPerPoint < 1 || draft.pointsPerEuro < 1;
  return <form className="editor-form" onSubmit={(event) => { event.preventDefault(); if (!invalid) void onSave(draft); }}>
    <Toggle checked={draft.enabled} label={t("loyaltyEnabled")} onChange={(enabled) => { setDraft({ ...draft, enabled }); void onSave({ ...loyalty, enabled }); }} />
    <label><span>{t("loyaltyEurosPerPoint")}</span><WholeNumberInput max={1000} value={draft.eurosPerPoint} onChange={(eurosPerPoint) => setDraft({ ...draft, eurosPerPoint })} /></label>
    <label><span>{t("loyaltyPerEuro")}</span><WholeNumberInput max={100} value={draft.pointsPerEuro} onChange={(pointsPerEuro) => setDraft({ ...draft, pointsPerEuro })} /></label>
    {!invalid && <p className="settings-hint">{t("loyaltyRateHint", { euros: draft.eurosPerPoint, points: draft.pointsPerEuro })}</p>}
    <button className="primary-action" type="submit" disabled={!changed || invalid}>{t("save")}</button>
  </form>;
}

/** 兑换菜品：哪些菜用多少积分换，以及每单最多换几份。积分比例与开关原样保留、随整体提交。 */
export function RewardsForm({ loyalty, products, onSave }: { loyalty: ApiLoyalty; products: Product[]; onSave: (value: ApiLoyalty) => Promise<void> | void }) {
  const { t, language } = useI18n();
  const [draft, setDraft] = useState(loyalty);
  const [picked, setPicked] = useState("");
  const changed = JSON.stringify(draft) !== JSON.stringify(loyalty);
  const nameOf = (id: string) => {
    const product = products.find((item) => item.id === id);
    return product ? (product.names[language] || product.names.zh || product.names.en || product.names.de || product.sku) : id;
  };
  // A dish taken off the menu (or deleted) can still be listed here: say so, so it can be removed.
  const gone = (id: string) => { const product = products.find((item) => item.id === id); return !product || !product.published; };
  const taken = new Set(draft.rewards.map((reward) => reward.productId));
  const choices = products.filter((product) => product.published && product.kind === "food" && !taken.has(product.id));
  const pointsZero = draft.rewards.some((reward) => reward.points < 1);
  const maxZero = draft.maxRewardsPerOrder < 1;
  const invalid = pointsZero || maxZero;
  const setPoints = (index: number, points: number) => setDraft({ ...draft, rewards: draft.rewards.map((reward, at) => (at === index ? { ...reward, points } : reward)) });
  return <form className="editor-form" onSubmit={(event) => { event.preventDefault(); if (!invalid) void onSave(draft); }}>
    <p className="settings-hint">{t("rewardsHint")}</p>
    {draft.rewards.length > 0 && <ul className="reward-rows">{draft.rewards.map((reward, index) => <li key={reward.productId}>
      <span className="reward-dish">{gone(reward.productId) ? `${nameOf(reward.productId)} · ${t("rewardsGone")}` : nameOf(reward.productId)}</span>
      <label><span>{t("loyaltyPoints")}</span><WholeNumberInput max={100_000} value={reward.points} onChange={(points) => setPoints(index, points)} /></label>
      <button type="button" className="ghost-action" aria-label={t("remove")} onClick={() => setDraft({ ...draft, rewards: draft.rewards.filter((_, at) => at !== index) })}>✕</button>
    </li>)}</ul>}
    {pointsZero && <p className="settings-hint form-warning" role="alert">{t("rewardsPointsZero")}</p>}
    {maxZero && <p className="settings-hint form-warning" role="alert">{t("rewardsMaxZero")}</p>}
    {draft.rewards.length < 30 && <div className="reward-add">
      <select value={picked} aria-label={t("loyaltyPick")} onChange={(event) => setPicked(event.target.value)}>
        <option value="">{t("loyaltyPick")}</option>
        {choices.map((product) => <option key={product.id} value={product.id}>{nameOf(product.id)}</option>)}
      </select>
      <button type="button" className="ghost-action" disabled={!picked} onClick={() => { setDraft({ ...draft, rewards: [...draft.rewards, { productId: picked, points: 100 }] }); setPicked(""); }}>{t("loyaltyAdd")}</button>
    </div>}
    <label><span>{t("loyaltyMaxRewards")}</span><WholeNumberInput max={10} value={draft.maxRewardsPerOrder} onChange={(maxRewardsPerOrder) => setDraft({ ...draft, maxRewardsPerOrder })} /></label>
    <button className="primary-action" type="submit" disabled={!changed || invalid}>{t("save")}</button>
  </form>;
}

/**
 * 生日营销：会员生日月享一个结账折扣，与会员等级折扣取较大者，走收银台整单折扣。
 * 会员只填月/日（不含年份），由顾客在账户里自行填写。
 */
function BirthdayPerkForm({ perk, onSave }: { perk: ApiBirthdayPerk; onSave: (value: ApiBirthdayPerk) => Promise<void> | void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(perk);
  const changed = JSON.stringify(draft) !== JSON.stringify(perk);
  return <form className="editor-form" onSubmit={(event) => { event.preventDefault(); void onSave(draft); }}>
    <Toggle checked={draft.enabled} label={t("birthdayPerkEnabled")} onChange={(enabled) => { setDraft({ ...draft, enabled }); void onSave({ ...draft, enabled }); }} />
    <p className="settings-hint">{t("birthdayPerkHint")}</p>
    <Toggle checked={draft.greetByEmail} label={t("birthdayGreetEmail")} onChange={(greetByEmail) => setDraft({ ...draft, greetByEmail })} />
    <p className="settings-hint">{t("birthdayGreetEmailHint")}</p>
    <label><span>{t("birthdayPerkDiscount")}</span><WholeNumberInput max={100} value={draft.discountPercent} onChange={(discountPercent) => setDraft({ ...draft, discountPercent })} /></label>
    <button className="primary-action" type="submit" disabled={!changed}>{t("save")}</button>
  </form>;
}

/**
 * Whole-number field for settings. A text field with the numeric keypad instead of
 * type="number": no browser "must be ≤ max" bubble on every keystroke, no leading
 * zeros ("02999"), and an empty field can be typed into. Values over max are clamped.
 */
function WholeNumberInput({ value, max, onChange }: { value: number; max: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText((current) => (current === "" && value === 0 ? current : String(value))); }, [value]);
  return <input type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={text} onChange={(event) => {
    const digits = event.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    const next = digits ? Math.min(max, Number(digits)) : 0;
    setText(digits ? String(next) : "");
    onChange(next);
  }} onBlur={() => setText(String(value))} />;
}

/**
 * 会员等级 + 会员价：按累计充值升级，每级给一个结账折扣（会员价）。折扣走收银
 * 台原有的整单折扣，税务记录不变；等级由累计充值派生，不另记。
 */
function MemberTiersForm({ memberTiers, onSave }: { memberTiers: ApiMemberTiers; onSave: (value: ApiMemberTiers) => Promise<void> | void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(memberTiers);
  const changed = JSON.stringify(draft) !== JSON.stringify(memberTiers);
  const setTier = (index: number, key: "name" | "thresholdCents" | "discountPercent", value: string | number) =>
    setDraft((current) => ({ ...current, tiers: current.tiers.map((tier, at) => (at === index ? { ...tier, [key]: value } : tier)) }));

  const nameless = draft.tiers.some((tier) => !tier.name.trim());
  const thresholds = draft.tiers.map((tier) => tier.thresholdCents);
  const clash = new Set(thresholds).size !== thresholds.length;
  return <form className="editor-form" onSubmit={(event) => { event.preventDefault(); void onSave(draft); }}>
    <Toggle checked={draft.enabled} label={t("memberTiersEnabled")} onChange={(enabled) => { setDraft({ ...draft, enabled }); void onSave({ ...draft, enabled }); }} />
    <p className="settings-label">{t("memberTiersListLabel")}</p>
    <p className="settings-hint">{t("memberTiersHint")}</p>
    <ul className="reward-rows">{draft.tiers.map((tier, index) => <li key={index}>
      <label><span>{t("memberTierName")}</span><input type="text" maxLength={40} value={tier.name} onChange={(event) => setTier(index, "name", event.target.value)} /></label>
      <label><span>{t("memberTierThreshold")}</span><WholeNumberInput max={1_000_000} value={tier.thresholdCents / 100} onChange={(euros) => setTier(index, "thresholdCents", euros * 100)} /></label>
      <label><span>{t("memberTierDiscount")}</span><WholeNumberInput max={100} value={tier.discountPercent} onChange={(percent) => setTier(index, "discountPercent", percent)} /></label>
      <button type="button" className="ghost-action" aria-label={t("remove")} onClick={() => setDraft({ ...draft, tiers: draft.tiers.filter((_, at) => at !== index) })}>✕</button>
    </li>)}</ul>
    {nameless && <p className="settings-hint form-warning" role="alert">{t("memberTierNeedsName")}</p>}
    {clash && <p className="settings-hint form-warning" role="alert">{t("memberTierClash")}</p>}
    {draft.tiers.length < 8 && <button type="button" className="ghost-action" onClick={() => setDraft({ ...draft, tiers: [...draft.tiers, { name: "", thresholdCents: Math.min(100_000_000, Math.max(0, ...draft.tiers.map((tier) => tier.thresholdCents)) + 10000), discountPercent: Math.min(100, Math.max(0, ...draft.tiers.map((tier) => tier.discountPercent)) + (draft.tiers.length ? 2 : 5)) }] })}>{t("memberTierAdd")}</button>}
    <button className="primary-action" type="submit" disabled={!changed || nameless || clash}>{t("save")}</button>
  </form>;
}

/** A new bonus tier: €100 above the highest (capped at the €10,000,000 sanity guard), 10% on top. */
function nextBonusTier(tiers: ApiMembership["tiers"]): ApiMembership["tiers"][number] {
  const top = Math.max(0, ...tiers.map((tier) => tier.thresholdCents));
  const thresholdCents = Math.min(1_000_000_000, top + 10000);
  return { thresholdCents, bonusCents: Math.round(thresholdCents / 10) };
}

/** 会员储值赠送档位：充 X 送 Y，由服务端排序并取不超过充值额的最高一档。 */
function MembershipForm({ membership, onSave }: { membership: ApiMembership; onSave: (value: ApiMembership) => Promise<void> | void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(membership);
  const changed = JSON.stringify(draft) !== JSON.stringify(membership);
  const setTier = (index: number, key: "thresholdCents" | "bonusCents", cents: number) =>
    setDraft((current) => ({ ...current, tiers: current.tiers.map((tier, at) => (at === index ? { ...tier, [key]: cents } : tier)) }));
  const amounts = draft.tiers.map((tier) => tier.thresholdCents);
  const clash = new Set(amounts).size !== amounts.length;
  const zero = amounts.some((amount) => amount < 1);

  return <form className="editor-form" onSubmit={(event) => { event.preventDefault(); void onSave(draft); }}>
    <Toggle checked={draft.enabled} label={t("membershipEnabled")} onChange={(enabled) => { setDraft({ ...draft, enabled }); void onSave({ ...draft, enabled }); }} />
    <p className="settings-label">{t("membershipTiers")}</p>
    <p className="settings-hint">{t("membershipTiersHint")}</p>
    <ul className="reward-rows">{draft.tiers.map((tier, index) => <li key={index}>
      <label><span>{t("membershipThreshold")}</span><WholeNumberInput max={10_000_000} value={tier.thresholdCents / 100} onChange={(euros) => setTier(index, "thresholdCents", euros * 100)} /></label>
      <label><span>{t("membershipBonus")}</span><WholeNumberInput max={10_000_000} value={tier.bonusCents / 100} onChange={(euros) => setTier(index, "bonusCents", euros * 100)} /></label>
      <button type="button" className="ghost-action" aria-label={t("remove")} onClick={() => setDraft({ ...draft, tiers: draft.tiers.filter((_, at) => at !== index) })}>✕</button>
    </li>)}</ul>
    {clash && <p className="settings-hint form-warning" role="alert">{t("membershipClash")}</p>}
    {zero && <p className="settings-hint form-warning" role="alert">{t("membershipZero")}</p>}
    {draft.tiers.length < 200 && <button type="button" className="ghost-action" onClick={() => setDraft({ ...draft, tiers: [...draft.tiers, nextBonusTier(draft.tiers)] })}>{t("membershipAddTier")}</button>}
    <button className="primary-action" type="submit" disabled={!changed || clash || zero}>{t("save")}</button>
  </form>;
}

const MEMBER_PAGE = 50;
const MEMBER_MAX = 200;

function MemberList({ api, notify, failed, tierNames }: { api: AdminApi; notify: (message: string) => void; failed: (error: unknown) => void; tierNames: string[] }) {
  const { t, language } = useI18n();
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [open, setOpen] = useState<CustomerDetail | null>(null);
  const [sort, setSort] = useState<"recent" | "balance" | "points" | "level">("recent");
  const [levelFilter, setLevelFilter] = useState("");
  const [limit, setLimit] = useState(MEMBER_PAGE);
  // A level that is no longer on offer (the tiers were edited) falls back to "all".
  const activeLevel = tierNames.includes(levelFilter) ? levelFilter : "";
  const [pendingDelete, setPendingDelete] = useState<ApiCustomer | null>(null);
  const [inlineAction, setInlineAction] = useState<{ customerId: string; kind: "balance" | "points" | "password" } | null>(null);
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustNote, setAdjustNote] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [adjustError, setAdjustError] = useState("");
  const [adjustBusy, setAdjustBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  // 代客开会员: a guest without a smartphone, opened at the counter.
  const [adding, setAdding] = useState(false);
  const [addName, setAddName] = useState("");
  const [addContact, setAddContact] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  async function addMember() {
    const contact = addContact.trim();
    if (!contact) { notify(t("memberAddNeed")); return; }
    setAddBusy(true);
    try {
      const { member, existed } = await api.openMember({ ...(addName.trim() ? { name: addName.trim() } : {}), ...(contact.includes("@") ? { email: contact } : { phone: contact }) });
      notify(t(existed ? "memberAddExists" : "memberAddDone", { who: member.name || member.phone || member.email }));
      setAdding(false); setAddName(""); setAddContact("");
      setQuery(contact);
    } catch (error) { failed(error); } finally { setAddBusy(false); }
  }
  async function exportAll() {
    setExporting(true);
    try {
      const { blob, fileName, cardsPending } = await api.exportMembers(language);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(cardsPending > 0 ? t("membersExportedPending", { n: cardsPending }) : t("membersExported"));
    } catch { notify(t("membersExportFailed")); } finally { setExporting(false); }
  }

  const load = useCallback(async (text: string) => {
    try { setCustomers((await api.customers(text, limit, { sort, tier: activeLevel })).customers); } catch (error) { failed(error); }
  }, [api, failed, limit, sort, activeLevel]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(query), 250);
    return () => window.clearTimeout(timer);
  }, [load, query]);

  // The member in the drawer; its figures follow the list as it reloads.
  const [pickedMember, setPickedMember] = useState<ApiCustomer | null>(null);
  const picked = pickedMember && (customers.find((customer) => customer.id === pickedMember.id) ?? pickedMember);
  const pickedId = useRef<string | null>(null);
  function closeDrawer() {
    pickedId.current = null;
    setPickedMember(null);
    setOpen(null);
    setInlineAction(null);
  }
  async function show(customer: ApiCustomer) {
    if (pickedId.current === customer.id) return;
    pickedId.current = customer.id;
    setPickedMember(customer);
    setOpen(null);
    setInlineAction(null);
    try {
      const detail = await api.customer(customer.id);
      // Another member may have been tapped while this one was on its way.
      if (pickedId.current === customer.id) setOpen(detail);
    } catch (error) { failed(error); }
  }
  function toggleAction(customer: ApiCustomer, kind: "balance" | "points" | "password") {
    if (inlineAction?.customerId === customer.id && inlineAction.kind === kind) {
      setInlineAction(null);
      return;
    }
    openAction(customer, kind);
  }
  function openAction(customer: ApiCustomer, kind: "balance" | "points" | "password") {
    setInlineAction({ customerId: customer.id, kind });
    setAdjustAmount("");
    setAdjustNote("");
    setNewPassword("");
    setAdjustError("");
  }
  /** 会员储值: the manager adds to or takes from a member's balance by hand (euros, + or −), with a note. */
  async function submitAdjustBalance(customer: ApiCustomer) {
    const amount = Number(adjustAmount.trim().replace(",", "."));
    const cents = Math.round(amount * 100);
    // Mirror the server's rules here so the manager sees why, in their language,
    // instead of the raw refusal (equal to 0 vs. over the €10,000 single-change cap).
    if (!Number.isFinite(amount) || cents === 0) { setAdjustError(t("balanceAmountInvalid")); return; }
    if (Math.abs(cents) > 1_000_000) { setAdjustError(t("balanceAmountTooLarge")); return; }
    const note = adjustNote.trim();
    if (!note) { setAdjustError(t("adjustNoteRequired")); return; }
    setAdjustBusy(true);
    setAdjustError("");
    try {
      await api.adjustBalance(customer.id, amount, note);
      setInlineAction(null);
      notify(t("balanceAdjusted"));
      await load(query);
      if (pickedId.current === customer.id) setOpen(await api.customer(customer.id).catch(() => null));
    } catch (error) {
      // Defence in depth: translate the two known server refusals if they slip through.
      const code = (error as { code?: string } | null)?.code;
      if (code === "BALANCE_AMOUNT_ZERO") setAdjustError(t("balanceAmountInvalid"));
      else if (code === "BALANCE_AMOUNT_RANGE") setAdjustError(t("balanceAmountTooLarge"));
      else failed(error);
    } finally {
      setAdjustBusy(false);
    }
  }
  async function submitAdjustPoints(customer: ApiCustomer) {
    const delta = Number(adjustAmount.trim());
    if (!adjustAmount.trim() || !Number.isInteger(delta) || delta === 0) {
      setAdjustError(t("invBadNumber"));
      return;
    }
    const note = adjustNote.trim();
    if (!note) { setAdjustError(t("adjustNoteRequired")); return; }
    setAdjustBusy(true);
    setAdjustError("");
    try {
      await api.adjustPoints(customer.id, delta, note);
      setInlineAction(null);
      notify(t("pointsAdjusted"));
      await load(query);
      if (pickedId.current === customer.id) setOpen(await api.customer(customer.id).catch(() => null));
    } catch (error) {
      failed(error);
    } finally {
      setAdjustBusy(false);
    }
  }
  async function submitResetPassword(customer: ApiCustomer) {
    if (newPassword.length < 8) {
      setAdjustError(t("gateTooShort", { min: 8 }));
      return;
    }
    if (isCommonPassword(newPassword)) {
      setAdjustError(t("passwordCommon"));
      return;
    }
    setAdjustBusy(true);
    setAdjustError("");
    try {
      await api.resetCustomerPassword(customer.id, newPassword);
      setInlineAction(null);
      setNewPassword("");
      notify(t("customerPasswordReset"));
    } catch (error) {
      failed(error);
    } finally {
      setAdjustBusy(false);
    }
  }
  async function exportMember(customer: ApiCustomer) {
    try {
      const data = await api.exportCustomer(customer.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `customer-${(customer.email || customer.phone || customer.id).replace(/[^a-zA-Z0-9._-]/g, "_")}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(t("customerExported"));
    } catch (error) {
      failed(error);
    }
  }
  async function deleteMember(customer: ApiCustomer) {
    try {
      await api.deleteCustomer(customer.id);
      if (pickedId.current === customer.id) closeDrawer();
      notify(t("customerDeleted"));
      await load(query);
    } catch (error) {
      failed(error);
    }
  }

  const shown = customers;
  return <div className="customer-list">
    {pendingDelete && <DeleteMemberDialog customer={pendingDelete} onCancel={() => setPendingDelete(null)} onConfirm={() => { const target = pendingDelete; setPendingDelete(null); void deleteMember(target); }} />}
    <div className="member-tools"><button type="button" className="ghost-action" data-action="members-add" aria-expanded={adding} onClick={() => setAdding(!adding)}>+ {t("memberAdd")}</button><button type="button" className="ghost-action" data-action="members-export" disabled={exporting} onClick={() => void exportAll()}>{exporting ? t("membersExporting") : `⬇ ${t("membersExport")}`}</button></div>
    {adding && <form className="member-adjust-form" onSubmit={(event) => { event.preventDefault(); void addMember(); }}>
      <div className="member-adjust-fields member-add-fields">
        <label><span>{t("memberAddContact")}</span><input value={addContact} inputMode="email" autoCapitalize="none" spellCheck={false} onChange={(event) => setAddContact(event.target.value)} /></label>
        <label><span>{t("memberAddName")}</span><input value={addName} maxLength={40} onChange={(event) => setAddName(event.target.value)} /></label>
      </div>
      <p className="settings-hint">{t("memberAddHint")}</p>
      <div className="member-adjust-actions">
        <button type="button" className="ghost-action" disabled={addBusy} onClick={() => setAdding(false)}>{t("promoCancel")}</button>
        <button type="submit" className="primary-action" disabled={addBusy}>{addBusy ? t("memberAddBusy") : t("memberAddSubmit")}</button>
      </div>
    </form>}
    <input type="search" className="customer-search" placeholder={t("membersSearch")} value={query} onChange={(event) => setQuery(event.target.value)} />
    {(customers.length > 1 || sort !== "recent" || activeLevel) && <div className="member-tools">
      <label><span>{t("memberSortLabel")}</span><select value={sort} onChange={(event) => { setSort(event.target.value as typeof sort); setLimit(MEMBER_PAGE); }}>
        <option value="recent">{t("memberSortRecent")}</option><option value="balance">{t("memberSortBalance")}</option><option value="points">{t("memberSortPoints")}</option><option value="level">{t("memberSortLevel")}</option>
      </select></label>
      {tierNames.length > 0 && <label><span>{t("memberLevelFilter")}</span><select value={activeLevel} onChange={(event) => { setLevelFilter(event.target.value); setLimit(MEMBER_PAGE); }}>
        <option value="">{t("memberLevelAll")}</option>{tierNames.map((name) => <option key={name} value={name}>{name}</option>)}
      </select></label>}
    </div>}
    {!customers.length ? <p className="settings-hint">{t(activeLevel ? "memberFilterEmpty" : "customersEmpty")}</p> : <ul className="staff-list">{shown.map((customer) => <li key={customer.id} className={picked?.id === customer.id ? "picked" : ""} data-customer={customer.email || customer.phone || customer.id}>
      <button type="button" className="customer-name" onClick={() => void show(customer)}><b>{breakAtSign(customer.email || customer.phone || customer.name || customer.id)}</b>{(customer.name || (customer.phone && customer.phone !== customer.email)) && <small>{[customer.name, customer.phone && customer.phone !== customer.email ? customer.phone : ""].filter(Boolean).join(" · ")}</small>}</button>
      <span className="customer-points">{customer.membership?.tierLevel ? <TierChip level={customer.membership.tierLevel} /> : null} {formatMoney(customer.balanceCents ?? 0, language)} · {t("customerPointsBadge", { n: customer.points })}</span>
      <span className="staff-actions">
        <button type="button" className="ghost-action" onClick={() => { void show(customer); openAction(customer, "balance"); }}>{t("adjustBalance")}</button>
        <button type="button" className="ghost-action" onClick={() => { void show(customer); openAction(customer, "points"); }}>{t("adjustPoints")}</button>
        <button type="button" className="ghost-action" onClick={() => { void show(customer); openAction(customer, "password"); }}>{t("resetCustomerPassword")}</button>
        <RowMore label={t("moreActions")}>
          {(close) => <>
            <button type="button" role="menuitem" onClick={() => { close(); void exportMember(customer); }}>{t("exportCustomer")}</button>
            <button type="button" role="menuitem" className="danger" onClick={() => { close(); setPendingDelete(customer); }}>{t("deleteCustomer")}</button>
          </>}
        </RowMore>
      </span>
    </li>)}</ul>}
    {picked && <Drawer label={t("customerDetail")} onClose={closeDrawer}
      title={<b>{picked.name || picked.email || picked.phone || picked.id}</b>}>
      <p className="customer-contact">{[picked.name ? picked.email : "", picked.phone && picked.phone !== picked.email ? picked.phone : ""].filter(Boolean).join(" · ")}</p>
      <p className="customer-points">{formatMoney(picked.balanceCents ?? 0, language)} · {t("customerPointsBadge", { n: picked.points })}</p>
      <div className="board-actions">
        {(["balance", "points", "password"] as const).map((kind) => <button key={kind} type="button" className="ghost-action" aria-pressed={inlineAction?.kind === kind} onClick={() => toggleAction(picked, kind)}>{t(kind === "balance" ? "adjustBalance" : kind === "points" ? "adjustPoints" : "resetCustomerPassword")}</button>)}
      </div>
      {inlineAction?.kind === "balance" && <form className="member-adjust-form" onSubmit={(event) => { event.preventDefault(); void submitAdjustBalance(picked); }}>
        <div className="member-adjust-fields">
          <label><span>{t("adjustBalanceAmountLabel")}</span><input type="text" inputMode="decimal" placeholder="+20 / -5" value={adjustAmount} onChange={(event) => setAdjustAmount(event.target.value)} autoFocus /></label>
          <label><span>{t("adjustBalanceNoteLabel")}</span><input type="text" maxLength={120} value={adjustNote} onChange={(event) => setAdjustNote(event.target.value)} /></label>
        </div>
        {adjustError && <p className="form-error" role="alert">{adjustError}</p>}
        <div className="member-adjust-actions">
          <button type="button" className="ghost-action" disabled={adjustBusy} onClick={() => setInlineAction(null)}>{t("promoCancel")}</button>
          <button type="submit" className="primary-action" disabled={adjustBusy}>{t("adjustBalanceSubmit")}</button>
        </div>
      </form>}
      {inlineAction?.kind === "points" && <form className="member-adjust-form" onSubmit={(event) => { event.preventDefault(); void submitAdjustPoints(picked); }}>
        <div className="member-adjust-fields">
          <label><span>{t("adjustPointsDeltaLabel")}</span><input type="number" step={1} inputMode="numeric" placeholder="+50 / -20" value={adjustAmount} onChange={(event) => setAdjustAmount(event.target.value)} autoFocus /></label>
          <label><span>{t("adjustBalanceNoteLabel")}</span><input type="text" maxLength={120} value={adjustNote} onChange={(event) => setAdjustNote(event.target.value)} /></label>
        </div>
        {adjustError && <p className="form-error" role="alert">{adjustError}</p>}
        <div className="member-adjust-actions">
          <button type="button" className="ghost-action" disabled={adjustBusy} onClick={() => setInlineAction(null)}>{t("promoCancel")}</button>
          <button type="submit" className="primary-action" disabled={adjustBusy}>{t("adjustBalanceSubmit")}</button>
        </div>
      </form>}
      {inlineAction?.kind === "password" && <form className="member-adjust-form" onSubmit={(event) => { event.preventDefault(); void submitResetPassword(picked); }}>
        <div className="member-adjust-fields">
          <label><span>{t("newPassword")}</span><input type="password" minLength={8} required autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoFocus /></label>
        </div>
        {adjustError && <p className="form-error" role="alert">{adjustError}</p>}
        <div className="member-adjust-actions">
          <button type="button" className="ghost-action" disabled={adjustBusy} onClick={() => setInlineAction(null)}>{t("promoCancel")}</button>
          <button type="submit" className="primary-action" disabled={adjustBusy || newPassword.length < 8}>{t("resetCustomerPassword")}</button>
        </div>
      </form>}
      {open?.customer.id === picked.id && <div className="customer-history">
        {open.customer.membership?.tier && <small className="member-tier-line">{(open.customer.membership.tierLevel ?? 0) > 0 && <TierChip level={open.customer.membership.tierLevel ?? 0} />} {t("memberTierLabel", { tier: open.customer.membership.tier })}{open.customer.membership.discountPercent > 0 ? ` · ${t("memberPriceOff", { percent: String(open.customer.membership.discountPercent) })}` : ""} · {t("memberGrowthLabel", { amount: formatMoney(open.customer.membership.growthCents, language) })}</small>}
        {open.customer.membership?.birthday && <small className="member-tier-line">{t("memberBirthdayLabel", { date: `${open.customer.membership.birthday.month}/${open.customer.membership.birthday.day}` })}{open.customer.membership.birthdayMonth ? " 🎂" : ""}</small>}
        <small>{t("balanceHistory", { amount: formatMoney(open.customer.balanceCents ?? 0, language) })}</small>
        {open.balance.length === 0 ? <p className="settings-hint">{t("membersNoLedger")}</p> : <ul>{open.balance.map((entry) => <li key={entry.id}>
          <span>{formatTime(entry.createdAt, language)}</span><span>{t(BALANCE_REASONS[entry.reason])}{entry.note ? ` · ${entry.note}` : ""}{entry.operator ? ` · ${t("balanceBy", { operator: entry.operator })}` : ""}</span><b>{entry.deltaCents > 0 ? `+${formatMoney(entry.deltaCents, language)}` : formatMoney(entry.deltaCents, language)}</b>
        </li>)}</ul>}
        <small>{t("customerHistory")}</small>
        {open.points.length === 0 ? <p className="settings-hint">{t("membersNoLedger")}</p> : <ul>{open.points.map((entry) => <li key={entry.id}>
          <span>{formatTime(entry.createdAt, language)}</span><span>{entry.reason}{entry.note ? ` · ${entry.note}` : ""}</span><b>{entry.delta > 0 ? `+${entry.delta}` : entry.delta}</b>
        </li>)}</ul>}
      </div>}
    </Drawer>}
    {customers.length >= limit && limit < MEMBER_MAX && <button type="button" className="ghost-action" onClick={() => setLimit((current) => Math.min(MEMBER_MAX, current + MEMBER_PAGE))}>{t("memberLoadMore")}</button>}
    {customers.length >= MEMBER_MAX && <p className="settings-hint">{t("memberLimitNote", { n: MEMBER_MAX })}</p>}
  </div>;
}
