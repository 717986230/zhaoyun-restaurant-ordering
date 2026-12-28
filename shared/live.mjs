/**
 * What the live channel (/ws) says, and when — one rule for both backends
 * (server/realtime.mjs on Node, workers/live.mjs on Cloudflare).
 *
 * An event is a signal, never data: `{ type, table?, at }`. Whoever gets one
 * fetches what it shows through the API it already uses, with its own
 * credentials. So the channel needs no credentials of its own and cannot leak
 * an order, a price or a name; what it says is only that something changed,
 * and at which table.
 *
 *  - `catalog.changed` reaches every socket: the menus reload their dishes.
 *  - `floor.changed` reaches the staff sockets (admin console, POS): an order,
 *    a table, a bill, a claim, a service call. The console's board and the
 *    POS floor reload at once instead of on their next poll.
 *  - `print.queued` reaches the staff sockets too: a ticket to print that
 *    changed nothing on the floor (a receipt printed again, a test page). The
 *    print bridge takes it at once; the screens have nothing to reload.
 *
 * Every successful write to the API is an event unless it is listed here as
 * not one, so a new route is live without anybody remembering to make it so.
 */

export const LIVE_ROLES = ["staff", "guest"];

/** Writes that change nothing anyone else is looking at. */
const SILENT = [
  // An error report from an app: the log's news, not the floor's.
  /^\/api\/client-errors$/,
  /^\/api\/account(\/|$)/,
  // A guest's account, favourites and points are theirs alone; the console's list of guests too.
  /^\/api\/customer(\/|$)/,
  /^\/api\/admin\/customers(\/|$)/,
  /^\/api\/pos\/(sign-in|sign-out)$/,
  /^\/api\/admin\/(staff|pos-devices|printers)(\/|$)/,
  // A print agent asks for work every few seconds; what it takes is nobody's news.
  /^\/api\/admin\/print-jobs\/[^/]+\/(claim|complete)$/,
  /^\/api\/admin\/print-jobs\/claim$/,
  // The print bridge's routine: asking for work, saying it printed, checking in.
  /^\/api\/print-bridge\/(claim|status|jobs\/[^/]+\/complete)$/
];

/** Writes that only queue something to print. */
const PRINT_QUEUED = [/^\/api\/admin\/receipts\/[^/]+\/print$/, /^\/api\/admin\/printers\/[^/]+\/test$/];
const PRINT_DISCOVER = /^\/api\/admin\/printers\/discover$/;

const CATALOG = /^\/api\/(admin\/(products|categories|settings)|pos\/products)(\/|$)/;
const TABLE_IN_PATH = /\/tables\/([^/]+)(\/|$)/;

/**
 * The event a finished request makes, or null. `tableHint` is the table the
 * request body named, when the path does not (a guest's order, say).
 */
export function liveEvent(method, pathname, status, tableHint) {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (status < 200 || status >= 300 || !pathname.startsWith("/api/")) return null;
  if (PRINT_DISCOVER.test(pathname)) return { type: "print.discover" };
  if (PRINT_QUEUED.some((pattern) => pattern.test(pathname))) return { type: "print.queued" };
  if (SILENT.some((pattern) => pattern.test(pathname))) return null;
  if (CATALOG.test(pathname)) return { type: "catalog.changed" };
  const inPath = TABLE_IN_PATH.exec(pathname)?.[1];
  const table = inPath ? decodeURIComponent(inPath).toUpperCase() : typeof tableHint === "string" && tableHint ? tableHint.toUpperCase() : undefined;
  return table ? { type: "floor.changed", table } : { type: "floor.changed" };
}

/** Which sockets an event goes to. */
export function reaches(event, role) {
  return event.type === "catalog.changed" || role === "staff";
}

/** A socket's role from its URL: `?role=staff` for the console and the POS, a guest otherwise. */
export function liveRole(searchParams) {
  return searchParams.get("role") === "staff" ? "staff" : "guest";
}

export function liveMessage(event) {
  return JSON.stringify({ ...event, at: new Date().toISOString() });
}

/**
 * A live ticket proves a staff socket belongs to one restaurant without
 * putting a token in the address: `<expires>.<hmac>` over the restaurant's id,
 * signed with a secret only that restaurant's row holds (store.mjs,
 * liveSecret). Short-lived — a reconnect asks for a new one.
 */
export const LIVE_TICKET_MS = 5 * 60 * 1000;

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signLiveTicket(secret, tenantId, expiresAt) {
  return `${expiresAt}.${await hmacHex(secret, `live:${tenantId}:${expiresAt}`)}`;
}

export async function liveTicketValid(secret, tenantId, ticket, nowMs = Date.now()) {
  const [expires, signature] = String(ticket ?? "").split(".");
  const expiresAt = Number(expires);
  if (!signature || !Number.isFinite(expiresAt) || expiresAt < nowMs || expiresAt > nowMs + LIVE_TICKET_MS * 2) return false;
  const expected = await hmacHex(secret, `live:${tenantId}:${expiresAt}`);
  return expected.length === signature.length && expected === signature;
}
