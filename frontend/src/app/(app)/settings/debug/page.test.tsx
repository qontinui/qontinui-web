/**
 * DebugSettingsPage — Save sends the document that the selected runner served, with the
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
    getDebugSettings: vi.fn(),
    saveDebugSettings: vi.fn(),
    getDeviceInfo: vi.fn(),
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

import DebugSettingsPage from "./page";

const DOC = {
  enable_image_debug: false,
  top_matches_count: 7,
  a_field_the_page_does_not_show: "kept",
};
const DEVICE = { device_id: "id-1", device_name: "desk", platform: "linux" };

const saveButton = () => screen.findByRole("button", { name: /^save/i });

function expectNothingSent() {
  expect(runner.a.saveDebugSettings).not.toHaveBeenCalled();
  expect(runner.b.saveDebugSettings).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  runner.selected = runner.a;
  for (const r of [runner.a, runner.b]) {
    r.saveDebugSettings.mockResolvedValue(undefined);
    r.getDeviceInfo.mockResolvedValue(DEVICE);
  }
});

describe("DebugSettingsPage", () => {
  it("a failed load leaves Save off with an alert, and Retry turns it on", async () => {
    runner.a.getDebugSettings.mockRejectedValueOnce(new Error("boom"));
    render(<DebugSettingsPage />);
    const save = await saveButton();
    expect(save).toBeDisabled();
    expect(screen.getByRole("alert").textContent).toMatch(/failed to load/i);
    fireEvent.click(save);
    expectNothingSent();

    runner.a.getDebugSettings.mockResolvedValue(DOC);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => expect(await saveButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveDebugSettings).toHaveBeenCalledTimes(1)
    );
  });

  it("a save keeps the fields the page does not show", async () => {
    runner.a.getDebugSettings.mockResolvedValue(DOC);
    render(<DebugSettingsPage />);
    fireEvent.click(await screen.findByRole("switch"));
    fireEvent.click(await saveButton());
    await waitFor(() =>
      expect(runner.a.saveDebugSettings).toHaveBeenCalledTimes(1)
    );
    expect(runner.a.saveDebugSettings.mock.calls[0]![0]).toEqual({
      ...DOC,
      enable_image_debug: true,
    });
  });

  it("after a change of runner whose load fails, nothing can be sent", async () => {
    runner.a.getDebugSettings.mockResolvedValue(DOC);
    runner.b.getDebugSettings.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<DebugSettingsPage />);
    await waitFor(async () => expect(await saveButton()).toBeEnabled());

    runner.selected = runner.b;
    rerender(<DebugSettingsPage />);
    await screen.findByRole("alert");
    expect(await saveButton()).toBeDisabled();
    fireEvent.click(await saveButton());
    expectNothingSent();
  });

  it("a late answer from the previous runner does not count", async () => {
    let answerA!: (doc: unknown) => void;
    runner.a.getDebugSettings.mockReturnValue(
      new Promise((r) => (answerA = r))
    );
    runner.b.getDebugSettings.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<DebugSettingsPage />);
    await waitFor(() => expect(runner.a.getDebugSettings).toHaveBeenCalled());

    runner.selected = runner.b;
    rerender(<DebugSettingsPage />);
    await saveButton();
    await act(async () => answerA(DOC));
    expect(await saveButton()).toBeDisabled();
    fireEvent.click(await saveButton());
    expectNothingSent();
  });

  it("a failed device-info read does not turn Save off", async () => {
    runner.a.getDebugSettings.mockResolvedValue(DOC);
    runner.a.getDeviceInfo.mockRejectedValue(new Error("boom"));
    render(<DebugSettingsPage />);
    await waitFor(async () => expect(await saveButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      await screen.findByText("Device information not available")
    ).toBeInTheDocument();
  });

  it("a failed settings read turns Save off and still shows the device", async () => {
    runner.a.getDebugSettings.mockRejectedValue(new Error("boom"));
    render(<DebugSettingsPage />);
    expect(await saveButton()).toBeDisabled();
    expect(await screen.findByText("desk")).toBeInTheDocument();
  });

  it("the previous runner's device is not shown for the next one", async () => {
    runner.a.getDebugSettings.mockResolvedValue(DOC);
    runner.b.getDebugSettings.mockResolvedValue(DOC);
    runner.b.getDeviceInfo.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<DebugSettingsPage />);
    await screen.findByText("desk");
    runner.selected = runner.b;
    rerender(<DebugSettingsPage />);
    await screen.findByText("Device information not available");
    expect(screen.queryByText("desk")).toBeNull();
  });
});
