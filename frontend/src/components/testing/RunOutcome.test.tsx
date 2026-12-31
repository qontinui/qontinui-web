import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { followSizeObservers } from "@/test/sizeObservers";
import { textIsWiderThanItsPlace } from "@/test/textWidth";
import type {
  TestRunOverview,
  TransitionResult,
} from "@/services/testing-service";

import { Explanation, RunOutcome } from "./RunOutcome";

const run = (fields: Partial<TestRunOverview> = {}): TestRunOverview => ({
  id: "run-1",
  project_id: "project-1",
  workflow_id: "flow-1",
  workflow_name: "Order a book",
  status: "completed",
  start_time: "2026-12-29T08:00:00Z",
  end_time: "2026-12-29T08:01:00Z",
  duration_seconds: 60,
  created_at: "2026-12-29T08:00:00Z",
  updated_at: null,
  error_message: null,
  total_transitions: 501,
  successful_transitions: 499,
  deficiencies_found: 0,
  coverage_percentage: null,
  states_covered: null,
  total_states: null,
  ...fields,
});

const step = (fields: Partial<TransitionResult> = {}): TransitionResult => ({
  id: "step",
  test_run_id: "run-1",
  from_state: "Home",
  to_state: "Cart",
  action_type: "click",
  action_name: "Open cart",
  status: "success",
  duration_ms: 120,
  error_message: null,
  executed_at: "2026-12-29T08:00:00Z",
  ...fields,
});

/** One look for an image that found nothing, as the runner records it. */
const look = step({
  action_type: "find",
  action_name: "Find banner",
  status: "failed",
  duration_ms: 0,
});

/** The lines the outcome consists of. */
function outcome(of: TestRunOverview, steps?: TransitionResult[]): string[] {
  const { container } = render(<RunOutcome run={of} steps={steps} />);
  return [...container.querySelectorAll("p")].map((p) => p.textContent ?? "");
}

describe("how the steps of a run ended", () => {
  it("names every group and the first failed step", () => {
    const steps = Array.from({ length: 501 }, () => step());
    steps[11] = step({ status: "skipped" });
    steps[436] = step({
      action_name: "Submit order",
      status: "failed",
      error_message: "Element not found",
    });

    expect(outcome(run(), steps)).toEqual([
      "499 succeeded, 1 failed, 1 skipped, of 501 steps",
      "First failed step: 437 of 501, Submit order (Click): Element not found",
    ]);
  });

  it("does not take a skipped step or a look for the first failed one", () => {
    const steps = [
      step({ status: "skipped" }),
      look,
      step({ action_name: "Pay", status: "timeout" }),
      step({ status: "error", error_message: "Too late" }),
      step({ status: "pending" }),
    ];

    expect(outcome(run({ status: "running" }), steps)).toEqual([
      "0 succeeded, 2 failed, 1 skipped, 1 image search found nothing, 1 pending, of 5 steps",
      "First failed step: 3 of 5, Pay (Click). No reason was recorded.",
    ]);
  });

  it("writes 0 failed out for a run with looks that found nothing", () => {
    expect(outcome(run(), [step(), look, look, step()])).toEqual([
      "2 succeeded, 0 failed, 2 image searches found nothing, of 4 steps",
    ]);
  });

  it("names a find action that failed, the only failed step", () => {
    const steps = [step(), { ...look, duration_ms: 3000 }];

    expect(outcome(run(), steps)).toEqual([
      "1 succeeded, 1 failed, of 2 steps",
      "First failed step: 2 of 2, Find banner (Find). No reason was recorded.",
    ]);
  });

  it("gives the run's own reason beside that of the failed step", () => {
    const steps = [
      step({
        action_name: "Pay",
        status: "failed",
        error_message: "No button",
      }),
    ];
    const stopped = run({
      status: "failed",
      error_message: "The window was closed",
    });

    expect(outcome(stopped, steps)).toEqual([
      "0 succeeded, 1 failed, of 1 step",
      "First failed step: 1 of 1, Pay (Click): No button",
      "The run stopped with: The window was closed",
    ]);
    expect(outcome(stopped)).toEqual([
      "499 of 501 steps succeeded",
      "The run stopped with: The window was closed",
    ]);
  });

  it("says that the step has no reason before it gives the one of the run", () => {
    const stopped = run({
      status: "failed",
      error_message: "The window was closed",
    });
    const steps = [step({ action_name: "Pay", status: "failed" })];

    expect(outcome(stopped, steps)).toEqual([
      "0 succeeded, 1 failed, of 1 step",
      "First failed step: 1 of 1, Pay (Click). No reason was recorded for it. The run stopped with: The window was closed",
    ]);
  });

  it("does not say the same reason twice", () => {
    const steps = [step({ status: "failed", error_message: "No button" })];

    expect(
      outcome(run({ status: "failed", error_message: "No button" }), steps)
    ).toHaveLength(2);
  });

  it("reads right for one step", () => {
    expect(outcome(run(), [step()])).toEqual([
      "1 succeeded, 0 failed, of 1 step",
    ]);
  });
});

describe("while the steps are not read", () => {
  it.each([
    [501, 499, "499 of 501 steps succeeded"],
    [1, 1, "1 of 1 step succeeded"],
    [3, 0, "0 of 3 steps succeeded"],
    [0, 0, "no steps"],
  ])(
    "gives the two numbers of the API: %i steps, %i of them succeeded",
    (total_transitions, successful_transitions, text) => {
      const counted = { total_transitions, successful_transitions };

      // Nothing on a failed step: nobody knows yet whether there is one.
      expect(outcome(run({ status: "failed", ...counted }))).toEqual([text]);
    }
  );
});

describe.each(["failed", "timeout", "cancelled"] as const)(
  "a run reported as %s without a failed step",
  (status) => {
    const last = step({ action_name: "Open cart" });

    it("names its last step and the reason it recorded", () => {
      const stopped = run({ status, error_message: "The application closed" });

      expect(outcome(stopped, [look, last])).toEqual([
        "1 succeeded, 0 failed, 1 image search found nothing, of 2 steps",
        "No step is marked as failed. The last recorded step is 2, Open cart (Click). The run stopped with: The application closed",
      ]);
    });

    it("says that it recorded no reason", () => {
      expect(outcome(run({ status }), [last])[1]).toBe(
        "No step is marked as failed. The last recorded step is 1, Open cart (Click). No reason was recorded."
      );
    });

    it("says that it recorded no step, and still gives its reason", () => {
      const reason = { error_message: "The runner lost its connection" };

      expect(outcome(run({ status, ...reason }), [])).toEqual([
        "No step was recorded. The run stopped with: The runner lost its connection",
      ]);
      expect(outcome(run({ status }), [])).toEqual([
        "No step was recorded. No reason was recorded.",
      ]);
    });
  }
);

it.each(["completed", "running", "paused", "pending"] as const)(
  "a run reported as %s without a step reads no steps",
  (status) => {
    expect(outcome(run({ status }), [])).toEqual(["no steps"]);
  }
);

describe("a long error", () => {
  const letters = `Element not found: ${"x".repeat(5000)} the end`;
  const lines = ["Element not found", "at 1", "at 2", "at 3", "the end"].join(
    "\n"
  );

  it.each([
    ["in one piece", letters],
    ["of many lines", lines],
  ])("%s shows its beginning and can be opened", async (_shape, error) => {
    render(
      <RunOutcome
        run={run()}
        steps={[step({ status: "failed", error_message: error })]}
      />
    );
    const shown = () => screen.getByText(/Element not found/).textContent;

    expect(shown()).toMatch(/^Element not found[^]*…$/);
    expect(shown()).not.toMatch(/the end/);
    expect(shown()?.length).toBeLessThan(400);

    const more = screen.getByRole("button", { name: "Show more" });
    // The blue of a link is too dark for the lighter cards.
    expect(more.className).not.toMatch(/(^| )text-primary/);
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);

    expect(shown()).toBe(error);

    await userEvent.click(screen.getByRole("button", { name: "Show less" }));

    expect(shown()).not.toMatch(/the end/);
  });

  it("is cut in the reason of a run as well", () => {
    render(
      <RunOutcome
        run={run({ status: "failed", error_message: letters })}
        steps={[step()]}
      />
    );

    expect(
      screen.getByRole("button", { name: "Show more" })
    ).toBeInTheDocument();
  });

  it("is closed again when another run takes its place", async () => {
    const failedWith = (error_message: string) => (
      <RunOutcome
        run={run()}
        steps={[step({ status: "failed", error_message })]}
      />
    );
    const { rerender } = render(failedWith(letters));
    await userEvent.click(screen.getByRole("button", { name: "Show more" }));

    rerender(failedWith(lines));

    expect(
      screen.getByRole("button", { name: "Show more" })
    ).toBeInTheDocument();
  });

  it("has nothing to open when it is short", () => {
    render(
      <RunOutcome
        run={run()}
        steps={[
          step({ status: "failed", error_message: "Not there\nat 1\nat 2\n" }),
        ]}
      />
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("a reason in a row of a list", () => {
  afterEach(() => vi.restoreAllMocks());

  const TEXT = `First failed step: 4 of 4, ${"Save ".repeat(40)}(Click):`;
  const REASON = `Could not post ${"x".repeat(1000)} the end`;
  const showRow = () =>
    render(<Explanation inRow text={TEXT} reason={REASON} />).container;

  it("has nothing to open where all of it fits", () => {
    const row = showRow();

    expect(row).toHaveTextContent(`${TEXT} ${REASON}`);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is cut by its width, whatever it holds, and can be opened", async () => {
    textIsWiderThanItsPlace();
    const row = showRow();
    // No character is taken out: the browser decides what has room.
    expect(row).toHaveTextContent(`${TEXT} ${REASON}`);
    expect(row.querySelector("p")).toHaveClass("line-clamp-2");
    // A long name leaves the second line to the reason.
    expect(screen.getByText(TEXT)).toHaveClass("truncate");

    await userEvent.click(screen.getByRole("button", { name: "Show more" }));

    expect(row.querySelector("p")).not.toHaveClass("line-clamp-2");
    expect(screen.getByText(TEXT)).not.toHaveClass("truncate");
    await userEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(row.querySelector("p")).toHaveClass("line-clamp-2");
  });

  it("can be opened when only the sentence before it is cut", () => {
    textIsWiderThanItsPlace({ lines: false, sentence: true });
    showRow();

    expect(
      screen.getByRole("button", { name: "Show more" })
    ).toBeInTheDocument();
  });

  describe("when its place gets another width", () => {
    let sizes: ReturnType<typeof followSizeObservers>;
    beforeEach(() => {
      sizes = followSizeObservers();
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    const lines = (row: HTMLElement) => row.querySelector("p")!;
    const more = () => screen.queryByRole("button", { name: "Show more" });
    const less = () => screen.queryByRole("button", { name: "Show less" });

    it("can be opened as soon as that is too narrow", () => {
      const row = showRow();
      expect(more()).not.toBeInTheDocument();

      const isCut = textIsWiderThanItsPlace();
      sizes.hasNewSize(lines(row));
      expect(more()).toBeInTheDocument();

      isCut.lines = false;
      sizes.hasNewSize(lines(row));
      expect(more()).not.toBeInTheDocument();

      isCut.sentence = true;
      sizes.hasNewSize(screen.getByText(TEXT));
      expect(more()).toBeInTheDocument();
    });

    it("can still be closed, though all of it is there", async () => {
      textIsWiderThanItsPlace();
      const row = showRow();
      await userEvent.click(more()!);

      sizes.hasNewSize(lines(row));

      expect(less()).toBeInTheDocument();
    });

    it("keeps the focus when it closes and has room for all of it", async () => {
      const isCut = textIsWiderThanItsPlace();
      const row = showRow();
      await userEvent.click(more()!);
      isCut.lines = false;

      await userEvent.click(less()!);

      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(lines(row)).toHaveFocus();
    });

    it("takes no focus that was not on its button", async () => {
      const isCut = textIsWiderThanItsPlace();
      const row = showRow();
      isCut.lines = false;

      sizes.hasNewSize(lines(row));
      await act(async () => {});

      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(document.body).toHaveFocus();
    });

    it("is not watched any more once it has gone", () => {
      const { container, unmount } = render(
        <Explanation inRow text={TEXT} reason={REASON} />
      );
      const element = lines(container);
      expect(sizes.isObserved(element)).toBe(true);

      unmount();

      expect(sizes.isObserved(element)).toBe(false);
    });
  });
});
