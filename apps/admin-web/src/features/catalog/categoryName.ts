import type { NavLabels } from "@zhaoyun/contracts";
import { defaultCategoryLabel } from "@zhaoyun/domain";
import type { AdminLanguage } from "../../app/i18n";

/**
 * A category as the guest menu names it in this language: the shop's own name
 * from Settings first, then the built-in translation, then the stored value.
 * Display only — the stored category value is never changed.
 */
export function categoryName(category: string, language: AdminLanguage, navLabels?: NavLabels): string {
  return navLabels?.[category]?.[language]?.trim() || defaultCategoryLabel(category, language);
}

/** Every name a category goes by, for search and for matching typed names. */
export function categoryNames(category: string, navLabels?: NavLabels): string[] {
  const names = new Set<string>([category]);
  for (const language of ["zh", "de", "en"] as const) names.add(categoryName(category, language, navLabels));
  return [...names];
}

/**
 * What a typed category name means. An exact stored code always wins; otherwise
 * a translated or custom name that fits exactly one existing category joins it;
 * a name that fits several is a conflict, never a silent pick.
 */
export type CategoryMatch = { kind: "new" } | { kind: "existing"; code: string } | { kind: "conflict"; codes: string[] };

export function resolveCategory(typed: string, categories: string[], navLabels?: NavLabels): CategoryMatch {
  const key = typed.trim().replace(/\s+/g, " ").toUpperCase();
  if (!key) return { kind: "new" };
  const exact = categories.find((category) => category.toUpperCase() === key);
  if (exact) return { kind: "existing", code: exact };
  const codes = categories.filter((category) => categoryNames(category, navLabels).some((name) => name.toUpperCase() === key));
  if (codes.length === 1) return { kind: "existing", code: codes[0]! };
  return codes.length ? { kind: "conflict", codes } : { kind: "new" };
}
