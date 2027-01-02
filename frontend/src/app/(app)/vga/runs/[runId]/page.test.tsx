/** The run page names the model that answered, and a step that differs. */
import { Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { VgaRunRow, VgaStepEvent } from "@/lib/types/vga";

const { getRun } = vi.hoisted(() => ({ getRun: vi.fn() }));
vi.mock("../../_components/api-client", () => ({ getRun }));

import VgaRunInspectionPage from "./page";

function step(model?: string | null): VgaStepEvent {
  return {
    kind: "vga.step",
    action: { kind: "click" },
    prompt: "the button",
    iou: 1,
    template_similarity: 1,
    status: "ok",
    model,
  };
}

async function renderRun(
  groundingModel: string,
  stepLog: VgaRunRow["stepLog"]
) {
  const run: VgaRunRow = {
    id: "run-1",
    stateMachineId: "sm-1",
    stateMachineName: "Editor",
    taskRunId: null,
    groundingModel,
    status: "succeeded",
    stepLog,
    startedAt: "2027-01-02T10:00:00Z",
    endedAt: "2027-01-02T10:00:05Z",
  };
  getRun.mockResolvedValue(run);
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Suspense>
          <VgaRunInspectionPage params={Promise.resolve({ runId: "run-1" })} />
        </Suspense>
      </QueryClientProvider>
    );
  });
  await screen.findByText("Step log", { exact: false });
}

describe("VGA run page", () => {
  beforeEach(() => getRun.mockReset());

  it("names the first step's model as what answered, and only a step that differs", async () => {
    // The run's own name may still be the alias: the steps decide.
    await renderRun("qontinui-grounding", [
      step("qontinui-grounding-v5"),
      step("qontinui-grounding-v6"),
    ]);
    expect(
      screen.getByText("Answered by qontinui-grounding-v5")
    ).toBeInTheDocument();
    expect(screen.getByText("qontinui-grounding-v6")).toBeInTheDocument();
    expect(screen.queryByText("qontinui-grounding-v5")).toBeNull();
  });

  it("does not claim an answer when no step names a model", async () => {
    await renderRun("qontinui-grounding", [step(null), step()]);
    expect(
      screen.getByText("Asked for qontinui-grounding")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Answered by/)).toBeNull();
  });

  it("says so when a grounded step's reply named no model", async () => {
    const bbox = { x: 1, y: 1, w: 1, h: 1 };
    await renderRun("qontinui-grounding", [
      { ...step("qontinui-grounding-v5"), bbox_pred: bbox },
      { ...step(null), bbox_pred: bbox },
      step(null),
    ]);
    expect(screen.getAllByText("Model not named")).toHaveLength(1);
  });

  it("shows a run that failed, with its steps and the error", async () => {
    await renderRun("qontinui-grounding", [
      step("qontinui-grounding-v5"),
      { kind: "vga.error", error: "the window is gone" },
    ]);
    expect(screen.getByRole("alert")).toHaveTextContent("the window is gone");
    expect(screen.getByText("Step log (1)")).toBeInTheDocument();
    expect(
      screen.getByText("Answered by qontinui-grounding-v5")
    ).toBeInTheDocument();
  });
});
