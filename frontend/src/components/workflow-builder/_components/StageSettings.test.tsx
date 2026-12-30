import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { MODEL_PRESETS } from "@qontinui/workflow-utils";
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

  function renderPhases(
    modelOverrides: StageSettingsProps["stage"]["modelOverrides"]
  ) {
    const onUpdate = renderStage({ modelOverrides });
    fireEvent.click(screen.getByRole("button", { name: /per-phase/i }));
    return onUpdate;
  }

  it("shows a phase that has only a temperature", () => {
    renderPhases({ agentic: { temperature: 0.2 } });
    expect(screen.getByText("Overrides")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Also set: temperature 0.2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
  });

  it("has no extra line when the controls show everything", () => {
    renderPhases({ agentic: { provider: "openai_api", model: "gpt-4o" } });
    expect(screen.queryByText(/also set/i)).toBeNull();
  });

  it("keeps the temperature when the provider is cleared", () => {
    const onUpdate = renderPhases({
      agentic: { provider: "claude_cli", temperature: 0.2 },
    });
    fireEvent.change(screen.getByLabelText("Agentic Phase: provider"), {
      target: { value: "" },
    });
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
      modelOverrides: { agentic: { temperature: 0.2 } },
    });
  });

  it("keeps the temperature when a preset is chosen", () => {
    const preset = MODEL_PRESETS[0]!;
    const onUpdate = renderPhases({ agentic: { temperature: 0.2 } });
    fireEvent.change(screen.getByDisplayValue("Custom"), {
      target: { value: preset.id },
    });
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
      modelOverrides: {
        ...preset.overrides,
        agentic: { ...preset.overrides.agentic, temperature: 0.2 },
      },
    });
  });

  it("names the models of the Smart Routing preset", () => {
    renderPhases(MODEL_PRESETS.find((p) => p.id === "smart")!.overrides);
    expect(
      screen.getAllByText("Smart (auto-route by complexity)")
    ).toHaveLength(3);
    expect(document.body).not.toHaveTextContent("__smart__");
  });

  it("lists a phase it does not normally list only when something is set", () => {
    renderPhases({ summary: { temperature: 0 }, generation: {} });
    expect(screen.getByTitle("Summary Generation")).toBeInTheDocument();
    expect(screen.queryByTitle("Workflow Generation")).toBeNull();
  });

  it("resets at once when every field has a control", () => {
    const onUpdate = renderPhases({ agentic: { provider: "claude_cli" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
      modelOverrides: undefined,
    });
  });

  it("asks before a reset that removes a field without a control", () => {
    const onUpdate = renderPhases({ agentic: { temperature: 0.2 } });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Agentic Phase: temperature 0.2"
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onUpdate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset overrides" }));
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({
      modelOverrides: undefined,
    });
  });

  it.each([
    [
      { summary: { provider: "openai_api" } },
      "Summary Generation: provider OpenAI API",
    ],
    [{ agentic: { model: "gpt-4o" } }, "Agentic Phase: model GPT-4o"],
  ])(
    "asks before a reset that removes what it cannot set: %j",
    (overrides, line) => {
      const onUpdate = renderPhases(overrides);
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
      expect(screen.getByRole("listitem")).toHaveTextContent(line);
      expect(onUpdate).not.toHaveBeenCalled();
    }
  );

  it("resets a preset at once, because it can be chosen again", () => {
    const onUpdate = renderPhases(MODEL_PRESETS[0]!.overrides);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it("gives the focus back to Reset after Cancel", async () => {
    renderPhases({ agentic: { temperature: 0.2 } });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Reset" })).toHaveFocus()
    );
  });

  it("moves the focus to the preset after a confirmed reset", async () => {
    function Stage() {
      const [stage, setStage] = useState<StageSettingsProps["stage"]>({
        modelOverrides: { agentic: { temperature: 0.2 } },
      });
      return (
        <StageSettings
          stage={stage}
          onUpdate={(updates) => setStage({ ...stage, ...updates })}
        />
      );
    }
    render(<Stage />);
    fireEvent.click(screen.getByRole("button", { name: /stage settings/i }));
    fireEvent.click(screen.getByRole("button", { name: /per-phase/i }));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset overrides" }));
    await waitFor(() => expect(screen.getByLabelText("Preset")).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("keeps the row of an unlisted phase after its last value is cleared", () => {
    function Form() {
      const [stage, setStage] = useState<StageSettingsProps["stage"]>({
        id: "first",
        modelOverrides: { summary: { provider: "claude_cli" } },
      });
      return (
        <>
          <button onClick={() => setStage({ id: "other" })}>Other stage</button>
          <StageSettings
            stage={stage}
            onUpdate={(updates) => setStage({ ...stage, ...updates })}
          />
        </>
      );
    }
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: /stage settings/i }));
    fireEvent.click(screen.getByRole("button", { name: /per-phase/i }));
    const provider = screen.getByLabelText("Summary Generation: provider");
    fireEvent.change(provider, { target: { value: "" } });
    expect(provider).toBeInTheDocument();
    expect(provider).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Other stage" }));
    expect(screen.queryByTitle("Summary Generation")).toBeNull();
  });
});
