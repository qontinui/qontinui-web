/**
 * AiSettingsPage — the page entry point: an unedited Save sends none of the
 * roster keys, and a failed load leaves Save disabled with an inline message.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";

const getAiSettings = vi.fn();
const saveAiSettings = vi.fn();
// A second runner, selected by the runner-change tests.
const getAiSettingsB = vi.fn();
const saveAiSettingsB = vi.fn();
const selected = vi.hoisted(() => ({ runner: "a" as "a" | "b" }));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/runner-api", () => {
  const api = {
    getAiSettings: (...a: unknown[]) => getAiSettings(...a),
    saveAiSettings: (...a: unknown[]) => saveAiSettings(...a),
    hasAiApiKey: () => Promise.resolve({ has_key: false }),
  };
  const apiB = {
    ...api,
    getAiSettings: (...a: unknown[]) => getAiSettingsB(...a),
    saveAiSettings: (...a: unknown[]) => saveAiSettingsB(...a),
  };
  return {
    useRunnerApi: () => (selected.runner === "a" ? api : apiB),
    useRunnerHealth: () => ({ isLoading: false, isOffline: false }),
    runnerFailureMessage: (_e: unknown, fallback: string) => fallback,
  };
});
const auth = vi.hoisted(() => ({ isCoordAdmin: false }));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: auth.isCoordAdmin }),
}));
vi.mock("@/hooks/usePageSpecs", () => ({ usePageSpecs: () => {} }));
vi.mock("@/lib/ui-bridge/use-discovered-specs", () => ({
  useDiscoveredSpec: () => null,
}));
vi.mock("@/components/runner/RunnerOfflineState", () => ({
  RunnerOfflineState: () => null,
}));
vi.mock("./_components/ProviderHealthStatus", () => ({
  ProviderHealthStatus: () => null,
}));
vi.mock("./_components/TestConnection", () => ({ TestConnection: () => null }));

import AiSettingsPage from "./page";

// Called as a function inside a component so the page's hooks run in this
// wrapper's render: the test enters through AiSettingsPage itself.
function PageUnderTest() {
  return AiSettingsPage();
}

const VIEW = {
  provider: "claude_cli",
  claude_cli: {
    execution_mode: "auto",
    custom_path: null,
    timeout_seconds: 600,
    config_dir: "/cfg",
    account_selection_mode: "least_usage",
    account_selection_pinned: false,
  },
  claude_api: { model: "m", max_tokens: 1 },
  gemini_cli: {
    execution_mode: "auto",
    custom_path: null,
    timeout_seconds: 1,
    auth_method: "oauth",
    model: "g",
  },
  gemini_api: { model: "g", max_output_tokens: 1, temperature: 0.1 },
  auto_refine_video_after_iterations: 3,
  interactive_sessions_enabled: true,
  effective_account_selection_mode: "manual",
  account_selection_source: "fleet",
  fleet_account_selection_mode: "manual",
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.isCoordAdmin = false;
  selected.runner = "a";
  saveAiSettings.mockResolvedValue(undefined);
});

describe("AiSettingsPage", () => {
  it("page save without edits sends none of the roster keys", async () => {
    getAiSettings.mockResolvedValue(VIEW);
    render(<PageUnderTest />);
    const save = await screen.findByRole("button", { name: /save settings/i });
    await waitFor(() => expect(save).not.toBeDisabled());
    fireEvent.click(save);
    await waitFor(() => expect(saveAiSettings).toHaveBeenCalledTimes(1));
    const body = saveAiSettings.mock.calls[0][0];
    for (const k of [
      "config_dir",
      "account_selection_mode",
      "account_selection_pinned",
    ])
      expect(k in body.claude_cli).toBe(false);
    const json = JSON.stringify(body);
    for (const k of [
      "effective_account_selection_mode",
      "account_selection_source",
      "fleet_account_selection_mode",
    ])
      expect(json).not.toContain(k);
  });

  it("page save is disabled after a failed load", async () => {
    getAiSettings.mockRejectedValue(new Error("boom"));
    render(<PageUnderTest />);
    const save = await screen.findByRole("button", { name: /save settings/i });
    expect(save).toBeDisabled();
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /failed to load/i
    );
    fireEvent.click(save);
    expect(saveAiSettings).not.toHaveBeenCalled();
  });

  it("Retry after a failed load turns Save on", async () => {
    getAiSettings.mockRejectedValueOnce(new Error("boom"));
    render(<PageUnderTest />);
    const saveButton = () =>
      screen.findByRole("button", { name: /save settings/i });
    expect(await saveButton()).toBeDisabled();
    getAiSettings.mockResolvedValue(VIEW);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => expect(await saveButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(await saveButton());
    await waitFor(() => expect(saveAiSettings).toHaveBeenCalledTimes(1));
  });

  it("page save does not send the sections the page does not show", async () => {
    const hidden = {
      ollama: { model: "local" },
      ai_path_prediction_enabled: false,
    };
    getAiSettings.mockResolvedValue({ ...VIEW, ...hidden });
    render(<PageUnderTest />);
    const save = await screen.findByRole("button", { name: /save settings/i });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(saveAiSettings).toHaveBeenCalledTimes(1));
    // The PUT keeps what it is not sent; a copy read earlier would undo a
    // change made on another page meanwhile.
    const sent = saveAiSettings.mock.calls[0][0];
    for (const key of Object.keys(hidden)) expect(sent).not.toHaveProperty(key);
  });

  it("after a change of runner whose load fails, nothing can be sent", async () => {
    getAiSettings.mockResolvedValue(VIEW);
    getAiSettingsB.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<PageUnderTest />);
    const saveButton = () =>
      screen.findByRole("button", { name: /save settings/i });
    await waitFor(async () => expect(await saveButton()).toBeEnabled());

    selected.runner = "b";
    rerender(<PageUnderTest />);
    await waitFor(() => expect(getAiSettingsB).toHaveBeenCalled());
    await act(async () => {});
    expect(await saveButton()).toBeDisabled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.click(await saveButton());
    expect(saveAiSettings).not.toHaveBeenCalled();
    expect(saveAiSettingsB).not.toHaveBeenCalled();
  });

  it("a late answer from the previous runner does not count", async () => {
    let answerA!: (view: unknown) => void;
    getAiSettings.mockReturnValue(new Promise((r) => (answerA = r)));
    getAiSettingsB.mockRejectedValue(new Error("boom"));
    const { rerender } = render(<PageUnderTest />);
    await waitFor(() => expect(getAiSettings).toHaveBeenCalled());

    selected.runner = "b";
    rerender(<PageUnderTest />);
    await screen.findByRole("alert");
    await act(async () => answerA(VIEW));
    expect(
      await screen.findByRole("button", { name: /save settings/i })
    ).toBeDisabled();
  });

  it.each([
    [true, true],
    [false, false],
  ])(
    "fleet source link for isCoordAdmin=%s renders an anchor: %s",
    async (isAdmin, anchor) => {
      auth.isCoordAdmin = isAdmin;
      getAiSettings.mockResolvedValue(VIEW);
      render(<AiSettingsPage />);
      const src = await screen.findByTestId("source");
      expect(src.textContent).toBe("Managed by fleet policy");
      const a = src.querySelector("a");
      if (anchor) {
        expect(a?.getAttribute("href")).toBe("/admin/coord/tenant-policy");
      } else {
        expect(a).toBeNull();
      }
    }
  );
});
