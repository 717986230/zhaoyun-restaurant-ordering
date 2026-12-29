/**
 * The console's settings cards open folded, and remember on the device which
 * the owner opened (SettingsPanel.tsx, Section). The specs that work inside
 * the cards start with every one open; a spec that folds or opens one keeps
 * what it did across a reload, as the owner would.
 */
export const SETTINGS_CARDS = [
  "restaurant", "appearance", "app-icons", "languages", "nav", "tabNames", "featured", "suggest", "sets", "vat", "printCourses", "company", "staff", "password",
  "guest-ordering", "guest-accounts", "guest-loyalty", "guest-list"
];

export function openSettingsCards(page) {
  return page.addInitScript((ids) => {
    if (localStorage.getItem("zy_admin_opened") === null) localStorage.setItem("zy_admin_opened", JSON.stringify(ids));
  }, SETTINGS_CARDS);
}

/**
 * Answer the page's own confirmation (the alertdialog that replaced
 * window.confirm): returns its question, then taps the confirm button, or
 * the cancel one with `{ accept: false }`.
 */
export async function answerConfirm(page, { accept = true } = {}) {
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  const message = (await dialog.locator(".confirm-message").textContent()) ?? "";
  const buttons = dialog.getByRole("button");
  await (accept ? buttons.last() : buttons.first()).click();
  return message;
}

/**
 * Open a console module by its name. On a wide screen every module is in the
 * left menu; on a phone only the four in the bottom bar are, and the rest
 * sit behind 「更多」, so this opens that sheet first when the tab is not in
 * the bar.
 */
export async function openTab(page, name) {
  const nav = page.getByRole("navigation", { name: /管理模块|Sections|Bereiche/ });
  await nav.getByRole("button").first().waitFor();
  // A count may follow the name (the 外卖 badge), so match the name and what trails it.
  const named = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s.*)?$`);
  const tab = nav.getByRole("button", { name: named });
  if (await tab.count()) {
    await tab.click();
    return;
  }
  const more = /^(更多|More|Mehr)$/;
  await nav.getByRole("button", { name: /^(更多|More|Mehr)(\s.*)?$/ }).click();
  await page.getByRole("dialog", { name: more }).getByRole("button", { name: named }).click();
}
