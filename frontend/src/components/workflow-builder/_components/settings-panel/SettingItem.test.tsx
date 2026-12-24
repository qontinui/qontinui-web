/**
 * The settings config names fields in snake_case. The page and the server hold a
 * workflow under the camelCase names.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WORKFLOW_SETTINGS_CONFIG } from "@qontinui/workflow-utils";
import type { UnifiedWorkflow } from "@/types/unified-workflow";
import { SettingItem } from "./SettingItem";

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
});
