import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { StageSettings, type StageSettingsProps } from "./StageSettings";

function renderStage(stage: StageSettingsProps["stage"]) {
  const onUpdate = vi.fn();
  render(<StageSettings stage={stage} onUpdate={onUpdate} />);
  fireEvent.click(screen.getByRole("button", { name: /stage settings/i }));
  return onUpdate;
}

describe("StageSettings", () => {
  it("shows a stage without a limit as blank", () => {
    renderStage({ maxIterations: null });
    expect(screen.getByLabelText("Max iterations")).toHaveValue(null);
  });

  it("removes the limit when the box is cleared", () => {
    const onUpdate = renderStage({ maxIterations: 7 });
    fireEvent.change(screen.getByLabelText("Max iterations"), {
      target: { value: "" },
    });
    expect(onUpdate).toHaveBeenLastCalledWith({ maxIterations: null });
  });

  it("keeps the provider chosen for a phase and drops its old model", () => {
    const onUpdate = renderStage({
      modelOverrides: { agentic: { provider: "claude_cli", model: "m" } },
    });
    fireEvent.click(screen.getByRole("button", { name: /per-phase/i }));
    const select = screen
      .getByTitle(/agentic/i)
      .parentElement!.querySelector("select")!;
    const other = [...select.options].find(
      (o) => o.value && o.value !== "claude_cli"
    )!.value;
    fireEvent.change(select, { target: { value: other } });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({
      modelOverrides: { agentic: { provider: other } },
    });
  });

  it("removes a stage's overrides when the last one is cleared", () => {
    const onUpdate = renderStage({
      modelOverrides: { agentic: { provider: "claude_cli" } },
    });
    fireEvent.click(screen.getByRole("button", { name: /per-phase/i }));
    const select = screen
      .getByTitle(/agentic/i)
      .parentElement!.querySelector("select")!;
    fireEvent.change(select, { target: { value: "" } });
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
      modelOverrides: undefined,
    });
  });
});
