import { useQuery } from "@tanstack/react-query";
import type { ApiGuestApproval, ApiOrder } from "@zhaoyun/contracts";
import type { Product } from "@zhaoyun/domain";
import { restaurantApi } from "../../app/api";
import { g, statusLabel } from "../../app/guest-i18n";
import { formatPrice, productName, t } from "../../app/i18n";
import type { CustomerDispatch, CustomerState } from "../../app/model";
import { Sheet } from "../../components/Sheet";

/**
 * The guest's orders and where they are: sent to the kitchen, being made,
 * ready — the pickup number large, for the counter. The orders this phone
 * placed are followed without an account (by the ids it made up for them);
 * a signed-in guest sees their account's too. Refreshed while it is open.
 */
export function OrdersSheet({ state, dispatch, products, signedIn }: { state: CustomerState; dispatch: CustomerDispatch; products: Product[]; signedIn: boolean }) {
  const language = state.language;
  const ids = state.placed.map((order) => order.clientRequestId);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["my-orders", signedIn, ids.join(",")],
    refetchInterval: 15_000,
    queryFn: async () => {
      const [tracked, mine] = await Promise.all([
        ids.length ? restaurantApi.trackOrders(ids) : Promise.resolve({ orders: [] as ApiOrder[], approvals: [] as ApiGuestApproval[] }),
        signedIn ? restaurantApi.customerOrders().then((result) => result.orders) : Promise.resolve([] as ApiOrder[])
      ]);
      const byId = new Map([...tracked.orders, ...mine].map((order) => [order.id, order]));
      return { orders: [...byId.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt)), approvals: tracked.approvals ?? [] };
    }
  });
  const orders = data?.orders ?? [];
  // Orders a waiter has yet to let through (or turned down): what the server says, else what this phone was told when it sent them.
  const placedIds = new Set(orders.map((order) => order.clientRequestId));
  const fresh = new Map((data?.approvals ?? []).map((approval) => [approval.clientRequestId, approval]));
  const waiting: ApiGuestApproval[] = state.placed
    .flatMap((entry) => { const approval = fresh.get(entry.clientRequestId) ?? entry.approval; return approval && approval.status !== "approved" && !placedIds.has(entry.clientRequestId) ? [approval] : []; });
  const byId = new Map(products.map((product) => [product.id, product]));
  const dishName = (id: string | undefined, fallback: string) => { const product = id ? byId.get(id) : undefined; return product ? productName(product, language) : fallback; };

  return <Sheet id="ordersSheet" title={g(language, "myOrders")} closeLabel={t(language, "close")} onClose={() => dispatch({ type: "sheet", sheet: null })}>
    {waiting.length > 0 && <ul className="my-orders awaiting-orders">{waiting.map((approval) => <li key={approval.id} className={`my-order status-${approval.status === "rejected" ? "cancelled" : "awaiting"}`} data-approval={approval.id}>
      <div className="my-order-head">
        {approval.table ? <span className="pickup-no table"><small>{g(language, "table")}</small><b>{approval.table}</b></span> : null}
        <div>
          <strong>{g(language, approval.status === "rejected" ? "rejectedStatus" : "awaitingStatus")}</strong>
          <small>{approval.status === "rejected" ? g(language, "rejectedHint")
            : approval.reason === "dish" ? g(language, "awaitingDish", { dish: dishName(approval.detail.dishId, approval.detail.dish ?? ""), qty: approval.detail.quantity ?? 0, limit: approval.detail.limit ?? 0 })
            : g(language, "awaitingTable", { total: formatPrice(approval.detail.tableTotalCents ?? approval.totalCents, language), max: formatPrice(approval.detail.limitCents ?? 0, language) })}</small>
        </div>
      </div>
      <ul className="my-order-items">{approval.items.map((item, index) => <li key={index}>{item.quantity}× {dishName(item.id, item.name)}</li>)}</ul>
      <div className="total"><span>{g(language, "total")}</span><b>{formatPrice(approval.totalCents, language)}</b></div>
    </li>)}</ul>}
    {isError && !orders.length && !waiting.length ? <div className="sheet-empty">
      <p className="cart-error" role="alert">{g(language, "offline")}</p>
      <button type="button" className="secondary" onClick={() => void refetch()}>↻ {t(language, "showAll")}</button>
    </div> : !orders.length ? (waiting.length ? null : <p className="sheet-empty">{isLoading ? "…" : g(language, "noOrders")}</p>)
      : <ul className="my-orders">{orders.map((order) => <li key={order.id} className={`my-order status-${order.status}`} data-order={order.id}>
        <div className="my-order-head">
          {order.pickupNo ? <span className="pickup-no"><small>{g(language, "pickupNo")}</small><b>{order.pickupNo}</b></span>
            : <span className="pickup-no table"><small>{g(language, "table")}</small><b>{order.table}</b></span>}
          <div>
            <strong>{g(language, "orderNo", { no: order.no })}</strong>
            <small>{new Date(order.createdAt).toLocaleString(language === "zh" ? "zh-CN" : language === "de" ? "de-AT" : "en-GB", { dateStyle: "short", timeStyle: "short" })}</small>
          </div>
          <span className="my-order-status">{statusLabel(language, order)}</span>
        </div>
        <ul className="my-order-items">{order.items.map((item, index) => {
          const product = byId.get(item.id);
          return <li key={`${item.id}-${index}`}>{item.qty}× {product ? productName(product, language) : item.name}
            {item.modifiers?.length ? <small> · {item.modifiers.map((modifier) => modifier.names?.[language] || modifier.name).join(" · ")}</small> : null}
            {item.note ? <small className="my-order-note">✎ {item.note}</small> : null}</li>;
        })}</ul>
        <div className="total"><span>{g(language, "total")}</span><b>{formatPrice(Math.round(order.total * 100), language)}</b></div>
      </li>)}</ul>}
  </Sheet>;
}
