import { useEffect, useState } from "react";
import type { Product } from "@zhaoyun/domain";
import type { ApiBirthdayPerk, ApiLoyalty, ApiMembership, ApiMemberTiers, ApiSettings } from "@zhaoyun/contracts";
import { useI18n } from "../../app/i18n";
import type { CopyKey } from "../../app/i18n";
import { Section, Toggle } from "../settings/SettingsPanel";

/**
 * 会员规则: stored value, levels, points, rewards and the birthday perk. Set
 * once and rarely touched, so the cards sit on the settings page; the 会员
 * page keeps what is used every day, the members themselves.
 */
export function MemberSettings({ settings, products, onSaveSettings }: {
  settings: ApiSettings;
  products: Product[];
  onSaveSettings: (change: Partial<ApiSettings>, done: CopyKey) => Promise<void>;
}) {
  const { t } = useI18n();
  return <>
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
  </>;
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
