import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { AdminApi } from "@zhaoyun/api-client";
import type { PosDevice, PosStaff } from "@zhaoyun/contracts";
import { formatTime, useI18n } from "../../app/i18n";
import { askConfirm } from "../../components/Confirm";

/**
 * The POS's people and devices, kept by the manager: each waiter with a PIN
 * of their own (switched off rather than deleted, so their receipts keep a
 * name), and the tablets and phones paired to the POS, which can be unpaired
 * when one is lost.
 *
 * One card per person, devices included: a device carries no staff id of its
 * own — it is named when it is paired, usually after the person using it —
 * so devices are shown under the person whose name they carry, and a device
 * no person answers to lands in "other devices" below instead of a second
 * list repeating the same names.
 */
export function StaffCard({ api, notify, failed }: { api: AdminApi; notify: (message: string) => void; failed: (error: unknown) => void }) {
  const { t, language } = useI18n();
  const [staff, setStaff] = useState<PosStaff[]>([]);
  const [devices, setDevices] = useState<PosDevice[]>([]);
  // The waiter whose PIN is being changed inline, and what is typed so far.
  const [pinFor, setPinFor] = useState<string | null>(null);
  const [pin, setPin] = useState("");

  const load = useCallback(async () => {
    try {
      setStaff((await api.staffList()).staff);
      setDevices((await api.posDevices()).devices);
    } catch (error) { failed(error); }
  }, [api, failed]);
  useEffect(() => { void load(); }, [load]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const { staff: added } = await api.saveStaff({ name: String(data.get("name") || "").trim(), pin: String(data.get("pin") || ""), role: data.get("role") === "manager" ? "manager" : "staff" });
      notify(t("staffAdded", { name: added.name }));
      form.reset();
      await load();
    } catch (error) { failed(error); }
  }
  async function save(person: PosStaff, change: { pin?: string; active?: boolean; role?: PosStaff["role"] }) {
    try {
      await api.saveStaff(change, person.id);
      notify(t("staffSaved"));
      await load();
    } catch (error) { failed(error); }
  }
  function submitPin(person: PosStaff) {
    const next = pin.trim();
    setPinFor(null);
    setPin("");
    if (next) void save(person, { pin: next });
  }
  async function unpair(device: PosDevice) {
    if (!await askConfirm({ message: t("unpairConfirm", { name: device.name }), danger: true })) return;
    try {
      await api.unpairDevice(device.id);
      await load();
    } catch (error) { failed(error); }
  }
  async function remove(person: PosStaff) {
    if (!await askConfirm({ message: t("staffDeleteConfirm", { name: person.name }), danger: true })) return;
    try {
      await api.deleteStaff(person.id);
      notify(t("staffDeleted", { name: person.name }));
      await load();
    } catch (error) { failed(error); }
  }

  // Devices under their person, by the name they were paired with; the rest
  // have no person and are listed on their own below.
  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const devicesOf = (person: PosStaff) => devices.filter((device) => sameName(device.name, person.name));
  const otherDevices = devices.filter((device) => !staff.some((person) => sameName(device.name, person.name)));
  const deviceRow = (device: PosDevice) => <li key={device.id} className="staff-device">
    <b>{device.name}</b>
    <small>{device.lastSeenAt ? t("lastSeen", { time: formatTime(device.lastSeenAt, language) }) : ""}</small>
    <button type="button" className="ghost-action" onClick={() => void unpair(device)}>{t("unpairDevice")}</button>
  </li>;

  return <div className="staff-card">
    {staff.length ? <ul className="staff-list">{staff.map((person) => <li key={person.id} data-staff={person.name} className={person.active ? "" : "inactive"}>
      <b>{person.name} <small className="staff-pin-badge">PIN: {person.pin ?? "—"}</small></b>
      <select aria-label={t("staffRole")} value={person.role} onChange={(event) => void save(person, { role: event.target.value === "manager" ? "manager" : "staff" })}>
        <option value="staff">{t("roleWaiter")}</option>
        <option value="manager">{t("roleManagerShort")}</option>
      </select>
      {pinFor === person.id
        ? <form className="staff-pin-edit" onSubmit={(event) => { event.preventDefault(); submitPin(person); }}>
          <input inputMode="numeric" pattern="[0-9]{4,6}" maxLength={6} autoComplete="off" autoFocus aria-label={t("newPin", { name: person.name })} placeholder={t("newPin", { name: person.name })} value={pin} onChange={(event) => setPin(event.target.value.replace(/[^0-9]/g, ""))} />
          <button type="submit" className="primary-action" disabled={pin.trim().length < 4}>{t("save")}</button>
          <button type="button" className="ghost-action" onClick={() => { setPinFor(null); setPin(""); }}>{t("cancel")}</button>
        </form>
        : <span className="staff-actions">
          <button type="button" className="ghost-action" onClick={() => { setPinFor(person.id); setPin(""); }}>{t("changePin")}</button>
          <button type="button" className="ghost-action" onClick={() => void save(person, { active: !person.active })}>{t(person.active ? "deactivate" : "activate")}</button>
          <button type="button" className="ghost-action danger" onClick={() => void remove(person)}>{t("delete")}</button>
        </span>}
      {!person.active && <em>{t("staffInactive")}</em>}
      {devicesOf(person).length > 0 && <ul className="staff-devices">{devicesOf(person).map(deviceRow)}</ul>}
    </li>)}</ul> : <p className="settings-hint">{t("noStaffYet")}</p>}

    <form className="staff-add" onSubmit={add}>
      <label><span>{t("staffName")}</span><input name="name" required maxLength={32} /></label>
      <label><span>{t("staffPin")}</span><input name="pin" required inputMode="numeric" pattern="[0-9]{4,6}" maxLength={6} autoComplete="off" /></label>
      <label><span>{t("staffRole")}</span><select name="role" defaultValue="staff"><option value="staff">{t("roleWaiter")}</option><option value="manager">{t("roleManagerShort")}</option></select></label>
      <button type="submit" className="primary-action">{t("addStaff")}</button>
    </form>

    {devices.length === 0
      ? <p className="settings-hint">{t("noDevices")}</p>
      : otherDevices.length > 0 && <>
        <p className="settings-label">{t("otherDevices")}</p>
        <ul className="staff-list">{otherDevices.map(deviceRow)}</ul>
      </>}
    <p className="settings-hint">{t("staffKitchenHint")}</p>
  </div>;
}
