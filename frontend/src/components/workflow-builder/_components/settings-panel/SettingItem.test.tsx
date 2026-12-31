/**
 * The settings config names fields in snake_case. The page and the server hold a
 * workflow under the camelCase names.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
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
});
