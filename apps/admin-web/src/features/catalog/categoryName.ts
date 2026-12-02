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

/** The existing category a typed name belongs to (code or any translated name), or null. */
export function matchCategory(typed: string, categories: string[], navLabels?: NavLabels): string | null {
  const key = typed.trim().replace(/\s+/g, " ").toUpperCase();
  if (!key) return null;
  return categories.find((category) => categoryNames(category, navLabels).some((name) => name.toUpperCase() === key)) ?? null;
}
