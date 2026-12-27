import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminApi } from "@zhaoyun/api-client";
import { ConfirmHost } from "../../components/Confirm";
import { ReportsPanel } from "./ReportsPanel";

afterEach(() => { cleanup(); });

const totals = { grossCents: 5000, sales: 3, stornos: 0, firstReceiptNo: 1, lastReceiptNo: 3, vat: [], payments: {}, vouchersSoldCents: 0, cashCents: 0 };

function setup(preview: () => Promise<unknown>) {
  const closeDay = vi.fn().mockResolvedValue({ closing: { closingNo: 9 } });
  const api = {
    salesReport: vi.fn().mockResolvedValue({ report: { from: "2026-12-01", to: "2026-12-01", timeZone: "Europe/Vienna", totals: { ...totals, salesCents: 5000, receipts: 3, averageCents: 1666 }, days: [], hours: [], items: [], staff: [] } }),
    closingPreview: vi.fn(preview),
    closeDay
  } as unknown as AdminApi;
  const notify = vi.fn();
  render(<><ConfirmHost /><ReportsPanel api={api} timeZone="Europe/Vienna" failed={() => undefined} notify={notify} /></>);
  return { api, closeDay, notify };
}

const closeButton = () => waitFor(() => {
  const button = screen.getByRole("button", { name: /Z-Bon|Z-Report/ }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  return button;
});

describe("closing the day from the reports page", () => {
  it("two quick taps open one question and close once", async () => {
    const { closeDay } = setup(async () => ({ totals }));
    const close = await closeButton();
    act(() => { fireEvent.click(close); fireEvent.click(close); });
    await waitFor(() => expect(screen.getAllByRole("alertdialog")).toHaveLength(1));
    fireEvent.click(within(screen.getByRole("alertdialog")).getAllByRole("button").at(-1)!);
    await waitFor(() => expect(closeDay).toHaveBeenCalledTimes(1));
  });
  it("shows no question, and closes nothing, when the latest figures cannot be fetched", async () => {
    let calls = 0;
    const { closeDay, notify } = setup(async () => { calls += 1; if (calls > 1) throw new Error("offline"); return { totals }; });
    const close = await closeButton();
    fireEvent.click(close);
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(closeDay).not.toHaveBeenCalled();
  });
});
