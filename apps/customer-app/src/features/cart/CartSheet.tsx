import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiMenuSettings, GuestChannel, GuestOrderCommand } from "@zhaoyun/contracts";
import { ApiError } from "@zhaoyun/api-client";
import type { Product } from "@zhaoyun/domain";
import { restaurantApi } from "../../app/api";
import { orderItems, summarize } from "../../app/cart";
import { g, refusal } from "../../app/guest-i18n";
import { formatPrice, productName, t } from "../../app/i18n";
import type { CustomerDispatch, CustomerState } from "../../app/model";
import { markReturnToCart } from "../../app/returnToCart";
import { newRequestId } from "../../app/ordering";
import type { OrderingState } from "../../app/ordering";
import { clearTableIdentity } from "../../app/table";
import { Sheet } from "../../components/Sheet";
import type { CustomerAccount } from "../account/useCustomer";

const CART_META_KEY = "zy_cart_meta";
function readCartMeta(): { note: string; channel: GuestChannel | null } {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(CART_META_KEY) ?? "null") as { note?: unknown; channel?: unknown } | null;
    return {
      note: typeof parsed?.note === "string" ? parsed.note : "",
      channel: parsed?.channel === "dine-in" || parsed?.channel === "pickup" ? parsed.channel : null
    };
  } catch { return { note: "", channel: null }; }
}
function saveCartMeta(note: string, channel: GuestChannel | null) {
  try { sessionStorage.setItem(CART_META_KEY, JSON.stringify({ note, channel })); } catch { /* private mode */ }
}

interface Props {
  state: CustomerState;
  dispatch: CustomerDispatch;
  products: Product[];
  ordering: OrderingState;
  loyalty: ApiMenuSettings["loyalty"];
  account: CustomerAccount;
  /** Drinks to offer while the cart has none (the owner's picks or the best sellers). */
  suggestions: string[];
}

/**
 * The cart, and the order it becomes: at the table this phone scanned, or
 * for pickup (signed in). Straight to the kitchen when the server takes it;
 * when it does not, the guest is told why and what to do, and the cart stays.
 */
export function CartSheet({ state, dispatch, products, ordering, loyalty, account, suggestions }: Props) {
  const language = state.language;
  const queryClient = useQueryClient();
  const rewardPoints = new Map((loyalty?.rewards ?? []).map((reward) => [reward.productId, reward.points]));
  const summary = summarize(state.cart, products, rewardPoints);
  const channels: GuestChannel[] = [...(ordering.table ? ["dine-in" as const] : []), ...(ordering.pickup ? ["pickup" as const] : [])];
  const [chosen, setChosen] = useState<GuestChannel | null>(() => readCartMeta().channel);
  const channel = chosen && channels.includes(chosen) ? chosen : channels[0] ?? null;
  // At the table: whether a waiter has opened it yet (开台), said before the cart is sent, not after.
  const tableOrdering = useQuery({
    queryKey: ["table-ordering", ordering.table],
    enabled: channel === "dine-in" && ordering.open && Boolean(ordering.table),
    queryFn: () => restaurantApi.tableOrdering(ordering.table!),
    refetchInterval: 15_000,
    retry: false
  });
  // A drink offered only while there is none in the cart, and only what can be ordered now.
  const hasDrink = summary.lines.some(({ product }) => product.kind === "drink");
  const productById = new Map(products.map((product) => [product.id, product]));
  const canSuggest = (p: Product | undefined): p is Product => Boolean(p && p.available !== false && (p.leftToday === null || p.leftToday === undefined || p.leftToday > 0));
  const offered = ordering.open && !hasDrink ? suggestions.flatMap((id) => { const p = productById.get(id); return canSuggest(p) ? [p] : []; }).slice(0, 3) : [];
  const [note, setNote] = useState(() => readCartMeta().note);
  const [noteOpen, setNoteOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One id per cart as sent: a retry after a lost answer is the same order, never a second one.
  const attempt = useRef<{ key: string; id: string } | null>(null);

  const tooMany = summary.count > ordering.maxItems;
  const tooDear = summary.totalCents > ordering.maxOrderCents;
  // Only evaluate point shortage once signed in, otherwise guests tapping Sign in with a reward item get deadlocked.
  const shortOfPoints = account.signedIn && summary.points > (account.customer?.points ?? 0);
  const needsAccount = !account.signedIn;
  const blocked = !ordering.open || !channel || !summary.lines.length || tooMany || tooDear || shortOfPoints;

  async function submit() {
    if (blocked || busy || !channel) return;
    if (needsAccount) {
      saveCartMeta(note, channel);
      markReturnToCart();
      dispatch({ type: "sheet", sheet: "account" });
      return;
    }
    const items = orderItems(state.cart);
    const key = JSON.stringify({ channel, table: ordering.table, note, items });
    if (attempt.current?.key !== key) attempt.current = { key, id: newRequestId() };
    const command: GuestOrderCommand = {
      clientRequestId: attempt.current.id,
      channel,
      ...(channel === "dine-in" && ordering.table ? { table: ordering.table } : {}),
      note: note.trim(),
      payment: "in-store",
      items
    };
    setBusy(true);
    setError("");
    try {
      const { order, approval } = await restaurantApi.placeOrder(command);
      attempt.current = null;
      setNote("");
      saveCartMeta("", null);
      if (approval) {
        // A large order: a waiter lets it through first. It is not in the kitchen yet, and the phone says so.
        dispatch({ type: "order-awaiting", approval });
        dispatch({ type: "toast", message: g(language, "awaitingToast") });
      } else if (order) {
        dispatch({ type: "order-placed", order, channel });
        dispatch({ type: "toast", message: g(language, "orderPlaced") });
      }
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      account.refresh();
    } catch (failure) {
      if (!(failure instanceof ApiError)) {
        setError(g(language, "offline"));
      } else {
        if (failure.code === "SIGN_IN_REQUIRED") { saveCartMeta(note, channel); markReturnToCart(); dispatch({ type: "sheet", sheet: "account" }); }
        if (failure.code === "TABLE_NOT_OPEN" || failure.code === "TABLE_RESERVED") void tableOrdering.refetch();
        if (failure.code === "SOLD_OUT") void queryClient.invalidateQueries({ queryKey: ["catalog"] });
        // A dish counted out for today (每日限量) is named, with how many there still are.
        const sku = typeof failure.details?.sku === "string" ? failure.details.sku : "";
        const soldOut = failure.code === "SOLD_OUT" && sku ? products.find((product) => product.sku === sku) : undefined;
        const dish = soldOut ? productName(soldOut, language) : sku;
        setError(refusal(language, failure.code, { seconds: failure.retryAfter ?? 60, dish, left: Number(failure.details?.left ?? 0) }) ?? g(language, "failed", { message: failure.message }));
        // A refusal is final for this cart as sent: a changed one is a new order.
        attempt.current = null;
      }
    } finally {
      setBusy(false);
    }
  }


  const orderFooter = summary.lines.length ? <>
    <div className="total"><span>{g(language, "total")}</span><b>{formatPrice(summary.totalCents, language)}</b></div>
    {(tooMany || tooDear) && <p className="cart-error" role="alert">{refusal(language, "ORDER_TOO_LARGE")}</p>}
    {!ordering.open && ordering.closed && <p className="cart-error" role="alert">{g(language, "closedNow")}</p>}
    {error && <p className="cart-error" role="alert">{error}</p>}
    <button id="placeOrder" type="button" className="primary" disabled={blocked || busy} onClick={() => void submit()}>
      {busy ? g(language, "placing") : needsAccount ? g(language, "signIn") : `${g(language, "placeOrder")} · ${formatPrice(summary.totalCents, language)}`}
    </button>
  </> : null;

  return <Sheet id="cartSheet" title={g(language, "cart")} closeLabel={t(language, "close")} onClose={() => dispatch({ type: "sheet", sheet: null })} footer={orderFooter}>
    {tableOrdering.data?.reserved
      ? <p className="cart-hint table-reserved" id="tableReserved" role="status">{g(language, "tableReserved", { time: tableOrdering.data.reserved.time })}</p>
      : tableOrdering.data?.checkedIn
        ? <p className="cart-hint table-checked-in" id="tableCheckedIn" role="status">{g(language, "tableCheckedIn")}</p>
        : tableOrdering.data?.open === false && <p className="cart-hint table-not-open" id="tableNotOpen" role="status">{g(language, "tableNotOpenYet")}</p>}
    {!summary.lines.length ? <p className="sheet-empty">{g(language, "cartEmpty")}</p> : <>
      <ul className="cart-lines">{summary.lines.map(({ key, entry, product, unitCents }) => <li key={key} className={`cart-line ${entry.reward ? "reward" : ""}`} data-key={key}>
        <div className="cart-line-text">
          <b>{productName(product, language)}</b>
          {entry.modifiers.length > 0 && <small>{entry.modifiers.map((modifier) => modifier.name).join(" · ")}</small>}
          {/* Two or more: what one costs, so the line's total explains itself. */}
          {entry.quantity > 1 && !entry.reward && <small className="cart-unit">{entry.quantity} × {formatPrice(unitCents, language)}</small>}
          {noteOpen === key
            ? <input className="cart-line-note-input" autoFocus value={entry.note ?? ""} maxLength={120} aria-label={g(language, "lineNote")} placeholder={g(language, "lineNotePlaceholder")}
                onChange={(event) => dispatch({ type: "cart-note", key, note: event.target.value })}
                onBlur={() => setNoteOpen(null)} onKeyDown={(event) => { if (event.key === "Enter") setNoteOpen(null); }} />
            : <button type="button" className="cart-line-note" onClick={() => setNoteOpen(key)}>{entry.note ? `✎ ${entry.note}` : `＋ ${g(language, "lineNote")}`}</button>}
          {entry.reward && <small className="cart-reward">★ {g(language, "reward")} · {g(language, "rewardCost", { points: (rewardPoints.get(product.id) ?? 0) * entry.quantity })}</small>}
        </div>
        <div className="qty" role="group">
          <button type="button" aria-label="−" onClick={() => dispatch({ type: "cart-quantity", key, quantity: entry.quantity - 1 })}>−</button>
          <span>{entry.quantity}</span>
          <button type="button" aria-label="+" disabled={entry.reward && summary.rewards >= (loyalty?.maxRewardsPerOrder ?? 1)} onClick={() => dispatch({ type: "cart-quantity", key, quantity: entry.quantity + 1 })}>+</button>
        </div>
        <strong className="cart-line-price">{formatPrice(unitCents * entry.quantity, language)}</strong>
      </li>)}</ul>

      {/* Nothing to drink yet: two or three, one tap each. */}
      {offered.length > 0 && <section className="cart-suggest" id="cartSuggest" aria-labelledby="cartSuggestTitle">
        <h3 id="cartSuggestTitle">{g(language, "suggestDrinks")}</h3>
        <ul>{offered.map((product) => {
          const needsOptions = (product.modifiers ?? []).some((group) => Math.max(0, Math.trunc(Number(group.min) || 0)) > 0);
          return <li key={product.id}>
            <span><b>{productName(product, language)}</b><small>{formatPrice(product.priceCents, language)}</small></span>
            <button type="button" className="secondary" aria-label={`${g(language, "addToCart")}: ${productName(product, language)}`}
              onClick={() => {
                if (needsOptions) {
                  dispatch({ type: "sheet", sheet: null });
                  dispatch({ type: "open-product", productId: product.id });
                  return;
                }
                dispatch({ type: "add-to-cart", productId: product.id, quantity: 1, modifiers: [] });
              }}>＋</button>
          </li>;
        })}</ul>
      </section>}

      {channels.length > 0 && <fieldset className={`cart-channel ${channels.length === 1 ? "single" : ""}`}>
        <legend>{g(language, "channel")}</legend>
        {channels.map((option) => <label key={option} className={channel === option ? "on" : ""}>
          <input type="radio" name="channel" value={option} checked={channel === option} onChange={() => { setChosen(option); saveCartMeta(note, option); }} />
          <span>{option === "dine-in" ? g(language, "dineIn", { table: ordering.table ?? "" }) : g(language, "pickup")}</span>
        </label>)}
      </fieldset>}
      {ordering.table && <p className="cart-hint"><button type="button" className="link-button" onClick={() => { clearTableIdentity(); dispatch({ type: "sheet", sheet: null }); dispatch({ type: "toast", message: g(language, "tableCleared") }); window.setTimeout(() => window.location.replace(`${location.pathname}${location.hash}`), 150); }}>{g(language, "leaveTable")}</button></p>}
      {!channels.length && <p className="cart-hint">{g(language, "noTable")}</p>}

      <label className="note-label">{g(language, "note")}
        <input value={note} maxLength={200} onChange={(event) => { setNote(event.target.value); saveCartMeta(event.target.value, channel); }} placeholder={g(language, "notePlaceholder")} />
      </label>

      <p className="cart-hint">{g(language, "payInStore")} · {g(language, "limits", { items: ordering.maxItems, amount: formatPrice(ordering.maxOrderCents, language) })}</p>
      {summary.points > 0 && <p className={`cart-hint ${shortOfPoints ? "warn" : ""}`}>{g(language, "pointsNeeded", { points: summary.points })}{account.customer ? ` · ${g(language, "points")}: ${account.customer.points}` : ""}</p>}
      {needsAccount && <p className="cart-hint">{g(language, "orderNeedsAccount")}</p>}
    </>}
  </Sheet>;
}
