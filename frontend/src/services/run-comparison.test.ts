/** What two runs of one automation say about each other, step by step. */

import { describe, expect, it } from "vitest";

import { compareRuns, type ComparableRun } from "./run-comparison";
import type { TransitionResult } from "./testing-service";

type Step = Partial<TransitionResult>;

const run = (id: string, steps: Step[], said: Partial<ComparableRun> = {}) =>
  ({
    id,
    workflow_id: "flow-1",
    workflow_name: "Order import",
    start_time: id === "earlier" ? "2026-12-27T22:10:00Z" : "2026-12-28T22:10Z",
    transitions: steps.map((step, index) => ({
      id: `${id}-${index + 1}`,
      test_run_id: id,
      from_state: "Home",
      to_state: "Cart",
      action_type: "click",
      action_name: "Open cart",
      status: "success",
      duration_ms: 120,
      error_message: null,
      executed_at: "2026-12-28T22:10:00Z",
      ...step,
    })),
    ...said,
  }) satisfies ComparableRun;

const OK: Step = {};
const failed = (error_message = "Element not found"): Step => ({
  status: "failed",
  error_message,
});
const SKIPPED: Step = { status: "skipped" };
const PENDING: Step = { status: "pending" };
/** One look for an image that found nothing, as the runner records it. */
const LOOK: Step = { action_type: "find", status: "failed", duration_ms: 0 };
const found: Step = { action_type: "find" };

/** What the page is told, with the steps by their number and error. */
function told(earlier: Step[], later: Step[]) {
  const { steps } = compareRuns(run("earlier", earlier), run("later", later));
  const rows = (list: NonNullable<typeof steps>["broke"]) =>
    list.map(({ number, error }) => `${number}: ${error}`);
  return {
    broke: rows(steps!.broke),
    fresh: steps!.broke.filter(({ isNew }) => isNew).length,
    still: rows(steps!.stillFail),
    repaired: rows(steps!.repaired),
    notReached: steps!.notReached.length,
    notCompared: steps!.notCompared,
    succeeded: steps!.succeeded,
  };
}

const NOTHING = {
  broke: [],
  fresh: 0,
  still: [],
  repaired: [],
  notReached: 0,
  notCompared: 0,
  succeeded: 0,
};

describe("one step in two runs", () => {
  it.each<[string, Step[], Step[], Partial<typeof NOTHING>]>([
    [
      "broke",
      [OK],
      [failed("No button")],
      { broke: ["1: No button"] as never },
    ],
    [
      "broke as a new step",
      [],
      [failed("No button")],
      { broke: ["1: No button"] as never, fresh: 1 },
    ],
    [
      "was repaired, with the old error",
      [failed("Old")],
      [OK],
      { repaired: ["1: Old"] as never },
    ],
    [
      "still fails, with the later error",
      [failed("Old")],
      [failed("New")],
      { still: ["1: New"] as never },
    ],
    ["was not reached", [OK], [], { notReached: 1 }],
    [
      "failed and was not reached: no new failure",
      [failed()],
      [],
      { notReached: 1 },
    ],
    ["succeeded in both", [OK], [OK], { succeeded: 1 }],
    ["succeeded as a new step", [], [OK], { succeeded: 1 }],
    ["was skipped before", [SKIPPED], [failed()], { notCompared: 1 }],
    ["was skipped later", [OK], [SKIPPED], { notCompared: 1 }],
    ["was pending before", [PENDING], [OK], { notCompared: 1 }],
    ["was pending later", [failed()], [PENDING], { notCompared: 1 }],
    ["found nothing before", [LOOK], [found], { notCompared: 1 }],
    ["found nothing later", [found], [LOOK], { notCompared: 1 }],
    ["is new and was skipped", [], [SKIPPED], { notCompared: 1 }],
    ["was skipped and is gone", [SKIPPED], [], { notCompared: 1 }],
    [
      "timed out later",
      [OK],
      [{ status: "timeout" }],
      { broke: ["1: null"] as never },
    ],
    [
      "had an error before",
      [{ status: "error" }],
      [OK],
      { repaired: ["1: null"] as never },
    ],
  ])("%s", (_what, earlier, later, expected) => {
    expect(told(earlier, later)).toEqual({ ...NOTHING, ...expected });
  });
});

describe("the steps of two runs", () => {
  it("compares each repeat of a step with its own counterpart", () => {
    expect(told([OK, OK, OK], [failed("Gone"), OK, OK])).toEqual({
      ...NOTHING,
      broke: ["1: Gone"],
      succeeded: 2,
    });
  });

  it("pairs by name and type, whatever the states", () => {
    const nowhere = { from_state: "", to_state: "" };
    expect(
      told(
        [
          { ...OK, action_name: "A" },
          { ...nowhere, action_name: "B" },
          { ...nowhere, action_name: "C" },
        ],
        [
          { ...failed("Lost"), ...nowhere, action_name: "A" },
          { ...nowhere, action_name: "B" },
          { ...failed("Shut"), ...nowhere, action_name: "C" },
        ]
      )
    ).toEqual({ ...NOTHING, broke: ["1: Lost", "3: Shut"], succeeded: 1 });
  });

  it("keeps steps apart that share a name and not a type", () => {
    expect(told([OK], [{ ...failed(), action_type: "type" }])).toEqual({
      ...NOTHING,
      broke: ["1: Element not found"],
      fresh: 1,
      notReached: 1,
    });
    // Joined to one text, these two would be the same.
    expect(
      told(
        [{ action_name: "a b", action_type: "c" }],
        [{ action_name: "a", action_type: "b c" }]
      )
    ).toEqual({ ...NOTHING, notReached: 1, succeeded: 1 });
  });

  it("finds a step that has another place", () => {
    const a = { action_name: "A" };
    const b = { action_name: "B" };
    expect(told([a, b], [b, { ...a, ...failed("Late") }])).toEqual({
      ...NOTHING,
      broke: ["2: Late"],
      succeeded: 1,
    });
  });

  it("names the first of the steps that an early end left out", () => {
    const { steps } = compareRuns(
      run("earlier", [OK, { action_name: "Pay" }, { action_name: "Leave" }]),
      run("later", [failed()])
    );

    expect(steps?.broke).toHaveLength(1);
    expect(steps?.notReached.map(({ action_name }) => action_name)).toEqual([
      "Pay",
      "Leave",
    ]);
  });

  it.each([
    [[], [], {}],
    [[OK, OK], [], { notReached: 2 }],
    [[], [OK, OK], { succeeded: 2 }],
  ])("may be none: %j, %j", (earlier, later, expected) => {
    expect(told(earlier, later)).toEqual({ ...NOTHING, ...expected });
  });
});

describe("the two runs", () => {
  it("are put in the order of their starts", () => {
    const earlier = run("earlier", [OK]);
    const later = run("later", [failed()]);

    const turned = compareRuns(later, earlier);

    expect(turned).toEqual(compareRuns(earlier, later));
    expect(turned.earlier.id).toBe("earlier");
    expect(turned.steps?.broke).toHaveLength(1);
  });

  it.each([
    ["another id", { workflow_id: "flow-2" }, false],
    ["a new name", { workflow_name: "Imports" }, true],
    ["no id", { workflow_id: "" }, false],
  ])("are compared only for one automation: %s", (_what, said, same) => {
    const { steps } = compareRuns(
      run("earlier", [OK]),
      run("later", [OK], said)
    );

    expect(steps !== null).toBe(same);
  });

  it("go by the name of an automation that has no id", () => {
    const compared = (workflow_name: string) =>
      compareRuns(
        run("earlier", [], { workflow_id: "" }),
        run("later", [], { workflow_id: "", workflow_name })
      ).steps;

    expect(compared("Order import")).not.toBeNull();
    expect(compared("Invoices")).toBeNull();
  });
});
