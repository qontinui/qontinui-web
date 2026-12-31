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
    {
      id: "middle-step",
      targetElement: {
        selector: "#tutorial-store-target",
        scrollIntoView: false,
      },
    },
    { id: "last-step" },
  ],
} as unknown as Tutorial;

const other = {
  id: "other",
  mode: "overlay",
  steps: [{ id: "other-step" }, { id: "other-last-step" }],
} as unknown as Tutorial;

function deferred() {
  let resolve!: (met: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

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

  it("does not advance a tutorial closed while its condition is pending", async () => {
    const condition = deferred();
    registerTutorialCondition(
      "tutorial-store-test-condition",
      () => condition.promise
    );

    const pending = useTutorialStore.getState().nextStep();
    useTutorialStore.getState().closeTutorial();
    condition.resolve(true);
    await pending;

    expect(useTutorialStore.getState().isOpen).toBe(false);
    expect(useTutorialStore.getState().currentStepIndex).toBe(0);
  });

  it("ignores a second Next whose condition resolves after the user moved on", async () => {
    const first = deferred();
    const second = deferred();
    const results = [first.promise, second.promise];
    registerTutorialCondition(
      "tutorial-store-test-condition",
      () => results.shift()!
    );

    const firstNext = useTutorialStore.getState().nextStep();
    const secondNext = useTutorialStore.getState().nextStep();
    first.resolve(true);
    await firstNext;
    expect(useTutorialStore.getState().currentStepIndex).toBe(1);

    await useTutorialStore.getState().nextStep();
    expect(useTutorialStore.getState().currentStepIndex).toBe(2);

    second.resolve(true);
    await secondNext;
    expect(useTutorialStore.getState().currentStepIndex).toBe(2);
  });

  it("does not advance another tutorial opened while the condition is pending", async () => {
    const condition = deferred();
    registerTutorialCondition(
      "tutorial-store-test-condition",
      () => condition.promise
    );

    const pending = useTutorialStore.getState().nextStep();
    useTutorialStore.getState().openTutorial(other);
    condition.resolve(true);
    await pending;

    expect(useTutorialStore.getState().currentTutorial).toBe(other);
    expect(useTutorialStore.getState().currentStepIndex).toBe(0);
  });

  // Back on the same step, the answer is about the step the user is on, so Next
  // still goes through; only the mode may have changed.
  it("highlights the next step in the mode the tutorial was reopened in", async () => {
    const target = document.createElement("div");
    target.id = "tutorial-store-target";
    document.body.appendChild(target);
    try {
      const condition = deferred();
      registerTutorialCondition(
        "tutorial-store-test-condition",
        () => condition.promise
      );

      const pending = useTutorialStore.getState().nextStep();
      useTutorialStore.getState().closeTutorial();
      useTutorialStore.getState().openTutorial(tutorial, "contextual");
      condition.resolve(true);
      await pending;

      expect(useTutorialStore.getState().currentStepIndex).toBe(1);
      expect(useTutorialStore.getState().targetElement).toBe(target);
    } finally {
      target.remove();
    }
  });
});
