/**
 * 会员数据导出 (member export): every member as one spreadsheet file, for the
 * owner's backup, bookkeeping and marketing. Pure text building — no database,
 * no `node:` — so it runs the same on the Node server and on a Worker.
 *
 * The file is built for Excel: a UTF-8 BOM (Chinese names and umlauts open
 * right), a `sep=;` first line (so Excel splits the columns whatever the
 * computer's region is) and amounts that follow the console's language (12,50
 * in German, 12.50 in Chinese and English). Card number, phone and birthday are
 * written as Excel text (="…") so Excel keeps them as they are; every other
 * free-text cell that could be read as a formula is defused. No credential
 * (password, session, member-code token, marketing unsubscribe token) is ever
 * a column.
 */
import { isPhoneLogin, membershipStatus } from "./customer.mjs";

export const MEMBER_EXPORT_PAGE = 1000;

/** Parameters: tenant, after-id, limit. Keyset-paged on the id, so a page costs the same however many members come before it. */
export const MEMBER_EXPORT_SQL = `SELECT customers.id AS id, customers.email AS email, customers.name AS name, customers.points AS points,
    customers.created_at AS created_at,
    (SELECT phone FROM customer_contacts AS cc WHERE cc.tenant_id = customers.tenant_id AND cc.customer_id = customers.id) AS contact_phone,
    (SELECT card_no FROM member_cards AS mc WHERE mc.tenant_id = customers.tenant_id AND mc.customer_id = customers.id) AS card_no,
    COALESCE((SELECT balance_cents FROM member_balances AS mb WHERE mb.tenant_id = customers.tenant_id AND mb.customer_id = customers.id), 0) AS balance_cents,
    COALESCE((SELECT SUM(delta_cents) FROM balance_ledger AS bl WHERE bl.tenant_id = customers.tenant_id AND bl.customer_id = customers.id AND bl.reason IN ('topup', 'reverse', 'adjust')), 0) AS growth_cents,
    (SELECT month FROM member_birthdays AS bd WHERE bd.tenant_id = customers.tenant_id AND bd.customer_id = customers.id) AS birth_month,
    (SELECT day FROM member_birthdays AS bd WHERE bd.tenant_id = customers.tenant_id AND bd.customer_id = customers.id) AS birth_day,
    (SELECT marketing FROM member_consent AS mk WHERE mk.tenant_id = customers.tenant_id AND mk.customer_id = customers.id) AS marketing,
    (SELECT MAX(created_at) FROM guest_orders AS go WHERE go.tenant_id = customers.tenant_id AND go.customer_id = customers.id) AS last_order_at
  FROM customers WHERE customers.tenant_id = ? AND customers.id > ? ORDER BY customers.id LIMIT ?`;

/** Header labels by language (the file is read by the owner, so it follows their console language). */
const HEADERS = {
  zh: ["会员卡号", "姓名", "邮箱", "手机", "等级", "积分", "储值余额(€)", "累计充值(€)", "生日(月-日)", "注册时间", "最近下单", "同意营销邮件"],
  en: ["Card no.", "Name", "Email", "Phone", "Level", "Points", "Balance (€)", "Lifetime top-up (€)", "Birthday (MM-DD)", "Joined", "Last order", "Marketing consent"],
  de: ["Kartennr.", "Name", "E-Mail", "Telefon", "Stufe", "Punkte", "Guthaben (€)", "Aufgeladen gesamt (€)", "Geburtstag (MM-TT)", "Registriert", "Letzte Bestellung", "Marketing-Einwilligung"],
};
const YES_NO = { zh: ["是", "否"], en: ["yes", "no"], de: ["ja", "nein"] };

export function exportLanguage(value) {
  return value === "en" || value === "de" ? value : "zh";
}

/** One cell: quoted, with a leading = + - @ tab or CR defused (a name typed as `=HYPERLINK(...)` must not run in Excel). */
export function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

/** Cents as an amount: 1250 → 12.50, or 12,50 for German. */
export function euros(cents, language = "zh") {
  const value = Math.round(Number(cents) || 0);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}${Math.floor(abs / 100)}${language === "de" ? "," : "."}${String(abs % 100).padStart(2, "0")}`;
}

/**
 * A value Excel must keep as typed (card number, phone, birthday): ="…". Only
 * digits and phone punctuation are let through that way — nothing else can
 * ride in a formula; anything else is an ordinary, defused cell.
 */
export function textCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  if (!text) return '""';
  return /^[0-9+()/. -]+$/.test(text) ? `="${text}"` : csvCell(text);
}

const pad = (n) => String(n).padStart(2, "0");

/** The file's first lines: BOM, the separator hint and the header row. */
export function exportHeader(language) {
  return `\uFEFFsep=;\r\n${HEADERS[exportLanguage(language)].map(csvCell).join(";")}\r\n`;
}

/** Rows from MEMBER_EXPORT_SQL as CSV lines. A phone number stored as the login is the phone, not the email. */
export function exportRows(rows, { memberTiers, language: lang }) {
  const language = exportLanguage(lang);
  const yesNo = YES_NO[language];
  let text = "";
  for (const row of rows) {
    const phoneLogin = isPhoneLogin(row.email);
    const status = memberTiers?.enabled ? membershipStatus(row.growth_cents ?? 0, memberTiers) : null;
    const cells = [
      textCell(row.card_no),
      csvCell(row.name),
      csvCell(phoneLogin ? "" : row.email),
      textCell(row.contact_phone || (phoneLogin ? row.email : "")),
      csvCell(status?.tier),
      csvCell(row.points ?? 0),
      csvCell(euros(row.balance_cents, language)),
      csvCell(euros(Math.max(0, row.growth_cents ?? 0), language)),
      textCell(row.birth_month ? `${pad(row.birth_month)}-${pad(row.birth_day)}` : ""),
      csvCell(row.created_at),
      csvCell(row.last_order_at),
      csvCell(row.marketing ? yesNo[0] : yesNo[1]),
    ];
    text += `${cells.join(";")}\r\n`;
  }
  return text;
}

/** members_YYYY-MM-DD.csv, the day as it is in the restaurant's time zone (Vienna by default), not in UTC. */
export function exportFileName(date = new Date(), timeZone = "Europe/Vienna") {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  return `members_${day}.csv`;
}
