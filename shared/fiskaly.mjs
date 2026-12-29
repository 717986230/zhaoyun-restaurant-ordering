/**
 * The fiskaly SIGN AT signer (https://workspace.fiskaly.com/api/rksv/v1/).
 *
 * Built from the published API spec and tested against a fake `fetch`; it has
 * not yet talked to the real service (no account). It is inert until a
 * restaurant picks `fiskaly`, has a Kassen-ID and a fiskaly cash-register id
 * in its signing settings, and the Worker has the API key and secret.
 *
 * Secrets are Worker secrets / environment variables, never the database:
 *   FISKALY_API_KEY, FISKALY_API_SECRET           (for every restaurant), or
 *   FISKALY_API_KEY__<TENANT>, FISKALY_API_SECRET__<TENANT>  (one restaurant,
 *   <TENANT> = its id upper-cased, other characters as _, e.g. T_PIZZA).
 *   FISKALY_BASE_URL overrides https://rksv.fiskaly.com (test and live are
 *   told apart by the key, not the address).
 *
 * The call that signs is `PUT /cash-register/{id}/receipt/{receipt_id}`, which
 * fiskaly answers idempotently, so the receipt id is derived from our own
 * idempotency key: the same sale signed twice is one receipt on their side.
 * Nothing here may import `node:` anything, so it runs unchanged on Workers.
 */

const DEFAULT_BASE_URL = "https://rksv.fiskaly.com";

/** Our VAT percentages to fiskaly's containers (RKSV Betrag-Satz-*). Anything else cannot be signed. */
const VAT_CONTAINERS = new Map([[20, "STANDARD"], [10, "REDUCED_1"], [13, "REDUCED_2"], [0, "ZERO"]]);

/** 1234 → "12.34", -5 → "-0.05". */
export function decimal(cents) {
  const value = Math.round(cents);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** A UUID (v4 shape) derived from a string, so the same key is always the same fiskaly receipt id. */
export async function receiptUuid(key) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(key))));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The standard_v1 body for a receipt; throws on a VAT rate fiskaly has no container for. */
export function receiptBody(receipt) {
  const cancellation = receipt.type === "storno";
  const amountsPerVatRate = receipt.vat.map((group) => {
    const container = VAT_CONTAINERS.get(Number(group.percent));
    if (!container) throw new Error(`unsupported-vat-${group.percent}`);
    return { vat_rate: container, amount: decimal(group.grossCents) };
  });
  const lineItems = (receipt.lines ?? [])
    .filter((line) => line.quantity && Number.isFinite(line.totalCents))
    .map((line) => ({
      quantity: String(line.quantity),
      text: String(line.names?.de || line.name || "Position").slice(0, 255),
      price_per_unit: (line.totalCents / line.quantity / 100).toFixed(2)
    }));
  const byKind = new Map();
  for (const payment of receipt.payments) {
    const kind = payment.type === "cash" ? "CASH" : "NON_CASH";
    byKind.set(kind, (byKind.get(kind) ?? 0) + payment.amountCents);
  }
  return {
    receipt_type: cancellation ? "CANCELLATION" : "NORMAL",
    schema: {
      standard_v1: {
        amounts_per_vat_rate: amountsPerVatRate,
        amounts_per_payment_type: [...byKind].map(([payment_type, cents]) => ({ payment_type, amount: decimal(cents), currency_code: "EUR" })),
        line_items: lineItems
      }
    }
  };
}

const tokens = new Map();

const envSuffix = (tenantId) => String(tenantId ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "_");
function credentialsFor(env, tenantId) {
  const suffix = envSuffix(tenantId);
  const key = env[`FISKALY_API_KEY__${suffix}`] || env.FISKALY_API_KEY;
  const secret = env[`FISKALY_API_SECRET__${suffix}`] || env.FISKALY_API_SECRET;
  return key && secret ? { key, secret } : null;
}

async function accessToken(fetcher, base, credentials, signal, refresh = false) {
  const cached = tokens.get(credentials.key);
  if (!refresh && cached && cached.expiresAt > Date.now() + 30_000) return cached.token;
  const response = await fetcher(`${base}/api/v1/auth`, {
    method: "POST", headers: { "content-type": "application/json" }, signal,
    body: JSON.stringify({ api_key: credentials.key, api_secret: credentials.secret })
  });
  if (!response.ok) throw new Error(`auth-${response.status}`);
  const body = await response.json();
  if (!body?.access_token) throw new Error("auth-bad-answer");
  tokens.set(credentials.key, { token: body.access_token, expiresAt: Date.now() + (Number(body.access_token_expires_in) || 300) * 1000 });
  return body.access_token;
}

/** The signer. `fetcher` is injectable for tests. */
export function createFiskalySigner(fetcher = (...args) => fetch(...args)) {
  return {
    type: "fiskaly",
    async sign(receipt, { config, env = {}, tenantId = null, signal }) {
      if (!config.cashRegisterId || !config.kassenId) return { ok: false, reason: "not-configured" };
      const credentials = credentialsFor(env, tenantId);
      if (!credentials) return { ok: false, reason: "no-credentials" };
      let body;
      try {
        body = receiptBody(receipt);
      } catch (error) {
        return { ok: false, reason: error.message };
      }
      const base = String(env.FISKALY_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
      const url = `${base}/api/v1/cash-register/${config.cashRegisterId}/receipt/${await receiptUuid(receipt.key)}`;
      const put = (token) => fetcher(url, {
        method: "PUT", signal, body: JSON.stringify(body),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` }
      });
      let response = await put(await accessToken(fetcher, base, credentials, signal));
      if (response.status === 401) response = await put(await accessToken(fetcher, base, credentials, signal, true));
      if (!response.ok) return { ok: false, reason: `http-${response.status}` };
      const answer = await response.json();
      const detail = answer?.qr_code_data
        ? { qrCodeData: answer.qr_code_data, receiptNumber: answer.receipt_number, timeSignature: answer.time_signature, serialNumber: answer.cash_register_serial_number }
        : null;
      // signed:false is fiskaly's own "Sicherheitseinrichtung ausgefallen": the receipt exists on their side
      // with an outage QR, which the paper must carry (RKSV § 17 (4)) — but it is not signed.
      if (answer?.signed !== true || !detail) return { ok: false, reason: "scu-outage", detail };
      return { ok: true, signature: answer.qr_code_data, detail };
    }
  };
}

/** An ISO day or time to Unix seconds; a bare day means its start, or its last second as an end. */
function seconds(value, end) {
  const text = String(value);
  const time = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T${end ? "23:59:59" : "00:00:00"}Z`) : Date.parse(text);
  if (!Number.isFinite(time)) throw Object.assign(new Error("from and to are dates (YYYY-MM-DD) or ISO times"), { status: 400 });
  return Math.floor(time / 1000);
}

/**
 * The DEP7 export (what the tax office asks for in an audit) for this
 * restaurant's cash register, straight from fiskaly: all of it, or a part by
 * receipt number (`startNumber`, `endNumber`) or time (`from`, `to`). The
 * answer is fiskaly's JSON, unchanged — it is their signed data, not ours.
 */
export async function exportDep7(config, env, tenantId, query = {}, { fetcher = (...args) => fetch(...args), timeoutMs = 30_000 } = {}) {
  if (!config.cashRegisterId) throw Object.assign(new Error("The signer's register id is not set"), { status: 409 });
  const credentials = credentialsFor(env, tenantId);
  if (!credentials) throw Object.assign(new Error("No signer credentials are set up"), { status: 409 });
  const params = new URLSearchParams();
  for (const [name, key] of [["startNumber", "start_receipt_number"], ["endNumber", "end_receipt_number"]]) {
    if (query[name] === undefined || query[name] === null || query[name] === "") continue;
    if (!/^\d+$/.test(String(query[name]))) throw Object.assign(new Error("Receipt numbers are digits"), { status: 400 });
    params.set(key, String(query[name]));
  }
  if (query.from) params.set("start_time_signature", String(seconds(query.from, false)));
  if (query.to) params.set("end_time_signature", String(seconds(query.to, true)));
  const base = String(env.FISKALY_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const signal = AbortSignal.timeout(timeoutMs);
  const get = (token) => fetcher(`${base}/api/v1/cash-register/${config.cashRegisterId}/export${params.size ? `?${params}` : ""}`, { headers: { authorization: `Bearer ${token}` }, signal });
  try {
    let response = await get(await accessToken(fetcher, base, credentials, signal));
    if (response.status === 401) response = await get(await accessToken(fetcher, base, credentials, signal, true));
    if (!response.ok) throw Object.assign(new Error(`The signer answered ${response.status}`), { status: 502 });
    return await response.json();
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error("The signer could not be reached"), { status: 502 });
  }
}
