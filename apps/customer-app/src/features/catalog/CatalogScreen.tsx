import { Fragment, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { deconstruct, defaultCategoryLabel, drinkTabs, LANGUAGE_INFO, matchesTextOrPinyin, NAV_DRINKS, NAV_FEATURED, NAV_SETS, orderNavTabs } from "@zhaoyun/domain";
import { InstallOffer } from "./InstallOffer";
import { RollingNumber } from "../../components/RollingNumber";
import { CalendarIcon, MoonIcon, PersonIcon, SunIcon } from "../../components/LineIcons";
import { flyToCart } from "../../app/motion";
import type { DishPart, FeaturedTemplateId, MenuLanguage, ModifierGroup, Product, SelectedModifier } from "@zhaoyun/domain";
import type { NavLabels } from "@zhaoyun/contracts";
import { allergenLabel } from "../../../../../src/allergens.js";
import { restaurantApi } from "../../app/api";
import type { CustomerDispatch, CustomerState } from "../../app/model";
import { assignedTableNo } from "../../app/table";
import { formatPrice, productName, secondaryName, t } from "../../app/i18n";
import type { Language } from "../../app/i18n";
import type { ColorScheme } from "../../app/useColorScheme";
import { usePageTurn } from "./usePageTurn";
import type { TurnDirection } from "./usePageTurn";
import { g } from "../../app/guest-i18n";
import type { OrderingState } from "../../app/ordering";
import { cartKey } from "../../app/cart";
import type { CartSummary } from "../../app/cart";
import { useElderMode } from "../../app/useElderMode";
import type { CustomerAccount } from "../account/useCustomer";

interface Props {
  state: CustomerState;
  dispatch: CustomerDispatch;
  /** What is on the menu right now. */
  products: Product[];
  /** Everything, dishes outside their hours included: a set still names a
   *  dish that is not served on its own at this hour, and a card a guest has
   *  open stays open when its hours end. Defaults to `products`. */
  catalog?: Product[];
  /** The languages the restaurant switched on, in flag order. */
  languages: MenuLanguage[];
  /** The heading the owner set; "La Carte" until they set one. */
  title: string;
  showTableNumber: boolean;
  scheme: ColorScheme;
  onToggleScheme: () => void;
  /** Counts taps on the title; the seventh within four seconds opens the admin console. */
  onAdminTap: () => Promise<void>;
  /** The promotions page, when the owner switched it on and chose dishes. */
  featured: { title: string; products: Product[]; template: FeaturedTemplateId } | null;
  /** The tabs the owner put first to third; the rest keep their usual order. */
  navPinned?: string[];
  /** The owner's names for the tabs, per language; a tab without one keeps
   *  the menu's own wording. */
  navLabels?: NavLabels;
  /** What the guest may order now; nothing to add to a cart while it is closed. */
  ordering: OrderingState;
  /** The guest's account, when the restaurant offers them. */
  account: CustomerAccount | null;
  /** The cart as it stands, for the bar at the bottom. */
  cart: CartSummary;
  /** Guests can book a table online (/book). */
  reservations?: boolean;
}

/** The promotions page's place among the categories; no real category is called this. */
export const FEATURED_PAGE = NAV_FEATURED;
/** The set menus' page: every dish that packages others, whatever its category. */
export const SETS_PAGE = NAV_SETS;
/** Every drink, whatever its category: coffee, tea, soft drinks, beer, wine. */
export const DRINKS_PAGE = NAV_DRINKS;
/** The signed-in guest's favourites; no real category is called this. */
export const FAVORITES_PAGE = "__favorites__";

/** A set menu is a dish made of other dishes; nothing else marks one. */
/** 每日限量: a dish with few portions left (or sold out today) says so clearly. */
const FEW_LEFT = 10;
function isDishSoldOut(product: Product): boolean {
  return product.available === false || (product.leftToday !== undefined && product.leftToday !== null && product.leftToday <= 0);
}
function FewLeft({ product, language }: { product: Product; language: Language }) {
  const left = product.leftToday ?? null;
  if (isDishSoldOut(product)) return <span className="few-left sold-out" data-left={0}>{t(language, "soldOutToday")}</span>;
  return left !== null && left > 0 && left <= FEW_LEFT ? <span className="few-left" data-left={left}>{g(language, "fewLeft", { n: left })}</span> : null;
}

export function isSet(product: Product): boolean {
  return Boolean(product.bundleItems?.length);
}

/**
 * Shared with the `--ease-out` / `--dur-*` tokens in styles.css. The CSS
 * `prefers-reduced-motion` block cannot reach these JS-driven animations, so
 * every duration goes through `useReducedMotion` below instead.
 */
const EASE = [0.2, 0.7, 0.2, 1] as const;
const DURATION = { backdrop: 0.2, card: 0.28, page: 0.26 };
// A page's rows arrive in two steps: a screenful with the page, the rest the
// moment it has finished turning. "All" is 111 dishes, and building every row
// at once froze a phone for a third of a second in the middle of the turn.
const FIRST_ROWS = 14;

function localized(names: { zh: string; de: string; en: string }, language: CustomerState["language"]): string {
  return names[language] || names.de || names.en;
}

/**
 * One dish, however it is illustrated.
 *
 * A photo fades in once it has decoded rather than painting in strips, and a
 * photo that cannot load — a tablet offline, a file removed — falls back to the
 * dish's generated artwork, so a row is never an empty grey box.
 */
const decodedMedia = new Set<string>();

/** The first letter or character worth showing in a placeholder: whole graphemes
 *  (not half an emoji or an accent), skipping digits, SKUs and punctuation. */
export function artInitial(name: string): string {
  const segments = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name), (part) => part.segment)
    : Array.from(name);
  return segments.find((piece) => /[\p{L}]/u.test(piece)) ?? "";
}

export function ProductMedia({ product, language, size = "feature", named = true }: { product: Product; language: CustomerState["language"]; size?: "feature" | "thumb"; named?: boolean }) {
  const media = product.media[0];
  const imgRef = useRef<HTMLImageElement>(null);
  // Remembered per URL, not per row: the menu first draws from the copy the
  // app ships with and then from the server, and a photo that is replaced
  // gets a new URL — neither may inherit the old one's failure.
  const reduced = useReducedMotion();
  const art = <div className={`art ${size === "thumb" ? "art-thumb " : ""}${product.appearance.pattern}`} style={{ "--art": product.appearance.art } as React.CSSProperties}>{!named ? null : size === "thumb" ? <span className="art-initial" aria-hidden="true">{artInitial(productName(product, language))}</span> : <span className="art-name">{productName(product, language)}</span>}</div>;
  const source = media ? restaurantApi.mediaUrl(media.url) : null;
  const [loaded, setLoaded] = useState<string | null>(() => (source && decodedMedia.has(source) ? source : null));
  const [failed, setFailed] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!source) return;
    if (decodedMedia.has(source)) {
      setLoaded(source);
      return;
    }
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      decodedMedia.add(source);
      setLoaded(source);
    }
  }, [source]);
  if (!media || !source || failed === source) return art;
  const className = `${size === "thumb" ? "dish-media dish-media-thumb" : "dish-media"} ${loaded === source ? "loaded" : ""}`;
  if (media.type === "video") {
    const poster = media.posterUrl ? restaurantApi.mediaUrl(media.posterUrl) : undefined;
    // Respect a guest who asks for reduced motion (WCAG 2.2.2 "Pause, Stop,
    // Hide"): never autoplay a looping dish video at them. Show its poster as a
    // still if the dish has one, otherwise a video the guest starts themselves.
    if (reduced) {
      if (poster) {
        return <img className={`${className} loaded`} src={poster} alt={size === "thumb" ? "" : productName(product, language)} width={size === "thumb" ? 48 : 480} height={size === "thumb" ? 48 : 360} loading="lazy" decoding="async" onError={() => setFailed(source)} />;
      }
      return <video className={`${className} loaded`} src={source} poster={poster} playsInline muted loop controls preload="metadata" onError={() => setFailed(source)} />;
    }
    return <video className={`${className} loaded`} src={source} poster={poster} playsInline muted loop autoPlay preload="metadata" onError={() => setFailed(source)} />;
  }
  return <img
    ref={imgRef}
    className={className}
    src={source}
    alt={size === "thumb" ? "" : productName(product, language)}
    width={size === "thumb" ? 48 : 480}
    height={size === "thumb" ? 48 : 360}
    loading="lazy"
    decoding="async"
    onLoad={() => { decodedMedia.add(source); setLoaded(source); }}
    onError={() => setFailed(source)}
  />;
}

/**
 * The restaurant's title, as large as the header allows and never larger.
 *
 * The owner names it, so it can be "La Carte" or "Chiri Kitchen" or longer;
 * a fixed size either wastes the header or runs into the search button and
 * the flags. This measures the space between them and shrinks the type until
 * the name fits, again whenever the screen turns or the name changes.
 */
function FitTitle({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const title = ref.current;
    const room = title?.parentElement;
    if (!title || !room) return;
    const fit = () => {
      title.style.fontSize = "";
      title.dataset.wrap = "false";
      const available = room.clientWidth;
      const needed = title.scrollWidth;
      if (!available || needed <= available) return;
      const natural = Number.parseFloat(getComputedStyle(title).fontSize);
      const oneLine = Math.floor(natural * (available / needed) * 0.97);
      if (oneLine >= 18) {
        title.style.fontSize = `${oneLine}px`;
        return;
      }
      // Too long for one line at a size anyone can read: two lines instead.
      title.dataset.wrap = "true";
      title.style.fontSize = `${Math.max(15, Math.min(Math.floor(natural * 0.62), Math.floor(natural * ((2 * available) / needed) * 0.85)))}px`;
    };
    fit();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(room);
    void document.fonts?.ready.then(fit);
    return () => observer?.disconnect();
  }, [text]);
  return <strong ref={ref}>{text}</strong>;
}

/** Time, portion and spice level — only those the kitchen filled in. */
function facts(product: Product): string[] {
  return [product.details.time, product.details.people, product.details.level].filter((fact): fact is string => Boolean(fact && fact.trim()));
}

type ProductIndex = Map<string, Product>;

/** A set's dishes, in the order the owner packed them; a dish since removed is skipped. */
function setContents(product: Product, byId: ProductIndex): Array<{ dish: Product; quantity: number }> {
  return (product.bundleItems ?? []).flatMap((item) => {
    const dish = byId.get(item.productId);
    return dish ? [{ dish, quantity: item.quantity }] : [];
  });
}

/**
 * A dish's picture — and for a set, the dishes it is made of, side by side.
 *
 * A set is its contents: one photo of one plate says less about "2× gyoza,
 * bulgogi, mapo tofu, 2× mochi" than the four of them together. So wherever
 * a set is drawn — its row, its detail card, the promotions page — it is the
 * same grid of up to four of its dishes, and a set of fewer than two known
 * dishes falls back to its own picture.
 */
function DishPicture({ product, byId, language, size = "feature" }: { product: Product; byId: ProductIndex; language: CustomerState["language"]; size?: "feature" | "thumb" }) {
  const dishes = setContents(product, byId).map(({ dish }) => dish);
  if (dishes.length < 2) return <ProductMedia product={product} language={language} size={size} />;
  const shown = dishes.slice(0, 4);
  return <div className={`set-collage n${shown.length} ${size === "thumb" ? "set-collage-thumb" : ""}`} aria-label={shown.map((dish) => dish.names.de || dish.names.zh).join(", ")}>
    {shown.map((dish) => <ProductMedia key={dish.id} product={dish} language={language} named={false} />)}
    {dishes.length > 4 && <span className="set-collage-more">+{dishes.length - 4}</span>}
  </div>;
}

/** What a set holds, one line per dish: its picture, how many, its name. */
function SetList({ product, byId, language }: { product: Product; byId: ProductIndex; language: CustomerState["language"] }) {
  const contents = setContents(product, byId);
  if (!contents.length) return null;
  return <div className="set-list">
    <p className="set-list-heading">{t(language, "bundleIncludes")}</p>
    <ul>{contents.map(({ dish, quantity }) => <li key={dish.id}>
      <span className="set-list-thumb"><ProductMedia product={dish} language={language} size="thumb" /></span>
      {quantity > 1 && <b className="set-list-qty">{quantity}×</b>}
      <span className="set-list-name">{productName(dish, language)}</span>
    </li>)}</ul>
  </div>;
}

function SearchIcon() {
  return <svg className="scheme-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5.5 5.5" /></svg>;
}

function ReceiptIcon() {
  return <svg className="scheme-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3z" /><path d="M9 8.5h6M9 12h6M9 15.5h3.5" /></svg>;
}

function BellIcon() {
  return <svg className="scheme-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 0 0 4 0" /></svg>;
}

/**
 * The dish, taken apart.
 *
 * This is what a guest gets instead of a plate exploding into its ingredients:
 * a flat photo has no alpha channel, so moving a layer off it does not remove
 * it from the picture underneath, and the "3D split" reads as the dish drawn
 * twice. What does work from the data that exists is the dish coming apart
 * into named components, each carrying the allergens it is responsible for —
 * which is also the thing a guest with an allergy actually wants, because
 * `A · C · F` on the whole bowl does not say whether the egg can be left out.
 *
 * The letters here are never new information: `deconstruct` only ever
 * redistributes what the kitchen already declared, and whatever it cannot
 * place stays visible under its own heading rather than disappearing.
 */
function Deconstruction({ product, language, reduceMotion, showing }: { product: Product; language: CustomerState["language"]; reduceMotion: boolean; showing: boolean }) {
  const { parts, portions, unattributed } = useMemo(() => deconstruct(product), [product]);
  const name = (part: DishPart) => (language === "zh" ? part.zh : language === "en" ? part.en : part.de);
  const second = (part: DishPart) => (language === "de" ? part.zh : part.de);

  if (!parts.length && !portions.length && !unattributed.length) return null;
  return <div className="dish-parts-block">
    <p className="parts-heading">{t(language, "parts")}</p>
    <ol className="dish-parts">{parts.map((part, index) => <m.li className="dish-part" key={`${part.de}-${index}`}
      // The parts come off the dish as the card turns over, not while it
      // is still face up and they cannot be seen.
      initial={reduceMotion ? false : { opacity: 0, y: 10 }}
      animate={showing || reduceMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 10 }}
      transition={{ delay: reduceMotion || !showing ? 0 : 0.14 + index * 0.035, duration: reduceMotion ? 0 : 0.26, ease: EASE }}>
      <span className="part-index">{String(index + 1).padStart(2, "0")}</span>
      <span className="part-name"><b>{name(part)}</b><small>{second(part)}</small></span>
      {part.allergens.length > 0 && <span className="allergen-list part-allergens">{part.allergens.map((code) => <b className="allergen" key={code} title={allergenLabel(code, language)}>{code}</b>)}</span>}
    </m.li>)}</ol>
    {portions.length > 0 && <p className="parts-portion">{t(language, "portionOf")} · {portions.map((part) => name(part)).join(" / ")}</p>}
    {/* When nothing could be attributed, this box would just repeat the
        declared list a few lines further down, so it stays closed. */}
    {unattributed.length > 0 && unattributed.length < product.allergens.length && <p className="parts-loose">
      <span>{t(language, "alsoContains")}</span>
      <span className="allergen-list">{unattributed.map((code) => <b className="allergen" key={code}>{code} {allergenLabel(code, language)}</b>)}</span>
    </p>}
  </div>;
}

/**
 * What a guest could ask for, shown rather than offered.
 *
 * These were once a form: pick a radio, tick a box, see the total change. On
 * a menu nobody orders from, an interactive control that does nothing is
 * worse than no control, so this reads the same data — the modifier groups
 * an admin already configured for the (dormant) ordering flow — as plain
 * text. "加面 +2,50" tells a guest what they can ask the waiter for without
 * pretending a tap here does anything.
 */
/** How many of a group's options the guest has picked. */
function groupCount(group: ModifierGroup, selected: SelectedModifier[]): number {
  return selected.filter((modifier) => group.options.some((option) => option.id === modifier.id)).length;
}

/** The first group whose 必选/最少 floor is not met yet, if any — the server enforces the same. */
function unmetGroup(product: Product, selected: SelectedModifier[]): ModifierGroup | undefined {
  return (product.modifiers ?? []).find((group) => {
    const min = Math.max(0, Math.trunc(Number(group.min) || 0));
    return min > 0 && groupCount(group, selected) < min;
  });
}

function DishOptions({ product, language, selected, onChange }: { product: Product; language: CustomerState["language"]; selected?: SelectedModifier[]; onChange?: (modifiers: SelectedModifier[]) => void }) {
  if (!product.modifiers?.length) return null;
  // The guest may order: the same options, to choose from — one of a "single"
  // group, any of a "multi" one — and the price follows.
  if (selected && onChange) {
    const chosen = new Set(selected.map((modifier) => modifier.id));
    const pick = (groupId: string, option: { id: string; names: Product["names"]; priceCents: number }, single: boolean) => {
      const group = product.modifiers?.find((candidate) => candidate.id === groupId);
      const siblings = new Set(single ? group?.options.map((candidate) => candidate.id) : []);
      const rest = selected.filter((modifier) => modifier.id !== option.id && !siblings.has(modifier.id));
      // 最多: a multi group at its cap ignores a new pick (an already-chosen one still toggles off).
      if (!single && !chosen.has(option.id) && group) {
        const max = Math.max(0, Math.trunc(Number(group.max) || 0));
        if (max > 0 && groupCount(group, selected) >= max) return;
      }
      onChange(chosen.has(option.id) ? rest : [...rest, { id: option.id, name: localized(option.names, language), priceCents: option.priceCents }]);
    };
    return <div className="dish-options choosing" onClick={(event) => event.stopPropagation()}>
      <p className="modifier-heading">{t(language, "customize")}</p>
      {product.modifiers.map((group) => {
        const min = Math.max(0, Math.trunc(Number(group.min) || 0));
        const max = group.selection === "multi" ? Math.max(0, Math.trunc(Number(group.max) || 0)) : 0;
        return <fieldset className="dish-options-group" key={group.id}>
        <legend>{localized(group.names, language)}{min > 0 && <em className="modifier-flag required">{g(language, "modRequired")}</em>}{max > 0 && <em className="modifier-flag">{g(language, "modMax", { n: max })}</em>}</legend>
        {group.options.map((option) => <label key={option.id} className={chosen.has(option.id) ? "on" : ""}>
          <input type={group.selection === "single" ? "radio" : "checkbox"} name={`${product.id}-${group.id}`} checked={chosen.has(option.id)}
            onChange={() => pick(group.id, option, group.selection === "single")} onClick={(event) => {
              // A radio cannot be unticked by itself; a second tap takes the option off.
              if (group.selection === "single" && chosen.has(option.id)) { event.preventDefault(); pick(group.id, option, true); }
            }} />
          <span>{localized(option.names, language)}{option.priceCents > 0 ? ` +${formatPrice(option.priceCents, language)}` : ""}</span>
        </label>)}
      </fieldset>;
      })}
    </div>;
  }
  return <div className="dish-options">
    <p className="modifier-heading">{t(language, "customize")}</p>
    {product.modifiers.map((group) => <p className="dish-options-group" key={group.id}>
      <b>{localized(group.names, language)}</b>
      {group.options.map((option) => <span key={option.id}>
        {localized(option.names, language)}{option.priceCents > 0 ? ` +${formatPrice(option.priceCents, language)}` : ""}
      </span>)}
    </p>)}
  </div>;
}

/** A heart: the guest keeps the dish; signed out, it asks them to sign in first. */
function FavoriteButton({ product, account, language, dispatch }: { product: Product; account: CustomerAccount; language: CustomerState["language"]; dispatch: CustomerDispatch }) {
  const on = account.favorites.includes(product.id);
  return <button type="button" className={`favorite-toggle ${on ? "on" : ""}`} aria-pressed={on}
    aria-label={g(language, on ? "unfavorite" : "favorite")} title={g(language, account.signedIn ? (on ? "unfavorite" : "favorite") : "signInToFavorite")}
    onClick={(event) => {
      event.stopPropagation();
      if (!account.signedIn) {
        dispatch({ type: "toast", message: g(language, "signInToFavorite") });
        dispatch({ type: "sheet", sheet: "account" });
        return;
      }
      void account.toggleFavorite(product.id);
    }}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z" /></svg>
  </button>;
}

function ProductDetail({ product, categoryName, byId, state, dispatch, ordering, account }: { product: Product; categoryName: string; byId: ProductIndex; state: CustomerState; dispatch: CustomerDispatch; ordering: OrderingState; account: CustomerAccount | null }) {
  const reduceMotion = useReducedMotion();
  const seconds = (value: number) => (reduceMotion ? 0 : value);
  const optionsCents = state.detailModifiers.reduce((sum, modifier) => sum + modifier.priceCents, 0);
  const lineCents = (product.priceCents + optionsCents) * state.detailQuantity;
  // 必选: an order the server would reject (a required group left unpicked) is stopped here first.
  const soldOut = isDishSoldOut(product);
  const missing = ordering.open ? unmetGroup(product, state.detailModifiers) : undefined;
  function addToCart(event: React.MouseEvent) {
    event.stopPropagation();
    if (soldOut) return;
    if (missing) { dispatch({ type: "toast", message: g(state.language, "modComplete", { name: localized(missing.names, state.language) }) }); return; }
    dispatch({ type: "add-to-cart", productId: product.id, quantity: state.detailQuantity, modifiers: state.detailModifiers });
    dispatch({ type: "toast", message: g(state.language, "added", { name: productName(product, state.language) }) });
    dispatch({ type: "close-product" });
  }

  // Escape closes the dish, as it closes a sheet — unless a sheet is open over
  // it (signing in to keep a favourite), which then closes first on its own.
  const sheetOpen = Boolean(state.sheet);
  useEffect(() => {
    if (sheetOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") dispatch({ type: "close-product" }); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen, dispatch]);

  return <m.div id="dishOverlay" className="dish-overlay open" aria-hidden="false"
    initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    transition={{ duration: seconds(DURATION.backdrop), ease: EASE }}
    onClick={(event) => {
      if (event.target === event.currentTarget) dispatch({ type: "close-product" });
    }}>
    {/* Rises toward the guest, tilted back a few degrees, and settles flat. */}
    <m.div className="dish-detail-card" data-detail-id={product.id}
      initial={reduceMotion ? false : { opacity: 0, y: 26, scale: 0.93 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 14, scale: 0.96 }}
      transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 360, damping: 28, mass: 0.85 }}>
      <button className="detail-close" aria-label={t(state.language, "close")} onClick={() => dispatch({ type: "close-product" })}>×</button>
      <div className={`detail-flip-inner ${state.productFlipped ? "flipped" : ""}`}>
        <section className="detail-face detail-front" aria-label={t(state.language, "flip")} onClick={() => dispatch({ type: "toggle-product-flip" })}>
          <div className="detail-heading">
            <span className="number">{product.sku}</span><span className="cat">{categoryName}</span>
            <h3>{productName(product, state.language)}</h3>{secondaryName(product, state.language) && <p>{secondaryName(product, state.language)}</p>}
          </div>
          <div className="detail-scroll">
            {/* The photo takes the whole width. The description is on the
                back with the rest of the facts, and so is the photo credit. */}
            <figure className="feature-media"><DishPicture product={product} byId={byId} language={state.language} />
              {account && <FavoriteButton product={product} account={account} language={state.language} dispatch={dispatch} />}
            </figure>
            {ordering.open
              ? <DishOptions product={product} language={state.language} selected={state.detailModifiers} onChange={(modifiers) => dispatch({ type: "detail-modifiers", modifiers })} />
              : <DishOptions product={product} language={state.language} />}
            <SetList product={product} byId={byId} language={state.language} />
            {facts(product).length > 0 && <div className="meta">{facts(product).map((fact) => <span key={fact}>{fact}</span>)}</div>}
            <p className="detail-flip-cue"><span>{t(state.language, "flipHint")}</span> <span aria-hidden="true">↻</span></p>
          </div>
          <div className="detail-buy">
            <div className="buyline"><span className="buy-price"><strong>{formatPrice(ordering.open ? product.priceCents + optionsCents : product.priceCents, state.language)}</strong><FewLeft product={product} language={state.language} /></span>
              {ordering.open && !soldOut && <div className="qty" role="group" onClick={(event) => event.stopPropagation()}>
                <button type="button" aria-label="−" onClick={() => dispatch({ type: "detail-quantity", quantity: state.detailQuantity - 1 })}>−</button>
                <span>{state.detailQuantity}</span>
                <button type="button" aria-label="+" disabled={product.leftToday != null && state.detailQuantity >= product.leftToday} onClick={() => dispatch({ type: "detail-quantity", quantity: state.detailQuantity + 1 })}>+</button>
              </div>}
            </div>
            {ordering.open && <button type="button" className="primary add-to-cart" disabled={soldOut} aria-disabled={soldOut || Boolean(missing)} data-blocked={!soldOut && missing ? "true" : undefined} onClick={addToCart}>{soldOut ? t(state.language, "soldOutToday") : missing ? g(state.language, "modComplete", { name: localized(missing.names, state.language) }) : `${g(state.language, "addToCart")} · ${formatPrice(lineCents, state.language)}`}</button>}
          </div>
        </section>
        <section className="detail-face detail-back" aria-label={t(state.language, "detailRegion")} onClick={() => dispatch({ type: "toggle-product-flip" })}>
          <button className="flip-back" onClick={(event) => { event.stopPropagation(); dispatch({ type: "toggle-product-flip" }); }}>{t(state.language, "back")}</button>
          <div><small>{product.sku} · {t(state.language, "breakdown")}</small><h3>{productName(product, state.language)}</h3><p>{product.description}</p></div>
          <div className="detail-back-scroll" tabIndex={0} onClick={(event) => event.stopPropagation()}>
            {/* A set is taken apart into its dishes; a dish into its ingredients. */}
            {isSet(product)
              ? <SetList product={product} byId={byId} language={state.language} />
              : <Deconstruction product={product} language={state.language} reduceMotion={Boolean(reduceMotion)} showing={state.productFlipped} />}
            <dl>
              {/* The declared list stays whole and stays first among the facts:
                  it is the legal statement, and the breakdown above only
                  explains it. */}
              <div><dt>{t(state.language, "allergens")}</dt><dd>{product.allergens.length
                ? <span className="allergen-list">{product.allergens.map((code) => <b className="allergen" key={code} title={allergenLabel(code, state.language)}>{code} {allergenLabel(code, state.language)}</b>)}</span>
                : "—"}</dd></div>
              {product.details.time && <div><dt>{t(state.language, "time")}</dt><dd>{product.details.time}</dd></div>}
              {(product.details.people || product.details.level) && <div><dt>{t(state.language, "portion")}</dt><dd>{[product.details.people, product.details.level].filter(Boolean).join(" · ")}</dd></div>}
              {product.media[0]?.credit && <div className="photo-credit-row"><dt>{t(state.language, "photo")}</dt><dd className="photo-credit">{product.media[0].credit}</dd></div>}
            </dl>
          </div>
        </section>
      </div>
    </m.div>
  </m.div>;
}

/**
 * The promotions page: set menus and signature dishes, first in the menu and
 * unlike the rest of it.
 *
 * One markup for all ten designs the owner can pick from; each design is a
 * CSS block in styles.css under `.featured-page[data-template="…"]`, so a new
 * design never touches this component. That is why a few things are written
 * twice — the name on the photo and in the text, the price in the caption and
 * in the footer: every design shows the one that suits it and hides the other.
 * Elegance by depth and restraint — a darker room, pearl type, fine lines —
 * and not by gold, which the palette rules out on purpose.
 */
function FeaturedPage({ title, eyebrow, template, products, byId, language, onOpen }: { title: string; eyebrow: string; template: FeaturedTemplateId; products: Product[]; byId: ProductIndex; language: CustomerState["language"]; onOpen: (id: string) => void }) {
  return <div className="featured-page" data-template={template}>
    <header className="featured-hero">
      <p className="featured-eyebrow">✦ {eyebrow} ✦</p>
      <h2>{title}</h2>
      <p className="featured-rule" aria-hidden="true"><i /></p>
    </header>
    <div className="featured-grid">{products.map((product, index) => {
      const number = String(index + 1).padStart(2, "0");
      const name = productName(product, language);
      const second = secondaryName(product, language);
      const price = formatPrice(product.priceCents, language);
      return <article key={product.id} className="featured-card" data-id={product.id} style={{ "--row": Math.min(index, 11) } as React.CSSProperties} role="button" tabIndex={0}
        onClick={() => onOpen(product.id)}
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(product.id); } }}>
        <div className="featured-photo">
          <DishPicture product={product} byId={byId} language={language} />
          <div className="featured-caption">
            <span className="featured-number">{number}</span>
            <h3>{name}</h3>
            <span className="featured-caption-price">{price}</span>
          </div>
        </div>
        <div className="featured-body">
          <span className="featured-number featured-body-number">{number}</span>
          <h3 className="featured-name">{name}</h3>
          {second && <p className="featured-second">{second}</p>}
          {product.description && <p className="featured-description">{product.description}</p>}
          <SetList product={product} byId={byId} language={language} />
          <div className="featured-foot">
            <span className="featured-view">{t(language, "featuredView")} →</span>
            <i className="featured-leader" aria-hidden="true" />
            <strong className="featured-price">{price}</strong>
          </div>
        </div>
      </article>;
    })}</div>
  </div>;
}

export function CatalogScreen({ state, dispatch, products, catalog = products, languages, title, showTableNumber, scheme, onToggleScheme, onAdminTap, featured, navPinned = [], navLabels = {}, ordering, account, cart, reservations = false }: Props) {
  // How many of each dish are in the cart already, on its "+" in the list: the row says what the tap did.
  const inCart = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of Object.values(state.cart)) counts.set(entry.productId, (counts.get(entry.productId) ?? 0) + entry.quantity);
    return counts;
  }, [state.cart]);
  const query = state.query.trim().toLowerCase();
  // A search looks through the whole menu, whatever page it was typed on.
  const onFeatured = Boolean(featured) && state.category === FEATURED_PAGE && !query;
  // Set menus have a page of their own and stay out of "all" and the
  // categories, so a guest looking for a dish does not wade through bundles.
  const byId = useMemo<ProductIndex>(() => new Map(catalog.map((product) => [product.id, product])), [catalog]);
  const sets = useMemo(() => products.filter(isSet), [products]);
  const dishes = useMemo(() => products.filter((product) => !isSet(product)), [products]);
  const onSets = sets.length > 0 && state.category === SETS_PAGE && !query;
  // The guest's favourites, sets among them, in the order they were kept.
  const favoriteIds = account?.signedIn ? account.favorites : [];
  const favorites = useMemo(() => favoriteIds.flatMap((id) => products.find((product) => product.id === id) ?? []), [favoriteIds, products]);
  const onFavorites = favorites.length > 0 && state.category === FAVORITES_PAGE && !query;
  // A search looks through everything, sets included; a page shows its own.
  const visible = (query ? products : onFavorites ? favorites : dishes).filter((product) => {
    const categoryMatch = query || onFavorites || state.category === "ALLE" || state.category === FEATURED_PAGE || state.category === SETS_PAGE
      || (state.category === DRINKS_PAGE ? product.kind === "drink" : product.category === state.category);
    const candidates = [product.sku, product.names.zh, product.names.de, product.names.en, product.category, defaultCategoryLabel(product.category, state.language), ...Object.values(navLabels[product.category] ?? {})];
    const text = candidates.join(" ").toLowerCase();
    return categoryMatch && (!query || text.includes(query) || matchesTextOrPinyin(query, candidates));
  });
  // The owner's three first, the rest in their usual order: the promotions
  // page, the set menus, everything, then the categories.
  // The drinks' categories are one page between them, where the first of them was.
  const drinkCategories = useMemo(() => new Set(dishes.filter((product) => product.kind === "drink").map((product) => product.category)), [dishes]);
  const ordered = orderNavTabs([...(featured ? [FEATURED_PAGE] : []), ...(sets.length ? [SETS_PAGE] : []), "ALLE", ...drinkTabs([...new Set(dishes.map((product) => product.category))], drinkCategories)], navPinned);
  // The guest's own page goes just before everything, whatever the owner pinned.
  const categories = favorites.length ? [...ordered.slice(0, ordered.indexOf("ALLE")), FAVORITES_PAGE, ...ordered.slice(ordered.indexOf("ALLE"))] : ordered;
  const activeProduct = state.activeProductId ? byId.get(state.activeProductId) : undefined;
  const table = assignedTableNo();
  const reduceMotion = useReducedMotion();

  // Every category is a page, in chip order. A search is one page of its own.
  const pageIndex = Math.max(0, categories.indexOf(state.category));
  const paging = !query && categories.length > 1;
  const nextPage = paging ? categories[pageIndex + 1] : undefined;
  const prevPage = paging && pageIndex > 0 ? categories[pageIndex - 1] : undefined;
  const featuredHeading = navLabels[FEATURED_PAGE]?.[state.language]
    || (featured?.title && (state.language === "zh" || (featured.title !== "今日推荐" && featured.title !== "精选推荐"))
      ? featured.title
      : t(state.language, "featuredDefault"));
  const pageName = (category: string) => (category === FEATURED_PAGE
    ? `✦ ${featuredHeading}`
    : category === FAVORITES_PAGE ? g(state.language, "favoritesPage")
    : navLabels[category]?.[state.language]
      || (category === SETS_PAGE ? t(state.language, "setsPage") : category === DRINKS_PAGE ? t(state.language, "drinksPage") : category === "ALLE" ? t(state.language, "allCategories") : defaultCategoryLabel(category, state.language)));

  // A guest's first look this visit is the menu's first tab: the one the
  // owner put first, or the promotions page when they chose none and there
  // is one; otherwise everything, as it opens. Once per session: after that
  // the menu stays where they left it.
  const firstTab = navPinned.length || featured ? categories[0] : "ALLE";
  useEffect(() => {
    if (!firstTab || firstTab === "ALLE") return;
    try {
      if (sessionStorage.getItem("zy_first_look")) return;
      sessionStorage.setItem("zy_first_look", "1");
    } catch { /* storage refused: show it anyway, once per load */ }
    if (state.category === "ALLE") dispatch({ type: "category", category: firstTab });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstTab]);
  // Switched off while a guest was on it: back to everything.
  useEffect(() => {
    if (!categories.includes(state.category)) dispatch({ type: "category", category: "ALLE" });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories.join("|"), state.category, dispatch]);

  const [elder, toggleElder] = useElderMode();
  const stackRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLElement>(null);
  // How the last turn went. `direction` is the side the new page comes in
  // from. `atEnd` is set only by pulling back past the top of a page: that
  // guest was reading upwards, so they land at the bottom of the page before,
  // where they left it. A chip or a button always opens a page at its top —
  // a page picked by name is read from its first line.
  const turn = useRef<{ direction: -1 | 0 | 1; atEnd: boolean }>({ direction: 0, atEnd: false });

  function turnTo(category: string, atEnd = false) {
    const target = categories.indexOf(category);
    turn.current.direction = target > pageIndex ? 1 : target < pageIndex ? -1 : 0;
    turn.current.atEnd = atEnd;
    // Landing at the end needs the whole page there to land on.
    if (atEnd) setRows({ key: `${category}|${query}`, limit: Number.POSITIVE_INFINITY });
    if (category !== state.category) dispatch({ type: "category", category });
  }

  const pageKey = `${state.category}|${query}`;
  // The page the menu opens on comes whole: nothing turns in, so there is no
  // animation to keep light, and a fling straight away must never meet an
  // empty end. Only a page turned to starts with a screenful.
  const [rows, setRows] = useState({ key: pageKey, limit: Number.POSITIVE_INFINITY });
  const rowLimit = rows.key === pageKey ? rows.limit : FIRST_ROWS;
  // The promotions and set menus pages show cards, not these rows: nothing to build.
  const complete = rowLimit >= visible.length || onFeatured || onSets;
  useEffect(() => {
    if (complete) return;
    // The rest once the page has turned, as a transition: React builds it in
    // slices between frames, so a tap or a scroll still goes first. A timer,
    // not animation frames — those are held back in a tab not on screen, and
    // the rows must still arrive. Or at once, when the guest starts
    // scrolling before that: a fling must not run into the end of the first
    // screenful and see the rest pop in under it.
    const rest = () => startTransition(() => setRows({ key: pageKey, limit: Number.POSITIVE_INFINITY }));
    const timer = window.setTimeout(rest, reduceMotion ? 0 : DURATION.page * 1000);
    const stack = stackRef.current;
    // Not the turn's own return to the top of the page: a scroll by the guest.
    const onScroll = () => { if (stack && stack.scrollTop > 0) rest(); };
    stack?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(timer);
      stack?.removeEventListener("scroll", onScroll);
    };
  }, [pageKey, complete, reduceMotion]);

  // Back to the top in one tap, from the menu's bottom-right corner, as soon
  // as the guest is most of a screen down the page, and there it stays until
  // they are back at the top. Watched on the list's own scroller — the
  // header and the category bar never scroll, so they need no help.
  const [farDown, setFarDown] = useState(false);
  const firstPage = useRef(true);
  useEffect(() => { firstPage.current = false; }, []);
  useEffect(() => {
    const stack = stackRef.current;
    if (!stack) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setFarDown(stack.scrollTop > stack.clientHeight * 0.8);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(check); };
    stack.addEventListener("scroll", onScroll, { passive: true });
    check();
    return () => { stack.removeEventListener("scroll", onScroll); cancelAnimationFrame(frame); };
  }, []);

  usePageTurn({
    scroller: stackRef,
    sheet: sheetRef,
    // On to the next page only from the real end of this one, every row in.
    canTurn: (direction: TurnDirection) => Boolean(direction === "next" ? nextPage && complete : prevPage),
    onTurn: (direction: TurnDirection) => {
      const target = direction === "next" ? nextPage : prevPage;
      if (target) turnTo(target, direction === "prev");
    }
  });

  useLayoutEffect(() => {
    const stack = stackRef.current;
    if (stack) stack.scrollTop = turn.current.atEnd ? stack.scrollHeight : 0;
    turn.current.atEnd = false;
    // The chip for the page on screen stays in view as the pages turn.
    const chip = chipsRef.current?.querySelector<HTMLElement>(".chip.on");
    chip?.scrollIntoView?.({ inline: "center", block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }, [state.category, reduceMotion]);

  // The new page swings in like a leaf of a book hinged at its top edge,
  // from below for the next page and from above for the previous one.
  // Not on the first page the menu opens on: fading in the list a guest came
  // (or reloaded) to read left a ghost of every row over the next half second.
  const enter = firstPage.current || reduceMotion || turn.current.direction === 0
    ? false
    : { opacity: 0.35, y: 22 * turn.current.direction };

  return <section id="menu" className={`screen menu active ${activeProduct ? "detail-open" : ""} ${onFeatured || onSets ? "on-featured" : ""} ${state.searchOpen ? "search-open" : ""}`} data-featured-template={onFeatured ? featured?.template : onSets ? "framed" : undefined}>
    <header className="topbar">
      <button id="searchBtn" className="icon-btn" aria-label={t(state.language, "search")} onClick={() => dispatch({ type: "toggle-search" })}><SearchIcon /></button>
      {/* The hidden way into the admin console: seven taps within four
          seconds. On the web it opens admin.html, which asks for the password;
          in the Android kiosk shell it asks for the kiosk PIN first. */}
      <div className="title" role="button" tabIndex={0} onClick={() => void onAdminTap()} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") void onAdminTap(); }}>
        <FitTitle text={title} />{showTableNumber && table && <small>{t(state.language, "tableLabel").replace("{table}", table)}</small>}
      </div>
      <div className="topbar-end">
        {/* A flag per language the restaurant switched on, and none when there
            is only one: there would be nothing to switch to. */}
        {languages.length > 1 && <div className="flags" role="group" aria-label={t(state.language, "language")}>{languages.map((language) => <button
          key={language}
          className={`flag ${state.language === language ? "on" : ""}`}
          aria-label={LANGUAGE_INFO[language].name}
          aria-pressed={state.language === language}
          onClick={() => dispatch({ type: "language", language })}
        ><img src={LANGUAGE_INFO[language].flag} alt="" /></button>)}</div>}
        <button
          className="icon-btn scheme-toggle"
          aria-label={t(state.language, scheme === "dark" ? "lightMode" : "darkMode")}
          onClick={onToggleScheme}
        >{scheme === "dark" ? <SunIcon /> : <MoonIcon />}</button>
        {/* Booking a table, for a guest reading the menu away from one: a glass panel over the menu. */}
        {reservations && !table && <button type="button" id="bookBtn" className="icon-btn guest-toggle" aria-label={g(state.language, "bookTable")} title={g(state.language, "bookTable")} onClick={() => dispatch({ type: "sheet", sheet: "booking" })}><CalendarIcon /></button>}
        {/* Keep My Orders reachable whenever this phone placed an order, even with accounts enabled. */}
        {state.placed.length > 0 && <button id="ordersBtn" className="icon-btn guest-toggle" aria-label={g(state.language, "myOrders")} title={g(state.language, "myOrders")} onClick={() => dispatch({ type: "sheet", sheet: "orders" })}><ReceiptIcon /></button>}
        {account && <button id="accountBtn" className={`icon-btn guest-toggle ${account.signedIn ? "on" : ""}`} aria-label={g(state.language, "account")} onClick={() => dispatch({ type: "sheet", sheet: "account" })}><PersonIcon /></button>}
      </div>
    </header>
    <div id="searchBox" className={`search-box ${state.searchOpen ? "open" : ""}`}>
      <input id="searchInput" value={state.query} onChange={(event) => dispatch({ type: "query", query: event.target.value })} placeholder={t(state.language, "searchPlaceholder")} autoFocus={state.searchOpen} />
      <button id="clearSearch" onClick={() => dispatch({ type: "query", query: "" })}>{t(state.language, "clear")}</button>
    </div>
    <div className="chips-row">
      <nav id="chips" ref={chipsRef} className="chips">
        {categories.map((category) => <button key={category} className={`chip ${category === FEATURED_PAGE ? "chip-featured" : ""} ${category === SETS_PAGE ? "chip-sets" : ""} ${state.category === category ? "on" : ""}`} aria-pressed={state.category === category} onClick={() => turnTo(category)}>{pageName(category)}</button>)}
      </nav>
      {/* Large text: one more control on the categories' row — "Aa" with its word, set off from the categories, at the row's end. The name is fixed ("Large text"); on/off is aria-pressed's to say. */}
      <button type="button" id="elderToggle" className={`elder-pill elder-pill-compact ${elder ? "on" : ""}`} aria-pressed={elder} aria-label={t(state.language, "elderMode")} title={elder ? t(state.language, "standardMode") : t(state.language, "elderMode")} onClick={toggleElder}><span aria-hidden="true">Aa</span> <small aria-hidden="true">{t(state.language, "elderShort")}</small></button>
    </div>
    <div className="festive-garland" aria-hidden="true" />
    {/* Behind an open dish the list only shows through, dimmed: out of reach of taps, the keyboard and screen readers. */}
    <div id="stack" ref={stackRef} className="stack" inert={Boolean(activeProduct)}>
      <div ref={sheetRef} className="page-sheet">
        {prevPage && <p className="page-hint page-hint-prev" aria-hidden="true"><i /><span className="page-hint-idle">↑ {t(state.language, "prevPage")} · {pageName(prevPage)}</span><span className="page-hint-armed">{t(state.language, "releaseToTurn")} · {pageName(prevPage)}</span></p>}
        <m.div key={`${state.category}|${query}`} className={`stack-page ${turn.current.direction ? "turned" : ""}`}
          initial={enter}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: reduceMotion ? 0 : DURATION.page, ease: EASE }}>
          {onFeatured && featured ? <FeaturedPage title={featuredHeading} eyebrow={t(state.language, "featuredEyebrow")} template={featured.template} products={featured.products} byId={byId} language={state.language} onOpen={(productId) => dispatch({ type: "open-product", productId })} />
            : onSets ? <FeaturedPage title={t(state.language, "setsPage")} eyebrow={t(state.language, "setsEyebrow")} template="framed" products={sets} byId={byId} language={state.language} onOpen={(productId) => dispatch({ type: "open-product", productId })} />
            : visible.length ? visible.slice(0, rowLimit).map((product, index, shownRows) => {
              const showDivider = (state.category === "ALLE" || Boolean(query)) && !onFavorites && (index === 0 || shownRows[index - 1]?.category !== product.category);
              const plainKey = cartKey(product.id, []);
              const plainCount = state.cart[plainKey]?.quantity ?? 0;
              const soldOut = isDishSoldOut(product);
              const atLimit = soldOut || (product.leftToday != null && (inCart.get(product.id) ?? 0) >= product.leftToday);
              const quickAddButton = ordering.open && !soldOut && <button type="button" className="quick-add" disabled={atLimit} aria-label={`${g(state.language, "addToCart")}: ${productName(product, state.language)}`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (atLimit) return;
                  // A 必选 group can't be answered from the list, so open the card to choose.
                  if (unmetGroup(product, [])) { dispatch({ type: "open-product", productId: product.id }); return; }
                  flyToCart(event.currentTarget);
                  dispatch({ type: "add-to-cart", productId: product.id, quantity: 1, modifiers: [] });
                  dispatch({ type: "toast", message: g(state.language, "added", { name: productName(product, state.language) }) });
                }}>+{inCart.get(product.id) ? <b className="quick-add-count" aria-hidden="true">{inCart.get(product.id)}</b> : null}</button>;
              const level = product.details.level?.trim();
              return <Fragment key={product.id}>
                {showDivider && <div className="cat-divider"><span>{pageName(product.category)}</span></div>}
                <article className={`dish-card ${product.id === state.activeProductId ? "selected" : ""}`} data-id={product.id} style={index < 12 ? { "--row": index } as React.CSSProperties : undefined} onClick={() => dispatch({ type: "open-product", productId: product.id })}>
                  <div className="summary">
                    <DishPicture product={product} byId={byId} language={state.language} size="thumb" />
                    {/* The code sits on its own small line above the name: drink
                        codes like BEER-NONALC are far wider than R1, and in a
                        column of their own they ran into the name. */}
                    <div className="row-text">
                      <span className="number">{product.sku}</span>
                      <h3>{productName(product, state.language)}</h3>
                      {secondaryName(product, state.language) && <p>{secondaryName(product, state.language)}</p>}
                      {(level || soldOut || (product.leftToday !== undefined && product.leftToday !== null && product.leftToday > 0 && product.leftToday <= FEW_LEFT)) && <div className="row-tags">
                        {level && <span className="row-tag">{level}</span>}
                        <FewLeft product={product} language={state.language} />
                      </div>}
                    </div>
                    {/* A menu without prices sends a guest into every dish to find one. */}
                    <span className="row-price">{formatPrice(product.priceCents, state.language)}</span>
                    {/* One tap from the list to the cart; options are chosen on the card. */}
                    {ordering.open && (plainCount > 0 && !unmetGroup(product, [])
                      ? <div className="quick-actions" onClick={(event) => event.stopPropagation()}>
                        {quickAddButton}
                        <button type="button" className="quick-sub" aria-label="−" onClick={() => dispatch({ type: "cart-quantity", key: plainKey, quantity: plainCount - 1 })}>−</button>
                      </div>
                      : quickAddButton)}
                  </div>
                </article>
              </Fragment>;
            }) : query && products.length
            // A search that found nothing says what was looked for and offers the way back.
            ? <div className="empty search-empty">
              <strong>{t(state.language, "noResults").replace("{query}", () => state.query.trim())}</strong>
              <span>{t(state.language, "noResultsHint")}</span>
              <button type="button" className="secondary" onClick={() => { if (state.searchOpen) dispatch({ type: "toggle-search" }); else dispatch({ type: "query", query: "" }); }}>{t(state.language, "showAll")}</button>
            </div>
            : <div className="empty">{t(state.language, products.length ? "empty" : "unavailable")}</div>}
          {nextPage && complete && <button type="button" className="page-next" onClick={() => turnTo(nextPage)}>
            <i className="page-next-progress" aria-hidden="true" />
            <span className="page-next-label"><b>{t(state.language, "nextPage")} · {pageName(nextPage)}</b><small className="page-hint-idle">{t(state.language, "pullForNext")}</small><small className="page-hint-armed">{t(state.language, "releaseToTurn")}</small></span>
            <span className="page-next-arrow" aria-hidden="true">→</span>
          </button>}
          {paging && !nextPage && complete && visible.length > 0 && <p className="page-end">{t(state.language, "endOfMenu")}</p>}
        </m.div>
      </div>
    </div>
    <InstallOffer language={state.language} />
    {/* Outside the list: the list is transformed while a page turns, and a
        fixed button inside it would move with the page. */}
    {ordering.open && cart.count > 0 && !activeProduct && <button type="button" id="cartBar" className="cartbar" onClick={() => dispatch({ type: "sheet", sheet: "cart" })}>
      <b><RollingNumber text={String(cart.count)} value={cart.count} /></b><span>{g(state.language, "cart")}</span><em><RollingNumber text={formatPrice(cart.totalCents, state.language)} value={cart.totalCents} /></em>
      <svg className="cartbar-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5.5 15.5 12 9 18.5" /></svg>
    </button>}
    {/* Calling a waiter to the table this phone scanned: a compact pill in the
        bottom-right corner, stepping above "back to top" and the cart bar. */}
    {table && !activeProduct && <button type="button" id="callBtn" className={`call-waiter ${ordering.open && cart.count > 0 ? "above-cart" : ""} ${farDown ? "above-top" : ""}`}
      aria-label={g(state.language, "callButton")} title={g(state.language, "callButton")}
      onClick={() => dispatch({ type: "sheet", sheet: "service" })}><BellIcon /><span>{g(state.language, "callPill")}</span></button>}
    <button
      type="button"
      className={`to-top ${farDown && !activeProduct ? "on" : ""} ${ordering.open && cart.count > 0 ? "above-cart" : ""}`}
      aria-label={t(state.language, "backToTop")}
      title={t(state.language, "backToTop")}
      aria-hidden={!farDown || Boolean(activeProduct)}
      tabIndex={farDown && !activeProduct ? 0 : -1}
      onClick={() => stackRef.current?.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" })}
    ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg></button>
    <AnimatePresence>{activeProduct && <ProductDetail key={activeProduct.id} product={activeProduct} categoryName={pageName(activeProduct.category)} byId={byId} state={state} dispatch={dispatch} ordering={ordering} account={account} />}</AnimatePresence>
  </section>;
}
