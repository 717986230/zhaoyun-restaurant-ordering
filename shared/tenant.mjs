/**
 * Tenants: one restaurant per tenant, all in the one database.
 *
 * A tenant is the restaurant itself — its name, its settings, its data. The
 * first tenant owns everything that was there before tenants existed (the
 * migration moves it all there), and every row a tenant owns carries its id,
 * so a tenant's data can be listed, exported and deleted on its own and a new
 * restaurant is provisioned without a code change.
 *
 * Nothing here may import `node:` anything, so it runs unchanged on Workers.
 */

import { MENU_LANGUAGES } from "./settings.mjs";
import { normalizeSigningConfig } from "./signing.mjs";

/** The tenant the migration puts all existing data into. */
export const DEFAULT_TENANT_ID = "t_default";
export const DEFAULT_TENANT_SLUG = "default";

/** A tenant's public key in a URL or a header: 3–64 of a–z, 0–9 and - . */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/;

export function normalizeTenantSlug(value) {
  const slug = String(value ?? "").trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) throw new Error("Tenant address must be 3–64 characters: letters, digits and -");
  return slug;
}

export function normalizeTenantName(value, fallback = "") {
  const name = String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  return name || fallback;
}

/**
 * What a tenant is configured with, kept as one JSON object so a new field
 * needs no migration: the name and logo the menu shows, the language and
 * currency it trades in, its tax rate and hours — and, for later, the hooks
 * billing and per-tenant feature flags will hang off (`billing`, `features`).
 * Unknown keys are dropped, so a stale client cannot smuggle settings in.
 */
export function normalizeTenantConfig(input = {}) {
  const value = input && typeof input === "object" ? input : {};
  const config = {};
  if (value.name !== undefined) config.name = normalizeTenantName(value.name);
  if (value.logo !== undefined) {
    const logo = String(value.logo ?? "").trim();
    if (logo.length > 500) throw new Error("Logo must be at most 500 characters");
    if (logo && !logo.startsWith("/") && !logo.startsWith("https://")) throw new Error("Logo must be a path on this server or an https:// address");
    config.logo = logo;
  }
  if (value.language !== undefined) {
    if (!MENU_LANGUAGES.includes(value.language)) throw new Error("Unsupported language");
    config.language = value.language;
  }
  if (value.currency !== undefined) {
    const currency = String(value.currency ?? "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Currency must be a three-letter code");
    config.currency = currency;
  }
  if (value.taxPercent !== undefined) {
    const taxPercent = Number(value.taxPercent);
    if (!Number.isFinite(taxPercent) || taxPercent < 0 || taxPercent > 100) throw new Error("Tax must be 0 to 100 percent");
    config.taxPercent = taxPercent;
  }
  if (value.hours !== undefined) {
    if (!value.hours || typeof value.hours !== "object" || Array.isArray(value.hours)) throw new Error("Hours must be an object");
    config.hours = value.hours;
  }
  // Hooks for later: what billing will charge against, and which features
  // this tenant has switched on. Passed through as objects, never trusted
  // for anything until the features that read them exist.
  if (value.billing !== undefined) {
    if (!value.billing || typeof value.billing !== "object" || Array.isArray(value.billing)) throw new Error("Billing must be an object");
    config.billing = value.billing;
  }
  // Receipt signing (RKSV): which signer, and the register's Kassen-ID. No secrets.
  if (value.signing !== undefined) config.signing = normalizeSigningConfig(value.signing);
  if (value.features !== undefined) {
    if (!value.features || typeof value.features !== "object" || Array.isArray(value.features)) throw new Error("Features must be an object");
    config.features = value.features;
  }
  return config;
}

/** A tenant as the API shows it: never its tokens or billing secrets. */
export function tenantView(row) {
  if (!row) return null;
  let config;
  try {
    config = JSON.parse(row.config_json ?? "{}");
    if (!config || typeof config !== "object" || Array.isArray(config)) config = {};
  } catch {
    config = {};
  }
  return {
    id: row.id, slug: row.slug, name: row.name, status: row.status,
    config, createdAt: row.created_at, updatedAt: row.updated_at
  };
}

/** The one-time links: an invite (a new admin sets their password) and a
 *  password reset (an existing account sets a new one). Only the SHA-256 of
 *  the token is stored, so a stolen database holds nothing that can be
 *  replayed — the same shape account sessions already use. */
export const ACCOUNT_TOKEN_KINDS = ["invite", "reset"];
export const ACCOUNT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function accountTokenView(row) {
  if (!row) return null;
  return {
    id: row.id, kind: row.kind, tenantId: row.tenant_id, accountId: row.account_id,
    login: row.login, name: row.name, email: row.email,
    expiresAt: row.expires_at, usedAt: row.used_at, createdAt: row.created_at
  };
}
