import { describe, expect, it } from "vitest";
import {
  failedTransitionsWarning,
  gateVerdict,
  legacyTransitionPassRate,
  recordTransition,
  summarizeTransitions,
  transitionPassRate,
  transitionsMarkdown,
  type GateInput,
  type TransitionOutcome,
} from "./transition-accounting";

function outcome(over: Partial<TransitionOutcome> = {}): TransitionOutcome {
  return {
    id: "t",
    effect: "read",
    skipped: null,
    thrown: null,
    missingActivate: [],
    durationMs: 5,
    ...over,
  };
}

const passed = recordTransition(outcome({ id: "ok" }));
const threw = recordTransition(outcome({ id: "threw", thrown: "Timed out" }));
const missed = recordTransition(
  outcome({ id: "missed", missingActivate: ["a", "b"] })
);
const skipped = recordTransition(
  outcome({ id: "skipped", effect: "write", skipped: "write" })
);

describe("recordTransition", () => {
  it("a thrown transition is attempted and failed", () => {
    expect(threw).toMatchObject({
      executed: true,
      passed: false,
      threw: true,
      error: "Timed out",
    });
  });

  it("a transition that misses an activateStates entry is attempted and failed", () => {
    expect(missed).toMatchObject({
      executed: true,
      passed: false,
      threw: false,
      error: "missing: a,b",
    });
  });

  it("a clean transition is attempted and passed", () => {
    expect(passed).toMatchObject({ executed: true, passed: true, error: null });
  });

  it("a skipped transition is neither attempted nor passed", () => {
    expect(skipped).toMatchObject({
      executed: false,
      passed: false,
      threw: false,
      error: "skipped: write",
    });
  });
});

describe("transitionPassRate", () => {
  it("counts a thrown transition in the denominator", () => {
    expect(transitionPassRate([passed, threw])).toBe(0.5);
    expect(transitionPassRate([threw])).toBe(0);
  });

  it("reads 1.0 when nothing was attempted", () => {
    expect(transitionPassRate([])).toBe(1);
    expect(transitionPassRate([skipped])).toBe(1);
  });
});

describe("legacyTransitionPassRate", () => {
  it("drops a thrown transition but not one that missed a state", () => {
    expect(legacyTransitionPassRate([threw])).toBe(1);
    expect(legacyTransitionPassRate([passed, threw, missed])).toBe(0.5);
  });
});

describe("summarizeTransitions", () => {
  it("lists every failed attempted transition with its spec and error", () => {
    expect(
      summarizeTransitions([
        { specId: "a", transitions: [passed, threw, skipped] },
        { specId: "b", transitions: [missed] },
        { specId: "c", transitions: [] },
      ])
    ).toEqual({
      attempted: 3,
      passed: 1,
      failed: [
        { specId: "a", id: "threw", error: "Timed out" },
        { specId: "b", id: "missed", error: "missing: a,b" },
      ],
    });
  });
});

describe("what the run page shows", () => {
  const failing = {
    attempted: 2,
    passed: 1,
    failed: [{ specId: "a", id: "x", error: "line one\nhas | and <b>" }],
  };

  it("puts each failure in one table row", () => {
    const md = transitionsMarkdown(failing);
    expect(md).toContain("1 of 2 attempted transitions passed.");
    expect(md).toContain("| a | x | line one has \\| and &lt;b> |\n");
  });

  it("has no table and no warning when nothing failed", () => {
    const clean = { attempted: 2, passed: 2, failed: [] };
    expect(transitionsMarkdown(clean)).not.toContain("| Spec |");
    expect(failedTransitionsWarning(clean)).toBeNull();
  });

  it("warns on one line, naming each failure", () => {
    expect(failedTransitionsWarning(failing)).toBe(
      "::warning title=Spec CI transitions failed::1 of 2 attempted transitions failed: a/x\n"
    );
  });
});

describe("gateVerdict", () => {
  const ok = { attributionOk: true, rendererStable: true };
  function report(
    summary: Partial<GateInput["summary"]> = {},
    gatingFindings = 0
  ): GateInput {
    return {
      summary: {
        error: 0,
        minMatchRate: 1,
        legacyTransitionPassRate: 1,
        consoleErrors: { total: 0 },
        serverErrors: { total: 0 },
        apiAssertionPassRate: 1,
        ...summary,
      },
      crawl: { gatingFindings },
    };
  }

  it("passes a clean run", () => {
    expect(gateVerdict(report(), ok)).toBe(true);
  });

  it("still passes a run whose only failure is a thrown transition", () => {
    const transitions = [passed, threw];
    expect(transitionPassRate(transitions)).toBeLessThan(1);
    expect(
      gateVerdict(
        report({
          legacyTransitionPassRate: legacyTransitionPassRate(transitions),
        }),
        ok
      )
    ).toBe(true);
  });

  it.each([
    ["a spec error", report({ error: 1 }), ok],
    ["a low match rate", report({ minMatchRate: 0.79 }), ok],
    [
      "a transition that missed a state",
      report({ legacyTransitionPassRate: legacyTransitionPassRate([missed]) }),
      ok,
    ],
    ["a console error", report({ consoleErrors: { total: 1 } }), ok],
    ["a server error", report({ serverErrors: { total: 1 } }), ok],
    ["an API assertion failure", report({ apiAssertionPassRate: 0.9 }), ok],
    ["a crawl finding", report({}, 1), ok],
    ["a report with no crawl", { ...report(), crawl: undefined }, ok],
    ["an unattributed finding", report(), { ...ok, attributionOk: false }],
    ["too many renderer crashes", report(), { ...ok, rendererStable: false }],
  ])("fails on %s", (_name, input, run) => {
    expect(gateVerdict(input, run)).toBe(false);
  });
});
