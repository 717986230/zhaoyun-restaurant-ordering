/**
 * Receipt signing (RKSV) — the seam, and nothing behind it yet.
 *
 * A "signer" turns a finished receipt into a signed one. Today there is no
 * working signer: every receipt stays `unsigned` and prints TESTBELEG. This
 * file fixes the shape so a real signer (fiskaly SIGN AT) can be plugged in
 * later without touching the till, and so each restaurant has its own
 * signing settings (`tenants.config_json.signing`).
 *
 * Safety rule, enforced in `fiscalOutcome`: a receipt is `signed` only when
 * the signer says ok AND returns a signature. Anything else — no signer, a
 * stub, an error, a half answer — is `unsigned`, so a receipt can never look
 * signed by accident.
 *
 * Secrets (API key and secret) never live here or in the database: they are
 * Worker secrets / environment variables, read by the signer from `env`.
 * Nothing here may import `node:` anything, so it runs unchanged on Workers.
 */

import { createFiskalySigner } from "./fiskaly.mjs";

/** Which signer a restaurant uses. `none` is the only one that works today. */
export const SIGNER_TYPES = ["none", "fiskaly"];

/** What a receipt's `fiscal_status` can be. */
export const FISCAL_STATUSES = ["unsigned", "signed"];

/** Kassen-ID as the tax office knows the register: letters, digits, - and _ . */
const KASSEN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/;

/**
 * One restaurant's signing settings. Unknown keys are dropped. Only the
 * non-secret part is stored: which signer, and the register's Kassen-ID.
 */
export function normalizeSigningConfig(input = {}) {
  const value = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const config = { signer: "none", kassenId: "", cashRegisterId: "" };
  if (value.signer !== undefined) {
    if (!SIGNER_TYPES.includes(value.signer)) throw new Error("Unsupported signer");
    config.signer = value.signer;
  }
  if (value.kassenId !== undefined) {
    const kassenId = String(value.kassenId ?? "").trim();
    if (kassenId && !KASSEN_ID_PATTERN.test(kassenId)) throw new Error("Register ID (Kassen-ID) must be 1–36 letters, digits, - or _");
    config.kassenId = kassenId;
  }
  if (value.cashRegisterId !== undefined) {
    // The signer's own id for this register (a UUID, from fiskaly's console) — not a secret.
    const cashRegisterId = String(value.cashRegisterId ?? "").trim().toLowerCase();
    if (cashRegisterId && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(cashRegisterId)) throw new Error("The signer's register id must be a UUID");
    config.cashRegisterId = cashRegisterId;
  }
  return config;
}

/** The signing settings out of a tenant's config (missing means unsigned). */
export function signingConfigOf(tenantConfig) {
  try {
    return normalizeSigningConfig(tenantConfig?.signing ?? {});
  } catch {
    return normalizeSigningConfig({});
  }
}

/** A signer that never signs: the state of every restaurant today. */
const noneSigner = {
  type: "none",
  async sign() {
    return { ok: false, reason: "no-signer" };
  }
};

const SIGNERS = { none: noneSigner, fiskaly: createFiskalySigner() };

/**
 * The signer for a restaurant's settings. `env` is where a real signer will
 * find its secrets; the stubs ignore it.
 */
export function signerFor(config, signers = SIGNERS) {
  return signers[normalizeSigningConfig(config).signer] ?? noneSigner;
}

/**
 * The only place a receipt becomes `signed`. A signer answers
 * `{ ok, signature, ... }`; anything but ok with a non-empty signature is
 * `unsigned`, with the reason kept for the DEP journal and the status card.
 */
export function fiscalOutcome(result) {
  if (result && result.ok === true && typeof result.signature === "string" && result.signature) {
    return { status: "signed", signature: result.signature, detail: result.detail ?? null };
  }
  return { status: "unsigned", signature: null, reason: String(result?.reason ?? "unsigned"), detail: result?.detail ?? null };
}

/** How long the till waits for a signer before it gives up and prints an unsigned receipt. */
export const SIGN_TIMEOUT_MS = 4000;

/**
 * Signs a receipt through the restaurant's signer and returns the outcome.
 * A signer that throws, answers badly or takes longer than `timeoutMs` is
 * `unsigned` — it can never fail or hold up a checkout. A signer that answers
 * late has still signed on its side: the receipt stays unsigned and is never
 * signed afterwards (docs/rksv-plan.md §5), so the chain is not touched twice.
 */
export async function signReceipt(config, receipt, env = {}, timeoutMs = SIGN_TIMEOUT_MS, signers = SIGNERS, tenantId = null) {
  let timer;
  const controller = new AbortController();
  try {
    const answer = await Promise.race([
      Promise.resolve().then(() => signerFor(config, signers).sign(receipt, { config: normalizeSigningConfig(config), env, tenantId, signal: controller.signal })),
      new Promise((resolve) => { timer = setTimeout(() => { controller.abort(); resolve({ ok: false, reason: "timeout" }); }, timeoutMs); })
    ]);
    return fiscalOutcome(answer);
  } catch {
    return fiscalOutcome({ ok: false, reason: "signer-error" });
  } finally {
    clearTimeout(timer);
  }
}

/** True when a restaurant has chosen a signer at all; with `none` the till does no signing work. */
export const signingEnabled = (config) => normalizeSigningConfig(config).signer !== "none";

/**
 * What the console's status card shows, from the restaurant's settings and its
 * latest receipt (`last`: { fiscalStatus, fiscal } or null). `state`:
 *  - `off`        no signer chosen: every receipt is a TESTBELEG;
 *  - `incomplete` a signer is chosen but the Kassen-ID or its register id is missing;
 *  - `waiting`    set up, nothing issued since;
 *  - `ok`         the latest receipt was signed;
 *  - `problem`    the latest receipt was not signed (the reason is in `reason`).
 * `mayTrade` is true only for `ok`: nothing else is a signed till.
 */
export function signingStatus(config, last = null) {
  const settings = normalizeSigningConfig(config);
  let state = "off";
  if (settings.signer !== "none") {
    if (!settings.kassenId || !settings.cashRegisterId) state = "incomplete";
    else if (!last) state = "waiting";
    else state = last.fiscalStatus === "signed" ? "ok" : "problem";
  }
  return {
    signer: settings.signer,
    kassenId: settings.kassenId,
    cashRegisterConfigured: settings.cashRegisterId !== "",
    state,
    reason: state === "problem" ? String(last?.fiscal?.reason ?? "unsigned") : null,
    mayTrade: state === "ok"
  };
}
