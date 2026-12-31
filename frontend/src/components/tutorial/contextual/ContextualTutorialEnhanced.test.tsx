import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTutorialCondition } from "@/lib/safe-eval";
import { useTutorialStore } from "@/stores/tutorial-store";
import type { Tutorial } from "@/types/tutorial";
import { ContextualTutorialEnhanced } from "./ContextualTutorialEnhanced";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const CONDITION = "contextual-tutorial-enhanced-test-condition";

const validation = {
  condition: CONDITION,
  feedback: { success: "Condition met", failure: "Condition not met" },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Steps: a plain one, one with a condition, and a last one with a condition. */
function gatedTutorial(complete?: () => Promise<void>) {
  return {
    id: "gated",
    mode: "contextual",
    steps: [
      { id: "plain", title: "Plain", content: "" },
      {
        id: "gated",
        title: "Gated",
        content: "",
        validation: { ...validation },
        complete,
      },
      { id: "last", title: "Last", content: "", validation, complete },
    ],
  } as unknown as Tutorial;
}

const other = {
  id: "other",
  mode: "contextual",
  steps: [
    { id: "other-first", title: "Other first", content: "" },
    { id: "other-gated", title: "Other gated", content: "" },
    { id: "other-last", title: "Other last", content: "" },
  ],
} as unknown as Tutorial;

const store = () => useTutorialStore.getState();

/** The arrow key runs `handleNext`, as the Next button does. */
const pressNext = () =>
  act(async () => {
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
  });

const pressPrevious = () =>
  act(async () => {
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
  });

function openAt(tutorial: Tutorial, stepIndex: number) {
  store().openTutorial(tutorial);
  store().goToStep(stepIndex);
}

describe("ContextualTutorialEnhanced", () => {
  beforeEach(() => {
    store().resetTutorials();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not finish the last step from the keyboard while its condition is not met", async () => {
    registerTutorialCondition(CONDITION, () => false);
    openAt(gatedTutorial(), 2);
    render(<ContextualTutorialEnhanced />);

    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Enter" });
    });

    expect(store().completedTutorials).toEqual([]);
    expect(screen.getByText("Condition not met")).toBeTruthy();
  });

  describe("while a step's condition is pending", () => {
    it("advances once the condition is met on the step the user is still on", async () => {
      const condition = deferred<boolean>();
      registerTutorialCondition(CONDITION, () => condition.promise);
      openAt(gatedTutorial(), 1);
      render(<ContextualTutorialEnhanced />);

      await pressNext();
      expect(store().currentStepIndex).toBe(1);

      await act(async () => condition.resolve(true));
      expect(store().currentStepIndex).toBe(2);
    });

    it("stays on the step and says so when the condition is not met", async () => {
      registerTutorialCondition(CONDITION, () => false);
      openAt(gatedTutorial(), 1);
      render(<ContextualTutorialEnhanced />);

      await pressNext();

      expect(store().currentStepIndex).toBe(1);
      expect(screen.getByText("Condition not met")).toBeTruthy();
    });

    it("does not run the step's complete callback after the user went back", async () => {
      const condition = deferred<boolean>();
      const complete = vi.fn(async () => {});
      registerTutorialCondition(CONDITION, () => condition.promise);
      openAt(gatedTutorial(complete), 1);
      render(<ContextualTutorialEnhanced />);

      await pressNext();
      await pressPrevious();
      await act(async () => condition.resolve(true));

      expect(store().currentStepIndex).toBe(0);
      expect(complete).not.toHaveBeenCalled();
    });

    it("advances once when two presses get the same answer", async () => {
      const condition = deferred<boolean>();
      registerTutorialCondition(CONDITION, () => condition.promise);
      const tutorial = gatedTutorial();
      // Only a required condition is checked a second time, by the store.
      tutorial.steps[1]!.validation!.optional = true;
      openAt(tutorial, 1);
      render(<ContextualTutorialEnhanced />);

      await pressNext();
      await pressNext();
      await act(async () => condition.resolve(true));

      expect(store().currentStepIndex).toBe(2);
      expect(store().completedTutorials).toEqual([]);
    });

    it("does not show a late answer on the step the user went to", async () => {
      const answers = [deferred<boolean>(), deferred<boolean>()];
      const [left, current] = answers as [
        ReturnType<typeof deferred<boolean>>,
        ReturnType<typeof deferred<boolean>>,
      ];
      const results = [left.promise, current.promise];
      registerTutorialCondition(CONDITION, () => results.shift()!);
      const tutorial = gatedTutorial();
      // Both steps have a condition, and neither is the last one.
      tutorial.steps.push({ ...tutorial.steps[0]!, id: "after" });
      openAt(tutorial, 1);
      render(<ContextualTutorialEnhanced />);

      await pressNext();
      await act(async () => store().goToStep(2));
      expect(screen.queryByText("Validating your action...")).toBeNull();

      await pressNext();
      expect(screen.getByText("Validating your action...")).toBeTruthy();
      await act(async () => left.resolve(false));

      expect(screen.getByText("Validating your action...")).toBeTruthy();
      expect(screen.queryByText("Condition not met")).toBeNull();
    });

    it("does not leave the step validating for a user who comes back later", async () => {
      const condition = deferred<boolean>();
      registerTutorialCondition(CONDITION, () => condition.promise);
      openAt(gatedTutorial(), 1);
      render(<ContextualTutorialEnhanced />);

      await pressNext();
      await act(async () => store().goToStep(0));
      await act(async () => condition.resolve(true));
      await act(async () => store().goToStep(1));

      expect(screen.queryByText("Validating your action...")).toBeNull();
    });
  });

  describe("while a step's complete callback is pending", () => {
    async function finishLastStepThen(
      leave: () => void,
      props: { isActive?: boolean } = {}
    ) {
      const callback = deferred<void>();
      const onComplete = vi.fn();
      registerTutorialCondition(CONDITION, () => true);
      openAt(
        gatedTutorial(() => callback.promise),
        2
      );
      const view = render(
        <ContextualTutorialEnhanced {...props} onComplete={onComplete} />
      );

      await pressNext();
      await act(async () => leave());
      return { callback, onComplete, view };
    }

    it("completes the tutorial when the user stays", async () => {
      const { callback, onComplete } = await finishLastStepThen(() => {});
      await act(async () => callback.resolve());

      expect(store().completedTutorials).toEqual(["gated"]);
      expect(onComplete).toHaveBeenCalledTimes(1);
    });

    it("does not advance when the user went back", async () => {
      const { callback, onComplete } = await finishLastStepThen(() =>
        store().goToStep(0)
      );
      await act(async () => callback.resolve());

      expect(store().currentStepIndex).toBe(0);
      expect(store().completedTutorials).toEqual([]);
      expect(onComplete).not.toHaveBeenCalled();
    });

    it("does not complete a tutorial the user closed", async () => {
      const { callback, onComplete } = await finishLastStepThen(() =>
        store().closeTutorial()
      );
      await act(async () => callback.resolve());

      expect(store().completedTutorials).toEqual([]);
      expect(onComplete).not.toHaveBeenCalled();
    });

    it("does not complete another tutorial opened on the same step number", async () => {
      const { callback, onComplete } = await finishLastStepThen(() =>
        openAt(other, 2)
      );
      await act(async () => callback.resolve());

      expect(store().currentTutorial).toBe(other);
      expect(store().completedTutorials).toEqual([]);
      expect(onComplete).not.toHaveBeenCalled();
    });

    it("does not complete a tutorial its parent unmounted", async () => {
      const { callback, onComplete, view } = await finishLastStepThen(
        () => {},
        { isActive: true }
      );
      view.unmount();
      await act(async () => callback.resolve());

      expect(store().completedTutorials).toEqual([]);
      expect(onComplete).not.toHaveBeenCalled();
    });

    it("does not complete a tutorial its parent hid", async () => {
      const { callback, onComplete, view } = await finishLastStepThen(
        () => {},
        { isActive: true }
      );
      view.rerender(
        <ContextualTutorialEnhanced isActive={false} onComplete={onComplete} />
      );
      await act(async () => callback.resolve());

      expect(store().completedTutorials).toEqual([]);
      expect(onComplete).not.toHaveBeenCalled();
    });
  });
});
