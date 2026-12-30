/**
 * The settings config names fields in snake_case. The page and the server hold a
 * workflow under the camelCase names.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  MODEL_PRESETS,
  PROVIDER_OPTIONS,
  WORKFLOW_SETTINGS_CONFIG,
} from "@qontinui/workflow-utils";
import type { UnifiedWorkflow } from "@/types/unified-workflow";
import { SettingItem } from "./SettingItem";

const providerLabel = PROVIDER_OPTIONS.find(
  (option) => option.value === "claude_cli"
)!.label;

function renderSetting(key: string, workflow: Partial<UnifiedWorkflow>) {
  const def = WORKFLOW_SETTINGS_CONFIG.flatMap((s) => s.settings).find(
    (s) => s.key === key
  );
  if (!def) throw new Error(`no setting ${key}`);
  const updateWorkflow = vi.fn();
  render(
    <SettingItem
      def={def}
      workflow={workflow as UnifiedWorkflow}
      updateWorkflow={updateWorkflow}
      selectClass=""
      onOpenPromptTemplate={() => {}}
    />
  );
  return updateWorkflow;
}

describe("SettingItem", () => {
  afterEach(cleanup);

  it("shows, sets and clears the cap the runner reads", () => {
    const update = renderSetting("max_iterations", { maxIterations: 7 });
    const box = screen.getByLabelText("Max Iterations");
    expect(box).toHaveProperty("value", "7");

    fireEvent.change(box, { target: { value: "5" } });
    expect(update).toHaveBeenLastCalledWith({ maxIterations: 5 });

    fireEvent.change(box, { target: { value: "" } });
    expect(update).toHaveBeenLastCalledWith({ maxIterations: null });
  });

  it("clears the provider and its model with values JSON keeps", () => {
    const update = renderSetting("provider", { provider: "claude_cli" });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(update).toHaveBeenLastCalledWith({ provider: null, model: null });
  });

  it("sets a checkbox under its camelCase name", () => {
    const update = renderSetting("stop_on_failure", { stopOnFailure: false });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(update).toHaveBeenLastCalledWith({ stopOnFailure: true });
  });

  it("sends the default log source instead of leaving it out", () => {
    const update = renderSetting("log_source_selection", {
      logSourceSelection: "all",
    });
    fireEvent.change(screen.getByLabelText("Log Sources"), {
      target: { value: "default" },
    });
    expect(update).toHaveBeenLastCalledWith({ logSourceSelection: "default" });
  });

  // The server merges an update, so an omitted key would keep the old overrides.
  it.each(["clearing the last phase override", "Reset"])(
    "%s sends an empty map",
    (how) => {
      const update = renderSetting("model_overrides", {
        modelOverrides: { agentic: { provider: "claude_cli" } },
      });
      fireEvent.click(screen.getByText("Per-Phase Model Selection"));
      if (how === "Reset") {
        fireEvent.click(screen.getByRole("button", { name: "Reset" }));
      } else {
        fireEvent.change(screen.getByDisplayValue(providerLabel), {
          target: { value: "" },
        });
      }
      expect(update.mock.calls).toEqual([[{ modelOverrides: {} }]]);
    }
  );

  function renderPhases(modelOverrides: UnifiedWorkflow["modelOverrides"]) {
    const update = renderSetting("model_overrides", { modelOverrides });
    fireEvent.click(screen.getByText("Per-Phase Model Selection"));
    return update;
  }

  it("shows a phase that has only a temperature and asks before a reset", () => {
    const update = renderPhases({ agentic: { temperature: 0.2 } });
    expect(screen.getByText("Also set: temperature 0.2")).toBeTruthy();
    expect(screen.getAllByText("Custom").map((e) => e.tagName)).toContain(
      "SPAN"
    );
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reset overrides" }));
    expect(update.mock.calls).toEqual([[{ modelOverrides: {} }]]);
  });

  it("names the models of the Smart Routing preset", () => {
    renderPhases(MODEL_PRESETS.find((p) => p.id === "smart")!.overrides);
    expect(screen.getAllByText("Smart (auto-route by complexity)").length).toBe(
      3
    );
    expect(document.body.textContent).not.toContain("__smart__");
  });

  it("keeps the temperature when a preset is chosen", () => {
    const preset = MODEL_PRESETS[0]!;
    const update = renderPhases({ agentic: { temperature: 0.2 } });
    fireEvent.change(screen.getAllByRole("combobox")[0]!, {
      target: { value: preset.id },
    });
    expect(update).toHaveBeenLastCalledWith({
      modelOverrides: {
        ...preset.overrides,
        agentic: { ...preset.overrides.agentic, temperature: 0.2 },
      },
    });
  });

  it("copies only the phases of the last generation run", () => {
    const investigation = { provider: "openai_api", model: "gpt-4o" };
    const agentic = { provider: "claude_cli" };
    localStorage.setItem(
      "last-generation-model-overrides",
      JSON.stringify({ investigation })
    );
    try {
      const update = renderPhases({ agentic });
      fireEvent.click(screen.getByRole("button", { name: "From Generation" }));
      expect(update.mock.calls).toEqual([
        [{ modelOverrides: { agentic, investigation } }],
      ]);
    } finally {
      localStorage.removeItem("last-generation-model-overrides");
    }
  });
});
