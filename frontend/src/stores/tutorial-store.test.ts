import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTutorialCondition } from "@/lib/safe-eval";
import type { Tutorial } from "@/types/tutorial";
import { useTutorialStore } from "./tutorial-store";

const tutorial = {
  id: "gated",
  mode: "overlay",
  steps: [
    {
      id: "gated-step",
      validation: {
        condition: "tutorial-store-test-condition",
        feedback: { success: "ok", failure: "no" },
      },
    },
    { id: "last-step" },
  ],
} as unknown as Tutorial;

describe("tutorial store step validation", () => {
  beforeEach(() => {
    useTutorialStore.getState().resetTutorials();
    useTutorialStore.getState().openTutorial(tutorial);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stays on the step while its condition is false, then advances", async () => {
    let met = false;
    registerTutorialCondition("tutorial-store-test-condition", () => met);

    await useTutorialStore.getState().nextStep();
    expect(useTutorialStore.getState().currentStepIndex).toBe(0);

    met = true;
    await useTutorialStore.getState().nextStep();
    expect(useTutorialStore.getState().currentStepIndex).toBe(1);
  });

  it("stays on the step when the condition throws", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    registerTutorialCondition("tutorial-store-test-condition", () => {
      throw new Error("boom");
    });

    await useTutorialStore.getState().nextStep();

    expect(useTutorialStore.getState().currentStepIndex).toBe(0);
    expect(error).toHaveBeenCalled();
  });
});
