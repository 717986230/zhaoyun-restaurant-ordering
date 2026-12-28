import { useRef, useState } from "react";
import type { FormEvent } from "react";
import type { RestaurantTable, StaffRole, TableOverview } from "@zhaoyun/api-client";
import type { ApiBill, ApiServiceRequest, ApiToday, MenuLanguage, PosStaffActivity } from "@zhaoyun/contracts";
import { formatMoney, formatTime, useI18n } from "../../app/i18n";
import type { CopyKey } from "../../app/i18n";
import { ORDER_STATUS_KEYS } from "../board/BoardPanel";
import { jumpLinkProps } from "../../app/pwa";
import { Drawer } from "../../components/Drawer";
import { TableCards } from "./TableCards";
import { entryUrl } from "./tableLinks";
import { downloadQrCard } from "../qr/qrCard";
import { askConfirm } from "../../components/Confirm";

const STATE_KEYS: Record<TableOverview["state"], CopyKey> = {
  free: "tableFree",
  seated: "tableSeated",
  locked: "tableLocked"
};

const euro = (amount: number) => Math.round(amount * 100);

interface Props {
  tables: TableOverview[];
  /** The waiters now (the manager's view; empty otherwise). */
  staff: PosStaffActivity[];
  requests?: ApiServiceRequest[];
  bookings?: ApiToday["bookings"];
  onRequestStatus?: (id: string, status: ApiServiceRequest["status"]) => Promise<void>;
  bill: ApiBill | null;
  role: StaffRole | null;
  busy: boolean;
  /** The registered tables with their codes, for the printable cards. */
  registeredTables: RestaurantTable[];
  restaurantName: string;
  menuLanguages: MenuLanguage[];
  apiBase: string;
  /** A table's code changed: its old card stops working. */
  onRotateToken: (table: string, label: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onLock: (table: string, locked: boolean) => Promise<void>;
  onOpenBill: (table: string) => Promise<void>;
  onCancelOrders?: (orderIds: string[]) => Promise<void>;
  onCloseBill: () => void;
  /** The bill on the front printer, for the guest to read; it marks nothing paid. */
  onPrintBill: (table: string) => Promise<void>;
  /** Open a table for its guests to order from their phones (开台), or close it. */
  onOrdering: (table: string, open: boolean) => Promise<void>;
  /** The manager's: the default tables 1 to count set up, so they can be edited. */
  onSetUpTables: (count: number) => Promise<boolean>;
  /** One click: create the tables 1 … count. */
  onGenerateNumbered: (count: number) => Promise<boolean>;
  /** One click: create A1 … A{perLetter}, B1 … for `letters` zones. */
  onGenerateLettered: (letters: number, perLetter: number) => Promise<boolean>;
  onAddTable: (table: string) => Promise<boolean>;
  onRenameTable: (table: string, input: { table?: string; label?: string }) => Promise<boolean>;
  onDeleteTable: (table: string) => Promise<void>;
}

/** Someone is at the table: its number waits until they are gone. */
const inUse = (table: TableOverview) => table.orders.length > 0 || Boolean(table.openOn) || Boolean(table.orderingUntil);

/** The names a lettered run would make, so the preview and the server agree. Capped at 400. */
function letteredNames(letters: number, perLetter: number): string[] {
  const names: string[] = [];
  for (let zone = 0; zone < letters && names.length < 400; zone += 1) {
    const letter = String.fromCharCode(65 + zone);
    for (let n = 1; n <= perLetter && names.length < 400; n += 1) names.push(`${letter}${n}`);
  }
  return names;
}
function numberedNames(count: number): string[] {
  return Array.from({ length: Math.max(0, Math.min(200, count)) }, (_, index) => String(index + 1));
}
/** A short "A1, A2 … C4" for the preview: the first two and the last. */
function sampleOf(names: string[]): string {
  if (names.length <= 3) return names.join(", ");
  return `${names[0]}, ${names[1]} … ${names[names.length - 1]}`;
}
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(value || lo)));

/** Derive zone prefix from table code (e.g. A1 -> A, VIP2 -> VIP, 12 -> #). */
function zoneOf(table: string): string {
  const trimmed = table.trim().toUpperCase();
  const match = /^([A-Z]+)\d/.exec(trimmed);
  if (match) return match[1]!;
  if (/^\d+$/.test(trimmed)) return "#";
  return trimmed.slice(0, 1) || "#";
}

function sortZones(zones: string[]): string[] {
  return [...zones].sort((a, b) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
}

function zoneText(zone: string, language: string): string {
  if (zone === "#") return language === "zh" ? "数字区" : language === "de" ? "Nummern" : "Numbers";
  return language === "zh" ? `${zone} 区` : language === "de" ? `Bereich ${zone}` : `Zone ${zone}`;
}

/** The default tables standing in until the room is set up: 1, 2, 3 … with none missing. */
function defaultCount(tables: TableOverview[]) {
  const numbers = new Set(tables.filter((table) => !table.registered).map((table) => table.table));
  let count = 0;
  while (numbers.has(String(count + 1))) count += 1;
  return count;
}

/** The number after the highest one in the room: what "+ add table" suggests. */
function nextNumber(tables: TableOverview[]) {
  return String(tables.reduce((high, table) => /^\d+$/.test(table.table) ? Math.max(high, Number(table.table)) : high, 0) + 1);
}

/**
 * The room, one card per table.
 *
 * The order board answers "what is the kitchen doing"; this answers "what is
 * happening at table 7", which is the question a waiter and a manager actually
 * ask. Every registered table is here whether or not anyone is sitting at it,
 * and a table with orders on it that nobody registered is here too — someone
 * scanned a card that was later deleted, and pretending it does not exist does
 * not make its bill go away.
 *
 * Locking is service state: it stops the table adding to a bill that is about
 * to be paid, and the receipt that pays the last of it releases it, so nobody
 * has to remember to unlock anything afterwards.
 */
export function TablesPanel(props: Props) {
  const { t, language } = useI18n();
  // A paid-out online pickup (总额 0 的自取单) has nothing left to collect, so it
  // drops off the floor — left on, it read as a phantom table nobody could
  // clear, and its empty 「结账」 would not close. Every count and list below
  // works off this cleaned view so the badges match what is actually shown.
  const settledPickup = (table: TableOverview) => table.table.startsWith("TA-") && table.total <= 0;
  const floor = props.tables.filter((table) => !settledPickup(table));
  const seated = floor.filter((table) => table.state !== "free");
  const takings = floor.reduce((sum, table) => sum + table.total, 0);
  const manager = props.role === "manager";
  const [editing, setEditing] = useState(false);
  // The 桌位设置 menu: it folds again once a choice is made.
  const setupMenu = useRef<HTMLDetailsElement | null>(null);
  const closeSetupMenu = () => { if (setupMenu.current) setupMenu.current.open = false; };
  // The table whose number and label are being changed, in its own card.
  const [renaming, setRenaming] = useState<string | null>(null);
  // Which tables the grid shows: everything, or one state at a time.
  const [filter, setFilter] = useState<"all" | TableOverview["state"]>("all");
  const [zoneFilter, setZoneFilter] = useState<string>("all");
  const [compact, setCompact] = useState(false);
  const [selectedTableName, setSelectedTableName] = useState<string | null>(null);
  // The printable QR cards for the room.
  const [showCards, setShowCards] = useState(false);
  // The one-click generator (shown in edit mode): by letter (A1, A2 …) or by number.
  const [genMode, setGenMode] = useState<"letter" | "number">("letter");
  const [genLetters, setGenLetters] = useState(4);
  const [genPerLetter, setGenPerLetter] = useState(4);
  const [genCount, setGenCount] = useState(20);
  const [generating, setGenerating] = useState(false);
  const genNames = genMode === "letter" ? letteredNames(genLetters, genPerLetter) : numberedNames(genCount);
  const existingNames = new Set(props.tables.map((table) => table.table));
  const genSkip = genNames.filter((name) => existingNames.has(name)).length;
  async function generate() {
    if (!genNames.length || generating) return;
    setGenerating(true);
    try {
      if (genMode === "letter") await props.onGenerateLettered(genLetters, genPerLetter);
      else await props.onGenerateNumbered(genCount);
    } finally {
      setGenerating(false);
    }
  }
  // A registered table's code: the overview carries no token, the registry does.
  const registeredOf = (table: string) => props.registeredTables.find((entry) => entry.table === table);
  const visible = floor.filter((table) => filter === "all" || table.state === filter);
  const room = props.tables.filter((table) => !table.table.startsWith("TA-"));

  async function startEditing() {
    // The default 1 to N are not tables yet: set them up first, once.
    const count = room.some((table) => table.registered) ? 0 : defaultCount(room);
    if (count && (!await askConfirm({ message: t("tablesSetUpConfirm", { count }) }) || !await props.onSetUpTables(count))) return;
    setEditing(true);
  }

  async function addTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const table = String(new FormData(form).get("table") || "").trim().toUpperCase();
    if (table && await props.onAddTable(table)) form.reset();
  }

  async function rename(event: FormEvent<HTMLFormElement>, from: TableOverview) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const table = String(data.get("table") || "").trim().toUpperCase();
    const label = String(data.get("label") || "").trim();
    const changes = { ...(table && table !== from.table ? { table } : {}), ...(label !== from.label ? { label } : {}) };
    if (!Object.keys(changes).length || await props.onRenameTable(from.table, changes)) setRenaming(null);
  }

  const onlineStaff = props.staff.filter((person) => person.online);
  return <section id="tablesPanel" className="admin-panel active">
    <div className="list-head">
      <div>
        <h1>{t("tablesTitle")}</h1>
        <p>{t("tablesLead", { seated: seated.length, total: takings.toFixed(2) })}</p>
      </div>
      <div className="list-head-actions">
        {manager && editing && <button className="primary-action" data-action="edit-tables" disabled={props.busy}
          onClick={() => { setEditing(false); setRenaming(null); }}>{t("tablesEditDone")}</button>}
        {manager && <details className="head-menu" ref={setupMenu}>
          <summary className="ghost-action" data-action="table-setup">{t("tablesSetup")} ▾</summary>
          <div className="head-menu-list">
            <button className="ghost-action" data-action="generate-tables" disabled={props.busy} onClick={() => { closeSetupMenu(); void startEditing(); }}>{t("tablesGenerate")}</button>
            {!editing && <button className="ghost-action" data-action="edit-tables" disabled={props.busy} onClick={() => { closeSetupMenu(); void startEditing(); }}>{t("tablesEdit")}</button>}
            <button className="ghost-action" disabled={props.busy || !props.registeredTables.length} onClick={() => { closeSetupMenu(); setShowCards(true); }}>{t("printCards")}</button>
          </div>
        </details>}
        <button className="ghost-action" onClick={() => void props.onRefresh()} disabled={props.busy}>{t("refresh")}</button>
      </div>
    </div>

    <div className="filter-tabs" role="group" aria-label={t("tablesTitle")}>
      {(["all", "free", "seated", "locked"] as const).map((value) => {
        const count = value === "all" ? floor.length : floor.filter((table) => table.state === value).length;
        return <button key={value} className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === "all" ? t("filterAll") : t(STATE_KEYS[value])} · {count}</button>;
      })}
      <button type="button" className={`tables-compact-btn ${compact ? "active" : ""}`} aria-pressed={compact} onClick={() => setCompact((on) => !on)}>{t("tablesCompact")}</button>
    </div>

    {editing && <section className="table-editor" aria-label={t("tablesEdit")}>
      <div className="table-generator">
        <h3>{t("genHeading")}</h3>
        <div className="report-presets table-gen-modes" role="group" aria-label={t("genHeading")}>
          <button type="button" className={genMode === "letter" ? "primary-action" : "ghost-action"} aria-pressed={genMode === "letter"} onClick={() => setGenMode("letter")}>{t("genModeLetter")}</button>
          <button type="button" className={genMode === "number" ? "primary-action" : "ghost-action"} aria-pressed={genMode === "number"} onClick={() => setGenMode("number")}>{t("genModeNumber")}</button>
        </div>
        <div className="field-grid">
          {genMode === "letter" ? <>
            <label><span>{t("genLetterZones")}</span><input type="number" min={1} max={26} value={genLetters} onChange={(event) => setGenLetters(clamp(Number(event.target.value), 1, 26))} /></label>
            <label><span>{t("genPerLetter")}</span><input type="number" min={1} max={99} value={genPerLetter} onChange={(event) => setGenPerLetter(clamp(Number(event.target.value), 1, 99))} /></label>
          </> : <label><span>{t("genNumberCount")}</span><input type="number" min={1} max={200} value={genCount} onChange={(event) => setGenCount(clamp(Number(event.target.value), 1, 200))} /></label>}
        </div>
        <p className="settings-hint" aria-live="polite">
          {t("genPreview", { count: genNames.length, sample: sampleOf(genNames) })}
          {genSkip > 0 && <> {t("genPreviewSkip", { skip: genSkip })}</>}
        </p>
        <button type="button" className="primary-action" disabled={props.busy || generating || !genNames.length} onClick={() => void generate()}>{t("genCreate")}</button>
      </div>

      <form className="table-editor-add" onSubmit={(event) => void addTable(event)}>
        <label><span>{t("tableNumber")}</span>
          <input key={nextNumber(room)} name="table" required maxLength={8} pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,7}" autoCapitalize="characters" defaultValue={nextNumber(room)} />
        </label>
        <button className="primary-action" type="submit" disabled={props.busy}>{t("tableAdd")}</button>
      </form>
    </section>}

    {onlineStaff.length > 0 && <section className="staff-live" aria-label={t("staffLive")}>
      {onlineStaff.map((person) => <article key={person.id} data-staff={person.name} className="staff-live-card online">
        <div className="staff-live-head">
          <i aria-hidden="true" />
          <b>{person.name}</b>
          <small>{person.online ? person.devices.join(" · ") : t("staffOffline")}</small>
        </div>
        <p>{person.tables.length ? t("staffTables", { tables: person.tables.join(", ") }) : t("staffNoTables")}</p>
        <p className="staff-live-shift">{t("staffShift", {
          receipts: person.shift.receipts,
          total: formatMoney(person.shift.grossCents, language),
          cash: formatMoney(person.shift.payments.cash, language)
        })}</p>
      </article>)}
    </section>}

    {(() => {
    // Takeaway (TA-…) is an online pickup order, not a seat in the room. It
    // rode in the same grid as the real tables and read as a phantom table
    // nobody could clear; give it its own section so the floor list is only
    // the floor. Both lists honour the state filter above.
    //
    // Only a pickup with money still to collect belongs on the floor: a paid
    // one (total 0) has nothing to settle, so its 「结账」 opened an empty bill
    // the user could not clear. `visible` already drops those (via `floor`);
    // the explicit guard here keeps the takeaway list honest on its own.
    const callTables = new Set((props.requests ?? []).filter((req) => req.status === "open").map((req) => req.table.toUpperCase()));
    const bookedTables = new Set((props.bookings ?? []).filter((b) => b.table && b.status !== "seated").map((b) => b.table!.toUpperCase()));
    const priorityOf = (table: TableOverview) => {
      const code = table.table.toUpperCase();
      if (callTables.has(code)) return 0;
      if (table.state === "seated") return 1;
      if (table.state === "locked") return 2;
      if (bookedTables.has(code)) return 3;
      return 4;
    };
    const dineIn = visible.filter((table) => !table.table.startsWith("TA-")).sort((a, b) => priorityOf(a) - priorityOf(b));
    const takeaway = visible.filter((table) => table.table.startsWith("TA-") && table.total > 0);
    const renderTile = (table: TableOverview) => {
      const takeawayTile = table.table.startsWith("TA-");
      // Open on a POS: that device's table. The console looks, and touches nothing.
      const held = Boolean(table.openOn);
      const holder = table.openOn?.staffName ?? "?";
      const lockedTitle = held ? t("tableLockedOnPosHint", { name: holder }) : "";
      const openCalls = takeawayTile ? [] : (props.requests ?? []).filter((req) => req.status === "open" && req.table.toUpperCase() === table.table.toUpperCase());
      const nextBooking = takeawayTile ? undefined : (props.bookings ?? []).find((booking) => booking.table?.toUpperCase() === table.table.toUpperCase() && booking.status !== "seated");
      const dishCount = table.orders.reduce(
        (sum, order) => sum + order.items.reduce((itemSum, item) => itemSum + Math.max(0, item.qty - (item.voided ?? 0)), 0),
        0
      );
      const summaryLabel = language === "zh"
        ? `${table.orders.length} 单 · ${dishCount} 份菜品`
        : language === "de"
          ? `${table.orders.length} Best. · ${dishCount} Pos.`
          : `${table.orders.length} order${table.orders.length === 1 ? "" : "s"} · ${dishCount} item${dishCount === 1 ? "" : "s"}`;
      const viewHint = language === "zh" ? "点开看菜品 ›" : language === "de" ? "Details ›" : "View ›";
      return <article
        className={`table-tile ${table.state} ${held ? "claimed" : ""} ${takeawayTile ? "takeaway" : ""} ${openCalls.length ? "has-call" : ""} ${selectedTableName === table.table ? "picked" : ""}`}
        key={table.table}
        data-table={table.table}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, a, input, form, label")) return;
          if (props.bill) props.onCloseBill();
          setSelectedTableName(table.table);
        }}
      >
      <div className="table-tile-head">
        <b>{takeawayTile ? t("pickupShort", { no: table.table.replace(/^TA-/, "") }) : t("table", { table: table.table })}</b>
        <span className={`status ${table.state}`}>{takeawayTile ? t("channelPickup") : t(STATE_KEYS[table.state])}</span>
      </div>
      {nextBooking && <p className="table-booking-badge">📅 {t("tableBookingBadge", { time: nextBooking.time, name: nextBooking.name, n: nextBooking.party })}</p>}
      {openCalls.length > 0 && <ul className="table-calls">{openCalls.map((req) => <li key={req.id}>
        <span>🔔 {req.type}</span>
        {props.onRequestStatus && <button type="button" className="ghost-action" disabled={props.busy} onClick={() => void props.onRequestStatus!(req.id, "completed")}>{t("tableCallDone")}</button>}
      </li>)}</ul>}
      {held && <span className="table-open-on" title={lockedTitle}>{t("tableLockedOnPos", { name: holder })}</span>}
      {table.orderingUntil && <span className="table-ordering">{t("tableOrderingUntil", { time: formatTime(table.orderingUntil, language) })}</span>}
      {(() => {
        const meta = [
          table.label,
          table.since ? t("tableSince", { time: formatTime(table.since, language) }) : "",
          // 「未登记」 only means something for a real table nobody registered; a
          // pickup is never a registered seat, so the note would just confuse.
          table.registered || takeawayTile ? "" : t("tableUnregistered"),
          table.enabled ? "" : t("tableDisabled")
        ].filter(Boolean).join(" · ");
        return meta ? <small className="table-tile-meta">{meta}</small> : null;
      })()}

      {table.orders.length ? <>
        <div className="table-tile-summary">
          <span>{summaryLabel}</span>
          <small>{viewHint}</small>
        </div>
        <div className="table-tile-total"><span>{t("tableOpen")}</span><b>{formatMoney(euro(table.total), language)}</b></div>
      </> : null}

      {takeawayTile
        ? <div className="board-actions">
          {table.orders.length > 0 && (table.total <= 0 && props.onCancelOrders && table.orders.some((order) => order.status !== "completed")
            ? <button className="danger-action" disabled={props.busy} onClick={() => { void askConfirm({ message: t("tableCancelZeroConfirm", { table: table.table }), danger: true }).then((ok) => { if (ok) void props.onCancelOrders!(table.orders.filter((order) => order.status !== "completed").map((order) => order.id)); }); }}>{t("tableCancelZero")}</button>
            : <button className="primary-action" disabled={props.busy} onClick={() => void props.onOpenBill(table.table)}>{t("tableSettle")}</button>)}
        </div>
        : editing ? (renaming === table.table
        ? <form className="table-rename" onSubmit={(event) => void rename(event, table)}>
          <label><span>{t("tableNumber")}</span><input name="table" required maxLength={8} pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,7}" autoCapitalize="characters" defaultValue={table.table} disabled={inUse(table)} autoFocus /></label>
          <label><span>{t("tableNote")}</span><input name="label" maxLength={64} defaultValue={table.label} placeholder={t("tableNotePlaceholder")} /></label>
          <div className="board-actions">
            <button className="ghost-action" type="button" onClick={() => setRenaming(null)}>{t("cancel")}</button>
            <button className="primary-action" type="submit" disabled={props.busy}>{t("save")}</button>
          </div>
        </form>
        : <div className="board-actions">
          {inUse(table) && <small className="table-in-use">{t("tableInUseHint")}</small>}
          {registeredOf(table.table) && <button className="ghost-action" disabled={props.busy} onClick={() => void downloadQrCard({ url: entryUrl(props.apiBase, registeredOf(table.table)!), restaurantName: props.restaurantName, menuLanguages: props.menuLanguages, table: table.table, label: table.label })}>⬇ {t("qrShort")}</button>}
          <button className="ghost-action" data-action="rotate-token" disabled={props.busy || !table.registered} onClick={() => void props.onRotateToken(table.table, table.label)}>{t("rotateToken")}</button>
          <button className="ghost-action" data-action="rename" disabled={props.busy || !table.registered || held} onClick={() => setRenaming(table.table)}>{t("tableRename")}</button>
          <button className="danger-action" data-action="remove" disabled={props.busy || !table.registered || inUse(table)}
            onClick={() => { void askConfirm({ message: t("tableRemoveConfirm", { table: table.table }), danger: true }).then((ok) => { if (ok) void props.onDeleteTable(table.table); }); }}>{t("delete")}</button>
        </div>)
      : <div className="board-actions">
        <button
          className="ghost-action"
          disabled={props.busy || !table.registered || held}
          title={held ? lockedTitle : table.registered ? "" : t("tableRegisterFirst")}
          onClick={() => void props.onLock(table.table, !table.locked)}
        >{t(table.locked ? "tableUnlock" : "tableLock")}</button>
        <button className="ghost-action" disabled={props.busy || held} title={lockedTitle} onClick={() => void props.onOrdering(table.table, !table.orderingUntil)}>
          {t(table.orderingUntil ? "closeForOrdering" : "openForOrdering")}
        </button>
        {table.orders.length > 0 && (table.total <= 0 && props.onCancelOrders && table.orders.some((order) => order.status !== "completed")
          ? <button className="danger-action" disabled={props.busy} onClick={() => { void askConfirm({ message: t("tableCancelZeroConfirm", { table: table.table }), danger: true }).then((ok) => { if (ok) void props.onCancelOrders!(table.orders.filter((order) => order.status !== "completed").map((order) => order.id)); }); }}>{t("tableCancelZero")}</button>
          : <button className="primary-action" disabled={props.busy} onClick={() => void props.onOpenBill(table.table)}>{t("tableSettle")}</button>)}
      </div>}
    </article>;
    };
    const zones = sortZones([...new Set(dineIn.map((table) => zoneOf(table.table)))]);
    const activeZone = zoneFilter !== "all" && zones.includes(zoneFilter) ? zoneFilter : "all";
    const filteredDineIn = activeZone === "all" ? dineIn : dineIn.filter((table) => zoneOf(table.table) === activeZone);
    return <>
      {zones.length > 1 && <div className="table-zones" role="group" aria-label={t("tablesTitle")}>
        <button type="button" className={activeZone === "all" ? "active" : ""} aria-pressed={activeZone === "all"} onClick={() => setZoneFilter("all")}>{t("filterAll")} · {dineIn.length}</button>
        {zones.map((zone) => {
          const count = dineIn.filter((table) => zoneOf(table.table) === zone).length;
          return <button key={zone} type="button" className={activeZone === zone ? "active" : ""} aria-pressed={activeZone === zone} onClick={() => setZoneFilter(zone)}>{zoneText(zone, language)} · {count}</button>;
        })}
      </div>}
      {zones.length > 1 && activeZone === "all" && filteredDineIn.length > 0 ? <div className="table-zone-groups">
        {zones.map((zone) => {
          const group = filteredDineIn.filter((table) => zoneOf(table.table) === zone);
          if (!group.length) return null;
          return <section key={zone} className="table-zone-group" aria-label={zoneText(zone, language)}>
            <h2 className="table-zone-heading">{zoneText(zone, language)} <span>· {group.length}</span></h2>
            <div className={`table-grid ${compact ? "compact" : ""}`}>{group.map(renderTile)}</div>
          </section>;
        })}
      </div> : <div className={`table-grid ${compact ? "compact" : ""}`}>{filteredDineIn.length ? filteredDineIn.map(renderTile) : <div className="admin-empty">
        <p>{t("tablesEmpty")}</p>
        {manager && !editing && props.tables.length === 0 && <button className="primary-action" data-action="generate-tables" disabled={props.busy} onClick={() => void startEditing()}>{t("tablesGenerate")}</button>}
      </div>}</div>}
      {takeaway.length > 0 && <section className="takeaway-section" aria-label={t("tablesTakeaway")}>
        <div className="takeaway-head">
          <h2>{t("tablesTakeaway")}</h2>
          <p>{t("tablesTakeawayHint")}</p>
        </div>
        <div className="table-grid">{takeaway.map(renderTile)}</div>
      </section>}
    </>;
    })()}

    {(() => {
      const selected = selectedTableName ? props.tables.find((table) => table.table === selectedTableName) ?? null : null;
      if (!selected) return null;
      const takeawayTile = selected.table.startsWith("TA-");
      const held = Boolean(selected.openOn);
      const holder = selected.openOn?.staffName ?? "?";
      const lockedTitle = held ? t("tableLockedOnPosHint", { name: holder }) : "";
      const openCalls = takeawayTile ? [] : (props.requests ?? []).filter((req) => req.status === "open" && req.table.toUpperCase() === selected.table.toUpperCase());
      const nextBooking = takeawayTile ? undefined : (props.bookings ?? []).find((booking) => booking.table?.toUpperCase() === selected.table.toUpperCase() && booking.status !== "seated");
      const meta = [
        selected.label,
        selected.since ? t("tableSince", { time: formatTime(selected.since, language) }) : "",
        selected.registered ? "" : t("tableUnregistered"),
        selected.enabled ? "" : t("tableDisabled")
      ].filter(Boolean).join(" · ");
      return <Drawer label={t("table", { table: selected.table })} onClose={() => setSelectedTableName(null)}
        title={<><b>{t("table", { table: selected.table })}</b><span className={`status ${selected.state}`}>{t(STATE_KEYS[selected.state])}</span></>}
        footer={<>
          {selected.orders.length > 0 && <div className="table-tile-total"><span>{t("tableOpen")}</span><b>{formatMoney(euro(selected.total), language)}</b></div>}
          <div className="board-actions">
            {!takeawayTile && <>
              <button
                className="ghost-action"
                disabled={props.busy || !selected.registered || held}
                title={held ? lockedTitle : selected.registered ? "" : t("tableRegisterFirst")}
                onClick={() => void props.onLock(selected.table, !selected.locked)}
              >{t(selected.locked ? "tableUnlock" : "tableLock")}</button>
              <button className="ghost-action" disabled={props.busy || held} title={lockedTitle} onClick={() => void props.onOrdering(selected.table, !selected.orderingUntil)}>
                {t(selected.orderingUntil ? "closeForOrdering" : "openForOrdering")}
              </button>
            </>}
            {selected.orders.length > 0 && (selected.total <= 0 && props.onCancelOrders && selected.orders.some((order) => order.status !== "completed")
              ? <button className="danger-action" disabled={props.busy} onClick={() => { void askConfirm({ message: t("tableCancelZeroConfirm", { table: selected.table }), danger: true }).then((ok) => { if (ok) void props.onCancelOrders!(selected.orders.filter((order) => order.status !== "completed").map((order) => order.id)); }); }}>{t("tableCancelZero")}</button>
              : <button className="primary-action" disabled={props.busy} onClick={() => void props.onOpenBill(selected.table)}>{t("tableSettle")}</button>)}
          </div>
        </>}>
          {nextBooking && <p className="table-booking-badge">📅 {t("tableBookingBadge", { time: nextBooking.time, name: nextBooking.name, n: nextBooking.party })}</p>}
          {openCalls.length > 0 && <ul className="table-calls">{openCalls.map((req) => <li key={req.id}>
            <span>🔔 {req.type}</span>
            {props.onRequestStatus && <button type="button" className="ghost-action" disabled={props.busy} onClick={() => void props.onRequestStatus!(req.id, "completed")}>{t("tableCallDone")}</button>}
          </li>)}</ul>}
          {held && <span className="table-open-on" title={lockedTitle}>{t("tableLockedOnPos", { name: holder })}</span>}
          {selected.orderingUntil && <span className="table-ordering">{t("tableOrderingUntil", { time: formatTime(selected.orderingUntil, language) })}</span>}
          {meta && <small className="table-tile-meta">{meta}</small>}

          {selected.orders.length ? <ul className="table-tile-orders table-detail-orders">{selected.orders.map((order) => <li key={order.id}>
              <div className="table-tile-order-head">
                <span>{order.no}{order.staffName ? ` · ${order.staffName}` : ""}{order.channel ? ` · ${t(order.channel === "pickup" ? "channelPickup" : "channelDineIn")}` : ""}{order.pickupNo ? ` · ${t("pickupShort", { no: order.pickupNo })}` : ""}</span>
                <span className={`status ${order.status}`}>{t(ORDER_STATUS_KEYS[order.status])}</span>
              </div>
              <ul>{order.items.map((item, index) => <li key={`${order.id}-${item.id}-${index}`}>
                {item.qty} × {item.name || item.id}
                {item.voided ? <em className="voided"> {t("voidedCount", { count: item.voided })}</em> : null}
                {item.modifiers?.length ? <em> ({item.modifiers.map((modifier) => modifier.name).join(" · ")})</em> : null}
              </li>)}</ul>
              {order.note && <p className="board-note">{t("note", { note: order.note })}</p>}
            </li>)}</ul> : <div className="admin-empty">{t("billEmpty")}</div>}
      </Drawer>;
    })()}

    {props.bill && <Drawer label={t("billDialog")} onClose={props.onCloseBill}
      title={<b>{props.bill.table.startsWith("TA-") ? t("billTitleTakeaway", { no: props.bill.table.replace(/^TA-/, "") }) : t("billTitle", { table: props.bill.table })}</b>}
      footer={props.bill.items.length > 0 && <>
        <div className="bill-total"><span>{t("billTotal")}</span><b>{formatMoney(euro(props.bill.total), language)}</b></div>
        <div className="board-actions">
          <button className="ghost-action" disabled={props.busy} onClick={() => void props.onPrintBill(props.bill!.table)}>{t("billPrint")}</button>
          {/* Paying is at the POS, where the waiter's receipt is theirs. */}
          <a className="primary-action" {...jumpLinkProps("pos.html")}>{t("billTakePayment")}</a>
        </div>
      </>}>
      {props.bill.items.length ? <>
        <ul className="bill-items">{props.bill.items.map((item, index) => <li key={`${item.orderNo}-${index}`}><span>{item.qty} × {item.name}</span><span>{item.lineTotal.toFixed(2)} · {item.vatSplit ? item.vatSplit.map((part) => `${part.percent}%`).join("/") : `${item.vatPercent}%`}</span></li>)}</ul>
        <table className="bill-vat"><thead><tr><th>{t("billRate")}</th><th>{t("billNet")}</th><th>{t("billVat")}</th><th>{t("billGross")}</th></tr></thead><tbody>{props.bill.vatBreakdown.map((group) => <tr key={group.percent}><td>{group.percent}%</td><td>{group.net.toFixed(2)}</td><td>{group.vat.toFixed(2)}</td><td>{group.gross.toFixed(2)}</td></tr>)}</tbody></table>
        <p className="bill-disclaimer">{t("billDisclaimer")}</p>
      </> : <div className="admin-empty">{t("billEmpty")}</div>}
    </Drawer>}

    {showCards && <TableCards
      tables={props.registeredTables}
      restaurantName={props.restaurantName}
      menuLanguages={props.menuLanguages}
      entryUrl={(table) => entryUrl(props.apiBase, table)}
      onClose={() => setShowCards(false)}
    />}
  </section>;
}
