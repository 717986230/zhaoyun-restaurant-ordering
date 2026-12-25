import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { CSSProperties, FormEvent } from "react";
import { ALLERGENS } from "../../../../../src/allergens.js";
import { TAG_COLORS } from "../../../../../src/tag-colors.js";
import type { BundleItem, ModifierGroup, PrinterProfile, Product, ProductMedia, VatPercent } from "@zhaoyun/domain";
import { matchesTextOrPinyin } from "@zhaoyun/domain";
import type { NavLabels } from "@zhaoyun/contracts";
import { categoryName, categoryNames, resolveCategory } from "./categoryName";
import { newDishTarget } from "./printTarget";
import type { AdminProductInput } from "@zhaoyun/api-client";
import type { ProductFilter } from "../../app/types";
import { formatMoney, useI18n } from "../../app/i18n";
import type { AdminLanguage, Translate } from "../../app/i18n";
import { askConfirm } from "../../components/Confirm";

interface Props {
  products: Product[];
  /** The configured printers, so a dish can be pinned to one by name. */
  printers: PrinterProfile[];
  editing: Product | null;
  filter: ProductFilter;
  mediaUrl: (path: string) => string;
  onFilter: (filter: ProductFilter) => void;
  onEdit: (product: Product | null) => void;
  /** `dailyLimit` only when it changed (每日限量): portions a day, or null for no limit. */
  onSave: (input: AdminProductInput, id: string | null, media: File | null, dailyLimit?: number | null) => Promise<boolean>;
  /** One change (改价 / 上架 / 有货) resent for several dishes at once. */
  onBulkSave: (updates: Array<{ id: string; input: AdminProductInput }>) => Promise<boolean | void>;
  onDelete: (id: string) => Promise<boolean | void>;
  onRefresh: () => Promise<void>;
  onDuplicate: (id: string) => Promise<void>;
  /** The dishes on the promotions page. */
  featuredIds: string[];
  /** The shop's own category names from Settings, shown ahead of the built-in translation. */
  navLabels?: NavLabels | undefined;
  onToggleFeatured: (id: string, on: boolean) => void;
}

function readText(form: FormData, name: string): string { return String(form.get(name) || "").trim(); }

/**
 * The "print to" control holds either a station (`station:<role>`) or one
 * printer (`printer:<id>`). A pinned printer sets the dish's station to that
 * printer's own, so the right print bridge still claims the ticket; a printer
 * that has since vanished falls back to routing by station.
 */
function readPrintTarget(form: FormData, printers: PrinterProfile[], current: Product | null): { printStation: AdminProductInput["printStation"]; printPrinterId: string | null } {
  const value = readText(form, "printTarget");
  if (value.startsWith("printer:")) {
    const id = value.slice("printer:".length);
    const printer = printers.find((entry) => entry.id === id);
    if (printer) return { printStation: printer.role, printPrinterId: printer.id };
  }
  const station = (value.startsWith("station:") ? value.slice("station:".length) : value) as AdminProductInput["printStation"];
  // With no printers to choose from, the control cannot show a pin the dish
  // already has, so a station choice here must not silently drop it.
  if (!printers.length && current?.printPrinterId) return { printStation: current.printStation, printPrinterId: current.printPrinterId };
  return { printStation: station, printPrinterId: null };
}

/** The control's current value for a dish: its pinned printer if still configured, else its station. */
function printTargetValue(product: Product | null, printers: PrinterProfile[]): string {
  const pinned = product?.printPrinterId && printers.some((entry) => entry.id === product.printPrinterId);
  return pinned ? `printer:${product!.printPrinterId}` : `station:${product?.printStation ?? "kitchen"}`;
}

function isModifierGroup(value: unknown): value is ModifierGroup {
  if (!value || typeof value !== "object") return false;
  const group = value as Partial<ModifierGroup>;
  const names = group.names;
  return typeof group.id === "string" && Boolean(group.id.trim()) &&
    (group.selection === "single" || group.selection === "multi") &&
    Boolean(names) && typeof names === "object" &&
    ["zh", "de", "en"].every((language) => typeof names[language as keyof typeof names] === "string") &&
    Array.isArray(group.options) && group.options.every((option) => {
      if (!option || typeof option !== "object") return false;
      const item = option as ModifierGroup["options"][number];
      return typeof item.id === "string" && Boolean(item.id.trim()) &&
        item.names && ["zh", "de", "en"].every((language) => typeof item.names[language as keyof typeof item.names] === "string") &&
        Number.isInteger(item.priceCents) && item.priceCents >= 0;
    });
}

function readModifiers(form: FormData, t: Translate): ModifierGroup[] {
  const raw = readText(form, "modifiers");
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(t("modifiersInvalid"));
  }
  if (!Array.isArray(parsed) || !parsed.every(isModifierGroup)) throw new Error(t("modifiersInvalid"));
  return parsed;
}

/** A dish's name in the console's language, falling back through the others. */
function nameIn(product: Product, language: AdminLanguage): string {
  return product.names[language] || product.names.zh || product.names.de || product.names.en;
}

/** Kept in sync by `BundleFieldset`'s hidden input, the same way the raw
 *  modifiers textarea above feeds `readModifiers`. */
function readBundleItems(form: FormData): BundleItem[] {
  const raw = readText(form, "bundleItems");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is BundleItem => Boolean(item) && typeof item.productId === "string" && Number.isInteger(item.quantity) && item.quantity >= 1);
  } catch {
    return [];
  }
}

/**
 * 套餐 (combo) is an ordinary product that also lists the existing dishes it
 * packages. This picks them from the catalogue already loaded rather than
 * asking the admin to type ids, and keeps its own state in sync with a hidden
 * input so `submit` below can read it exactly like the modifiers textarea.
 * It remounts (and its state resets) with the rest of the form whenever the
 * admin switches which product they are editing, via the form's own `key`.
 */
/**
 * The dish's category, picked from the categories the menu already has — in
 * the order they appear on the menu — instead of typed freehand, which is how
 * a typo became a category of its own. A genuinely new category is still
 * possible, typed once under "+ New category"; the server normalises its
 * name, so "ramen" and "RAMEN" do not become two tabs.
 */
function CategoryField({ products, current, navLabels, onPick }: { products: Product[]; current: string | null; navLabels?: NavLabels | undefined; onPick: (category: string) => void }) {
  const { t, language } = useI18n();
  const NEW = "__new__";
  // The categories as the menu shows them: first appearance wins, so the list
  // is the menu's own order, and a dish's own category is always in it.
  const categories = useMemo(() => {
    const seen = [...new Set(products.map((product) => product.category).filter(Boolean))];
    return current && !seen.includes(current) ? [current, ...seen] : seen;
  }, [products, current]);
  const [choice, setChoice] = useState(current ?? "");
  const [typed, setTyped] = useState("");
  if (choice === NEW) {
    // What the server will file it under, so a merge is known before it is
    // sent: "ramen" joins RAMEN, and ALLE is the all-dishes page, not a name.
    const key = typed.trim().replace(/\s+/g, " ").toUpperCase();
    const match = resolveCategory(typed, categories, navLabels);
    return <label><span>{t("fieldCategory")}</span>
      <input name="category" required autoFocus placeholder="RAMEN" value={typed} onChange={(event) => { setTyped(event.target.value.toUpperCase()); onPick(event.target.value.toUpperCase()); }} />
      {match.kind === "existing" && (
        <small className="settings-hint">
          {t("categoryMergeHint", { category: categoryName(match.code, language, navLabels) })}
        </small>
      )}
      {match.kind === "conflict" && (
        <small className="settings-hint">{t("categoryConflictHint", { codes: match.codes.join(", ") })}</small>
      )}
      {key === "ALLE" && (
        <small className="settings-hint">{t("categoryAlleHint")}</small>
      )}
      <button type="button" className="ghost-action" onClick={() => { setChoice(current ?? ""); onPick(current ?? ""); }}>{t("categoryChoose")}</button>
    </label>;
  }
  return <label><span>{t("fieldCategory")}</span>
    <select name="category" required value={choice} onChange={(event) => { setChoice(event.target.value); onPick(event.target.value === NEW ? typed : event.target.value); }}>
      <option value="" disabled>{t("categoryChoose")}</option>
      {categories.map((category) => <option key={category} value={category}>{categoryName(category, language, navLabels)}</option>)}
      <option value={NEW}>{t("categoryNew")}</option>
    </select>
  </label>;
}

/**
 * The dish's category and, for a new dish, where it prints. A new dish follows
 * its category (printTarget.ts) and says so in view, not under "advanced": a
 * drink left at the kitchen is a ticket the bar never sees. Where the category
 * gives no answer the choice is required. A saved dish keeps its own setting,
 * whatever category it moves to.
 */
function CategoryAndPrint({ products, printers, product, navLabels, children }: { products: Product[]; printers: PrinterProfile[]; product: Product | null; navLabels?: NavLabels | undefined; children: ReactNode }) {
  const { t } = useI18n();
  const [category, setCategory] = useState(product?.category ?? "");
  const [picked, setPicked] = useState("");
  const match = resolveCategory(category, [...new Set(products.map((row) => row.category).filter(Boolean))], navLabels);
  const usual = category.trim() ? newDishTarget(match.kind === "existing" ? match.code : category.trim(), products, printers) : null;
  const stations: Record<string, string> = { kitchen: t("stationKitchen"), bar: t("stationBar"), sushi: t("stationSushi"), front: t("stationFront") };
  const nameOf = (target: string) => target.startsWith("printer:") ? printers.find((printer) => printer.id === target.slice("printer:".length))?.name ?? target : stations[target.slice("station:".length)] ?? target;
  return <>
    <CategoryField products={products} current={product?.category ?? null} navLabels={navLabels} onPick={setCategory} />
    {!product && category.trim() && <label><span>{t("fieldPrintTarget")}</span>
      <select name="printTarget" required value={picked || usual || ""} onChange={(event) => setPicked(event.target.value === usual ? "" : event.target.value)}>
        {!usual && <option value="" disabled>{t("printTargetsPick")}</option>}
        {children}
      </select>
      {!picked && <small className="settings-hint">{usual ? t("printTargetFollows", { target: nameOf(usual) }) : t("printTargetAsk")}</small>}
    </label>}
  </>;
}

/** A dish's picture at list size; a set shows up to four of its dishes. */
function ProductThumb({ product, byId, mediaUrl }: { product: Product; byId: Map<string, Product>; mediaUrl: (path: string) => string }) {
  const { t } = useI18n();
  // In a set's collage a dish without a picture is a quiet blank tile: its one-character mark (菜, 杯)
  // beside three photos reads as stray text, not as "no picture yet".
  const one = (dish: Product, inCollage = false) => {
    const media = dish.media[0];
    return media?.type === "image"
      ? <img key={dish.id} src={mediaUrl(media.url)} alt="" width={42} height={42} loading="lazy" decoding="async" />
      : inCollage ? <span key={dish.id} className="media-blank" aria-hidden="true" /> : <span key={dish.id} className="media-mark">{media?.type === "video" ? "▶" : dish.kind === "drink" ? "杯" : dish.kind === "sushi" ? "鮨" : "菜"}</span>;
  };
  const parts = (product.bundleItems ?? []).flatMap((item) => byId.get(item.productId) ?? []).slice(0, 4);
  if (parts.length > 1) return <span className={`product-thumb thumb-collage n${parts.length}`}>{parts.map((dish) => one(dish, true))}</span>;
  // A single dish with no picture of its own: the owner removed the stock photo
  // and a real one is still to come, so the thumb says so rather than drawing a
  // generic mark. Sets (handled above) show their dishes' pictures instead.
  if (!product.bundleItems?.length && !product.media.length) {
    return <span className="product-thumb thumb-pending"><small>{t("photoPending")}</small></span>;
  }
  return <span className="product-thumb">{one(product)}</span>;
}

/**
 * What a set holds: the dishes already in it, each with how many, and a
 * search to add more. Sets are not offered as contents — a set inside a set
 * would hide its dishes, and with them their allergens, one level down.
 */
function BundleFieldset({ product, products, mediaUrl }: { product: Product | null; products: Product[]; mediaUrl: (path: string) => string }) {
  const { t, language } = useI18n();
  const [items, setItems] = useState<BundleItem[]>(() => (product?.bundleItems ?? []).map((item) => ({ ...item })));
  const [query, setQuery] = useState("");
  const byId = new Map(products.map((item) => [item.id, item]));
  const chosen = items.flatMap((item) => {
    const dish = byId.get(item.productId);
    return dish ? [{ item, dish }] : [];
  });
  const needle = query.trim().toLowerCase();
  const candidates = products.filter((candidate) => candidate.id !== product?.id
    && !candidate.bundleItems?.length
    && !items.some((item) => item.productId === candidate.id)
    && (!needle || [candidate.sku, candidate.names.zh, candidate.names.de, candidate.names.en, candidate.category].join(" ").toLowerCase().includes(needle)));

  const add = (productId: string) => setItems((current) => [...current, { productId, quantity: 1 }]);
  const remove = (productId: string) => setItems((current) => current.filter((item) => item.productId !== productId));
  const setQuantity = (productId: string, quantity: number) => setItems((current) => current.map((item) => item.productId === productId ? { ...item, quantity: Math.max(1, Math.min(99, quantity)) } : item));

  return <fieldset className="bundle-picker">
    <legend>{t("bundleLegend")}</legend>
    <input type="hidden" name="bundleItems" value={JSON.stringify(items)} readOnly />
    {chosen.length
      ? <ul className="bundle-chosen">{chosen.map(({ item, dish }) => <li key={dish.id}>
        <ProductThumb product={dish} byId={byId} mediaUrl={mediaUrl} />
        <span className="bundle-name">{nameIn(dish, language)}<small>{dish.sku}</small></span>
        <input type="number" min={1} max={99} aria-label={t("bundleQuantity")} value={item.quantity} onChange={(event) => setQuantity(dish.id, Number(event.target.value) || 1)} />
        <button type="button" className="bundle-remove" aria-label={t("bundleRemove")} onClick={() => remove(dish.id)}>✕</button>
      </li>)}</ul>
      : <p className="bundle-picker-empty">{t("bundleNone")}</p>}
    <input type="search" className="bundle-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("bundleSearch")} aria-label={t("bundleSearch")} />
    <div className="bundle-options">{candidates.length ? candidates.map((candidate) => <button type="button" key={candidate.id} className="bundle-option" onClick={() => add(candidate.id)}>
      <ProductThumb product={candidate} byId={byId} mediaUrl={mediaUrl} />
      <span className="bundle-name">{nameIn(candidate, language)}<small>{candidate.sku}</small></span>
      <b aria-hidden="true">＋</b>
    </button>) : <p className="bundle-picker-empty">{t("bundleEmpty")}</p>}</div>
  </fieldset>;
}

/** A short, stable-enough id for a group or option the owner just added. */
function freshId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`;
}

/** 共用选项: a group whose id starts with this is one the whole menu shares (辣度, 去除配料…). */
export const SHARED_GROUP_PREFIX = "shared-";
export const isSharedGroup = (group: ModifierGroup) => group.id.startsWith(SHARED_GROUP_PREFIX);

function cloneGroups(groups: ModifierGroup[]): ModifierGroup[] {
  return groups.map((group) => ({ ...group, names: { ...group.names }, options: group.options.map((option) => ({ ...option, names: { ...option.names } })) }));
}

/** The shared groups the menu has: each shared id once, as its first dish has it. */
export function sharedLibrary(products: Product[]): ModifierGroup[] {
  const seen = new Map<string, ModifierGroup>();
  for (const product of products) for (const group of product.modifiers ?? []) if (isSharedGroup(group) && !seen.has(group.id)) seen.set(group.id, group);
  return cloneGroups([...seen.values()]);
}

/**
 * The dish's groups after the shared ones in `library` are applied to it: every
 * shared group it uses (`use`) takes the library's current text, in the place
 * it already had or at the end; a dish-own group of the same name is replaced
 * by it, so a dish never shows 辣度 twice; shared groups it does not use go.
 */
export function applyShared(own: ModifierGroup[], library: ModifierGroup[], use: (id: string) => boolean): ModifierGroup[] {
  const next: ModifierGroup[] = [];
  const placed = new Set<string>();
  const wanted = library.filter((group) => use(group.id));
  const nameOf = (group: ModifierGroup) => group.names.zh.trim();
  for (const group of own) {
    if (isSharedGroup(group)) {
      const fresh = wanted.find((entry) => entry.id === group.id);
      if (fresh) { next.push(fresh); placed.add(fresh.id); }
      continue;
    }
    const twin = wanted.find((entry) => !placed.has(entry.id) && nameOf(entry) && nameOf(entry) === nameOf(group));
    if (twin) { next.push(twin); placed.add(twin.id); } else next.push(group);
  }
  for (const group of wanted) if (!placed.has(group.id)) next.push(group);
  return next;
}

/**
 * The visual editor for a list of option groups: name each in three languages,
 * single- or multi-select, priced options (加价 in euros, stored as cents).
 * `visible` hides groups this list is not for (a dish edits only its own).
 */
function GroupListEditor({ groups, setGroups, visible, idPrefix = "grp", emptyText, renderExtra }: {
  groups: ModifierGroup[];
  setGroups: (update: (current: ModifierGroup[]) => ModifierGroup[]) => void;
  visible?: (group: ModifierGroup) => boolean;
  idPrefix?: string;
  emptyText?: string;
  renderExtra?: (group: ModifierGroup) => ReactNode;
}) {
  const { t } = useI18n();
  const visibleGroups = visible ? groups.filter(visible) : groups;
  const addGroup = () => setGroups((current) => [...current, { id: freshId(idPrefix), names: { zh: "", de: "", en: "" }, selection: "single", options: [] }]);
  const removeGroup = (id: string) => setGroups((current) => current.filter((group) => group.id !== id));
  const setSelection = (id: string, selection: ModifierGroup["selection"]) => setGroups((current) => current.map((group) => {
    if (group.id !== id) return group;
    // Leaving multi for single drops any max — a single group can only ever take one.
    const { max: _max, ...rest } = group;
    return selection === "single" ? { ...rest, selection } : { ...group, selection };
  }));
  const setRequired = (id: string, required: boolean) => setGroups((current) => current.map((group) => group.id === id ? { ...group, min: required ? Math.max(1, group.min ?? 1) : 0 } : group));
  const setMax = (id: string, value: string) => setGroups((current) => current.map((group) => group.id === id ? { ...group, max: Math.max(0, Math.trunc(Number(value) || 0)) } : group));
  const setGroupName = (id: string, lang: "zh" | "de" | "en", value: string) => setGroups((current) => current.map((group) => group.id === id ? { ...group, names: { ...group.names, [lang]: value } } : group));
  const addOption = (groupId: string) => setGroups((current) => current.map((group) => group.id === groupId ? { ...group, options: [...group.options, { id: freshId("opt"), names: { zh: "", de: "", en: "" }, priceCents: 0 }] } : group));
  const removeOption = (groupId: string, optionId: string) => setGroups((current) => current.map((group) => group.id === groupId ? { ...group, options: group.options.filter((option) => option.id !== optionId) } : group));
  const setOptionName = (groupId: string, optionId: string, lang: "zh" | "de" | "en", value: string) => setGroups((current) => current.map((group) => group.id === groupId ? { ...group, options: group.options.map((option) => option.id === optionId ? { ...option, names: { ...option.names, [lang]: value } } : option) } : group));
  const setOptionPrice = (groupId: string, optionId: string, euros: string) => setGroups((current) => current.map((group) => group.id === groupId ? { ...group, options: group.options.map((option) => option.id === optionId ? { ...option, priceCents: Math.max(0, Math.round((Number(euros) || 0) * 100)) } : option) } : group));

  return <>
    {visibleGroups.length
      ? <ul className="modifier-groups">{visibleGroups.map((group) => <li key={group.id} className="modifier-group">
        <div className="modifier-group-head">
          <div className="modifier-names">
            <input value={group.names.zh} onChange={(event) => setGroupName(group.id, "zh", event.target.value)} placeholder={t("modifierGroupNamePlaceholder")} aria-label="中文" />
            <input value={group.names.de} onChange={(event) => setGroupName(group.id, "de", event.target.value)} placeholder="Deutsch" aria-label="Deutsch" />
            <input value={group.names.en} onChange={(event) => setGroupName(group.id, "en", event.target.value)} placeholder="English" aria-label="English" />
          </div>
          <div className="modifier-group-tools">
            <div className="modifier-selection">{(["single", "multi"] as const).map((selection) => <label key={selection}>
              <input type="radio" name={`sel-${group.id}`} checked={group.selection === selection} onChange={() => setSelection(group.id, selection)} />
              <span>{t(selection === "single" ? "modifierSingle" : "modifierMulti")}</span>
            </label>)}</div>
            <button type="button" className="modifier-remove" onClick={() => removeGroup(group.id)} aria-label={t("modifierGroupRemove")} title={t("modifierGroupRemove")}>✕</button>
          </div>
        </div>
        <div className="modifier-limits">
          <label className="modifier-required"><input type="checkbox" checked={(group.min ?? 0) > 0} onChange={(event) => setRequired(group.id, event.target.checked)} /><span>{t("modifierRequired")}</span></label>
          {group.selection === "multi" && <label className="modifier-max"><span>{t("modifierMax")}</span><input type="number" min="0" step="1" inputMode="numeric" value={group.max ? group.max : ""} onChange={(event) => setMax(group.id, event.target.value)} placeholder={t("modifierMaxNone")} /></label>}
        </div>
        {group.options.length
          ? <ul className="modifier-options">{group.options.map((option) => <li key={option.id}>
            <input value={option.names.zh} onChange={(event) => setOptionName(group.id, option.id, "zh", event.target.value)} placeholder={t("modifierOptionNamePlaceholder")} aria-label="中文" />
            <input value={option.names.de} onChange={(event) => setOptionName(group.id, option.id, "de", event.target.value)} placeholder="Deutsch" aria-label="Deutsch" />
            <input value={option.names.en} onChange={(event) => setOptionName(group.id, option.id, "en", event.target.value)} placeholder="English" aria-label="English" />
            <label className="modifier-price"><span>{t("modifierOptionPrice")}</span><input type="number" min="0" step="0.01" inputMode="decimal" value={option.priceCents ? option.priceCents / 100 : ""} onChange={(event) => setOptionPrice(group.id, option.id, event.target.value)} placeholder="0.00" /></label>
            <button type="button" className="modifier-remove" onClick={() => removeOption(group.id, option.id)} aria-label={t("modifierOptionRemove")} title={t("modifierOptionRemove")}>✕</button>
          </li>)}</ul>
          : <p className="modifier-empty">{t("modifierOptionsNone")}</p>}
        <button type="button" className="ghost-action modifier-add-option" onClick={() => addOption(group.id)}>{t("modifierOptionAdd")}</button>
      {renderExtra?.(group)}
      </li>)}</ul>
      : <p className="modifier-empty">{emptyText ?? t("modifierNone")}</p>}
    <button type="button" className="ghost-action modifier-add-group" onClick={addGroup}>{t("modifierGroupAdd")}</button>
  </>;
}

/**
 * The dish's 口味/规格 options. The menu-wide ones (辣度, 去除配料…) are ticked
 * here and edited once under 共用选项; only what is special to this dish is
 * edited on the dish. Kept in sync with a hidden input named "modifiers" so
 * the form's `submit` reads it; a foldaway JSON box stays as an advanced
 * import path. Remounts (state resets) with the form via its `key`.
 */
export function ModifierFieldset({ product, library = [] }: { product: Product | null; library?: ModifierGroup[] }) {
  const { t } = useI18n();
  const [groups, setGroups] = useState<ModifierGroup[]>(() => cloneGroups(product?.modifiers ?? []));
  const [jsonDraft, setJsonDraft] = useState("");
  const [jsonError, setJsonError] = useState("");
  const usesShared = (id: string) => groups.some((group) => group.id === id);
  const toggleShared = (id: string, on: boolean) => setGroups((current) => applyShared(current, library, (groupId) => groupId === id ? on : current.some((group) => group.id === groupId)));

  const applyJson = () => {
    let parsed: unknown;
    try { parsed = JSON.parse(jsonDraft); } catch { setJsonError(t("modifierJsonInvalid")); return; }
    if (!Array.isArray(parsed) || !parsed.every(isModifierGroup)) { setJsonError(t("modifiersInvalid")); return; }
    setJsonError("");
    setGroups(parsed as ModifierGroup[]);
  };

  return <fieldset className="modifier-picker">
    <legend>{t("modifierLegend")}</legend>
    {/* The single source of truth the form submits, kept as the old textarea's name. */}
    <input type="hidden" name="modifiers" value={JSON.stringify(groups)} readOnly />
    {library.length > 0 && <div className="modifier-shared-pick">
      <b>{t("sharedUseTitle")}</b>
      {library.map((group) => <label key={group.id}><input type="checkbox" checked={usesShared(group.id)} onChange={(event) => toggleShared(group.id, event.target.checked)} /><span>{group.names.zh || group.names.en || group.names.de} <small>{group.options.map((option) => option.names.zh).filter(Boolean).join(" · ")}</small></span></label>)}
      <small className="settings-hint">{t("sharedUseHint")}</small>
    </div>}
    <GroupListEditor groups={groups} setGroups={setGroups} visible={(group) => !isSharedGroup(group)} />
    <details className="modifier-json" onToggle={(event) => { if ((event.target as HTMLDetailsElement).open) { setJsonDraft(JSON.stringify(groups, null, 2)); setJsonError(""); } }}>
      <summary>{t("modifierJsonToggle")}</summary>
      <textarea rows={8} spellCheck={false} value={jsonDraft} onChange={(event) => setJsonDraft(event.target.value)} />
      {jsonError && <p className="form-error" role="alert">{jsonError}</p>}
      <button type="button" className="ghost-action" onClick={applyJson}>{t("modifierJsonApply")}</button>
    </details>
  </fieldset>;
}

/**
 * 共用选项: the option groups the whole menu shares, edited once. Saving
 * rewrites the groups on every dish that uses them (the dish keeps its own
 * copy, so orders already taken are untouched). A name several dishes each set
 * up by hand can be folded into one shared group in a click.
 */
interface SharedModifiersProps {
  products: Product[];
  onSave: (updates: Array<{ id: string; input: AdminProductInput }>) => Promise<boolean | void>;
}

export function SharedModifiersPanel(props: SharedModifiersProps) {
  // The editor starts from what the dishes hold, so it starts over when that
  // changes: opened before the menu has loaded, it would otherwise stay empty,
  // and saving an empty list takes the shared groups off every dish.
  const saved = JSON.stringify(props.products.map((product) => (product.modifiers ?? []).filter(isSharedGroup)).map((groups, index) => groups.length ? [props.products[index]!.id, groups] : null).filter(Boolean));
  return <SharedModifiersEditor key={saved} {...props} />;
}

function SharedModifiersEditor({ products, onSave }: SharedModifiersProps) {
  const { t, language } = useI18n();
  const [library, setLibrary] = useState<ModifierGroup[]>(() => sharedLibrary(products));
  const [usage, setUsage] = useState<Record<string, string[]>>(() => {
    const out: Record<string, string[]> = {};
    for (const product of products) for (const group of product.modifiers ?? []) if (isSharedGroup(group)) (out[group.id] ??= []).push(product.id);
    return out;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = (product: Product) => product.names[language] || product.names.zh || product.names.de || product.names.en;
  const libraryIds = new Set(library.map((group) => group.id));

  /** Same-named groups that dishes each set up by hand: candidates to fold into one. */
  const duplicates = useMemo(() => {
    const byName = new Map<string, Array<{ product: Product; group: ModifierGroup }>>();
    for (const product of products) for (const group of product.modifiers ?? []) {
      const name = group.names.zh.trim();
      if (!isSharedGroup(group) && name) byName.set(name, [...(byName.get(name) ?? []), { product, group }]);
    }
    return [...byName].filter(([name, list]) => list.length > 1 && !library.some((entry) => entry.names.zh.trim() === name));
  }, [products, library]);

  const setLibraryGroups = (update: (current: ModifierGroup[]) => ModifierGroup[]) => setLibrary((current) => {
    const next = update(current);
    const known = new Set(current.map((group) => group.id));
    setUsage((used) => {
      const copy = { ...used };
      for (const group of next) if (!known.has(group.id)) copy[group.id] ??= [];
      return copy;
    });
    return next;
  });
  const toggleDish = (groupId: string, productId: string, on: boolean) => setUsage((used) => ({ ...used, [groupId]: on ? [...new Set([...(used[groupId] ?? []), productId])] : (used[groupId] ?? []).filter((id) => id !== productId) }));
  /** A group as a guest sees it — names, choice rule, options and prices — ignoring ids. */
  const signature = (group: ModifierGroup) => JSON.stringify([group.names, group.selection, group.min ?? 0, group.max ?? 0, group.options.map((option) => [option.names, option.priceCents])]);
  /** The dishes that have the most common version of the group, and the ones that differ from it. */
  function splitByVersion(list: Array<{ product: Product; group: ModifierGroup }>) {
    const counts = new Map<string, number>();
    for (const entry of list) counts.set(signature(entry.group), (counts.get(signature(entry.group)) ?? 0) + 1);
    const best = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    return { same: list.filter((entry) => signature(entry.group) === best), differing: list.filter((entry) => signature(entry.group) !== best) };
  }
  /** Only dishes that have the very same group are folded in; the ones that differ keep their own. */
  function foldIn(list: Array<{ product: Product; group: ModifierGroup }>) {
    const { same } = splitByVersion(list);
    const id = freshId(SHARED_GROUP_PREFIX.slice(0, -1));
    const source = cloneGroups([same[0]!.group])[0]!;
    setLibrary((current) => [...current, { ...source, id }]);
    setUsage((used) => ({ ...used, [id]: same.map((entry) => entry.product.id) }));
  }

  async function save() {
    // A shared group lives on the dishes that use it, so one used by none cannot be kept.
    const unused = library.find((group) => !(usage[group.id] ?? []).length);
    if (unused) { setError(t("sharedUnused", { name: unused.names.zh || unused.names.de || unused.names.en || "—" })); return; }
    setError("");
    const updates = products.flatMap((product) => {
      const own = product.modifiers ?? [];
      const next = applyShared(own, library, (id) => (usage[id] ?? []).includes(product.id));
      return JSON.stringify(next) === JSON.stringify(own) ? [] : [{ id: product.id, input: { ...productToInput(product), modifiers: next } }];
    });
    if (!updates.length) return;
    if (!await askConfirm({ message: t("sharedConfirm", { n: updates.length }) })) return;
    setBusy(true);
    await onSave(updates);
    setBusy(false);
  }

  return <div className="editor-form shared-modifiers">
    <p className="settings-hint">{t("sharedHint")}</p>
    {duplicates.map(([name, list]) => <div key={name} className="shared-fold">
      <span>{t("sharedFoldText", { name, n: list.length })}</span>
      {(() => {
        const { differing } = splitByVersion(list);
        return differing.length ? <small className="settings-hint">{t("sharedFoldDiffer", { n: differing.length, dishes: differing.map((entry) => label(entry.product)).join("、") })}</small> : null;
      })()}
      <button type="button" className="ghost-action" onClick={() => foldIn(list)}>{t("sharedFoldAction")}</button>
    </div>)}
    <fieldset className="modifier-picker"><legend>{t("sharedLegend")}</legend>
      <GroupListEditor groups={library} setGroups={setLibraryGroups} idPrefix={SHARED_GROUP_PREFIX.slice(0, -1)} emptyText={t("sharedNone")}
        renderExtra={(group) => libraryIds.has(group.id) ? <details className="shared-dishes">
          <summary>{t("sharedUsedBy", { n: (usage[group.id] ?? []).length })}</summary>
          <div className="shared-dish-tools">
            <button type="button" className="ghost-action" onClick={() => setUsage((used) => ({ ...used, [group.id]: products.map((product) => product.id) }))}>{t("batchSelectAll")}</button>
            <button type="button" className="ghost-action" onClick={() => setUsage((used) => ({ ...used, [group.id]: [] }))}>{t("batchClear")}</button>
          </div>
          <ul>{products.map((product) => <li key={product.id}><label><input type="checkbox" checked={(usage[group.id] ?? []).includes(product.id)} onChange={(event) => toggleDish(group.id, product.id, event.target.checked)} /><span>{label(product)}</span></label></li>)}</ul>
        </details> : null} />
    </fieldset>
    <div className="editor-actions">{error && <p className="form-error" role="alert">{error}</p>}<button type="button" className="primary-action" disabled={busy} onClick={() => void save()}>{t("sharedSave")}</button></div>
  </div>;
}

/**
 * The dish's picture, with the file field: the photo (or video) on the dish
 * now, the one just picked the moment it is chosen, or "待上传" when there is
 * none — so uploading real photos one after another, nobody saves the wrong
 * file blind. The field keeps its name, so the form submits it unchanged.
 */
function MediaField({ current, mediaUrl }: { current: ProductMedia | null; mediaUrl: (path: string) => string }) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<{ url: string; video: boolean } | null>(null);
  // The object URL is this browser's handle on the chosen file; let it go when
  // another is picked or the field unmounts (a different dish, or the form closes).
  useEffect(() => () => { if (picked) URL.revokeObjectURL(picked.url); }, [picked]);
  const onChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setPicked((previous) => {
      if (previous) URL.revokeObjectURL(previous.url);
      return file ? { url: URL.createObjectURL(file), video: file.type.startsWith("video") } : null;
    });
  };
  const shown = picked ?? (current ? { url: mediaUrl(current.url), video: current.type === "video" } : null);
  return <label className={`upload-zone has-preview ${shown ? "" : "is-empty"}`}>
    <input name="media" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" onChange={onChange} />
    <span className="upload-thumb" aria-hidden="true">
      {shown
        ? (shown.video ? <video className="upload-preview" src={shown.url} muted playsInline /> : <img className="upload-preview" src={shown.url} alt="" />)
        : <span className="upload-pending">{t("photoPending")}</span>}
    </span>
    <span className="upload-text"><b>{picked ? t("mediaPicked") : current ? t("mediaReplace") : t("fieldMedia")}</b><small>{t("fieldMediaHint")}</small></span>
  </label>;
}

/** The new price in cents after a bulk change — a fixed euro delta or a
 *  percentage — never below zero, rounded to the cent. */
export function nextPriceCents(currentCents: number, mode: "fixed" | "percent", value: number): number {
  const next = mode === "fixed" ? currentCents + Math.round(value * 100) : currentCents * (1 + value / 100);
  return Math.max(0, Math.round(next));
}

/** A dish as the admin PUT wants it, so a bulk change resends everything
 *  unchanged but the one field it touches (the backend merges onto the row). */
export function productToInput(product: Product): AdminProductInput {
  return {
    sku: product.sku,
    kind: product.kind,
    category: product.category,
    names: { ...product.names },
    description: product.description,
    price: product.priceCents / 100,
    details: { ...product.details },
    allergens: [...product.allergens],
    vatPercent: product.vatPercent,
    printStation: product.printStation,
    printPrinterId: product.printPrinterId ?? null,
    available: product.available,
    published: product.published,
    ...(product.sortOrder === undefined ? {} : { sortOrder: product.sortOrder }),
    tagColor: product.tagColor ?? null,
    modifiers: product.modifiers ?? [],
    bundleItems: product.bundleItems ?? []
  };
}

export function CatalogPanel(props: Props) {
  const { t, language } = useI18n();
  // On a phone the list and the form cannot both be on screen, so the list
  // comes first and the form opens over it; on a wide screen both show and
  // this is ignored.
  const [editorOpen, setEditorOpen] = useState(false);
  const [formError, setFormError] = useState("");
  // 批量: select several dishes and change price / 上架 / 有货 in one go.
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [priceMode, setPriceMode] = useState<"fixed" | "percent">("fixed");
  const [priceValue, setPriceValue] = useState("");
  const [batchError, setBatchError] = useState("");
  // 排序: drag or ↑↓ a working copy of the whole catalogue, then save sortOrder.
  const [sortMode, setSortMode] = useState(false);
  const [order, setOrder] = useState<Product[]>([]);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [sortError, setSortError] = useState("");
  const [catalogQuery, setCatalogQuery] = useState("");
  const productIndex = useMemo(() => new Map(props.products.map((item) => [item.id, item])), [props.products]);
  // A set shows its dishes' pictures, so only a dish of its own can be missing one.
  const missingPhoto = (product: Product) => !product.bundleItems?.length && !product.media.length;
  const missingCount = props.products.filter(missingPhoto).length;
  const queryNeedle = catalogQuery.trim().toLowerCase();
  const rows = props.products.filter((product) => (props.filter === "all"
    || (props.filter === "sets" ? Boolean(product.bundleItems?.length) : props.filter === "nophoto" ? missingPhoto(product) : product.kind === props.filter))
    && matchesTextOrPinyin(queryNeedle, [product.sku, ...categoryNames(product.category, props.navLabels), product.names.zh, product.names.de, product.names.en]));
  const kindLabels: Record<Product["kind"], string> = { food: t("kindFood"), drink: t("kindDrink"), sushi: t("kindSushi") };
  const stationOptions: Array<[AdminProductInput["printStation"], string]> = [
    ["kitchen", t("stationKitchen")], ["bar", t("stationBar")], ["sushi", t("stationSushi")], ["front", t("stationFront")]
  ];
  const stationLabel = new Map(stationOptions);
  const printTargetOptions = <>
    <optgroup label={t("printTargetByStation")}>{stationOptions.map(([value, label]) => <option key={value} value={`station:${value}`}>{label}</option>)}</optgroup>
    {props.printers.length > 0 && <optgroup label={t("printTargetPrinter")}>{props.printers.map((printer) => <option key={printer.id} value={`printer:${printer.id}`}>{printer.name} · {stationLabel.get(printer.role) ?? printer.role}{printer.enabled ? "" : ` (${t("printerDisabledHint")})`}</option>)}</optgroup>}
  </>;

  function open(product: Product | null) {
    props.onEdit(product);
    setFormError("");
    setEditorOpen(true);
  }

  function toggleSelect(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function leaveBatch() {
    setBatchMode(false);
    setSelected(new Set());
    setBatchError("");
    setPriceValue("");
  }

  /** The dishes a bulk change will touch: the selected ones still on screen. */
  function selectedUpdates(apply: (input: AdminProductInput, product: Product) => void) {
    return [...selected].flatMap((id) => {
      const product = productIndex.get(id);
      if (!product) return [];
      const input = productToInput(product);
      apply(input, product);
      return [{ id, input }];
    });
  }

  async function applyBulkFlag(field: "published" | "available", value: boolean) {
    if (!selected.size || !await askConfirm({ message: t("batchConfirm", { n: selected.size }) })) return;
    setBatchError("");
    void props.onBulkSave(selectedUpdates((input) => { input[field] = value; }));
  }

  async function applyBulkPrice() {
    const value = Number(priceValue);
    if (!priceValue.trim() || !Number.isFinite(value) || value === 0) { setBatchError(t("batchPriceInvalid")); return; }
    if (!selected.size || !await askConfirm({ message: t("batchConfirm", { n: selected.size }) })) return;
    setBatchError("");
    void props.onBulkSave(selectedUpdates((input, product) => { input.price = nextPriceCents(product.priceCents, priceMode, value) / 100; })).then((ok) => { if (ok !== false) setPriceValue(""); });
  }

  function enterSort() {
    setBatchMode(false);
    setSelected(new Set());
    setOrder([...props.products]);
    setDragIndex(null);
    setSortError("");
    setSortMode(true);
  }

  /** Move the dish at `index` by `delta` places (−1 up, +1 down). */
  function moveDish(index: number, delta: number) {
    setOrder((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  }

  /** Drop the dragged dish before the one at `index`. */
  function dropOnto(index: number) {
    setOrder((current) => {
      if (dragIndex === null || dragIndex === index) return current;
      const next = [...current];
      const [moved] = next.splice(dragIndex, 1);
      next.splice(index, 0, moved!);
      return next;
    });
    setDragIndex(null);
  }

  /** Save only the dishes whose place actually changed, as their new sortOrder. */
  function saveOrder() {
    const updates = order.flatMap((dish, index) => dish.sortOrder === index ? [] : [{ id: dish.id, input: { ...productToInput(dish), sortOrder: index } }]);
    if (!updates.length) { setSortError(t("sortUnchanged")); return; }
    setSortError("");
    void props.onBulkSave(updates).then((ok) => { if (ok !== false) setSortMode(false); });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const data = new FormData(formElement);
    let modifiers: ModifierGroup[];
    try {
      modifiers = readModifiers(data, t);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : t("modifiersInvalid"));
      return;
    }
    // A new category typed by a translated or custom name joins the existing one
    // under its stored code; a name two categories share is the admin's call.
    const rawCategory = readText(data, "category");
    const resolved = resolveCategory(rawCategory, props.products.map((row) => row.category).filter(Boolean), props.navLabels);
    if (resolved.kind === "conflict") { setFormError(t("categoryConflictHint", { codes: resolved.codes.join(", ") })); return; }
    const typedCategory = resolved.kind === "existing" ? resolved.code : rawCategory;
    setFormError("");
    const input: AdminProductInput = {
      sku: readText(data, "sku"),
      kind: readText(data, "kind") as AdminProductInput["kind"],
      category: typedCategory,
      names: { zh: readText(data, "nameZh"), de: readText(data, "nameDe"), en: readText(data, "nameEn") },
      description: readText(data, "description"),
      price: Number(data.get("price")),
      details: { ingredients: readText(data, "ingredients"), time: readText(data, "time"), people: readText(data, "people"), level: readText(data, "level") },
      allergens: data.getAll("allergens").map((value) => String(value)),
      // Empty: a new dish takes its type's rate (food 10%, drinks 20%).
      ...(data.get("vatPercent") ? { vatPercent: Number(data.get("vatPercent")) as VatPercent } : {}),
      modifiers,
      bundleItems: readBundleItems(data),
      ...readPrintTarget(data, props.printers, props.editing),
      available: data.get("available") === "on",
      published: data.get("published") === "on",
      tagColor: readText(data, "tagColor")
    };
    const mediaInput = formElement.elements.namedItem("media") as HTMLInputElement;
    // 每日限量: empty is as many as ordered; saved on its own, and only when it changed.
    const limitText = readText(data, "dailyLimit");
    const dailyLimit = limitText ? Number(limitText) : null;
    if (dailyLimit !== null && (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 9999)) return setFormError(t("dailyLimitInvalid"));
    const limitChanged = dailyLimit !== (props.editing?.dailyLimit ?? null);
    if (await props.onSave(input, props.editing?.id ?? null, mediaInput.files?.[0] ?? null, limitChanged ? dailyLimit : undefined)) setEditorOpen(false);
  }

  const product = props.editing;
  const library = useMemo(() => sharedLibrary(props.products), [props.products]);
  return <section id="catalogPanel" className="admin-panel active"><div className={`catalog-layout ${editorOpen ? "editor-open" : ""}`}>
    <aside className="editor-pane"><form key={product?.id ?? "new"} id="productForm" className="editor-form" onSubmit={(event) => void submit(event)}>
      <div className="form-title">
        <div><h2>{product ? t("catalogEdit") : t("catalogNew")}</h2></div>
        <button type="button" className="ghost-action editor-back" onClick={() => setEditorOpen(false)}>← {t("catalogBack")}</button>
      </div>
      {/* Saved dishes only: a copy of an unsaved form is just the form. */}
      {product && <div className="editor-tools">
        <button type="button" className="ghost-action" onClick={() => void props.onDuplicate(product.id)}>⧉ {t("duplicateProduct")}</button>
        <button type="button" className={`feature-toggle ${props.featuredIds.includes(product.id) ? "on" : ""}`} aria-pressed={props.featuredIds.includes(product.id)} onClick={() => props.onToggleFeatured(product.id, !props.featuredIds.includes(product.id))}>✦ {t(props.featuredIds.includes(product.id) ? "featuredOn" : "featuredAdd")}</button>
      </div>}
      <div className="segmented">{(["food", "drink", "sushi"] as const).map((value) => <label key={value}><input type="radio" name="kind" value={value} defaultChecked={(product?.kind ?? "food") === value} /><span>{kindLabels[value]}</span></label>)}</div>
      <label><span>{t("fieldNameZh")}</span><input name="nameZh" defaultValue={product?.names.zh ?? ""} /></label>
      <label><span>{t("fieldNameDe")}</span><input name="nameDe" defaultValue={product?.names.de ?? ""} /></label>
      <label><span>{t("fieldNameEn")}</span><input name="nameEn" defaultValue={product?.names.en ?? ""} /></label>
      <div className="field-grid two">
        <label><span>{t("fieldPrice")}</span><input name="price" required type="number" min="0" step="0.01" inputMode="decimal" defaultValue={product ? product.priceCents / 100 : ""} /></label>
        {/* The rate is on the form, not under "advanced": every dish has to
            be at the right one. A new dish may leave it to its type. */}
        <label><span>{t("fieldVat")}</span><select name="vatPercent" defaultValue={product ? String(product.vatPercent) : ""}>
          {!product && <option value="">{t("vatByKind")}</option>}
          {[["10", t("vatFood")], ["13", "13%"], ["20", t("vatDrink")]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      <CategoryAndPrint products={props.products} printers={props.printers} product={product} navLabels={props.navLabels}>{printTargetOptions}</CategoryAndPrint>
      
      <label><span>{t("fieldDescription")}</span><textarea name="description" rows={3} defaultValue={product?.description ?? ""} /></label>
      <fieldset className="allergen-picker"><legend>{t("fieldAllergens")}</legend>{ALLERGENS.map((allergen) => <label key={allergen.code}><input type="checkbox" name="allergens" value={allergen.code} defaultChecked={product?.allergens.includes(allergen.code) ?? false} /><span><b>{allergen.code}</b> {language === "zh" ? allergen.zh : allergen.de}</span></label>)}</fieldset>
      <MediaField current={product?.media?.[0] ?? null} mediaUrl={props.mediaUrl} />
      <div className="switch-row"><label><input type="checkbox" name="available" defaultChecked={product?.available ?? true} /><span>{t("fieldAvailable")}</span></label><label><input type="checkbox" name="published" defaultChecked={product?.published ?? true} /><span>{t("fieldPublished")}</span></label></div>
      <label className="daily-limit"><span>{t("fieldDailyLimit")}</span><input name="dailyLimit" id="dailyLimit" type="number" min="1" max="9999" step="1" inputMode="numeric" defaultValue={product?.dailyLimit ?? ""} placeholder={t("dailyLimitNone")} />
        {product?.leftToday !== undefined && product?.leftToday !== null ? <small className="settings-hint">{t("dailyLimitToday", { n: product.leftToday })}</small> : null}</label>
      <ModifierFieldset product={product} library={library} />
      <BundleFieldset product={product} products={props.products} mediaUrl={props.mediaUrl} />
      {/* What a restaurant rarely touches: details, colour tag, numbering and printing. Folded
          away so the form is the dish, not the plumbing. */}
      <details className="form-advanced">
        <summary>{t("advanced")}</summary>
        <label><span>{t("fieldIngredients")}</span><input name="ingredients" defaultValue={product?.details.ingredients ?? ""} /></label>
        <div className="field-grid three"><label><span>{t("fieldTime")}</span><input name="time" defaultValue={product?.details.time ?? ""} /></label><label><span>{t("fieldPortion")}</span><input name="people" defaultValue={product?.details.people ?? ""} /></label><label><span>{t("fieldLevel")}</span><input name="level" defaultValue={product?.details.level ?? ""} /></label></div>
        <fieldset className="tag-colour-picker"><legend>{t("fieldTagColour")}</legend>
          <label className="tag-colour-none"><input type="radio" name="tagColor" value="" defaultChecked={!product?.tagColor} /><span>{t("tagColourNone")}</span></label>
          {TAG_COLORS.map((colour) => <label key={colour} className="tag-colour-swatch" style={{ "--swatch": colour } as CSSProperties}>
            <input type="radio" name="tagColor" value={colour} defaultChecked={product?.tagColor === colour} /><span aria-hidden="true" /></label>)}
        </fieldset>
        <div className="field-grid three">
          <label><span>{t("fieldSku")}</span><input name="sku" defaultValue={product?.sku ?? ""} placeholder={t("fieldSkuHint")} /></label>
          {product && <label><span>{t("fieldPrintTarget")}</span><select name="printTarget" defaultValue={printTargetValue(product, props.printers)}>
            {printTargetOptions}
          </select></label>}
        </div>
      </details>
      {product && <button type="button" className="danger-action" onClick={() => { void askConfirm({ message: t("confirmDelete"), danger: true }).then((yes) => { if (yes) void props.onDelete(product.id).then((ok) => { if (ok !== false) setEditorOpen(false); }); }); }}>{t("deleteProduct")}</button>}
      {/* Save stays in reach at the foot of the form, however long a set's
          editor runs; delete is at the end of the form, out of the way. */}
      <div className="editor-actions">
        {formError && <p className="form-error" role="alert">{formError}</p>}
        <button className="primary-action" type="submit">{product ? t("saveProduct") : t("createProduct")}</button>
      </div>
    </form></aside>
    <section className="list-pane">
      <header className="list-head">
        <div><h1>{t("catalogTitle")}</h1><p>{t("catalogCount", { count: props.products.length })}</p></div>
        <div className="list-head-actions">
          <button className="icon-action" onClick={() => void props.onRefresh()} title={t("refresh")} aria-label={t("refresh")}>↻</button>
          {!sortMode && <button className={`ghost-action batch-toggle ${batchMode ? "on" : ""}`} aria-pressed={batchMode} onClick={() => batchMode ? leaveBatch() : setBatchMode(true)}>☑ {t(batchMode ? "batchExit" : "batchMode")}</button>}
          {!batchMode && <button className={`ghost-action sort-toggle ${sortMode ? "on" : ""}`} aria-pressed={sortMode} onClick={() => { if (sortMode) { setSortMode(false); setSortError(""); } else enterSort(); }}>⇅ {t(sortMode ? "sortExit" : "sortMode")}</button>}
          {!sortMode && !batchMode && <button className="primary-action" onClick={() => open(null)}>＋ {t("catalogNew")}</button>}
        </div>
      </header>
      {sortMode ? <div className="sort-pane">
        <div className="sort-bar">
          <p className="sort-hint">{t("sortHint")}</p>
          <button type="button" className="primary-action" onClick={saveOrder}>{t("sortSave")}</button>
        </div>
        {sortError && <p className="form-error" role="alert">{sortError}</p>}
        <ul className="sort-list">{order.map((dish, index) => <li
          key={dish.id}
          className={`sort-row ${dragIndex === index ? "dragging" : ""}`}
          draggable
          onDragStart={() => setDragIndex(index)}
          onDragOver={(event) => event.preventDefault()}
          onDrop={() => dropOnto(index)}
          onDragEnd={() => setDragIndex(null)}>
          <span className="sort-handle" aria-hidden="true" title={t("sortDrag")}>⣿</span>
          <ProductThumb product={dish} byId={productIndex} mediaUrl={props.mediaUrl} />
          <span className="product-copy"><b>{nameIn(dish, language)}</b><small>{dish.sku} · {categoryName(dish.category, language, props.navLabels)}</small></span>
          <span className="sort-moves">
            <button type="button" className="icon-action" disabled={index === 0} onClick={() => moveDish(index, -1)} aria-label={t("sortUp")} title={t("sortUp")}>↑</button>
            <button type="button" className="icon-action" disabled={index === order.length - 1} onClick={() => moveDish(index, 1)} aria-label={t("sortDown")} title={t("sortDown")}>↓</button>
          </span>
        </li>)}</ul>
      </div> : <>
      <div className="filter-tabs">{(["all", "sets", "food", "drink", "sushi"] as const).map((value) => <button key={value} className={props.filter === value ? "active" : ""} onClick={() => props.onFilter(value as ProductFilter)}>{value === "all" ? t("filterAll") : value === "sets" ? t("filterSets") : kindLabels[value]}</button>)}
        {/* Only while some dish has no picture: the guests see a drawn mark in its place. */}
        {(missingCount > 0 || props.filter === "nophoto") && <button id="filterNoPhoto" className={props.filter === "nophoto" ? "active" : ""} onClick={() => props.onFilter("nophoto")}>{t("filterNoPhoto", { count: missingCount })}</button>}</div>
      <input type="search" className="bundle-search catalog-search" value={catalogQuery} onChange={(event) => setCatalogQuery(event.target.value)} placeholder={t("bundleSearch")} aria-label={t("bundleSearch")} />
      {batchMode && <div className="batch-bar">
        <div className="batch-select">
          <span className="batch-count">{t("batchSelected", { n: selected.size })}</span>
          <button type="button" className="ghost-action" onClick={() => setSelected(new Set(rows.map((row) => row.id)))}>{t("batchSelectAll")}</button>
          <button type="button" className="ghost-action" onClick={() => setSelected(new Set())}>{t("batchClear")}</button>
        </div>
        <div className="batch-price">
          <select value={priceMode} onChange={(event) => setPriceMode(event.target.value as "fixed" | "percent")} aria-label={t("batchPriceApply")}>
            <option value="fixed">{t("batchPriceFixed")}</option>
            <option value="percent">{t("batchPricePercent")}</option>
          </select>
          <input type="number" step="0.01" inputMode="decimal" value={priceValue} onChange={(event) => setPriceValue(event.target.value)} placeholder={t("batchPricePlaceholder")} aria-label={t("batchPriceApply")} />
          <button type="button" className="ghost-action" disabled={!selected.size} onClick={applyBulkPrice}>{t("batchPriceApply")}</button>
        </div>
        <div className="batch-flags">
          <button type="button" className="ghost-action" disabled={!selected.size} onClick={() => applyBulkFlag("published", true)}>{t("batchPublishOn")}</button>
          <button type="button" className="ghost-action" disabled={!selected.size} onClick={() => applyBulkFlag("published", false)}>{t("batchPublishOff")}</button>
          <button type="button" className="ghost-action" disabled={!selected.size} onClick={() => applyBulkFlag("available", true)}>{t("batchAvailableOn")}</button>
          <button type="button" className="ghost-action" disabled={!selected.size} onClick={() => applyBulkFlag("available", false)}>{t("batchAvailableOff")}</button>
        </div>
        {batchError && <p className="form-error" role="alert">{batchError}</p>}
      </div>}
      <div className="product-list">{rows.length ? rows.map((row) => {
        const picked = selected.has(row.id);
        return <button className={`product-row ${product?.id === row.id ? "selected" : ""} ${batchMode ? "batch-row" : ""} ${picked ? "batch-picked" : ""}`} key={row.id} aria-pressed={batchMode ? picked : undefined} onClick={() => batchMode ? toggleSelect(row.id) : open(row)}>{batchMode && <span className="batch-check" aria-hidden="true">{picked ? "☑" : "☐"}</span>}<ProductThumb product={row} byId={productIndex} mediaUrl={props.mediaUrl} /><span className="product-copy"><b title={nameIn(row, language)}>{props.featuredIds.includes(row.id) && <em className="feature-mark" title={t("featuredOn")}>✦</em>}{nameIn(row, language)}{!row.published && <em className="draft-mark">{t("draft")}</em>}{row.leftToday === 0 && <em className="draft-mark">{t("stockOutToday")}</em>}{row.leftToday ? <em className="draft-mark">{t("stockLeftToday", { n: row.leftToday })}</em> : null}</b><small>{row.sku} · {categoryName(row.category, language, props.navLabels)}{row.modifiers?.length ? ` · ${t("modifierCount", { count: row.modifiers.length })}` : ""}{row.bundleItems?.length ? ` · ${t("bundleCount", { count: row.bundleItems.length })}` : ""}</small></span><span className="product-kind">{kindLabels[row.kind]}</span><span className={`vat-badge vat-${row.bundleItems?.length ? "set" : row.vatPercent}`} title={t("fieldVat")}>{row.bundleItems?.length ? t("vatSplitShort") : `${row.vatPercent}%`}</span><strong>{formatMoney(row.priceCents, language)}</strong><i className={row.published && row.available ? "live" : ""} /></button>;
      }) : <div className="admin-empty">{t("catalogEmpty")}</div>}</div>
      </>}
    </section>
  </div></section>;
}
