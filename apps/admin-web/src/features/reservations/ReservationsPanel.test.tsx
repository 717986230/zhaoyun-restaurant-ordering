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
