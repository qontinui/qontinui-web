/**
 * AgenticSettingsPage — Save sends the document that the selected runner served, with the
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
    getAgenticSettings: vi.fn(),
    saveAgenticSettings: vi.fn(),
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
import { DEFAULT_COMPRESSION, DEFAULT_RETRY, DEFAULT_ROUTING } from "./types";
import AgenticSettingsPage from "./page";

const DOC = {
  compression: { ...DEFAULT_COMPRESSION, threshold_tokens: 90000, hidden: 1 },
  retry: { ...DEFAULT_RETRY, max_retries: 9, hidden: 2 },
  routing: { ...DEFAULT_ROUTING, hidden: 3 },
  a_section_the_page_does_not_show: { kept: true },
};

const saveButton = () => screen.findByRole("button", { name: /^save/i });

function expectNothingSent() {
  expect(runner.a.saveAgenticSettings).not.toHaveBeenCalled();
  expect(runner.b.saveAgenticSettings).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  runner.selected = runner.a;
  for (const r of [runner.a, runner.b]) {
    r.saveAgenticSettings.mockResolvedValue(undefined);
  }
});

describe("AgenticSettingsPage", () => {
  it("a failed load leaves Save off with an alert, and Retry turns it on", async () => {
    runner.a.getAgenticSettings.mockRejectedValueOnce(new Error("boom"));
    render(<AgenticSettingsPage />);
    const save = await saveButton();
    expect(save).toBeDisabled();
    expect(screen.getByRole("alert").textContent).toMatch(/failed to load/i);
    fireEvent.click(save);
    expectNothingSent();

    runner.a.getAgenticSettings.mockResolvedValue(DOC);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => expect(await saveButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveAgenticSettings).toHaveBeenCalledTimes(1)
    );
  });

  it("a save keeps the fields the page does not show", async () => {
    runner.a.getAgenticSettings.mockResolvedValue(DOC);
    render(<AgenticSettingsPage />);
    // Compression, retry and routing each have one switch in their header.
    fireEvent.click((await screen.findAllByRole("switch"))[0]!);
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveAgenticSettings).toHaveBeenCalledTimes(1)
    );
    expect(runner.a.saveAgenticSettings.mock.calls[0]![0]).toEqual({
      ...DOC,
      compression: { ...DOC.compression, enabled: false },
    });
  });

  it("after a change of runner whose load fails, nothing can be sent", async () => {
    runner.a.getAgenticSettings.mockResolvedValue(DOC);
    runner.b.getAgenticSettings.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<AgenticSettingsPage />);
    await waitFor(async () => expect(await saveButton()).toBeEnabled());

    runner.selected = runner.b;
    rerender(<AgenticSettingsPage />);
    await screen.findByRole("alert");
    expect(await saveButton()).toBeDisabled();
    fireEvent.click(await saveButton());
    expectNothingSent();
  });

  it("a late answer from the previous runner does not count", async () => {
    let answerA!: (doc: unknown) => void;
    runner.a.getAgenticSettings.mockReturnValue(
      new Promise((r) => (answerA = r))
    );
    runner.b.getAgenticSettings.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<AgenticSettingsPage />);
    await waitFor(() => expect(runner.a.getAgenticSettings).toHaveBeenCalled());

    runner.selected = runner.b;
    rerender(<AgenticSettingsPage />);
    await saveButton();
    await act(async () => answerA(DOC));
    expect(await saveButton()).toBeDisabled();
    fireEvent.click(await saveButton());
    expectNothingSent();
  });

  it("Reset to Defaults is off until a load has succeeded", async () => {
    runner.a.getAgenticSettings.mockRejectedValueOnce(new Error("boom"));
    render(<AgenticSettingsPage />);
    const reset = () =>
      screen.findByRole("button", { name: /reset to defaults/i });
    expect(await reset()).toBeDisabled();

    runner.a.getAgenticSettings.mockResolvedValue(DOC);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => expect(await reset()).toBeEnabled());
  });

  it("a reset keeps the fields the page does not show", async () => {
    runner.a.getAgenticSettings.mockResolvedValue(DOC);
    render(<AgenticSettingsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: /reset to defaults/i })
    );
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveAgenticSettings).toHaveBeenCalledTimes(1)
    );
    expect(runner.a.saveAgenticSettings.mock.calls[0]![0]).toEqual({
      ...DOC,
      compression: { ...DEFAULT_COMPRESSION, hidden: 1 },
      retry: { ...DEFAULT_RETRY, hidden: 2 },
      routing: { ...DEFAULT_ROUTING, hidden: 3 },
    });
  });
});
