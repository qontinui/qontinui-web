/**
 * GeneralSettingsPage — Save sends the document that the selected runner served, with the
 * page's changes on top, and stays off without one.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";

const runner = vi.hoisted(() => {
  const make = () => ({
    getGeneralSettings: vi.fn(),
    saveGeneralSettings: vi.fn(),
  });
  const a = make();
  const b = make();
  return { a, b, selected: a };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/runner-api", () => ({
  useRunnerApi: () => runner.selected,
  useRunnerHealth: () => ({ isLoading: false, isOffline: false }),
  runnerFailureMessage: (_e: unknown, fallback: string) => fallback,
}));
vi.mock("@/components/runner/RunnerOfflineState", () => ({
  RunnerOfflineState: () => null,
}));
vi.mock("@/contexts/advanced-automation-context", () => ({
  useAdvancedAutomation: () => ({
    showAdvancedAutomation: false,
    setShowAdvancedAutomation: () => {},
  }),
}));

import GeneralSettingsPage from "./page";

const DOC = {
  auto_load_last_config: false,
  include_summary_step_by_default: true,
  preflight_check_enabled: true,
  session_auto_fix_on_failure: true,
  report_pressure_stops: true,
};

const saveButton = () => screen.findByRole("button", { name: /^save/i });

function expectNothingSent() {
  expect(runner.a.saveGeneralSettings).not.toHaveBeenCalled();
  expect(runner.b.saveGeneralSettings).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  runner.selected = runner.a;
  for (const r of [runner.a, runner.b]) {
    r.saveGeneralSettings.mockResolvedValue(undefined);
  }
});

describe("GeneralSettingsPage", () => {
  it("a failed load leaves Save off with an alert, and Retry turns it on", async () => {
    runner.a.getGeneralSettings.mockRejectedValueOnce(new Error("boom"));
    render(<GeneralSettingsPage />);
    const save = await saveButton();
    expect(save).toBeDisabled();
    expect(screen.getByRole("alert").textContent).toMatch(/failed to load/i);
    fireEvent.click(save);
    expectNothingSent();

    runner.a.getGeneralSettings.mockResolvedValue(DOC);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => expect(await saveButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveGeneralSettings).toHaveBeenCalledTimes(1)
    );
  });

  it("a save keeps the fields the page does not show", async () => {
    runner.a.getGeneralSettings.mockResolvedValue(DOC);
    render(<GeneralSettingsPage />);
    fireEvent.click(
      await screen.findByRole("switch", { name: /auto-load last/i })
    );
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveGeneralSettings).toHaveBeenCalledTimes(1)
    );
    expect(runner.a.saveGeneralSettings.mock.calls[0]![0]).toEqual({
      ...DOC,
      auto_load_last_config: true,
    });
  });

  it("after a change of runner whose load fails, nothing can be sent", async () => {
    runner.a.getGeneralSettings.mockResolvedValue(DOC);
    runner.b.getGeneralSettings.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<GeneralSettingsPage />);
    await waitFor(async () => expect(await saveButton()).toBeEnabled());

    runner.selected = runner.b;
    rerender(<GeneralSettingsPage />);
    await screen.findByRole("alert");
    expect(await saveButton()).toBeDisabled();
    fireEvent.click(await saveButton());
    expectNothingSent();
  });

  it("a late answer from the previous runner does not count", async () => {
    let answerA!: (doc: unknown) => void;
    runner.a.getGeneralSettings.mockReturnValue(
      new Promise((r) => (answerA = r))
    );
    runner.b.getGeneralSettings.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<GeneralSettingsPage />);
    await waitFor(() => expect(runner.a.getGeneralSettings).toHaveBeenCalled());

    runner.selected = runner.b;
    rerender(<GeneralSettingsPage />);
    await saveButton();
    await act(async () => answerA(DOC));
    expect(await saveButton()).toBeDisabled();
    fireEvent.click(await saveButton());
    expectNothingSent();
  });
});
