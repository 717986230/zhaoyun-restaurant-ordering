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
  const config = { signer: "none", kassenId: "" };
  if (value.signer !== undefined) {
    if (!SIGNER_TYPES.includes(value.signer)) throw new Error("Unsupported signer");
    config.signer = value.signer;
  }
  if (value.kassenId !== undefined) {
    const kassenId = String(value.kassenId ?? "").trim();
    if (kassenId && !KASSEN_ID_PATTERN.test(kassenId)) throw new Error("Register ID (Kassen-ID) must be 1–36 letters, digits, - or _");
    config.kassenId = kassenId;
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

/** fiskaly SIGN AT placeholder: chosen in the settings, not built yet. */
const fiskalySigner = {
  type: "fiskaly",
  async sign() {
    return { ok: false, reason: "not-implemented" };
  }
};

const SIGNERS = { none: noneSigner, fiskaly: fiskalySigner };

/**
 * The signer for a restaurant's settings. `env` is where a real signer will
 * find its secrets; the stubs ignore it.
 */
export function signerFor(config) {
  return SIGNERS[normalizeSigningConfig(config).signer] ?? noneSigner;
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
  return { status: "unsigned", signature: null, reason: String(result?.reason ?? "unsigned") };
}

/** Signs a receipt through the restaurant's signer and returns the outcome. A signer that throws is `unsigned`, never a failed checkout. */
export async function signReceipt(config, receipt, env = {}) {
  try {
    return fiscalOutcome(await signerFor(config).sign(receipt, { config: normalizeSigningConfig(config), env }));
  } catch {
    return fiscalOutcome({ ok: false, reason: "signer-error" });
  }
}

/**
 * What the console's status card shows. `live` is true only when a working
 * signer is configured; today it is always false, and `label` says so in the
 * words printed on paper.
 */
export function signingStatus(config) {
  const settings = normalizeSigningConfig(config);
  const implemented = false; // flips per signer when it can really sign
  const live = implemented && settings.kassenId !== "";
  return {
    signer: settings.signer,
    kassenId: settings.kassenId,
    live,
    label: live ? "signed" : "TESTBELEG",
    mayTrade: live
  };
}
