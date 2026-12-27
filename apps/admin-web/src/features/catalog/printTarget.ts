import type { PrinterProfile, PrintStation, Product } from "@zhaoyun/domain";

/**
 * Where a dish prints, as one value: `printer:<id>` when it is pinned to a
 * printer that is still configured, else `station:<role>`.
 */
export function targetOf(product: Pick<Product, "printStation" | "printPrinterId">, printers: PrinterProfile[]): string {
  const pinned = product.printPrinterId && printers.some((printer) => printer.id === product.printPrinterId);
  return pinned ? `printer:${product.printPrinterId}` : `station:${product.printStation}`;
}

/** The fields a dish stores for a target: a printer brings its own station, so the right print bridge claims the ticket. */
export function targetFields(target: string, printers: PrinterProfile[]): { printStation: PrintStation; printPrinterId: string | null } {
  const printer = target.startsWith("printer:") ? printers.find((entry) => entry.id === target.slice("printer:".length)) : undefined;
  if (printer) return { printStation: printer.role as PrintStation, printPrinterId: printer.id };
  return { printStation: target.slice("station:".length) as PrintStation, printPrinterId: null };
}

/** Where more than half of these dishes print; null when no one place has that many. The rest are the exceptions. */
export function usualTarget(dishes: Product[], printers: PrinterProfile[]): string | null {
  const counts = new Map<string, number>();
  for (const dish of dishes) counts.set(targetOf(dish, printers), (counts.get(targetOf(dish, printers)) ?? 0) + 1);
  for (const [target, count] of counts) if (count * 2 > dishes.length) return target;
  return null;
}

/**
 * Where a new dish of this category prints unless told otherwise: with most of
 * its category, or where the whole menu prints when that is one place. Null
 * when neither says: the owner is asked, since a wrong guess sends the ticket
 * to a printer nobody is watching.
 */
export function newDishTarget(category: string, products: Product[], printers: PrinterProfile[]): string | null {
  const dishes = products.filter((product) => product.category === category);
  if (dishes.length) return usualTarget(dishes, printers);
  const everywhere = new Set(products.map((product) => targetOf(product, printers)));
  if (everywhere.size > 1) return null;
  return [...everywhere][0] ?? "station:kitchen";
}
