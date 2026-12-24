import { useState } from "react";
import type { ApiGuestOrdering, ApiSchedule } from "@zhaoyun/contracts";
import { useI18n } from "../../app/i18n";
import type { CopyKey } from "../../app/i18n";
import { describeSchedule } from "./ScheduleEditor";
import { Toggle } from "./SettingsPanel";

const DAYS = [1, 2, 3, 4, 5, 6, 7];

/**
 * 顾客自助点餐 (shared/ordering.mjs): the switch that lets guests order from
 * the menu straight to the kitchen, when, and within which limits. Signing in
 * is not a setting here: every guest order needs a member, always.
 */
export function GuestOrderingForm({ ordering, timeZone, onSave }: { ordering: ApiGuestOrdering; timeZone: string; onSave: (value: ApiGuestOrdering) => Promise<void> | void }) {
  const { t, language } = useI18n();
  const [draft, setDraft] = useState(ordering);
  const set = <K extends keyof ApiGuestOrdering>(key: K, value: ApiGuestOrdering[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const number = (key: "maxItems" | "minIntervalSeconds" | "tableSessionHours" | "maxOpenPickups", label: CopyKey, min: number, max: number) =>
    <label><span>{t(label)}</span><input type="number" name={key} min={min} max={max} step={1} inputMode="numeric" value={draft[key]} onChange={(event) => set(key, Number(event.target.value))} /></label>;
  const changed = JSON.stringify(draft) !== JSON.stringify(ordering);

  return <form className="editor-form guest-ordering" onSubmit={(event) => { event.preventDefault(); void onSave(draft); }}>
    <Toggle checked={draft.dineIn} label={t("orderingDineIn")} onChange={(value) => set("dineIn", value)} />
    <Toggle checked={draft.requireOpenTable} label={t("orderingRequireOpen")} onChange={(value) => set("requireOpenTable", value)} />
    <Toggle checked={draft.pickup} label={t("orderingPickup")} onChange={(value) => set("pickup", value)} />
    <div className="field-grid">
      {number("maxItems", "orderingMaxItems", 1, 200)}
      <label><span>{t("orderingMaxAmount")}</span><input type="number" name="maxOrderEuro" min={1} max={10000} step={1} inputMode="numeric" value={draft.maxOrderCents / 100} onChange={(event) => set("maxOrderCents", Math.round(Number(event.target.value) * 100))} /></label>
      {number("minIntervalSeconds", "orderingInterval", 0, 3600)}
      {number("tableSessionHours", "orderingSessionHours", 1, 24)}
      {number("maxOpenPickups", "orderingMaxPickups", 1, 20)}
    </div>
    <p className="settings-label">{t("orderingHours")}</p>
    <ul className="hours-list">{draft.hours.map((schedule, index) => <li key={index}>
      <HoursRow value={schedule} onChange={(next) => set("hours", draft.hours.map((item, at) => (at === index ? next : item)))} />
      <span className="settings-hint">{describeSchedule(schedule, t, language)}</span>
      <button type="button" className="ghost-action" aria-label={t("remove")} onClick={() => set("hours", draft.hours.filter((_, at) => at !== index))}>✕</button>
    </li>)}</ul>
    {draft.hours.length < 7 && <button type="button" className="ghost-action" onClick={() => set("hours", [...draft.hours, { days: [1, 2, 3, 4, 5, 6, 7], from: "11:00", to: "22:00" }])}>{t("orderingAddHours")}</button>}
    <small className="settings-hint">{t("timeZone")}: {timeZone}</small>
    <p className="settings-hint">{t("orderingMemberHint")}</p>
    <p className="settings-hint">{t("orderingConfirmHint")}</p>
    <button className="primary-action" type="submit" disabled={!changed}>{t("save")}</button>
  </form>;
}

function HoursRow({ value, onChange }: { value: ApiSchedule; onChange: (value: ApiSchedule) => void }) {
  const { language } = useI18n();
  const labels = language === "zh" ? ["一", "二", "三", "四", "五", "六", "日"] : language === "de" ? ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"] : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
  const toggle = (day: number) => {
    const days = value.days.includes(day) ? value.days.filter((item) => item !== day) : [...value.days, day].sort((a, b) => a - b);
    if (days.length) onChange({ ...value, days });
  };
  return <div className="hours-row">
    <div className="schedule-days" role="group">{DAYS.map((day) => <button key={day} type="button" className={value.days.includes(day) ? "on" : ""} aria-pressed={value.days.includes(day)} onClick={() => toggle(day)}>{labels[day - 1]}</button>)}</div>
    <input type="time" step={60} required value={value.from} onChange={(event) => onChange({ ...value, from: event.target.value })} />
    <span>–</span>
    <input type="time" step={60} required value={value.to} onChange={(event) => onChange({ ...value, to: event.target.value })} />
  </div>;
}
