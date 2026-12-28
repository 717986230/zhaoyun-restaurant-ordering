/**
 * 账务导出 (accounting export): the receipts of a run of days as spreadsheet
 * files for the owner's tax adviser (Steuerberater) — one line per receipt
 * (Belegliste) or one per day (Tagesübersicht). Pure text building, no
 * database and no `node:`, so it runs on the Node server and on a Worker.
 *
 * Built from the receipts alone, the register's fiscal record, the same way
 * the sales report is: the totals agree with the Z reports to the cent.
 *
 * Only the layout is ours. Which format the adviser wants (DATEV, BMD, plain
 * CSV) and how a top-up or a voucher is booked are for the adviser to say, so
 * the money that only changes form (a member's top-up, a voucher sold) stands
 * in columns of its own and is never folded into the sales. Every amount is
 * gross (brutto) unless the column says otherwise; VAT is listed per rate as
 * gross, net and VAT. `fiscal_status` is written as it is: until the register
 * signs (RKSV), receipts read "unsigned".
 *
 * Same file conventions as the member export: UTF-8 BOM, `sep=;`, decimal
 * comma for German, free text defused against spreadsheet formulas.
 */
import { parseJson } from "./core.mjs";
import { closingTotals, PAYMENT_TYPES } from "./register.mjs";
import { csvCell, euros, exportLanguage } from "./member-export.mjs";
import { dishCentsOf, localParts } from "./reports.mjs";

export const ACCOUNTING_KINDS = ["receipts", "days"];

const LABELS = {
  zh: {
    receiptNo: "小票号", date: "日期", time: "时间", type: "类型", sale: "销售", storno: "冲销", refersTo: "冲销的小票号", table: "桌号", staff: "店员",
    gross: "合计(€)", dishes: "菜品消费(€)", topUp: "会员充值(€)", voucher: "售券(€)", discount: "折扣(€)",
    vatGross: (p) => `${p}% 含税(€)`, vatNet: (p) => `${p}% 净额(€)`, vatTax: (p) => `${p}% 税额(€)`,
    cash: "现金(€)", card: "刷卡(€)", voucherPaid: "券支付(€)", balance: "储值支付(€)", tipCash: "现金小费(€)", tipCard: "刷卡小费(€)", fiscal: "税务签名状态",
    days: "日期", receipts: "销售张数", stornos: "冲销张数", total: "合计",
  },
  en: {
    receiptNo: "Receipt no.", date: "Date", time: "Time", type: "Type", sale: "Sale", storno: "Storno", refersTo: "Storno of receipt", table: "Table", staff: "Staff",
    gross: "Total (€)", dishes: "Food & drink (€)", topUp: "Member top-up (€)", voucher: "Voucher sold (€)", discount: "Discount (€)",
    vatGross: (p) => `${p}% gross (€)`, vatNet: (p) => `${p}% net (€)`, vatTax: (p) => `${p}% VAT (€)`,
    cash: "Cash (€)", card: "Card (€)", voucherPaid: "Paid by voucher (€)", balance: "Paid from balance (€)", tipCash: "Cash tip (€)", tipCard: "Card tip (€)", fiscal: "Fiscal signature",
    days: "Date", receipts: "Sales", stornos: "Stornos", total: "Total",
  },
  de: {
    receiptNo: "Belegnr.", date: "Datum", time: "Uhrzeit", type: "Art", sale: "Verkauf", storno: "Storno", refersTo: "Storno zu Beleg", table: "Tisch", staff: "Mitarbeiter",
    gross: "Gesamt brutto (€)", dishes: "Speisen & Getränke brutto (€)", topUp: "Guthaben-Aufladung (€)", voucher: "Gutschein-Verkauf (€)", discount: "Rabatt (€)",
    vatGross: (p) => `${p}% brutto (€)`, vatNet: (p) => `${p}% netto (€)`, vatTax: (p) => `${p}% USt (€)`,
    cash: "Bar (€)", card: "Karte (€)", voucherPaid: "Gutschein eingelöst (€)", balance: "Guthaben eingelöst (€)", tipCash: "Trinkgeld bar (€)", tipCard: "Trinkgeld Karte (€)", fiscal: "Signaturstatus",
    days: "Datum", receipts: "Verkäufe", stornos: "Stornos", total: "Summe",
  },
};

/** The VAT rates found on these receipts, lowest first, so every row has the same columns. */
function ratesOf(rows) {
  const rates = new Set();
  for (const row of rows) for (const group of parseJson(row.vat_json, [])) rates.add(group.percent);
  return [...rates].sort((left, right) => left - right);
}

const header = (cells) => `\uFEFFsep=;\r\n${cells.map(csvCell).join(";")}\r\n`;
/** A plain number (a storno's amount is negative) must stay a number: only other text is defused. */
const cell = (value) => (/^-?\d+([.,]\d+)?$/.test(String(value)) ? `"${value}"` : csvCell(value));
const line = (cells) => `${cells.map(cell).join(";")}\r\n`;

/** Money columns shared by both files, from the totals of one receipt or one day. */
function moneyCells(totals, dishCents, rates, language) {
  const money = (cents) => euros(cents, language);
  const byRate = new Map(totals.vat.map((group) => [group.percent, group]));
  return [
    money(totals.grossCents),
    money(dishCents),
    money(totals.topUpsSoldCents),
    money(totals.vouchersSoldCents),
    money(totals.discountCents),
    ...rates.flatMap((rate) => {
      const group = byRate.get(rate);
      return [money(group?.grossCents ?? 0), money(group?.netCents ?? 0), money(group?.vatCents ?? 0)];
    }),
    ...PAYMENT_TYPES.map((type) => money(totals.payments[type])),
    money(totals.tips.cash),
    money(totals.tips.card),
  ];
}

function moneyHeaders(labels, rates) {
  return [
    labels.gross, labels.dishes, labels.topUp, labels.voucher, labels.discount,
    ...rates.flatMap((rate) => [labels.vatGross(rate), labels.vatNet(rate), labels.vatTax(rate)]),
    labels.cash, labels.card, labels.voucherPaid, labels.balance, labels.tipCash, labels.tipCard,
  ];
}

/**
 * The file for `kind` over `rows` (receipt rows read over range.readFrom–readTo;
 * those outside the manager's days in the restaurant's time zone are dropped).
 * Returns { csv, count } — count is the number of receipts in the days.
 */
export function accountingCsv(rows, range, timeZone, languageInput, kind) {
  const language = exportLanguage(languageInput);
  const labels = LABELS[language];
  const local = localParts(timeZone);
  const inRange = [];
  for (const row of rows) {
    const at = local(row.created_at);
    if (at.date >= range.from && at.date <= range.to) inRange.push({ row, at });
  }
  const rates = ratesOf(inRange.map(({ row }) => row));

  if (kind === "days") {
    const byDay = new Map();
    for (const item of inRange) {
      const list = byDay.get(item.at.date) ?? [];
      list.push(item.row);
      byDay.set(item.at.date, list);
    }
    let text = header([labels.days, labels.receipts, labels.stornos, ...moneyHeaders(labels, rates)]);
    const days = [...byDay.keys()].sort();
    for (const date of days) {
      const dayRows = byDay.get(date);
      const totals = closingTotals(dayRows);
      const dish = dayRows.reduce((sum, row) => sum + dishCentsOf(row).cents, 0);
      text += line([date, totals.sales, totals.stornos, ...moneyCells(totals, dish, rates, language)]);
    }
    const all = inRange.map(({ row }) => row);
    const totals = closingTotals(all);
    const dish = all.reduce((sum, row) => sum + dishCentsOf(row).cents, 0);
    text += line([labels.total, totals.sales, totals.stornos, ...moneyCells(totals, dish, rates, language)]);
    return { csv: text, count: inRange.length };
  }

  const numberOf = new Map(rows.map((row) => [row.id, row.receipt_no]));
  let text = header([
    labels.receiptNo, labels.date, labels.time, labels.type, labels.refersTo, labels.table, labels.staff,
    ...moneyHeaders(labels, rates), labels.fiscal,
  ]);
  for (const { row, at } of inRange) {
    const totals = closingTotals([row]);
    const time = `${String(at.hour).padStart(2, "0")}:${new Date(row.created_at).toISOString().slice(14, 16)}`;
    // The original may sit outside the days read; its id then stands in for its number.
    const refers = row.refers_to ? (numberOf.get(row.refers_to) ?? row.refers_to) : "";
    text += line([
      row.receipt_no, at.date, time, row.type === "storno" ? labels.storno : labels.sale, refers, row.table_no ?? "", row.staff_name ?? "",
      ...moneyCells(totals, dishCentsOf(row).cents, rates, language), row.fiscal_status ?? "",
    ]);
  }
  return { csv: text, count: inRange.length };
}

export function accountingFileName(kind, range) {
  return `${kind === "days" ? "tagesuebersicht" : "belegliste"}_${range.from}_${range.to}.csv`;
}
