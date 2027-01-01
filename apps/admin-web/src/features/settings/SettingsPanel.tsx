import { ADMIN_PASSWORD_MIN } from "../../../../../shared/password-rules.mjs";
import { GuestOrderingForm } from "./GuestOrderingCard";
import type { FormEvent, ReactNode } from "react";
import { isCommonPassword } from "../../../../../shared/password-rules.mjs";
import { useState } from "react";
import type { AdminApi, AdminStorage, AuditEntry, StaffRole } from "@zhaoyun/api-client";
import { PasswordInput } from "../../components/PasswordInput";
import type { AccountUpdateCommand, ApiAccount, ApiSettings, ColorScheme, MenuLanguage, NavLabels, VatPercent } from "@zhaoyun/contracts";
import type { PrinterProfile, Product } from "@zhaoyun/domain";
import { DEFAULT_MENU_LANGUAGES, DEFAULT_MENU_THEME, defaultCategoryLabel, drinkTabs, FEATURED_TEMPLATES, festiveThemeInSeason, LANGUAGE_INFO, MENU_LANGUAGES, MENU_THEMES, NAV_ALL, NAV_DRINKS, NAV_FEATURED, NAV_SETS, orderNavTabs, themeGarland, themeOutOfSeason, themePattern } from "@zhaoyun/domain";
import { translate, useI18n } from "../../app/i18n";
import type { AdminLanguage, CopyKey } from "../../app/i18n";
import { SharedModifiersPanel, productToInput, sharedLibrary } from "../catalog/CatalogPanel";
import { targetFields, targetOf, usualTarget } from "../catalog/printTarget";
import type { AdminProductInput } from "@zhaoyun/api-client";
import { StaffCard } from "./StaffCard";
import { MemberSettings } from "../members/MemberSettings";
import { SigningCard, signingSummaryKey, useSigningStatus } from "./SigningCard";
import { AppIcons } from "./AppIcons";
import { describeSchedule, ScheduleEditor } from "./ScheduleEditor";
import { askConfirm } from "../../components/Confirm";

// The time zones on offer: where a restaurant like this one is. A short list
// on purpose — the server takes any real zone, so one saved from elsewhere is
// still shown and kept.
const TIME_ZONES: Array<[string, Record<AdminLanguage, string>]> = [
  ["Europe/Vienna", { zh: "维也纳", en: "Vienna", de: "Wien" }],
  ["Europe/Berlin", { zh: "柏林", en: "Berlin", de: "Berlin" }],
  ["Europe/Zurich", { zh: "苏黎世", en: "Zurich", de: "Zürich" }],
  ["Europe/Rome", { zh: "罗马", en: "Rome", de: "Rom" }],
  ["Europe/Paris", { zh: "巴黎", en: "Paris", de: "Paris" }],
  ["Europe/London", { zh: "伦敦", en: "London", de: "London" }],
  ["Asia/Shanghai", { zh: "北京", en: "Beijing", de: "Peking" }]
];

function timeZoneOptions(saved: string, language: AdminLanguage): Array<[string, string]> {
  const known = TIME_ZONES.map(([zone, names]) => [zone, names[language]] as [string, string]);
  return known.some(([zone]) => zone === saved) || !saved ? known : [[saved, saved.replace(/_/g, " ")], ...known];
}

interface Props {
  /** For the waiters and POS devices card, which keeps its own lists. */
  api: AdminApi;
  notify: (message: string) => void;
  failed: (error: unknown) => void;
  storage: AdminStorage;
  settings: ApiSettings | null;
  /** For the promotions card, which lists the chosen dishes by name. */
  products: Product[];
  /** The configured printers, for 出单打印机 per category. */
  printers: PrinterProfile[];
  auditEntries: AuditEntry[];
  onSaveSettings: (change: Partial<ApiSettings>, done: CopyKey) => Promise<void>;
  /** Several dishes saved at once (共用选项 rewrites the groups on each dish that uses them). */
  onBulkSave: (updates: Array<{ id: string; input: AdminProductInput }>) => Promise<boolean | void>;
  /** Moves a category's dishes to a new or existing one; true when it did. */
  onRenameCategory: (from: string, to: string) => Promise<boolean>;
  /** Puts every dish of a category (set menus aside) at one VAT rate. */
  onSetCategoryVat: (category: string, vatPercent: VatPercent) => Promise<void>;
  onSaveConnection: (storage: AdminStorage) => Promise<void>;
  /** The account signed in; null on a device opened with a configured token. */
  account: ApiAccount | null;
  onUpdateAccount: (command: AccountUpdateCommand) => Promise<boolean>;
  /** Signed in with ADMIN_TOKEN: the forgotten password set anew. */
  onRecoverAccount: (command: { login?: string; password: string }) => Promise<boolean>;
}

const ROLE_KEYS: Record<StaffRole, CopyKey> = { manager: "roleManager", staff: "roleStaff", kitchen: "roleKitchen" };

function detailSummary(entry: AuditEntry): string {
  const parts = Object.entries(entry.detail)
    // `actor` is shown on its own next to the role; `params` is noise.
    .filter(([key, value]) => key !== "params" && key !== "actor" && value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${String(value)}`);
  return parts.length ? ` · ${parts.join(" ")}` : "";
}

/** The waiter who did it, when the action came from a signed-in POS device. */
function actorOf(entry: AuditEntry): string {
  return typeof entry.detail.actor === "string" ? entry.detail.actor : "";
}

/** Which settings cards the owner has opened, remembered on this device. */
const OPENED_KEY = "zy_admin_opened";

function readOpened(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(OPENED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * A settings card folded to its title and a one-line summary of what is set
 * in it, so the page is a short list to pick from. Opened, it stays open on
 * this device until the owner folds it again.
 */
export function Section({ title, children, id, wide = false, summary }: { title: string; children: ReactNode; id: string; wide?: boolean; summary?: string }) {
  const [open, setOpen] = useState(() => readOpened().includes(id));
  function toggle(next: boolean) {
    setOpen(next);
    try {
      const opened = readOpened().filter((item) => item !== id);
      localStorage.setItem(OPENED_KEY, JSON.stringify(next ? [...opened, id] : opened));
    } catch { /* storage refused: it stays open for this visit only */ }
  }
  return <details className={`settings-card settings-section ${wide ? "wide" : ""}`} open={open} onToggle={(event) => { if (event.currentTarget.open !== open) toggle(event.currentTarget.open); }}>
    <summary>
      <h2 id={`${id}-title`}>{title}</h2>
      {summary && <span className="settings-summary">{summary}</span>}
    </summary>
    <div className="settings-body" role="group" aria-labelledby={`${id}-title`}>
      {children}
    </div>
  </details>;
}

/** A switch that saves on change: the setting is on screen the moment it is
 *  flipped, and the console puts it back if the save fails. */
export function Toggle({ checked, label, hint, onChange }: { checked: boolean; label: string; hint?: string; onChange: (value: boolean) => void }) {
  return <label className="settings-switch">
    <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    <span>{label}{hint && <small className="settings-switch-hint">{hint}</small>}</span>
  </label>;
}

/** The places the owner fills, one per chosen tab (NAV_PINNED_MAX of them). */
const NAV_PLACES = ["navFirst", "navSecond", "navThird"] as const;

/**
 * The guest menu's tab order: the first three chosen here, the rest in their
 * usual order behind. A tab chosen for one place is greyed out in the others,
 * and each place opens once the one before it is set, so there is no order
 * that contradicts itself. The preview is the same function the menu uses
 * (orderNavTabs).
 */
function NavOrder({ settings, products, onSave }: { settings: ApiSettings; products: Product[]; onSave: (navPinned: string[]) => void }) {
  const { t, language } = useI18n();
  const label = navLabel(settings, t, language);
  // Only what a guest can see makes a tab: a draft or a dish marked
  // unavailable is not on the menu, so neither is a category of nothing else.
  const live = products.filter((product) => product.published && product.available);
  const hasSets = live.some((product) => product.bundleItems?.length);
  const dishes = live.filter((product) => !product.bundleItems?.length);
  // The drinks are one tab on the menu, whatever categories they are kept in.
  const drinks = new Set(dishes.filter((product) => product.kind === "drink").map((product) => product.category));
  const categories = drinkTabs([...new Set(dishes.map((product) => product.category))], drinks);
  // In the menu's usual order, which is also the order the rest keep.
  const options = Array.from(new Set([...(settings.featuredEnabled ? [NAV_FEATURED] : []), ...(hasSets ? [NAV_SETS] : []), NAV_ALL, ...categories]));
  // A choice whose tab has since gone (an emptied category, a page switched
  // off) is shown as unset here, but kept behind the others while there is
  // room: switched back on, the page takes its place again.
  const chosen = settings.navPinned.filter((tab) => options.includes(tab)).slice(0, NAV_PLACES.length);
  const hidden = settings.navPinned.filter((tab) => !options.includes(tab));
  const places = NAV_PLACES.map((_, index) => chosen[index] ?? "");
  const choose = (position: number, value: string) => {
    const next = [...places];
    next[position] = value;
    const shown = next.filter(Boolean);
    onSave([...shown, ...hidden.filter((tab) => !shown.includes(tab))].slice(0, NAV_PLACES.length));
  };
  return <div className="nav-order">
    <div className="nav-order-slots">{NAV_PLACES.map((name, position) => <label key={name}>
      <span>{t(name)}</span>
      <select aria-label={t(name)} value={places[position]} disabled={position > 0 && !places[position - 1]} onChange={(event) => choose(position, event.target.value)}>
        <option value="">{t("navDefault")}</option>
        {options.map((tab) => <option key={tab} value={tab} disabled={tab !== places[position] && places.includes(tab)}>{label(tab)}</option>)}
      </select>
    </label>)}</div>
    <p className="settings-label">{t("navPreview")}</p>
    <ol className="nav-order-preview">{orderNavTabs(options, chosen).map((tab) => <li key={tab} className={chosen.includes(tab) ? "set" : ""}>{label(tab)}</li>)}</ol>
  </div>;
}

/** A tab's name as the owner knows it: the promotions page by its title,
 *  the rest by the name they gave it in this language, else the default. */
function navLabel(settings: ApiSettings, t: ReturnType<typeof useI18n>["t"], language: AdminLanguage) {
  return (tab: string) => tab === NAV_FEATURED ? `✦ ${settings.featuredTitle || t("navFeatured")}`
    : settings.navLabels[tab]?.[language] || (tab === NAV_SETS ? t("navSets") : tab === NAV_DRINKS ? t("navDrinks") : tab === NAV_ALL ? t("navAll") : defaultCategoryLabel(tab, language));
}

/** The menu's own name for a tab in a language: what an empty field means. */
function defaultTabName(tab: string, language: MenuLanguage) {
  return tab === NAV_ALL ? translate(language, "navAll") : tab === NAV_SETS ? translate(language, "navSets") : tab === NAV_DRINKS ? translate(language, "navDrinks") : defaultCategoryLabel(tab, language);
}

/** How the server will write a category name, so a merge is known before it is sent. */
const categoryKey = (name: string) => name.trim().replace(/\s+/g, " ").toUpperCase();

/**
 * What each tab is called on the menu, one field per menu language, and the
 * categories themselves: renamed, or merged into another, dishes and all.
 * Every dish counts, drafts included, because a rename moves them all. The
 * names of a language switched off are kept, and so come back with it; the
 * names of a category that no longer has a dish are dropped on save.
 */
function TabNames({ settings, products, onSave, onRename }: { settings: ApiSettings; products: Product[]; onSave: (navLabels: NavLabels) => void; onRename: (from: string, to: string) => Promise<boolean> }) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const counts = new Map<string, number>();
  for (const product of products) counts.set(product.category, (counts.get(product.category) ?? 0) + 1);
  // The drinks page is named here like the other pages; the drinks'
  // own categories keep their rows, to rename or merge them.
  const tabs = Array.from(new Set([NAV_ALL, NAV_SETS, ...(products.some((product) => product.kind === "drink") ? [NAV_DRINKS] : []), ...counts.keys()]));
  const offered = settings.menuLanguages;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next: NavLabels = {};
    for (const tab of tabs) {
      const names = { ...settings.navLabels[tab] };
      for (const language of offered) {
        const name = String(data.get(`${language}|${tab}`) ?? "").trim();
        if (name) names[language] = name; else delete names[language];
      }
      if (Object.keys(names).length) next[tab] = names;
    }
    onSave(next);
  }

  const open = (tab: string) => { setRenaming(tab); setTarget(tab); };
  async function rename(from: string) {
    const to = categoryKey(target);
    if (!to || to === from) return setRenaming(null);
    if (counts.has(to) && !await askConfirm({ message: t("mergeConfirm", { from, to, count: counts.get(from) ?? 0 }) })) return;
    if (await onRename(from, to)) setRenaming(null);
  }

  // Keyed on what is saved, so the fields show what the server kept.
  return <form key={JSON.stringify([settings.navLabels, tabs])} className="tab-names" onSubmit={save}>
    <ul>{tabs.map((tab) => {
      const category = counts.has(tab);
      const merging = renaming === tab && counts.has(categoryKey(target)) && categoryKey(target) !== tab;
      return <li key={tab} data-tab={tab}>
        <div className="tab-names-head">
          <strong>{tab === NAV_ALL ? t("navAll") : tab === NAV_SETS ? t("navSets") : tab === NAV_DRINKS ? t("navDrinks") : tab}</strong>
          {category && <small>{t("dishCount", { count: counts.get(tab) ?? 0 })}</small>}
          {category && renaming !== tab && <button type="button" className="ghost-action" onClick={() => open(tab)}>{t("renameCategory")}</button>}
        </div>
        <div className="tab-names-fields">{offered.map((language) => <label key={language}>
          <img src={LANGUAGE_INFO[language].flag} alt={LANGUAGE_INFO[language].name} />
          <input name={`${language}|${tab}`} maxLength={24} defaultValue={settings.navLabels[tab]?.[language] ?? ""} placeholder={defaultTabName(tab, language)} />
        </label>)}</div>
        {/* Not a form of its own: forms do not nest, so Enter is caught here. */}
        {renaming === tab && <div className="tab-rename">
          <input aria-label={t("categoryNewName")} value={target} maxLength={64} list="categoryNames" autoFocus
            onChange={(event) => setTarget(event.target.value.toUpperCase())}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void rename(tab); } }} />
          <button type="button" className="primary-action" onClick={() => void rename(tab)}>{t(merging ? "doMerge" : "doRename")}</button>
          <button type="button" className="ghost-action" onClick={() => setRenaming(null)}>{t("cancel")}</button>
          
        </div>}
      </li>;
    })}</ul>
    <datalist id="categoryNames">{[...counts.keys()].map((name) => <option key={name} value={name} />)}</datalist>
    <button className="primary-action" type="submit">{t("tabNamesSave")}</button>
  </form>;
}

const VAT_RATES: VatPercent[] = [10, 13, 20];

/**
 * The VAT rates, kept apart per category: how many dishes of each category
 * are at 10%, 13% and 20%, a category at more than one marked, and one tap
 * to put a whole category at a rate. Set menus have no rate of their own —
 * a set is split over its dishes' rates — so they are counted apart.
 */
function VatRates({ products, onSet }: { products: Product[]; onSet: (category: string, vatPercent: VatPercent) => Promise<void> }) {
  const { t } = useI18n();
  const rows = new Map<string, { counts: Map<VatPercent, number>; sets: number }>();
  for (const product of products) {
    const row = rows.get(product.category) ?? { counts: new Map(), sets: 0 };
    if (product.bundleItems?.length) row.sets += 1;
    else row.counts.set(product.vatPercent, (row.counts.get(product.vatPercent) ?? 0) + 1);
    rows.set(product.category, row);
  }
  const put = (category: string, rate: VatPercent, count: number) => {
    void askConfirm({ message: t("vatConfirm", { category, count, rate }) }).then((ok) => { if (ok) void onSet(category, rate); });
  };
  return <ul className="vat-rates">{[...rows].map(([category, { counts, sets }]) => {
    const dishes = [...counts.values()].reduce((sum, count) => sum + count, 0);
    const only = counts.size === 1 ? [...counts.keys()][0] : undefined;
    return <li key={category} data-category={category} className={counts.size > 1 ? "mixed" : ""}>
      <div className="vat-rates-head">
        <strong>{category}</strong>
        <span className="vat-rates-counts">
          {VAT_RATES.filter((rate) => counts.has(rate)).map((rate) => <span key={rate} className={`vat-badge vat-${rate}`}>{rate}% × {counts.get(rate)}</span>)}
          {sets > 0 && <span className="vat-badge vat-set">{t("vatSetsCount", { count: sets })}</span>}
          {counts.size > 1 && <em>{t("vatMixed")}</em>}
        </span>
      </div>
      {dishes > 0 && <div className="vat-rates-actions" role="group" aria-label={t("vatSetAll", { category })}>
        {VAT_RATES.map((rate) => <button key={rate} type="button" className={only === rate ? "on" : ""} aria-pressed={only === rate} disabled={only === rate} onClick={() => put(category, rate, dishes)}>{t("vatAllAt", { rate })}</button>)}
      </div>}
    </li>;
  })}</ul>;
}

/**
 * 出单打印机 per category: which station or printer a category's dishes print on,
 * set for the whole category in one go. The dishes that print elsewhere than
 * the rest are its exceptions: they are named before saving and stay where
 * they are unless ticked, so a category change never undoes one unseen.
 */
export function PrintTargets({ products, printers, onSave }: { products: Product[]; printers: PrinterProfile[]; onSave: (updates: Array<{ id: string; input: AdminProductInput }>) => Promise<boolean | void> }) {
  const { t, language } = useI18n();
  const [draft, setDraft] = useState<{ category: string; target: string; ticked: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const stations = [["kitchen", t("stationKitchen")], ["bar", t("stationBar")], ["sushi", t("stationSushi")], ["front", t("stationFront")]] as const;
  const stationName = new Map<string, string>(stations);
  const targetName = (target: string) => target.startsWith("printer:") ? (printers.find((printer) => printer.id === target.slice(8))?.name ?? target) : (stationName.get(target.slice(8)) ?? target);
  const dishName = (product: Product) => product.names[language] || product.names.zh || product.names.de || product.names.en || product.sku;
  const rows = new Map<string, Product[]>();
  for (const product of products) rows.set(product.category, [...(rows.get(product.category) ?? []), product]);
  async function save(changing: Product[], target: string) {
    setBusy(true);
    const ok = await onSave(changing.map((product) => ({ id: product.id, input: { ...productToInput(product), ...targetFields(target, printers) } })));
    setBusy(false);
    if (ok !== false) setDraft(null);
  }
  return <ul className="vat-rates">{[...rows].map(([category, dishes]) => {
    const counts = new Map<string, number>();
    for (const product of dishes) counts.set(targetOf(product, printers), (counts.get(targetOf(product, printers)) ?? 0) + 1);
    const open = draft?.category === category ? draft : null;
    const usual = usualTarget(dishes, printers);
    const moving = open ? dishes.filter((product) => targetOf(product, printers) !== open.target) : [];
    const exceptions = moving.filter((product) => targetOf(product, printers) !== usual);
    const changing = moving.filter((product) => !exceptions.includes(product) || open?.ticked.includes(product.id));
    return <li key={category} data-category={category}>
      <div className="vat-rates-head">
        <strong>{category}</strong>
        <span className="vat-rates-counts">
          {[...counts].map(([target, count]) => <span key={target} className="vat-badge">{targetName(target)} × {count}</span>)}
        </span>
      </div>
      <label className="print-target-set"><span>{t("printTargetsSetAll")}</span>
        <select value={open?.target ?? ""} disabled={busy} onChange={(event) => setDraft(event.target.value ? { category, target: event.target.value, ticked: [] } : null)}>
          <option value="">{t("printTargetsPick")}</option>
          <optgroup label={t("printTargetByStation")}>{stations.map(([value, label]) => <option key={value} value={`station:${value}`}>{label}</option>)}</optgroup>
          {printers.length > 0 && <optgroup label={t("printTargetPrinter")}>{printers.map((printer) => <option key={printer.id} value={`printer:${printer.id}`}>{printer.name}</option>)}</optgroup>}
        </select></label>
      {open && <div className="print-target-review">
        {!moving.length && <p>{t("printTargetsSame", { target: targetName(open.target) })}</p>}
        {exceptions.length > 0 && <fieldset>
          <legend>{t(usual ? "printTargetsExceptions" : "printTargetsNoUsual")}</legend>
          {exceptions.map((product) => <label key={product.id}>
            <input type="checkbox" checked={open.ticked.includes(product.id)} onChange={(event) => setDraft({ ...open, ticked: event.target.checked ? [...open.ticked, product.id] : open.ticked.filter((id) => id !== product.id) })} />
            <span>{dishName(product)} <small>{targetName(targetOf(product, printers))}</small></span>
          </label>)}
        </fieldset>}
        <div className="print-target-actions">
          <button type="button" className="ghost-action" disabled={busy} onClick={() => setDraft(null)}>{t("cancel")}</button>
          {moving.length > 0 && <button type="button" className="primary-action" disabled={busy || !changing.length} onClick={() => void save(changing, open.target)}>{t("printTargetsApply", { count: changing.length, target: targetName(open.target) })}</button>}
        </div>
      </div>}
    </li>;
  })}</ul>;
}

/**
 * 出单顺序: per category, whether its dishes print first or last on a kitchen
 * ticket. A category left on "normal" prints between the two, in the order ordered.
 */
function PrintCourses({ products, courses, onSave }: { products: Product[]; courses: Record<string, number>; onSave: (courses: Record<string, number>) => void }) {
  const { t } = useI18n();
  const categories = [...new Set(products.filter((product) => !product.bundleItems?.length).map((product) => product.category))];
  const set = (category: string, course: number | null) => {
    const { [category]: _old, ...rest } = courses;
    onSave(course === null ? rest : { ...rest, [category]: course });
  };
  return <>
    <p className="settings-hint">{t("printCoursesHint")}</p>
    <ul className="vat-rates">{categories.map((category) => {
      const current = courses[category] ?? null;
      return <li key={category} data-category={category}>
        <div className="vat-rates-head"><strong>{category}</strong></div>
        <div className="vat-rates-actions wrap" role="group" aria-label={category}>
          {[1, 2, 3, 4, null].map((course) => <button key={course ?? "none"} type="button" className={current === course ? "on" : ""} aria-pressed={current === course} onClick={() => current !== course && set(category, course)}>{course === null ? t("printCourseNone") : t("printCourseN", { n: course })}</button>)}
        </div>
      </li>;
    })}</ul>
  </>;
}

/** The promotions page's dishes, in the order a guest sees them. */
function FeaturedList({ ids, products, onChange, empty = "featuredEmpty" }: { ids: string[]; products: Product[]; onChange: (ids: string[]) => void; empty?: CopyKey }) {
  const { t, language } = useI18n();
  const byId = new Map(products.map((product) => [product.id, product]));
  // A dish deleted since it was chosen is simply not listed, and drops out on the next save.
  const shown = ids.filter((id) => byId.has(id));
  if (!shown.length) return <p className="settings-hint">{t(empty)}</p>;
  const move = (index: number, by: number) => {
    const next = [...shown];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item!);
    onChange(next);
  };
  return <ol className="featured-list">{shown.map((id, index) => {
    const product = byId.get(id)!;
    return <li key={id}>
      <span className="featured-index">{String(index + 1).padStart(2, "0")}</span>
      <span className="featured-name">{product.names[language] || product.names.zh || product.names.de}{!product.published && <em className="draft-mark">{t("draft")}</em>}</span>
      <span className="featured-actions">
        <button type="button" aria-label={t("moveUp")} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
        <button type="button" aria-label={t("moveDown")} disabled={index === shown.length - 1} onClick={() => move(index, 1)}>↓</button>
        <button type="button" aria-label={t("remove")} onClick={() => onChange(shown.filter((item) => item !== id))}>✕</button>
      </span>
    </li>;
  })}</ol>;
}

/**
 * The cart's "something to drink?": on or off, and the owner's own drinks
 * (up to six, in order). None picked: the month's three best sellers.
 */
function SuggestDrinks({ settings, products, onSave }: { settings: ApiSettings; products: Product[]; onSave: (value: ApiSettings["cartSuggestions"]) => void }) {
  const { t, language } = useI18n();
  const value = settings.cartSuggestions;
  const drinks = products.filter((product) => product.kind === "drink" && !product.bundleItems?.length && !value.productIds.includes(product.id));
  return <div className="suggest-drinks" id="suggestDrinks">
    <Toggle checked={value.enabled} label={t("suggestOn")} onChange={(enabled) => onSave({ ...value, enabled })} />
    <p className="settings-hint">{t("suggestHint")}</p>
    {value.enabled && <>
      <FeaturedList ids={value.productIds} products={products} empty="suggestAuto" onChange={(productIds) => onSave({ ...value, productIds })} />
      {value.productIds.length < 6 && <label className="suggest-add"><span>{t("suggestAdd")}</span>
        <select id="suggestAdd" value="" onChange={(event) => { if (event.target.value) onSave({ ...value, productIds: [...value.productIds, event.target.value] }); }}>
          <option value="">{t("suggestPick")}</option>
          {drinks.map((product) => <option key={product.id} value={product.id}>{product.sku} · {product.names[language] || product.names.zh || product.names.de}</option>)}
        </select>
      </label>}
    </>}
  </div>;
}

/**
 * 公告弹窗: the notice the menu greets guests with. On or off, a title and body
 * per menu language, and optional hours. The owner edits the text here and
 * publishes it with one save; a guest who saw the old notice sees the new one
 * once the text changes. The preview shows it in the console's own language.
 */
function AnnouncementEditor({ settings, onSave }: { settings: ApiSettings; onSave: (value: ApiSettings["announcement"]) => void }) {
  const { t, language } = useI18n();
  const announcement = settings.announcement;
  const offered = settings.menuLanguages;
  const [activeLang, setActiveLang] = useState<MenuLanguage>(() => (offered.includes(language as MenuLanguage) ? (language as MenuLanguage) : offered[0] ?? "zh"));
  const [title, setTitle] = useState<Partial<Record<MenuLanguage, string>>>(announcement.title);
  const [body, setBody] = useState<Partial<Record<MenuLanguage, string>>>(announcement.body);
  // Keyed on the saved text so the fields reset to what the server kept once a
  // save comes back (trimmed), and start from it after a reload.
  const savedKey = JSON.stringify([announcement.title, announcement.body]);
  const dirty = JSON.stringify([title, body]) !== savedKey;
  const currentLang = offered.includes(activeLang) ? activeLang : (offered[0] ?? "zh");

  const clean = (map: Partial<Record<MenuLanguage, string>>): Partial<Record<MenuLanguage, string>> => {
    const out: Partial<Record<MenuLanguage, string>> = {};
    for (const lang of offered) { const value = (map[lang] ?? "").trim(); if (value) out[lang] = value; }
    return out;
  };
  const pick = (map: Partial<Record<MenuLanguage, string>>): string => map[currentLang] ?? map[language] ?? Object.values(map).find((value) => value) ?? "";

  return <div className="announce-settings" key={savedKey}>
    <Toggle checked={announcement.enabled} label={t("announceEnable")} hint={t("announceEnableHint")} onChange={(enabled) => onSave({ ...announcement, enabled })} />
    {offered.length > 1 && <div className="announce-lang-tabs" role="tablist">
      {offered.map((lang) => {
        const hasText = Boolean((body[lang] ?? "").trim() || (title[lang] ?? "").trim());
        return <button key={lang} type="button" role="tab" aria-selected={currentLang === lang}
          className={`announce-lang-tab ${currentLang === lang ? "on" : ""} ${hasText ? "filled" : ""}`}
          onClick={() => setActiveLang(lang)}>
          <img src={LANGUAGE_INFO[lang].flag} alt="" />
          <span>{LANGUAGE_INFO[lang].name}</span>
        </button>;
      })}
    </div>}
    <div className="announce-lang">
      <div className="announce-lang-head"><img src={LANGUAGE_INFO[currentLang].flag} alt="" /><span>{LANGUAGE_INFO[currentLang].name}</span></div>
      <label><span>{t("announceTitleLabel")}</span>
        <input maxLength={120} value={title[currentLang] ?? ""} placeholder={t("announceTitlePlaceholder")}
          onChange={(event) => setTitle((prev) => ({ ...prev, [currentLang]: event.target.value }))} />
      </label>
      <label><span>{t("announceBodyLabel")}</span>
        <textarea rows={4} maxLength={2000} value={body[currentLang] ?? ""} placeholder={t("announceBodyPlaceholder")}
          onChange={(event) => setBody((prev) => ({ ...prev, [currentLang]: event.target.value }))} />
      </label>
    </div>
    <button type="button" className="primary-action" disabled={!dirty} onClick={() => onSave({ ...announcement, title: clean(title), body: clean(body) })}>
      {dirty ? t("announcePublish") : t("announcePublished")}
    </button>
    <p className="settings-label">{t("announceHours")}</p>
    <ScheduleEditor key={JSON.stringify(announcement.schedule)} value={announcement.schedule} timeZone={settings.timeZone} onSave={(schedule) => onSave({ ...announcement, schedule })} />
    <p className="settings-label">{t("announcePreview")}</p>
    {pick(body) ? <div className="announce-preview">
      {pick(title) && <strong>{pick(title)}</strong>}
      <p>{pick(body)}</p>
    </div> : <p className="settings-hint">{t("announcePreviewEmpty")}</p>}
  </div>;
}

/** The settings page's groups, for the chips at its top. */
const SETTINGS_GROUPS: Array<["menu" | "business" | "members" | "account", CopyKey]> = [["menu", "groupMenu"], ["business", "groupBusiness"], ["members", "tabMembers"], ["account", "groupAccount"]];

export function SettingsPanel(props: Props) {
  const { t, language } = useI18n();
  const [passwordNote, setPasswordNote] = useState("");
  const settings = props.settings;
  const signing = useSigningStatus(props.api);

  function saveRestaurant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void props.onSaveSettings({
      restaurantName: String(data.get("restaurantName") || "").trim(),
      menuTitle: String(data.get("menuTitle") || "").trim(),
      timeZone: String(data.get("timeZone") || ""),
      reviewUrl: String(data.get("reviewUrl") || "").trim(),
      closingEmail: String(data.get("closingEmail") || "").trim()
    }, "restaurantSaved");
  }

  async function saveAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get("nextPassword") || "");
    // The server never sees the second field, so the typo has to be caught
    // here: a password nobody wrote down is how a restaurant locks itself out.
    if (next !== String(data.get("repeatPassword") || "")) {
      setPasswordNote(t("gateMismatch"));
      return;
    }
    if (next && isCommonPassword(next)) {
      setPasswordNote(t("passwordCommon"));
      return;
    }
    setPasswordNote("");
    const saved = await props.onUpdateAccount({
      currentPassword: String(data.get("currentPassword") || ""),
      login: String(data.get("login") || "").trim().toLowerCase(),
      name: String(data.get("accountName") || "").trim(),
      ...(next ? { password: next } : {})
    });
    if (saved) {
      for (const field of ["currentPassword", "nextPassword", "repeatPassword"]) (form.elements.namedItem(field) as HTMLInputElement).value = "";
    }
  }

  async function recoverAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get("nextPassword") || "");
    if (next !== String(data.get("repeatPassword") || "")) {
      setPasswordNote(t("gateMismatch"));
      return;
    }
    if (next && isCommonPassword(next)) {
      setPasswordNote(t("passwordCommon"));
      return;
    }
    setPasswordNote("");
    const login = String(data.get("login") || "").trim().toLowerCase();
    if (await props.onRecoverAccount({ ...(login ? { login } : {}), password: next })) form.reset();
  }

  function saveConnection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void props.onSaveConnection({ baseUrl: String(data.get("baseUrl")), token: String(data.get("token")) });
  }

  const themeName = (theme: (typeof MENU_THEMES)[keyof typeof MENU_THEMES]) =>
    language === "zh" ? theme.nameZh : language === "de" ? theme.nameDe : theme.nameEn;
  const themeButton = (theme: (typeof MENU_THEMES)[keyof typeof MENU_THEMES]) => <button
    key={theme.id}
    type="button"
    className={`theme-swatch ${settings?.menuTheme === theme.id ? "selected" : ""}`}
    aria-pressed={settings?.menuTheme === theme.id}
    style={{ "--swatch": theme.accent, backgroundImage: themePattern(theme, theme.accent) } as React.CSSProperties}
    onClick={() => void props.onSaveSettings({ menuTheme: theme.id }, "menuStyleSaved")}
  >
    {/* A festive set shows the garland it hangs on the menu, so each is known at a glance. */}
    {theme.festive && <b className="swatch-garland" aria-hidden="true" style={{ backgroundImage: themeGarland(theme, theme.accent) }} />}
    <i /><span>{themeName(theme)}</span>
  </button>;
  const offered = settings?.menuLanguages ?? DEFAULT_MENU_LANGUAGES;

  return <section id="systemPanel" className="admin-panel active"><div className="settings-page">
    <h1 className="settings-title">{t("settingsTitle")}</h1>

    {/* The kitchen's emergency brake, always in view: guests ordering from their phones, on or off. */}
    {settings && <div className="settings-card ordering-quick" id="guestOrderingQuick">
      <Toggle checked={settings.guestOrdering.enabled} label={t("orderingEnabled")} onChange={(enabled) => void props.onSaveSettings({ guestOrdering: { ...settings.guestOrdering, enabled } }, "orderingSaved")} />
      <span className="settings-summary">{t(settings.guestOrdering.enabled ? "orderingOn" : "orderingOff")}{settings.guestOrdering.hours.length ? ` · ${describeSchedule(settings.guestOrdering.hours[0]!, t, language)}` : ""}</span>
    </div>}

    {/* Four groups, in the order a restaurant sets itself up: what the guests
        see, how it runs, the members' rules, and the account behind it. The chips jump to each. */}
    <nav className="settings-jump" aria-label={t("settingsGroups")}>{SETTINGS_GROUPS.map(([id, label]) => <button key={id} type="button" onClick={() => document.getElementById(`group-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{t(label)}</button>)}</nav>

    <h2 className="settings-group" id="group-menu">{t("groupMenu")}</h2>
    {settings && <div className="settings-grid">
      <Section id="restaurant" title={t("sectionRestaurant")} summary={`${settings.restaurantName} · ${settings.menuTitle}`}>
        {/* Keyed on the saved values so the fields show what the server kept
            (trimmed, spaces collapsed) once a save comes back. */}
        <form key={`${settings.restaurantName}|${settings.menuTitle}|${settings.timeZone}|${settings.reviewUrl}|${settings.closingEmail}`} className="editor-form" onSubmit={saveRestaurant}>
          <label><span>{t("restaurantName")}</span><input name="restaurantName" required maxLength={40} defaultValue={settings.restaurantName} /></label>
          <label><span>{t("menuTitle")}</span><input name="menuTitle" required maxLength={24} defaultValue={settings.menuTitle} /></label>
          <label><span>{t("timeZone")}</span><select name="timeZone" defaultValue={settings.timeZone}>{timeZoneOptions(settings.timeZone, language).map(([zone, name]) => <option key={zone} value={zone}>{name}</option>)}</select></label>
          {/* Guests are asked to rate the restaurant here once their order is paid; empty: never asked. */}
          <label><span>{t("reviewUrl")}</span><input id="reviewUrl" name="reviewUrl" type="url" inputMode="url" maxLength={500} placeholder="https://g.page/r/…/review" defaultValue={settings.reviewUrl ?? ""} /><small className="settings-hint">{t("reviewUrlHint")}</small></label>
          <label><span>{t("closingEmail")}</span><input id="closingEmail" name="closingEmail" type="email" inputMode="email" maxLength={120} defaultValue={settings.closingEmail ?? ""} /><small className="settings-hint">{t("closingEmailHint")}</small></label>
          <button className="primary-action" type="submit">{t("save")}</button>
        </form>
      </Section>
      <Section id="sharedOptions" title={t("sharedTitle")} summary={t("sharedSummary", { n: sharedLibrary(props.products).length })} wide>
        <SharedModifiersPanel products={props.products} onSave={props.onBulkSave} />
      </Section>
      <Section id="appearance" title={t("sectionAppearance")} summary={`${themeName(MENU_THEMES[settings.menuTheme] ?? MENU_THEMES.jade)} · ${t(settings.menuDefaultScheme === "dark" ? "schemeDark" : "schemeLight")}`}>
        <p className="settings-label">{t("menuStyle")}</p>
        <div className="theme-picker">{Object.values(MENU_THEMES).filter((theme) => !theme.festive).map(themeButton)}</div>
        {/* The festive sets: colour and pattern for the season, one tap to put
            on and one to take off again. Each button wears its own pattern. */}
        <p className="settings-label">{t("festiveThemes")}</p>
        <div className="theme-picker festive">{Object.values(MENU_THEMES).filter((theme) => theme.festive).map(themeButton)}</div>
        {/* Dress the menu for the season on its own: a festive style whose
            window covers today is worn in place of the one above, and the one
            above comes back when the season is over. */}
        <Toggle checked={settings.seasonalTheme} label={t("seasonalTheme")} onChange={(seasonalTheme) => void props.onSaveSettings({ seasonalTheme }, "appearanceSaved")} />
        {settings.seasonalTheme && (() => {
          const now = festiveThemeInSeason();
          return <p className="settings-hint theme-season" id="themeSeasonNow" role="status">
            {now ? t("seasonalThemeNow", { theme: themeName(now) }) : t("seasonalThemeOff", { theme: themeName(MENU_THEMES[settings.menuTheme] ?? MENU_THEMES.jade) })}
          </p>;
        })()}
        {/* A festive set left on past its season (e.g. Christmas in October):
            a gentle reminder, with one tap to the set that fits now, or off.
            Only when the menu is not already dressing itself for the season. */}
        {!settings.seasonalTheme && (() => {
          const stale = themeOutOfSeason(settings.menuTheme);
          if (!stale) return null;
          const fits = festiveThemeInSeason() ?? MENU_THEMES[DEFAULT_MENU_THEME];
          return <p className="settings-hint theme-season" id="themeSeasonHint" role="status">
            {t("themeOutOfSeason", { theme: themeName(stale) })}
            {" "}
            <button type="button" className="link-button" onClick={() => void props.onSaveSettings({ menuTheme: fits.id }, "menuStyleSaved")}>
              {t("themeSwitchTo", { theme: themeName(fits) })}
            </button>
          </p>;
        })()}
        <p className="settings-label">{t("defaultScheme")}</p>
        <div className="scheme-picker" role="group" aria-label={t("defaultScheme")}>{(["dark", "light"] as ColorScheme[]).map((scheme) => <button
          key={scheme}
          type="button"
          className={settings.menuDefaultScheme === scheme ? "on" : ""}
          aria-pressed={settings.menuDefaultScheme === scheme}
          onClick={() => void props.onSaveSettings({ menuDefaultScheme: scheme }, "appearanceSaved")}
        >{scheme === "dark" ? "☾" : "☀"} {t(scheme === "dark" ? "schemeDark" : "schemeLight")}</button>)}</div>
        <Toggle checked={settings.showTableNumber} label={t("showTableNumber")} onChange={(showTableNumber) => void props.onSaveSettings({ showTableNumber }, "appearanceSaved")} />
      </Section>
      <Section id="app-icons" title={t("sectionAppIcons")}>
        <AppIcons api={props.api} storage={props.storage} notify={props.notify} failed={props.failed} />
      </Section>
      <Section id="languages" title={t("sectionLanguages")} summary={offered.map((option) => LANGUAGE_INFO[option].name).join(" · ")}>
        <div className="language-picker" role="group" aria-label={t("sectionLanguages")}>{MENU_LANGUAGES.map((option) => {
          const on = offered.includes(option);
          // The last one cannot be switched off: a menu has to be in something.
          const last = on && offered.length === 1;
          const next: MenuLanguage[] = on ? offered.filter((item) => item !== option) : [...offered, option];
          return <button
            key={option}
            type="button"
            className={`language-toggle ${on ? "selected" : ""}`}
            aria-pressed={on}
            disabled={last}
            title={last ? t("keepOneLanguage") : undefined}
            onClick={() => void props.onSaveSettings({ menuLanguages: next }, "languagesSaved")}
          ><img src={LANGUAGE_INFO[option].flag} alt="" /><span>{LANGUAGE_INFO[option].name}</span></button>;
        })}</div>
      </Section>
      <Section id="nav" title={t("sectionNav")} summary={settings.navPinned.length ? settings.navPinned.map(navLabel(settings, t, language)).join(" · ") : t("navDefault")}>
        <NavOrder settings={settings} products={props.products} onSave={(navPinned) => void props.onSaveSettings({ navPinned }, "navSaved")} />
      </Section>
      <Section id="tabNames" title={t("sectionTabNames")} summary={t("categoryCount", { count: new Set(props.products.map((product) => product.category)).size })}>
        <TabNames settings={settings} products={props.products} onSave={(navLabels) => void props.onSaveSettings({ navLabels }, "tabNamesSaved")} onRename={props.onRenameCategory} />
      </Section>
      {/* The biggest card: across the page, what the page is on the left and
          how it looks and what is on it on the right. */}
      <Section id="featured" title={t("sectionFeatured")} wide summary={settings.featuredEnabled
        ? [t("foldOn"), FEATURED_TEMPLATES.find((template) => template.id === settings.featuredTemplate)?.names[language], t("dishCount", { count: settings.featuredProductIds.length }), settings.featuredSchedule ? describeSchedule(settings.featuredSchedule, t, language) : ""].filter(Boolean).join(" · ")
        : t("foldOff")}>
        <div className="featured-settings">
          <div>
            <Toggle checked={settings.featuredEnabled} label={t("featuredEnable")} onChange={(featuredEnabled) => void props.onSaveSettings({ featuredEnabled }, "featuredSaved")} />
            <form key={settings.featuredTitle} className="editor-form" onSubmit={(event) => {
              event.preventDefault();
              void props.onSaveSettings({ featuredTitle: String(new FormData(event.currentTarget).get("featuredTitle") || "") }, "featuredSaved");
            }}>
              <label><span>{t("featuredTitleLabel")}</span><input name="featuredTitle" maxLength={32} defaultValue={settings.featuredTitle} placeholder={t("featuredTitlePlaceholder")} /></label>
              <button className="ghost-action" type="submit">{t("save")}</button>
            </form>
            <p className="settings-label">{t("pageHours")}</p>
            <ScheduleEditor key={JSON.stringify(settings.featuredSchedule)} value={settings.featuredSchedule} timeZone={settings.timeZone} onSave={(featuredSchedule) => props.onSaveSettings({ featuredSchedule }, "featuredSaved")} />
          </div>
          <div>
            <p className="settings-label">{t("featuredTemplateLabel")}</p>
            {/* Each sketch is drawn by CSS from the same id the menu uses, so the
                picker and the page cannot describe different designs. */}
            <div className="template-picker" role="radiogroup" aria-label={t("featuredTemplateLabel")}>{FEATURED_TEMPLATES.map((template) => <button
              key={template.id}
              type="button"
              role="radio"
              aria-checked={settings.featuredTemplate === template.id}
              className={settings.featuredTemplate === template.id ? "on" : ""}
              onClick={() => void props.onSaveSettings({ featuredTemplate: template.id }, "featuredSaved")}
            >
              <span className="template-thumb" data-template={template.id} aria-hidden="true"><i /><i /><i /><i /></span>
              <b>{template.names[language]}</b>
              <small>{template.hints[language]}</small>
            </button>)}</div>
            <p className="settings-label">{t("featuredDishes")}</p>
            <FeaturedList ids={settings.featuredProductIds} products={props.products} onChange={(featuredProductIds) => void props.onSaveSettings({ featuredProductIds }, "featuredSaved")} />
          </div>
        </div>
      </Section>
      <Section id="suggest" title={t("sectionSuggest")} summary={!settings.cartSuggestions.enabled ? t("foldOff") : settings.cartSuggestions.productIds.length ? t("suggestCount", { count: settings.cartSuggestions.productIds.length }) : t("suggestAutoShort")}>
        <SuggestDrinks settings={settings} products={props.products} onSave={(cartSuggestions) => void props.onSaveSettings({ cartSuggestions }, "suggestSaved")} />
      </Section>
      <Section id="announcement" title={t("sectionAnnouncement")} summary={settings.announcement.enabled && Object.values(settings.announcement.body).some(Boolean)
        ? [t("foldOn"), settings.announcement.schedule ? describeSchedule(settings.announcement.schedule, t, language) : t("alwaysShown")].join(" · ")
        : t("foldOff")}>
        <AnnouncementEditor settings={settings} onSave={(announcement) => void props.onSaveSettings({ announcement }, "announcementSaved")} />
      </Section>
      <Section id="sets" title={t("sectionSets")} summary={settings.setsSchedule ? describeSchedule(settings.setsSchedule, t, language) : t("alwaysShown")}>
        <p className="settings-label">{t("pageHours")}</p>
        <ScheduleEditor key={JSON.stringify(settings.setsSchedule)} value={settings.setsSchedule} timeZone={settings.timeZone} onSave={(setsSchedule) => props.onSaveSettings({ setsSchedule }, "setsSaved")} />
      </Section>
      <Section id="vat" title={t("sectionVat")} wide summary={VAT_RATES.map((rate) => `${rate}% × ${props.products.filter((product) => !product.bundleItems?.length && product.vatPercent === rate).length}`).join(" · ")}>
        <VatRates products={props.products} onSet={props.onSetCategoryVat} />
      </Section>
      <Section id="printTargets" title={t("sectionPrintTargets")} wide summary={t("printTargetsSummary", { n: new Set(props.products.map((product) => product.category)).size })}>
        <p className="settings-hint">{t("printTargetsHint")}</p>
        <PrintTargets products={props.products} printers={props.printers} onSave={props.onBulkSave} />
      </Section>
      <Section id="printCourses" title={t("sectionPrintCourses")} wide summary={Object.entries(settings.printCourses ?? {}).length ? t("printCoursesSummary", { count: Object.keys(settings.printCourses ?? {}).length }) : t("foldOff")}>
        <PrintCourses products={props.products} courses={settings.printCourses ?? {}} onSave={(printCourses) => void props.onSaveSettings({ printCourses }, "printCoursesSaved")} />
      </Section>
    </div>}

    <h2 className="settings-group" id="group-business">{t("groupBusiness")}</h2>
    <div className="settings-grid">
      {settings && <>
      <Section id="guest-ordering" title={t("sectionOrdering")} summary={t(settings.guestOrdering.enabled ? "orderingOn" : "orderingOff")} wide>
        <GuestOrderingForm key={JSON.stringify(settings.guestOrdering)} ordering={settings.guestOrdering} timeZone={settings.timeZone} onSave={(guestOrdering) => props.onSaveSettings({ guestOrdering }, "orderingSaved")} />
      </Section>
      <Section id="guest-accounts" title={t("sectionGuestAccounts")} summary={t(settings.customerAccounts ? "orderingOn" : "orderingOff")}>
        <Toggle checked={settings.customerAccounts} label={t("guestAccountsOn")} hint={t("guestAccountsHint")} onChange={(customerAccounts) => void props.onSaveSettings({ customerAccounts }, "orderingSaved")} />
      </Section>
      </>}
      {settings && <>
      {/* Who the receipts say issued them. The console's own fields; the
          server checks the UID's form and the register id's. */}
      <Section id="company" title={t("sectionCompany")} summary={[settings.companyName || settings.restaurantName, settings.companyUid, settings.cashRegisterId].filter(Boolean).join(" · ")}>
        <form key={`${settings.companyName}|${settings.companyAddress}|${settings.companyUid}|${settings.cashRegisterId}|${settings.takeawayDiscountPercent}|${settings.floorTables}`} className="editor-form" onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const text = (name: string) => String(data.get(name) || "").trim();
          void props.onSaveSettings({ companyName: text("companyName"), companyAddress: text("companyAddress"), companyUid: text("companyUid").toUpperCase(), cashRegisterId: text("cashRegisterId").toUpperCase(), takeawayDiscountPercent: Number(text("takeawayDiscountPercent")) || 0, ...(data.has("floorTables") ? { floorTables: Math.max(0, Math.min(200, Math.round(Number(text("floorTables")) || 0))) } : {}) }, "companySaved");
        }}>
          <label><span>{t("companyName")}</span><input name="companyName" maxLength={80} defaultValue={settings.companyName} placeholder={settings.restaurantName} /></label>
          <label><span>{t("companyAddress")}</span><input name="companyAddress" maxLength={160} defaultValue={settings.companyAddress} autoComplete="street-address" /></label>
          <div className="field-grid">
            <label><span>{t("companyUid")}</span><input name="companyUid" maxLength={16} defaultValue={settings.companyUid} placeholder="ATU12345678" pattern="[A-Za-z]{2,3}[A-Za-z0-9.\-]{6,14}" /></label>
            <label><span>{t("cashRegisterId")}</span><input name="cashRegisterId" required maxLength={32} defaultValue={settings.cashRegisterId} /></label>
          </div>
          {/* The room's size: how many numbered tables the floor stands in with before the room is set up under Tables. */}
          <label><span>{t("floorTables")}</span><input name="floorTables" type="number" min={0} max={200} step={1} inputMode="numeric" defaultValue={settings.floorTables} /></label>
          <label><span>{t("takeawayDiscount")}</span><input name="takeawayDiscountPercent" type="number" min={0} max={50} step={1} inputMode="numeric" defaultValue={settings.takeawayDiscountPercent} /></label>
          <button className="primary-action" type="submit">{t("save")}</button>
        </form>
        {/* The ordering switch lives here now: one toggle in the business card
            instead of a card of its own. */}
        <Toggle checked={settings.showOrdering} label={t("showOrdering")} hint={t("showOrderingHint")} onChange={(showOrdering) => void props.onSaveSettings({ showOrdering }, "showOrderingSaved")} />
      </Section>
      {/* Whether this till signs its receipts (RKSV), and the DEP7 export. */}
      <Section id="signing" title={t("sectionSigning")} summary={t(signingSummaryKey(signing))}>
        <SigningCard api={props.api} notify={props.notify} status={signing} />
      </Section>
      {/* The shop's SEPA account for the POS pay-by-transfer GiroCode. */}
      <Section id="sepa" title={t("sectionSepa")} summary={settings.sepaPayment.enabled ? (settings.sepaPayment.iban || t("sepaNoIban")) : t("foldOff")}>
        <Toggle checked={settings.sepaPayment.enabled} label={t("sepaEnable")} hint={t("sepaHint")} onChange={(enabled) => void props.onSaveSettings({ sepaPayment: { ...settings.sepaPayment, enabled } }, "sepaSaved")} />
        <form key={`${settings.sepaPayment.beneficiary}|${settings.sepaPayment.iban}|${settings.sepaPayment.bic}`} className="editor-form" onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const text = (name: string) => String(data.get(name) || "").trim();
          void props.onSaveSettings({ sepaPayment: { ...settings.sepaPayment, beneficiary: text("beneficiary"), iban: text("iban").replace(/\s+/g, "").toUpperCase(), bic: text("bic").replace(/\s+/g, "").toUpperCase() } }, "sepaSaved");
        }}>
          <label><span>{t("sepaBeneficiary")}</span><input name="beneficiary" maxLength={70} defaultValue={settings.sepaPayment.beneficiary} placeholder={settings.companyName || settings.restaurantName} /></label>
          <label><span>{t("sepaIban")}</span><input name="iban" maxLength={40} defaultValue={settings.sepaPayment.iban} placeholder="AT61 1904 3002 3457 3201" autoComplete="off" /></label>
          <label><span>{t("sepaBic")}</span><input name="bic" maxLength={11} defaultValue={settings.sepaPayment.bic} placeholder="GIBAATWWXXX" autoComplete="off" /><small className="settings-hint">{t("sepaBicHint")}</small></label>
          <button className="primary-action" type="submit">{t("save")}</button>
        </form>
      </Section>
      <Section id="staff" title={t("sectionStaff")}>
        <StaffCard api={props.api} notify={props.notify} failed={props.failed} />
      </Section>
      </>}
    </div>

    <h2 className="settings-group" id="group-members">{t("tabMembers")}</h2>
    {settings && <div className="settings-grid">
      <MemberSettings settings={settings} products={props.products} onSaveSettings={props.onSaveSettings} />
    </div>}

    <h2 className="settings-group" id="group-account">{t("groupAccount")}</h2>
    <div className="settings-grid">
      <Section id="password" title={t("sectionPassword")}>
        {props.account ? <form className="editor-form account-form" key={props.account.id + props.account.login + props.account.name} onSubmit={(event) => void saveAccount(event)}>
          <label><span>{t("gateLogin")}</span><input name="login" required minLength={3} maxLength={64} pattern="[a-zA-Z0-9][a-zA-Z0-9._@\-]{2,63}" autoComplete="username" autoCapitalize="none" defaultValue={props.account.login} /></label>
          <label><span>{t("gateName")}</span><input name="accountName" maxLength={40} autoComplete="name" defaultValue={props.account.name} /></label>
          <label><span>{t("newPassword")}</span><small className="settings-hint">{t("passwordRule", { min: ADMIN_PASSWORD_MIN })}</small><PasswordInput name="nextPassword" minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          <label><span>{t("gateRepeat")}</span><PasswordInput name="repeatPassword" minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          <label><span>{t("currentPassword")}</span><input name="currentPassword" required type="password" autoComplete="current-password" /></label>
          {passwordNote && <p className="gate-note error" role="alert">{passwordNote}</p>}
          <button className="primary-action" type="submit">{t("changePassword")}</button>
        </form> : <form className="editor-form account-recover" onSubmit={(event) => void recoverAccount(event)}>
          <p className="settings-hint">{t("accountTokenOnly")}</p>
          <label><span>{t("gateLogin")}</span><input name="login" minLength={3} maxLength={64} autoComplete="username" autoCapitalize="none" placeholder={t("accountKeepLogin")} /></label>
          <label><span>{t("newPassword")}</span><small className="settings-hint">{t("passwordRule", { min: ADMIN_PASSWORD_MIN })}</small><PasswordInput name="nextPassword" required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          <label><span>{t("gateRepeat")}</span><PasswordInput name="repeatPassword" required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password" /></label>
          {passwordNote && <p className="gate-note error" role="alert">{passwordNote}</p>}
          <button className="primary-action" type="submit">{t("accountRecover")}</button>
        </form>}
      </Section>
    </div>

    <details className="settings-card settings-section">
      <summary><h2>{t("sectionAudit")}</h2></summary>
      <div className="audit-list settings-body">{props.auditEntries.length ? props.auditEntries.map((entry) => <div className={`audit-row ${entry.status >= 400 ? "denied" : ""}`} key={entry.id}>
        <span className="audit-role">{ROLE_KEYS[entry.role] ? t(ROLE_KEYS[entry.role]) : entry.role}{actorOf(entry) && <><br /><b className="audit-actor">{actorOf(entry)}</b></>}</span>
        <span className="audit-what"><b>{entry.method} {entry.route}</b><small>{new Date(entry.at).toLocaleString(language === "zh" ? "zh-CN" : language === "de" ? "de-AT" : "en-GB")} · {entry.ip} · {entry.status}{detailSummary(entry)}</small></span>
      </div>) : <div className="admin-empty">{t("auditEmpty")}</div>}</div>
    </details>

    {/* Always reachable in advanced settings so switching API host never locks a signed-in manager out; expanded automatically when disconnected. */}
    <details id="sectionConnection" className="settings-card settings-section" open={!settings}>
      <summary><h2>{t("sectionConnection")}</h2></summary>
      <form id="connectionForm" className="editor-form settings-body" onSubmit={saveConnection}>
        <label><span>{t("apiAddress")}</span><input name="baseUrl" required defaultValue={props.storage.baseUrl} placeholder="https://…" /></label>
        <label><span>{t("adminToken")}</span><input name="token" type="password" defaultValue={props.storage.token} autoComplete="off" /></label>
        <button className="primary-action" type="submit">{t("saveConnection")}</button>
      </form>
    </details>
  </div></section>;
}
