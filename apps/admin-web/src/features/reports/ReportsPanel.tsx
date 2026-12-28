import { useCallback, useEffect, useRef, useState } from "react";
import type { AdminApi } from "@zhaoyun/api-client";
import type { ApiClosingTotals, ApiSalesReport } from "@zhaoyun/contracts";
import { formatMoney, useI18n } from "../../app/i18n";
import { downloadCsv } from "../../app/csv";
import type { CopyKey } from "../../app/i18n";
import { askConfirm } from "../../components/Confirm";

interface Props {
  api: AdminApi;
  /** The restaurant's time zone: "today" is its today, not the browser's. */
  timeZone: string;
  failed: (error: unknown) => void;
  notify?: (message: string) => void;
}

type Preset = "today" | "yesterday" | "week" | "month" | "lastMonth";
const PRESETS: Array<[Preset, CopyKey]> = [["today", "reportToday"], ["yesterday", "reportYesterday"], ["week", "reportWeek"], ["month", "reportMonth"], ["lastMonth", "reportLastMonth"]];

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Today in the restaurant's time zone, as YYYY-MM-DD. */
function todayIn(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function rangeOf(preset: Preset, timeZone: string): [string, string] {
  const today = todayIn(timeZone);
  const at = Date.parse(`${today}T00:00:00Z`);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  switch (preset) {
    case "today": return [today, today];
    case "yesterday": return [isoDay(at - DAY_MS), isoDay(at - DAY_MS)];
    case "week": return [isoDay(at - 6 * DAY_MS), today];
    case "month": return [`${today.slice(0, 8)}01`, today];
    case "lastMonth": {
      const first = Date.UTC(month === 1 ? year - 1 : year, month === 1 ? 11 : month - 2, 1);
      return [isoDay(first), isoDay(Date.UTC(year, month - 1, 1) - DAY_MS)];
    }
  }
}

/** The equal-length period ending the day before `from`: this week against the
 *  seven days before it, a custom span against the span of the same length
 *  right before. Always a like-for-like window, whatever the preset. */
function previousRange(from: string, to: string): [string, string] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const days = Math.round((end - start) / DAY_MS) + 1;
  const prevTo = start - DAY_MS;
  return [isoDay(prevTo - (days - 1) * DAY_MS), isoDay(prevTo)];
}

/** The change from `before` to `now` as a signed percentage, or null when
 *  there is nothing to compare against (no earlier period, or it was zero). */
function changePct(now: number, before: number | undefined): number | null {
  if (before === undefined || before === 0) return null;
  return Math.round((now - before) / before * 100);
}

const euros = (cents: number) => (cents / 100).toFixed(2);

/**
 * The whole report as one spreadsheet the owner can keep or forward: the
 * headline numbers, then payments, VAT, the dishes and the waiters, each under
 * its own heading with a blank row between. Built from the same figures the
 * page shows, so the file agrees with the screen (and the Z reports) to the cent.
 */
export function fullReportRows(
  report: ApiSalesReport,
  t: (key: CopyKey, values?: Record<string, string | number>) => string,
  itemName: (item: ApiSalesReport["items"][number]) => string
): Array<Array<string | number>> {
  const totals = report.totals;
  const rows: Array<Array<string | number>> = [];
  rows.push([t("reportsTitle"), `${report.from} — ${report.to}`]);
  rows.push([]);
  rows.push([t("reportGross"), euros(totals.salesCents)]);
  rows.push([t("reportReceipts"), totals.receipts]);
  rows.push([t("reportAverage"), euros(totals.averageCents)]);
  rows.push([t("reportStornos"), totals.stornos]);
  if ((totals.discountCents ?? 0) !== 0) rows.push([t("reportDiscounts"), euros(totals.discountCents ?? 0)]);
  if (totals.vouchersSoldCents !== 0) rows.push([t("reportVouchers"), euros(totals.vouchersSoldCents)]);
  if ((totals.tipsCents ?? 0) !== 0) rows.push([t("reportTips"), euros(totals.tipsCents ?? 0)]);
  rows.push([]);
  rows.push([t("reportPayments")]);
  for (const type of ["cash", "card", "voucher", "balance"] as const) {
    if (type === "balance" && (totals.payments.balance ?? 0) === 0) continue;
    rows.push([t(type === "cash" ? "reportCash" : type === "card" ? "reportCard" : type === "voucher" ? "reportVoucher" : "reportBalance"), euros(totals.payments[type] ?? 0)]);
  }
  rows.push([]);
  rows.push([t("reportVat"), t("billNet"), t("billVat"), t("billGross")]);
  for (const group of totals.vat) rows.push([`${group.percent}%`, euros(group.netCents), euros(group.vatCents), euros(group.grossCents)]);
  rows.push([]);
  rows.push([t("reportStaff"), t("reportReceipts"), t("reportGross"), t("reportTips")]);
  for (const person of report.staff) rows.push([person.name || t("reportConsole"), person.receipts, euros(person.grossCents), euros(person.tipsCents ?? 0)]);
  rows.push([]);
  rows.push([t("reportItems"), t("reportQuantity"), t("reportGross")]);
  for (const item of report.items) rows.push([itemName(item), item.quantity, euros(item.grossCents)]);
  return rows;
}

/**
 * One series of bars over a baseline: takings per hour or per day. Thin bars
 * with a small gap, the values on hover and in the table beside it — the
 * chart is for the shape, the table for the numbers.
 */
function Bars({ label, points, money }: { label: string; points: Array<{ key: string; label: string; cents: number; receipts: number }>; money: (cents: number) => string }) {
  const top = Math.max(1, ...points.map((point) => point.cents));
  return <figure className="report-bars" aria-label={label}>
    <div className="report-bars-plot" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
      {points.map((point) => <div className="report-bar-slot" key={point.key} data-tip={`${point.label} · ${money(point.cents)} · ${point.receipts}`} tabIndex={0} aria-label={`${point.label}: ${money(point.cents)}`}>
        <i className="report-bar" style={{ height: `${Math.max(0, point.cents) / top * 100}%` }} />
      </div>)}
    </div>
    <div className="report-bars-axis" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
      {points.map((point, index) => <span key={point.key}>{index % Math.ceil(points.length / 8) === 0 ? point.label : ""}</span>)}
    </div>
  </figure>;
}

/** The ↑/↓ against the previous period, on a tile: up is good, down is not,
 *  a flat dash when there is nothing to compare against. */
function Delta({ pct, label }: { pct: number | null; label: string }) {
  if (pct === null) return null;
  const dir = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  return <small className={`report-delta ${dir}`} data-delta={dir} title={label}>
    {dir === "up" ? "↑" : dir === "down" ? "↓" : ""}{Math.abs(pct)}%
  </small>;
}

/**
 * Sales over the manager's days: what the day closings add up to, and what
 * they do not show — the dishes, the hours, the waiters. Built from the
 * receipts on the server (shared/reports.mjs), so it agrees with the Z
 * reports to the cent.
 */
/** Whether the open-receipt figures differ from those the page was showing. */
export function closingFiguresChanged(shown: Pick<ApiClosingTotals, "grossCents" | "sales" | "stornos"> | null, fresh: Pick<ApiClosingTotals, "grossCents" | "sales" | "stornos">): boolean {
  return Boolean(shown) && (fresh.grossCents !== shown!.grossCents || fresh.sales !== shown!.sales || fresh.stornos !== shown!.stornos);
}

type ClosingOutcome =
  | { status: "unavailable" }
  | { status: "empty" | "cancelled"; totals: ApiClosingTotals }
  | { status: "closed"; closingNo: number };

/**
 * The day-closing steps, apart from the screen: fetch today's figures (no box
 * if they cannot be fetched — a closing is irreversible, never confirm blind),
 * ask with those figures, then close. The caller guards against a second run.
 */
export async function closeDayFlow(deps: {
  shown: ApiClosingTotals | null;
  preview: () => Promise<ApiClosingTotals>;
  ask: (request: { message: string; details: string[]; confirmLabel: string; danger: boolean }) => Promise<boolean>;
  closeDay: () => Promise<{ closing: { closingNo: number } }>;
  text: (key: string, values?: Record<string, string | number>) => string;
  money: (cents: number) => string;
}): Promise<ClosingOutcome> {
  let fresh: ApiClosingTotals;
  try { fresh = await deps.preview(); } catch { return { status: "unavailable" }; }
  if (fresh.sales === 0 && fresh.stornos === 0) return { status: "empty", totals: fresh };
  const details = [deps.text("closingConfirmDetails", { amount: deps.money(fresh.grossCents), sales: fresh.sales, stornos: fresh.stornos })];
  if (closingFiguresChanged(deps.shown, fresh)) details.unshift(deps.text("closingFiguresUpdated"));
  const ok = await deps.ask({ message: deps.text("closingConfirm"), details, confirmLabel: deps.text("closingCloseAction"), danger: true });
  if (!ok) return { status: "cancelled", totals: fresh };
  return { status: "closed", closingNo: (await deps.closeDay()).closing.closingNo };
}

export function ReportsPanel({ api, timeZone, failed, notify }: Props) {
  const { t, language } = useI18n();
  const [range, setRange] = useState<[string, string]>(() => rangeOf("today", timeZone));
  const [preset, setPreset] = useState<Preset | null>("today");
  const [report, setReport] = useState<ApiSalesReport | null>(null);
  // The same-length period right before this one, for the ↑/↓ against it.
  const [previous, setPrevious] = useState<ApiSalesReport["totals"] | null>(null);
  const [closingTotals, setClosingTotals] = useState<ApiClosingTotals | null>(null);
  const [closingBusy, setClosingBusy] = useState(false);
  const [rangeError, setRangeError] = useState("");
  const [busy, setBusy] = useState(false);
  const reqSeqRef = useRef(0);
  const money = (cents: number) => formatMoney(cents, language);

  const loadClosingPreview = useCallback(async () => {
    try {
      const { totals: openTotals } = await api.closingPreview();
      setClosingTotals(openTotals);
    } catch { /* closing preview is optional for offline / non-register modes */ }
  }, [api]);

  const load = useCallback(async (from: string, to: string) => {
    const seq = ++reqSeqRef.current;
    setBusy(true);
    setPrevious(null);
    try {
      const next = (await api.salesReport(from, to)).report;
      if (reqSeqRef.current !== seq) return;
      setReport(next);
      const [prevFrom, prevTo] = previousRange(from, to);
      // The comparison is a nicety: if it fails, the report itself still shows.
      api.salesReport(prevFrom, prevTo).then((result) => {
        if (reqSeqRef.current === seq) setPrevious(result.report.totals);
      }).catch(() => {});
    } catch (error) {
      if (reqSeqRef.current === seq) failed(error);
    } finally {
      if (reqSeqRef.current === seq) setBusy(false);
    }
  }, [api, failed]);

  useEffect(() => { void load(range[0], range[1]); }, [load, range]);
  useEffect(() => { void loadClosingPreview(); }, [loadClosingPreview]);

  const closingRun = useRef(false);
  async function runClosing() {
    // One run at a time, from the first tap to the last step: a second tap while
    // the figures are fetched or the box is open must not queue another box.
    if (closingRun.current) return;
    closingRun.current = true;
    setClosingBusy(true);
    try {
      const outcome = await closeDayFlow({
        shown: closingTotals,
        preview: async () => (await api.closingPreview()).totals,
        ask: askConfirm,
        closeDay: () => api.closeDay(),
        text: (key, values) => t(key as CopyKey, values),
        money
      });
      if (outcome.status === "unavailable") { notify?.(t("closingPreviewFailed")); return; }
      if (outcome.status !== "closed") {
        setClosingTotals(outcome.totals);
        if (outcome.status === "empty") notify?.(t("closingEmpty"));
        return;
      }
      notify?.(t("closingDone", { seq: outcome.closingNo }));
      await Promise.all([loadClosingPreview(), load(range[0], range[1])]);
    } catch (error) {
      failed(error);
    } finally {
      closingRun.current = false;
      setClosingBusy(false);
    }
  }

  /** The tax adviser's file for the days shown (manager only; the server writes it to the audit log). */
  async function accountantFile(kind: "receipts" | "days") {
    if (!report) return;
    try {
      const { blob, fileName } = await api.exportAccounting(report.from, report.to, kind, language);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { notify?.(t("reportAccountantFailed")); }
  }

  const pick = (next: Preset) => { setRangeError(""); setPreset(next); setRange(rangeOf(next, timeZone)); };
  const itemName = (item: ApiSalesReport["items"][number]) => item.names?.[language] || item.name;
  const totals = report?.totals;
  const tipped = Boolean(report?.staff.some((person) => person.tipsCents));
  const suffix = report ? `${report.from}_${report.to}` : "";

  return <section id="reportsPanel" className="admin-panel active"><div className="settings-page">
    <div className="list-head">
      <div>
        <h1>{t("reportsTitle")}</h1>
      </div>
      {report && (totals?.receipts !== 0 || totals?.stornos !== 0) && <div className="list-head-actions">
        <button type="button" className="ghost-action" data-action="accountant-receipts" onClick={() => void accountantFile("receipts")}>⬇ {t("reportAccountantReceipts")}</button>
        <button type="button" className="ghost-action" data-action="accountant-days" onClick={() => void accountantFile("days")}>⬇ {t("reportAccountantDays")}</button>
        <button type="button" className="ghost-action" data-action="report-csv" onClick={() => downloadCsv(`sales-report_${suffix}.csv`, fullReportRows(report, t, itemName))}>⬇ {t("reportExportAll")}</button>
      </div>}
    </div>

    <div className="report-range">
      <div className="report-presets" role="group" aria-label={t("reportRange")}>
        {PRESETS.map(([key, label]) => <button key={key} type="button" className={preset === key ? "primary-action" : "ghost-action"} aria-pressed={preset === key} onClick={() => pick(key)}>{t(label)}</button>)}
      </div>
      <form className="report-dates" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const from = String(data.get("from") || "");
        const to = String(data.get("to") || "");
        if (from && to && from > to) { setRangeError(t("reportDateRangeInvalid")); return; }
        setRangeError("");
        setPreset(null);
        setRange([from, to]);
      }}>
        <label><span>{t("reportFrom")}</span><input name="from" type="date" required defaultValue={range[0]} key={`from-${range[0]}`} /></label>
        <label><span>{t("reportTo")}</span><input name="to" type="date" required defaultValue={range[1]} key={`to-${range[1]}`} /></label>
        <button type="submit" className="ghost-action" disabled={busy}>{t("reportShow")}</button>
      </form>
      {rangeError && <p className="form-error" role="alert">{rangeError}</p>}
    </div>

    {report && totals && <>
      <div className="report-tiles">
        <div className="report-tile"><small>{t("reportGross")}</small><b data-report="gross">{money(totals.salesCents)}</b><Delta pct={changePct(totals.salesCents, previous?.salesCents)} label={t("reportVsPrev")} /></div>
        <div className="report-tile"><small>{t("reportReceipts")}</small><b data-report="receipts">{totals.receipts}</b><Delta pct={changePct(totals.receipts, previous?.receipts)} label={t("reportVsPrev")} /></div>
        <div className="report-tile"><small>{t("reportAverage")}</small><b>{money(totals.averageCents)}</b></div>
        <div className="report-tile"><small>{t("reportStornos")}</small><b>{totals.stornos}</b></div>
        {(totals.discountCents ?? 0) !== 0 && <div className="report-tile"><small>{t("reportDiscounts")}</small><b>{money(totals.discountCents ?? 0)}</b></div>}
        {totals.vouchersSoldCents !== 0 && <div className="report-tile"><small>{t("reportVouchers")}</small><b>{money(totals.vouchersSoldCents)}</b></div>}
        {(totals.topUpsSoldCents ?? 0) !== 0 && <div className="report-tile"><small>{t("reportTopUps")}</small><b>{money(totals.topUpsSoldCents ?? 0)}</b></div>}
        {(totals.tipsCents ?? 0) !== 0 && <div className="report-tile"><small>{t("reportTips")}</small><b data-report="tips">{money(totals.tipsCents ?? 0)}</b></div>}
      </div>

      {totals.receipts === 0 && totals.stornos === 0 ? <div className="admin-empty">{t("reportEmpty")}</div> : <div className="report-grid">
        <section className="report-card">
          <h2>{t("reportByHour")}</h2>
          <Bars label={t("reportByHour")} money={money} points={report.hours.map((hour) => ({ key: String(hour.hour), label: `${String(hour.hour).padStart(2, "0")}:00`, cents: hour.grossCents, receipts: hour.receipts }))} />
        </section>

        {report.days.length > 1 && <section className="report-card">
          <div className="report-card-head">
            <h2>{t("reportByDay")}</h2>
            <button type="button" className="ghost-action" onClick={() => downloadCsv(`sales-days_${suffix}.csv`, [[t("reportDate"), t("reportReceipts"), t("reportGross")], ...report.days.map((day) => [day.date, day.receipts, euros(day.grossCents)])])}>⬇ CSV</button>
          </div>
          <Bars label={t("reportByDay")} money={money} points={report.days.map((day) => ({ key: day.date, label: day.date.slice(5), cents: day.grossCents, receipts: day.receipts }))} />
        </section>}

        <section className="report-card">
          <h2>{t("reportPayments")}</h2>
          <table className="report-table">
            <tbody>{(["cash", "card", "voucher", "balance"] as const).map((type) => (type === "balance" && (totals.payments.balance ?? 0) === 0 ? null : <tr key={type}><td>{t(type === "cash" ? "reportCash" : type === "card" ? "reportCard" : type === "voucher" ? "reportVoucher" : "reportBalance")}</td><td>{money(totals.payments[type] ?? 0)}</td></tr>))}</tbody>
          </table>
          <h2>{t("reportVat")}</h2>
          <table className="report-table">
            <thead><tr><th>{t("billRate")}</th><th>{t("billNet")}</th><th>{t("billVat")}</th><th>{t("billGross")}</th></tr></thead>
            <tbody>{totals.vat.map((group) => <tr key={group.percent}><td>{group.percent}%</td><td>{money(group.netCents)}</td><td>{money(group.vatCents)}</td><td>{money(group.grossCents)}</td></tr>)}</tbody>
          </table>
        </section>

        <section className="report-card">
          <h2>{t("reportStaff")}</h2>
          <table className="report-table">
            <thead><tr><th>{t("reportWaiter")}</th><th>{t("reportReceipts")}</th><th>{t("reportGross")}</th>{tipped && <th>{t("reportTips")}</th>}</tr></thead>
            <tbody>{report.staff.map((person) => <tr key={person.name}><td>{person.name || t("reportConsole")}</td><td>{person.receipts}</td><td>{money(person.grossCents)}</td>{tipped && <td>{money(person.tipsCents ?? 0)}</td>}</tr>)}</tbody>
          </table>
        </section>

        {report.delivery?.some((entry) => entry.orders || entry.rejected || entry.cancelled) && <section className="report-card" id="reportDelivery">
          <h2>{t("dlReportTitle")}</h2>
          <table className="report-table">
            <thead><tr><th>{t("dlPlatform")}</th><th>{t("dlOrders")}</th><th>{t("reportGross")}</th><th>{t("dlStatus_rejected")}</th><th>{t("dlStatus_cancelled")}</th></tr></thead>
            <tbody>{report.delivery.map((entry) => <tr key={entry.provider}><td>{entry.name}</td><td>{entry.orders}</td><td>{money(entry.grossCents)}</td><td>{entry.rejected}</td><td>{entry.cancelled}</td></tr>)}</tbody>
          </table>
        </section>}

        <section className="report-card report-card-wide">
          <div className="report-card-head">
            <h2>{t("reportItems")}</h2>
            <button type="button" className="ghost-action" data-action="items-csv" onClick={() => downloadCsv(`sales-dishes_${suffix}.csv`, [[t("reportDish"), t("reportQuantity"), t("reportGross")], ...report.items.map((item) => [itemName(item), item.quantity, euros(item.grossCents)])])}>⬇ CSV</button>
          </div>
          <table className="report-table report-items">
            <thead><tr><th>#</th><th>{t("reportDish")}</th><th>{t("reportQuantity")}</th><th>{t("reportGross")}</th><th>{t("reportShare")}</th></tr></thead>
            <tbody>{report.items.map((item, index) => <tr key={`${item.name}-${index}`}>
              <td>{index + 1}</td><td>{itemName(item)}</td><td>{item.quantity}</td><td>{money(item.grossCents)}</td>
              <td>{totals.salesCents ? `${Math.round(item.grossCents / totals.salesCents * 1000) / 10}%` : "—"}</td>
            </tr>)}</tbody>
          </table>
        </section>
      </div>}

      {closingTotals && <section className="report-card report-closing-card" id="reportClosing" aria-labelledby="closingTitle">
        <div className="report-card-head">
          <h2><span id="closingTitle">{t("closingTitle")}</span></h2>
          <div className="list-head-actions">
            <button type="button" className="ghost-action" disabled={closingBusy} onClick={() => void loadClosingPreview()}>↻ {t("closingPreviewAction")}</button>
            <button type="button" className="primary-action" disabled={closingBusy || (closingTotals.sales === 0 && closingTotals.stornos === 0)} onClick={() => void runClosing()}>{t("closingCloseAction")}</button>
          </div>
        </div>
        {closingTotals.sales === 0 && closingTotals.stornos === 0 ? <p className="report-closing-meta">{t("closingEmpty")}</p> : <>
          <p className="report-closing-meta">{closingTotals.firstReceiptNo != null ? `#${closingTotals.firstReceiptNo} – #${closingTotals.lastReceiptNo}` : t("closingFreshStart")}</p>
          <table className="report-table">
            <tbody>
              <tr><td>{t("closingReceipts")}</td><td>{closingTotals.sales}{closingTotals.stornos ? ` (${closingTotals.stornos} storno)` : ""}</td></tr>
              <tr><td>{t("closingTotal")}</td><td><b>{money(closingTotals.grossCents)}</b></td></tr>
              <tr><td>{t("reportCash")}</td><td>{money(closingTotals.payments.cash ?? 0)}</td></tr>
              <tr><td>{t("reportCard")}</td><td>{money(closingTotals.payments.card ?? 0)}</td></tr>
              {(closingTotals.payments.voucher ?? 0) !== 0 && <tr><td>{t("reportVoucher")}</td><td>{money(closingTotals.payments.voucher ?? 0)}</td></tr>}
              {(closingTotals.payments.balance ?? 0) !== 0 && <tr><td>{t("reportBalance")}</td><td>{money(closingTotals.payments.balance ?? 0)}</td></tr>}
            </tbody>
          </table>
        </>}
      </section>}
    </>}
  </div></section>;
}
