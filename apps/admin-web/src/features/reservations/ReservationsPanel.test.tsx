import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminApi } from "@zhaoyun/api-client";
import { ConfirmHost } from "../../components/Confirm";
import { ReservationsPanel } from "./ReservationsPanel";

afterEach(cleanup);

const booking = (id: string, status: string) => ({ id, reference: id, date: "2026-12-02", time: "19:00", party: 4, name: `Gast ${id}`, phone: "", email: "", notes: "", status, source: "staff", table: null, createdAt: "2026-12-01T10:00:00Z" });

function setup(statuses: string[], full = false) {
  const updateReservation = vi.fn().mockResolvedValue({ reservation: {} });
  const createReservation = vi.fn().mockResolvedValue({ reservation: { date: "2026-12-02" } });
  const api = {
    reservations: vi.fn().mockResolvedValue({ reservations: statuses.map((status, index) => booking(`r${index}`, status)) }),
    updateReservation, createReservation,
    reservationSlots: vi.fn().mockResolvedValue({ slots: [{ time: "19:00", available: !full }] })
  } as unknown as AdminApi;
  const notify = vi.fn();
  render(<><ConfirmHost /><ReservationsPanel api={api} role="staff" settings={{ timeZone: "Europe/Vienna", reservations: { enabled: true } } as never} notify={notify} failed={() => undefined} onSaveSettings={async () => undefined} liveTick={0} /></>);
  return { updateReservation, createReservation, notify };
}

describe("reservation steps", () => {
  it("asks before marking a no-show, and does nothing on cancel", async () => {
    const { updateReservation } = setup(["confirmed"]);
    const noShow = await waitFor(() => { const el = document.querySelector('[data-action="no_show"]') as HTMLButtonElement; expect(el).toBeTruthy(); return el; });
    fireEvent.click(noShow);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getAllByRole("button")[0]!);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(updateReservation).not.toHaveBeenCalled();
    fireEvent.click(noShow);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getAllByRole("button").at(-1)!);
    await waitFor(() => expect(updateReservation).toHaveBeenCalledWith("r0", { status: "no_show" }));
  });
  it("offers no way back for a finished visit, and asks before reopening a cancelled one", async () => {
    const { updateReservation } = setup(["completed", "cancelled"]);
    await waitFor(() => expect(document.querySelectorAll(".res-actions").length).toBeGreaterThan(0));
    const reopen = await waitFor(() => { const all = document.querySelectorAll('[data-action="confirmed"]'); expect(all).toHaveLength(1); return all[0] as HTMLButtonElement; });
    fireEvent.click(reopen);
    await screen.findByRole("alertdialog");
    expect(updateReservation).not.toHaveBeenCalled();
  });

  it("asks before adding a booking to a full slot, and adds nothing on cancel", async () => {
    const { createReservation } = setup([], true);
    const form = document.querySelector("#resNewForm") as HTMLFormElement;
    const field = (name: string) => form.querySelector(`[name="${name}"]`) as HTMLInputElement;
    fireEvent.change(field("name"), { target: { value: "Walk In" } });
    fireEvent.change(field("phone"), { target: { value: "0660" } });
    fireEvent.submit(form);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/19:00/)).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole("button")[0]!);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(createReservation).not.toHaveBeenCalled();
  });
});

describe("choosing a table for a booking", () => {
  const tables = [{ table: "A1", seats: 6 }, { table: "B1", seats: 4 }, { table: "C6", seats: 2 }];
  function setupTables(rows: Array<Record<string, unknown>>) {
    const updateReservation = vi.fn().mockResolvedValue({ reservation: {} });
    const api = { reservations: vi.fn().mockResolvedValue({ reservations: rows, durationMinutes: 120 }), updateReservation, reservationSlots: vi.fn() } as unknown as AdminApi;
    render(<><ConfirmHost /><ReservationsPanel api={api} role="staff" settings={{ timeZone: "Europe/Vienna", reservations: { enabled: true, tables, durationMinutes: 120 } } as never} notify={vi.fn()} failed={() => undefined} onSaveSettings={async () => undefined} liveTick={0} /></>);
    return { updateReservation };
  }
  const selectOf = async (reference: string) => (await waitFor(() => { const el = document.querySelector(`[data-reference="${reference}"] select`) as HTMLSelectElement; expect(el).toBeTruthy(); return el; }));

  it("lists the free tables that seat the party first, and the rest apart", async () => {
    setupTables([{ ...booking("a", "confirmed"), party: 4 }, { ...booking("b", "confirmed"), party: 2, time: "19:30", table: "B1" }]);
    const select = await selectOf("a");
    const groups = Array.from(select.querySelectorAll("optgroup")).map((group) => [group.label, Array.from(group.querySelectorAll("option")).map((option) => option.textContent)]);
    // B1 is held by the 19:30 booking (inside the two-hour stay), C6 is too small.
    expect(groups[0]![1]).toEqual(["A1 · 6 座"]);
    expect(groups[1]![1]).toEqual(["B1 · 4 座 · 已订 19:30", "C6 · 2 座 · 不够坐"]);
    expect((select.querySelector('option[value="B1"]') as HTMLOptionElement).disabled).toBe(true);
  });

  it("gives the booking the table that is picked", async () => {
    const { updateReservation } = setupTables([{ ...booking("a", "confirmed"), party: 4 }]);
    fireEvent.change(await selectOf("a"), { target: { value: "A1" } });
    await waitFor(() => expect(updateReservation).toHaveBeenCalledWith("a", { table: "A1" }));
  });

  it("asks before seating a booking that has no table", async () => {
    const { updateReservation } = setupTables([booking("a", "confirmed")]);
    await selectOf("a");
    fireEvent.click(document.querySelector('[data-action="seated"]')!);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getAllByRole("button")[0]!);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(updateReservation).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('[data-action="seated"]')!);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getAllByRole("button").at(-1)!);
    await waitFor(() => expect(updateReservation).toHaveBeenCalledWith("a", { status: "seated" }));
  });

  it("offers the same free tables while a phone booking is taken, and drops a pick that is taken at the new time", async () => {
    const api = {
      reservations: vi.fn().mockResolvedValue({ reservations: [{ ...booking("b", "confirmed"), time: "12:00", table: "B1" }], durationMinutes: 120 }),
      createReservation: vi.fn().mockResolvedValue({ reservation: { date: "2026-12-02" } }),
      reservationSlots: vi.fn().mockResolvedValue({ slots: [] })
    };
    render(<ReservationsPanel api={api as unknown as AdminApi} role="staff" settings={{ timeZone: "Europe/Vienna", reservations: { enabled: true, tables, durationMinutes: 120 } } as never} notify={vi.fn()} failed={() => undefined} onSaveSettings={async () => undefined} liveTick={0} />);
    await waitFor(() => expect(document.querySelector('[data-reference="b"]')).toBeTruthy());
    const form = document.querySelector("#resNewForm") as HTMLFormElement;
    const field = (name: string) => form.querySelector(`[name="${name}"]`) as HTMLInputElement;
    fireEvent.change(field("party"), { target: { value: "4" } });
    fireEvent.change(field("table"), { target: { value: "B1" } });
    expect(field("table").value).toBe("B1");
    fireEvent.change(field("time"), { target: { value: "13:00" } });
    expect(field("table").value).toBe("");
    fireEvent.change(field("table"), { target: { value: "A1" } });
    fireEvent.change(field("name"), { target: { value: "Anruf" } });
    fireEvent.change(field("phone"), { target: { value: "0660" } });
    fireEvent.submit(form);
    await waitFor(() => expect(api.createReservation).toHaveBeenCalledWith(expect.objectContaining({ table: "A1", time: "13:00", party: 4 })));
  });
});

describe("erasing a guest's booking", () => {
  it("is not among the day's buttons, but in the manager's booking record", async () => {
    const deleteReservation = vi.fn().mockResolvedValue({});
    const row = { ...booking("a", "confirmed"), updatedAt: "2026-12-01T10:00:00Z" };
    const api = { reservations: vi.fn().mockResolvedValue({ reservations: [row] }), deleteReservation, mailStatus: vi.fn().mockRejectedValue(new Error("off")) } as unknown as AdminApi;
    render(<><ConfirmHost /><ReservationsPanel api={api} role="manager" settings={{ timeZone: "Europe/Vienna" } as never} notify={vi.fn()} failed={() => undefined} onSaveSettings={async () => undefined} liveTick={0} /></>);
    await waitFor(() => expect(document.querySelector('[data-reference="a"]')).toBeTruthy());
    expect(screen.queryByRole("button", { name: "彻底删除" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "预约单据" }));
    fireEvent.click(await screen.findByRole("button", { name: "预约单据" }));
    fireEvent.click(await screen.findByRole("button", { name: "彻底删除" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getAllByRole("button").at(-1)!);
    await waitFor(() => expect(deleteReservation).toHaveBeenCalledWith("a"));
  });
});
