/** Turning stages off, or removing one, asks first and says what goes. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { UnifiedWorkflow, WorkflowStage } from "@/types/unified-workflow";
import { StageSelector } from "./StageSelector";
import {
  useWorkflowBuilder,
  WorkflowBuilderProvider,
} from "./WorkflowBuilderContext";

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: vi.fn() },
}));

const step = (id: string) => ({ id, type: "prompt", name: id, content: "" });

function stage(n: number, extra: Partial<WorkflowStage> = {}): WorkflowStage {
  return {
    id: `s${n}`,
    name: `Part ${n}`,
    description: "",
    setupSteps: [],
    verificationSteps: [],
    // Part n has n steps, so a count in the dialog belongs to one stage.
    agenticSteps: Array.from({ length: n }, (_, i) => step(`${n}-${i}`)),
    completionSteps: [],
    approvalGate: false,
    completionPromptsFirst: false,
    maxIterations: 10,
    ...extra,
  } as unknown as WorkflowStage;
}

const stages = (count: number) =>
  Array.from({ length: count }, (_, i) => stage(i + 1));

let workflow: UnifiedWorkflow;

function Probe() {
  workflow = useWorkflowBuilder().state.workflow;
  return null;
}

function renderBar(extra: Partial<UnifiedWorkflow>) {
  const initial = {
    id: "w",
    name: "w",
    description: "",
    setupSteps: [],
    verificationSteps: [],
    agenticSteps: [],
    completionSteps: [],
    maxIterations: 10,
    ...extra,
  } as unknown as UnifiedWorkflow;
  render(
    <WorkflowBuilderProvider initialWorkflow={initial}>
      <StageSelector />
      <Probe />
    </WorkflowBuilderProvider>
  );
}

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

function askRemove(name: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
  press("Remove stage");
}

const dialog = () => screen.getByRole("alertdialog");

describe("StageSelector", () => {
  beforeEach(() => localStorage.clear());

  it.each([
    ["Turn off multi-stage?", () => press("Turn off Multi-Stage")],
    ["Remove Part 2?", () => askRemove("Part 2")],
  ])("%s changes nothing until confirmed", (title, ask) => {
    renderBar({ stages: stages(3) });
    const before = structuredClone(workflow);
    ask();
    expect(dialog()).toHaveTextContent(title);
    expect(workflow).toEqual(before);
    press("Cancel");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(workflow).toEqual(before);
  });

  it("keeps the first stage's steps, and does not ask again when turned on", () => {
    renderBar({ stages: stages(2) });
    press("Turn off Multi-Stage");
    press("Turn off multi-stage");
    expect(workflow.stages).toEqual([]);
    expect(workflow.agenticSteps).toEqual(stage(1).agenticSteps);

    press("Enable Multi-Stage");
    expect(workflow.stages).toHaveLength(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([
    [1, ["s2", "s3"]],
    [2, ["s1", "s3"]],
    [3, ["s1", "s2"]],
  ])("removes only stage %i of three", (n, left) => {
    renderBar({ stages: stages(3) });
    askRemove(`Part ${n}`);
    fireEvent.click(screen.getByRole("button", { name: "Remove stage" }));
    expect(workflow.stages?.map((s) => s.id)).toEqual(left);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([1, 2, 9])("names what goes, with %i stages", (count) => {
    renderBar({ stages: stages(count) });
    press("Turn off Multi-Stage");
    expect(dialog()).toHaveTextContent("keeps the steps of Part 1 (1 step)");
    const listed = screen
      .queryAllByRole("listitem")
      .map((li) => li.textContent);
    expect(listed).toEqual(
      stages(count)
        .slice(1)
        .map((s, i) => `${s.name} (${i + 2} steps)`)
    );
  });

  it.each([
    [1, true],
    [2, false],
  ])("with %i stages, says it is the only one: %s", (count, only) => {
    renderBar({ stages: stages(count) });
    askRemove("Part 1");
    expect(/removes all steps/.test(dialog().textContent ?? "")).toBe(only);
  });

  it("lists no lost settings for a stage just made from the workflow", () => {
    renderBar({ provider: "claude_cli", agenticSteps: stage(1).agenticSteps });
    press("Enable Multi-Stage");
    press("Turn off Multi-Stage");
    expect(screen.queryAllByRole("listitem")).toEqual([]);
  });

  it("lists the settings that change, with the workflow's own value", () => {
    renderBar({
      model: "gpt-4o",
      stages: [
        stage(1, {
          maxIterations: null,
          model: "o1",
          modelOverrides: { agentic: { temperature: 0.2 }, setup: {} },
        }),
      ],
    });
    press("Turn off Multi-Stage");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      [
        "Max iterations: no limit (workflow: 10)",
        "Model: o1 (workflow: GPT-4o)",
        "Phase overrides: Agentic Phase: temperature 0.2 (workflow: not set)",
      ]
    );
  });

  it("lists every setting of a stage it removes", () => {
    renderBar({ stages: [stage(1), stage(2, { approvalGate: true })] });
    askRemove("Part 2");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      ["Approval gate: on", "Max iterations: 10"]
    );
  });

  it.each([
    [
      () => press("Turn off Multi-Stage"),
      "replace the workflow's own 4 steps, which are ignored",
    ],
    [
      () => askRemove("Part 1"),
      "The workflow's own 4 steps, ignored until now, will be used",
    ],
  ])("mentions steps the workflow has of its own (%#)", (ask, text) => {
    renderBar({ stages: stages(1), agenticSteps: stage(4).agenticSteps });
    ask();
    expect(dialog()).toHaveTextContent(text);
  });

  it("marks only the stages with model settings of their own", () => {
    renderBar({
      provider: "claude_cli",
      stages: [
        stage(1, { provider: "claude_cli" }),
        stage(2, { modelOverrides: { agentic: { temperature: 0 } } }),
        stage(3, { provider: "openai_api" }),
      ],
    });
    const titles = [1, 2, 3].map((n) =>
      screen
        .getByRole("button", { name: new RegExp(`Part ${n}`) })
        .getAttribute("title")
    );
    expect(titles).toEqual([
      null,
      "This stage sets: overrides for Agentic Phase",
      "This stage sets: provider OpenAI API",
    ]);
  });

  it("lists the workflow's phase overrides, which a stage does not use", () => {
    renderBar({
      modelOverrides: { agentic: { provider: "openai_api", model: "o1" } },
    });
    press("Enable Multi-Stage");
    press("Turn off Multi-Stage");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      [
        "Phase overrides: not set (workflow: Agentic Phase: provider OpenAI API, model o1)",
      ]
    );
  });

  it("lists the workflow's provider and model, which a stage does not use", () => {
    renderBar({
      provider: "openai_api",
      model: "o1",
      stages: [stage(1, { maxIterations: 10 })],
    });
    press("Turn off Multi-Stage");
    expect(dialog()).toHaveTextContent(
      "Provider: not set (workflow: OpenAI API)"
    );
    expect(dialog()).toHaveTextContent("Model: not set (workflow: o1)");
  });

  it("describes everything that goes to a screen reader", () => {
    renderBar({ stages: stages(2) });
    press("Turn off Multi-Stage");
    expect(dialog()).toHaveAccessibleDescription(/Part 2 \(2 steps\)/);
    // A browser reads a label in place of the content; jsdom does not show that.
    expect(dialog().querySelector("[aria-label]")).toBeNull();
  });

  it("has no empty list when nothing is lost", () => {
    renderBar({});
    press("Enable Multi-Stage");
    press("Turn off Multi-Stage");
    expect(screen.queryByRole("group")).toBeNull();
  });

  it.each([
    [
      "turn off",
      () => press("Turn off Multi-Stage"),
      "Cancel",
      "Turn off Multi-Stage",
    ],
    [
      "turn off",
      () => press("Turn off Multi-Stage"),
      "Turn off multi-stage",
      "Enable Multi-Stage",
    ],
    ["remove", () => askRemove("Part 2"), "Cancel", /Part 2/],
    ["remove", () => askRemove("Part 2"), "Remove stage", /Part 3/],
  ])("%s, %s: focus moves on (%#)", async (_, ask, answer, focused) => {
    renderBar({ stages: stages(3) });
    ask();
    press(answer);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: focused })).toHaveFocus()
    );
  });
});
