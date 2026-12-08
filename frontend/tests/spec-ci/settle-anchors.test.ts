import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { adaptIRDocumentToWorkflowConfig } from "@qontinui/shared-types/ui-bridge-ir";
import { describe, expect, it } from "vitest";
import type { HookWaitOutcome } from "./hook-wait";
import {
  capMissing,
  describeCriterion,
  deriveSettleCriteria,
  foldSettleAttempt,
  initialSettleAttempts,
  initialSettleWaitState,
  recordSettleWait,
  runSettleWait,
  settleSkippedForHook,
  settleWaitBoundMs,
  type SettleAnchors,
  type SettleCriterion,
  type SettleOutcome,
  type SettleRecord,
  type SettleWaitIo,
  type SettleWaitState,
} from "./settle-anchors";
import { isRunnableSpecDoc } from "./spec-doc";

/**
 * The settle anchors decide what every Spec CI spec waits for before the
 * matcher scores it, and the bound decides for how long. Too few anchors and a
 * half-rendered page is scored; too long a bound and a regressed build runs
 * the job past its timeout and loses the report. So both are pinned here, with
 * literal values rather than the module's own constants, so that a changed
 * constant fails a test instead of moving it along.
 */

function assertion(criteria: unknown, enabled = true): Record<string, unknown> {
  return { id: "a", target: { type: "search", criteria }, enabled };
}

describe("deriveSettleCriteria", () => {
  it("derives an anchor from every assertion of every state", () => {
    const doc = {
      states: [
        {
          id: "header",
          assertions: [
            assertion({ role: "heading", text: "Regression Tests" }),
            assertion({ id: "kind-filter" }),
          ],
        },
        { id: "group", assertions: [assertion({ id: "group-kind" })] },
      ],
    };
    expect(deriveSettleCriteria(doc)).toEqual({
      criteria: [
        { role: "heading", text: "Regression Tests" },
        { id: "kind-filter" },
        { id: "group-kind" },
      ],
      explicit: [],
    });
  });

  it("keeps an assertion with enabled: false as an anchor", () => {
    const doc = {
      states: [
        {
          id: "s",
          assertions: [
            assertion({ id: "on" }),
            assertion({ id: "off" }, false),
          ],
        },
      ],
    };
    expect(deriveSettleCriteria(doc).criteria).toEqual([
      { id: "on" },
      { id: "off" },
    ]);
  });

  it("adds the explicit settleUntilPresent anchors to the derived ones", () => {
    const doc = {
      metadata: { settleUntilPresent: [{ id: "ingest-source" }] },
      states: [{ id: "s", assertions: [assertion({ id: "kind-filter" })] }],
    };
    expect(deriveSettleCriteria(doc)).toEqual({
      criteria: [{ id: "kind-filter" }, { id: "ingest-source" }],
      explicit: [{ id: "ingest-source" }],
    });
  });

  it("takes an explicit list alone when the spec has no assertions", () => {
    const doc = {
      metadata: { settleUntilPresent: [{ id: "x" }, { id: "y" }] },
      states: [],
    };
    expect(deriveSettleCriteria(doc)).toEqual({
      criteria: [{ id: "x" }, { id: "y" }],
      explicit: [{ id: "x" }, { id: "y" }],
    });
  });

  it("lists an explicit anchor the assertions also derive once, and still counts it as explicit", () => {
    const doc = {
      metadata: { settleUntilPresent: [{ id: "grid" }] },
      states: [{ id: "s", assertions: [assertion({ id: "grid" })] }],
    };
    expect(deriveSettleCriteria(doc)).toEqual({
      criteria: [{ id: "grid" }],
      explicit: [{ id: "grid" }],
    });
  });

  it("de-duplicates identical criteria across states, whatever their key order", () => {
    const doc = {
      states: [
        {
          id: "a",
          assertions: [
            assertion({ role: "heading", text: "Runs" }),
            assertion({ role: "heading", text: "Runs" }),
          ],
        },
        { id: "b", assertions: [assertion({ text: "Runs", role: "heading" })] },
      ],
      metadata: {
        settleUntilPresent: [
          { text: "Runs", role: "heading" },
          { role: "heading", text: "Runs" },
        ],
      },
    };
    expect(deriveSettleCriteria(doc)).toEqual({
      criteria: [{ role: "heading", text: "Runs" }],
      explicit: [{ text: "Runs", role: "heading" }],
    });
  });

  it("returns no anchors for a spec with no states, assertions or explicit list", () => {
    const empty = { criteria: [], explicit: [] };
    expect(deriveSettleCriteria({})).toEqual(empty);
    expect(deriveSettleCriteria({ states: [] })).toEqual(empty);
    expect(
      deriveSettleCriteria({ states: [{ id: "s", assertions: [] }] })
    ).toEqual(empty);
    expect(deriveSettleCriteria({ states: [{ id: "s" }] })).toEqual(empty);
    expect(deriveSettleCriteria({ metadata: {} })).toEqual(empty);
    expect(deriveSettleCriteria(null)).toEqual(empty);
  });

  it("skips criteria that are not objects", () => {
    const doc = {
      states: [
        {
          id: "s",
          assertions: [
            assertion("kind-filter"),
            assertion(null),
            assertion([{ id: "nested" }]),
            { id: "no-target" },
            assertion({ id: "kept" }),
          ],
        },
      ],
      metadata: { settleUntilPresent: ["x", 3, null, [], { id: "also-kept" }] },
    };
    expect(deriveSettleCriteria(doc)).toEqual({
      criteria: [{ id: "kept" }, { id: "also-kept" }],
      explicit: [{ id: "also-kept" }],
    });
  });
});

describe("describeCriterion and capMissing", () => {
  it("names an anchor by its id, role and text", () => {
    expect(describeCriterion({ id: "kind-filter" })).toBe("id=kind-filter");
    expect(
      describeCriterion({ role: "heading", text: "Regression Tests" })
    ).toBe('role=heading text="Regression Tests"');
    expect(
      describeCriterion({
        id: "uncalibrated-badge",
        textContains: "uncalibrated",
      })
    ).toBe('id=uncalibrated-badge textContains="uncalibrated"');
  });

  it("clips a long text to 40 characters", () => {
    expect(describeCriterion({ textContains: "x".repeat(60) })).toBe(
      `textContains="${"x".repeat(39)}…"`
    );
  });

  it("falls back to the criterion's JSON when it has no id, role or text", () => {
    expect(describeCriterion({ attributes: { "data-x": "1" } })).toBe(
      '{"attributes":{"data-x":"1"}}'
    );
  });

  it("names the first five missing anchors and counts the rest", () => {
    const names = ["a", "b", "c", "d", "e", "f", "g"];
    expect(capMissing(names)).toEqual(["a", "b", "c", "d", "e", "+2 more"]);
    expect(capMissing(names.slice(0, 5))).toEqual(["a", "b", "c", "d", "e"]);
    expect(capMissing([])).toEqual([]);
  });
});

/**
 * Drive the bound state machine the way run-spec-ci.ts does: every wait gets
 * the current bound, a seen wait takes 1200 ms, a timeout takes its bound, and
 * a skipped wait takes nothing.
 */
function run(outcomes: SettleOutcome[]): {
  state: SettleWaitState;
  bounds: number[];
} {
  let state = initialSettleWaitState();
  const bounds: number[] = [];
  for (const outcome of outcomes) {
    const bound = settleWaitBoundMs(state);
    bounds.push(bound);
    const waited =
      outcome === "seen" ? 1_200 : outcome === "timeout" ? bound : 0;
    state = recordSettleWait(state, outcome, bound, waited);
  }
  return { state, bounds };
}

describe("settleWaitBoundMs", () => {
  it("gives the first wait of a run a 15 s bound", () => {
    expect(settleWaitBoundMs(initialSettleWaitState())).toBe(15_000);
  });

  it("never charges a wait that saw every anchor", () => {
    const { bounds, state } = run(Array<SettleOutcome>(10).fill("seen"));
    expect(bounds).toEqual(Array<number>(10).fill(15_000));
    expect(state.budgetSpentMs).toBe(0);
    expect(settleWaitBoundMs(state)).toBe(15_000);
  });

  it("charges each timed-out wait its bound", () => {
    expect(run(["timeout"]).state.budgetSpentMs).toBe(15_000);
    expect(run(["timeout", "seen", "timeout"]).state.budgetSpentMs).toBe(
      30_000
    );
  });

  it("drops to one read (bound 0) once timeouts spend the 60 s budget", () => {
    const { bounds, state } = run([
      "timeout",
      "timeout",
      "timeout",
      "timeout",
      "timeout",
      "seen",
      "timeout",
    ]);
    expect(bounds).toEqual([15_000, 15_000, 15_000, 15_000, 0, 0, 0]);
    expect(state.budgetSpentMs).toBe(60_000);
  });

  it("skips the settle after a hook wait that did not return present", () => {
    expect(settleSkippedForHook("timeout")).toBe(true);
    expect(settleSkippedForHook("error")).toBe(true);
    expect(settleSkippedForHook("present")).toBe(false);
  });

  it("does not charge a wait skipped after a hook timeout", () => {
    // Three timeouts spend 45 s; a charged skip would spend the rest.
    const { bounds, state } = run([
      "timeout",
      "timeout",
      "timeout",
      "skipped_no_hook",
      "timeout",
    ]);
    expect(bounds).toEqual([15_000, 15_000, 15_000, 15_000, 15_000]);
    expect(state.budgetSpentMs).toBe(60_000);
    expect(state.skippedNoHook).toBe(1);
  });

  it("never charges a run of skipped waits", () => {
    const { bounds, state } = run(
      Array<SettleOutcome>(10).fill("skipped_no_hook")
    );
    expect(bounds).toEqual(Array<number>(10).fill(15_000));
    expect(state.budgetSpentMs).toBe(0);
  });

  it("counts every wait for the run-end summary line", () => {
    const { state } = run(["seen", "timeout", "skipped_no_hook", "seen"]);
    expect(state).toEqual({
      budgetSpentMs: 15_000,
      waits: 4,
      seen: 2,
      timedOut: 1,
      skippedNoHook: 1,
      waitedMs: 17_400,
    });
  });
});

/** One read's answer: the missing indices, a failed read, or a thrown one. */
type FakeRead = number[] | null | "throw";

/** More sleeps than any real wait makes: a loop past it has lost its deadline. */
const RUNAWAY_SLEEPS = 10_000;

/**
 * A fake page for runSettleWait. Reads take no time and answer from `reads`
 * in order, repeating the last; each sleep advances the clock by its length.
 * After `sleepsBeforeClose` sleeps, the next sleep rejects (the page closed).
 *
 * Each sleep AND each read yields a macrotask, and a loop that sleeps
 * RUNAWAY_SLEEPS times is ended by a rejecting sleep. So a deadline regression
 * (a sleep that stops advancing the clock) fails a test at once, and a loop
 * that re-reads without sleeping fails at vitest's own timeout, rather than
 * either livelocking the file on the microtask queue, where that timeout can
 * never fire. `asked` records the criteria each read was given.
 */
function fakePage(
  reads: FakeRead[],
  sleepsBeforeClose = Number.POSITIVE_INFINITY
): {
  io: SettleWaitIo;
  reads: () => number;
  sleeps: number[];
  asked: SettleCriterion[][];
} {
  let clock = 0;
  let readCount = 0;
  const sleeps: number[] = [];
  const asked: SettleCriterion[][] = [];
  const io: SettleWaitIo = {
    readMissing: async (criteria) => {
      await new Promise((resolve) => setImmediate(resolve));
      asked.push(criteria);
      const answer = reads[Math.min(readCount, reads.length - 1)];
      readCount += 1;
      if (answer === "throw") throw new Error("Target crashed");
      return answer ?? null;
    },
    sleep: async (ms) => {
      await new Promise((resolve) => setImmediate(resolve));
      if (sleeps.length >= RUNAWAY_SLEEPS) {
        throw new Error("fake page: runaway poll loop");
      }
      if (sleeps.length >= sleepsBeforeClose) {
        throw new Error("Target page, context or browser has been closed");
      }
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    landedPath: () => "/landed",
  };
  return { io, reads: () => readCount, sleeps, asked };
}

const TWO_ANCHORS: SettleAnchors = {
  criteria: [{ id: "a" }, { role: "button", text: "Save" }],
  explicit: [{ role: "button", text: "Save" }],
};
/** The same anchors on a spec that declares no explicit list. */
const DERIVED_ONLY: SettleAnchors = {
  criteria: TWO_ANCHORS.criteria,
  explicit: [],
};
const SPENT = (): SettleWaitState => ({
  ...initialSettleWaitState(),
  budgetSpentMs: 60_000,
});

function settle(
  page: SettleWaitIo,
  options: {
    anchors?: SettleAnchors;
    hook?: HookWaitOutcome;
    state?: SettleWaitState;
    pollIntervalMs?: number;
  } = {}
) {
  return runSettleWait(
    options.anchors ?? TWO_ANCHORS,
    options.hook ?? "present",
    options.state ?? initialSettleWaitState(),
    page,
    options.pollIntervalMs ?? 250
  );
}

describe("runSettleWait", () => {
  it("returns after one read when every anchor is already present", async () => {
    const page = fakePage([[]]);
    const { record, state, missingCount } = await settle(page.io);
    expect(record).toEqual({
      anchors: 2,
      explicitAnchors: 1,
      explicitOnly: false,
      outcome: "seen",
      waitedMs: 0,
      boundMs: 15_000,
      missing: [],
      landedPath: "/landed",
    });
    expect(page.reads()).toBe(1);
    expect(page.asked).toEqual([TWO_ANCHORS.criteria]);
    expect(page.sleeps).toEqual([]);
    expect(missingCount).toBe(0);
    expect(state).toEqual({
      budgetSpentMs: 0,
      waits: 1,
      seen: 1,
      timedOut: 0,
      skippedNoHook: 0,
      waitedMs: 0,
    });
  });

  it("polls every 250 ms until the last anchor appears", async () => {
    const page = fakePage([[0, 1], [1], []]);
    const { record, state } = await settle(page.io);
    expect(record.outcome).toBe("seen");
    expect(record.waitedMs).toBe(500);
    expect(page.reads()).toBe(3);
    expect(page.sleeps).toEqual([250, 250]);
    expect(state.budgetSpentMs).toBe(0);
    expect(state.waitedMs).toBe(500);
  });

  it("times out at the 15 s bound, names what is missing and charges the bound", async () => {
    const page = fakePage([[1]]);
    const { record, state, missingCount } = await settle(page.io);
    expect(record.outcome).toBe("timeout");
    expect(record.waitedMs).toBe(15_000);
    expect(record.missing).toEqual(['role=button text="Save"']);
    expect(missingCount).toBe(1);
    expect(page.sleeps).toHaveLength(60);
    expect(page.reads()).toBe(61);
    expect(state.budgetSpentMs).toBe(15_000);
    expect(state.timedOut).toBe(1);
  });

  it("makes exactly one read, and no sleep, once the budget is spent, for a spec without explicit anchors", async () => {
    const missing = fakePage([[0]]);
    const late = await settle(missing.io, {
      anchors: DERIVED_ONLY,
      state: SPENT(),
    });
    expect(late.record.outcome).toBe("timeout");
    expect(late.record.boundMs).toBe(0);
    expect(late.record.waitedMs).toBe(0);
    expect(late.record.anchors).toBe(2);
    expect(missing.reads()).toBe(1);
    expect(missing.sleeps).toEqual([]);
    expect(late.state.budgetSpentMs).toBe(60_000);

    const present = fakePage([[]]);
    const onTime = await settle(present.io, {
      anchors: DERIVED_ONLY,
      state: SPENT(),
    });
    expect(onTime.record.outcome).toBe("seen");
    expect(present.reads()).toBe(1);
  });

  it("keeps the full bound for a spec's explicit anchors once the budget is spent, and waits for them alone", async () => {
    const page = fakePage([[0], []]);
    const { record, state } = await settle(page.io, { state: SPENT() });
    expect(record).toEqual({
      anchors: 1,
      explicitAnchors: 1,
      explicitOnly: true,
      outcome: "seen",
      waitedMs: 250,
      boundMs: 15_000,
      missing: [],
      landedPath: "/landed",
    });
    expect(page.asked).toEqual([
      [{ role: "button", text: "Save" }],
      [{ role: "button", text: "Save" }],
    ]);
    expect(state.budgetSpentMs).toBe(60_000);
  });

  it("records a skipped wait under a spent budget as no wait, not as the floor", async () => {
    const page = fakePage([[0]]);
    const { record, state } = await settle(page.io, {
      hook: "timeout",
      state: SPENT(),
    });
    expect(record).toEqual({
      anchors: 2,
      explicitAnchors: 1,
      explicitOnly: false,
      outcome: "skipped_no_hook",
      waitedMs: 0,
      boundMs: 0,
      missing: [],
      landedPath: "/landed",
    });
    expect(page.reads()).toBe(0);
    expect(state.budgetSpentMs).toBe(60_000);
  });

  it("charges a floor wait that times out its bound, past the budget", async () => {
    const page = fakePage([[0]]);
    const { record, state } = await settle(page.io, { state: SPENT() });
    expect(record.outcome).toBe("timeout");
    expect(record.boundMs).toBe(15_000);
    expect(record.waitedMs).toBe(15_000);
    expect(record.missing).toEqual(['role=button text="Save"']);
    expect(page.sleeps).toHaveLength(60);
    expect(state.budgetSpentMs).toBe(75_000);
  });

  it("keeps polling through a failed read", async () => {
    const page = fakePage([null, "throw", []]);
    const { record } = await settle(page.io);
    expect(record.outcome).toBe("seen");
    expect(record.waitedMs).toBe(500);
    expect(page.reads()).toBe(3);
  });

  it("records an unreadable registry, not every anchor, when its last read failed", async () => {
    const page = fakePage(["throw"]);
    const { record, missingCount } = await settle(page.io);
    expect(record.outcome).toBe("timeout");
    expect(record.missing).toEqual(["(registry unreadable)"]);
    expect(missingCount).toBe(2);
    expect(record.waitedMs).toBe(15_000);
  });

  it("ends the wait, with a record, when the page closes during a sleep", async () => {
    const page = fakePage([[0]], 2);
    const { record, state } = await settle(page.io);
    expect(record.outcome).toBe("timeout");
    expect(record.waitedMs).toBe(500);
    expect(record.missing).toEqual(["id=a"]);
    expect(page.reads()).toBe(3);
    expect(state.waits).toBe(1);
    expect(state.timedOut).toBe(1);
    // A timeout is charged its bound, not the time it took (plan Design).
    expect(state.budgetSpentMs).toBe(15_000);
  });

  it("skips without a read after a hook wait that timed out or failed", async () => {
    for (const hook of ["timeout", "error"] as const) {
      const page = fakePage([[0]]);
      const { record, state } = await settle(page.io, { hook });
      expect(record).toEqual({
        anchors: 2,
        explicitAnchors: 1,
        explicitOnly: false,
        outcome: "skipped_no_hook",
        waitedMs: 0,
        boundMs: 15_000,
        missing: [],
        landedPath: "/landed",
      });
      expect(page.reads()).toBe(0);
      expect(state.skippedNoHook).toBe(1);
      expect(state.budgetSpentMs).toBe(0);
    }
  });

  it("clamps its last sleep to the bound, so it overruns by at most one read", async () => {
    // 15 000 is not a multiple of 400: an unclamped last sleep would wait 15 200.
    const page = fakePage([[0]]);
    const { record } = await settle(page.io, { pollIntervalMs: 400 });
    expect(record.outcome).toBe("timeout");
    expect(record.waitedMs).toBe(15_000);
    expect(page.sleeps).toHaveLength(38);
    expect(page.sleeps.slice(-2)).toEqual([400, 200]);
    expect(page.reads()).toBe(39);
  });

  it("skips a spec with no anchors after a hook timeout, rather than calling it seen", async () => {
    const page = fakePage([[]]);
    const { record, state } = await settle(page.io, {
      anchors: { criteria: [], explicit: [] },
      hook: "timeout",
    });
    expect(record.outcome).toBe("skipped_no_hook");
    expect(state.skippedNoHook).toBe(1);
    expect(state.seen).toBe(0);
  });

  it("sees a spec with no anchors without reading the page", async () => {
    const page = fakePage([[0]]);
    const { record } = await settle(page.io, {
      anchors: { criteria: [], explicit: [] },
    });
    expect(record.outcome).toBe("seen");
    expect(record.anchors).toBe(0);
    expect(page.reads()).toBe(0);
  });

  it("keeps the run's counters equal to the records it returns", async () => {
    let state = initialSettleWaitState();
    const outcomes: SettleOutcome[] = [];
    const pages: Array<[FakeRead[], HookWaitOutcome]> = [
      [[[]], "present"],
      [[[0]], "present"],
      [[[0]], "timeout"],
      [[[0], []], "present"],
      [["throw"], "present"],
    ];
    for (const [reads, hook] of pages) {
      const result = await settle(fakePage(reads).io, { hook, state });
      outcomes.push(result.record.outcome);
      state = result.state;
    }
    expect(outcomes).toEqual([
      "seen",
      "timeout",
      "skipped_no_hook",
      "seen",
      "timeout",
    ]);
    expect(state).toEqual({
      budgetSpentMs: 30_000,
      waits: 5,
      seen: 2,
      timedOut: 2,
      skippedNoHook: 1,
      waitedMs: 30_250,
    });
  });
});

function record(outcome: SettleOutcome): SettleRecord {
  return {
    attempt: 0,
    anchors: 3,
    explicitAnchors: 0,
    explicitOnly: false,
    outcome,
    waitedMs: 0,
    boundMs: 15_000,
    missing: [],
    landedPath: "/p",
  };
}

describe("foldSettleAttempt", () => {
  it("knows no first-attempt outcome before attempt 0 is folded in", () => {
    expect(initialSettleAttempts<string>()).toEqual({
      settle: [],
      firstAttemptOutcome: null,
    });
  });

  it("stamps each evaluation's records with its attempt and keeps attempt 0's outcome", () => {
    let acc = initialSettleAttempts<string>();
    acc = foldSettleAttempt(acc, 0, [record("timeout")], "partial_match");
    acc = foldSettleAttempt(acc, 1, [record("seen")], "full_match");
    expect(acc.settle.map((r) => [r.attempt, r.outcome])).toEqual([
      [0, "timeout"],
      [1, "seen"],
    ]);
    expect(acc.firstAttemptOutcome).toBe("partial_match");
  });

  it("adds no record for an evaluation that failed before the settle", () => {
    let acc = initialSettleAttempts<string>();
    acc = foldSettleAttempt(acc, 0, [], "error");
    acc = foldSettleAttempt(acc, 1, [record("seen")], "full_match");
    expect(acc.settle.map((r) => r.attempt)).toEqual([1]);
    expect(acc.firstAttemptOutcome).toBe("error");
  });
});

/**
 * The settle waits for what the matcher will score only if every committed
 * spec has the shape deriveSettleCriteria reads: an `assertions` array on
 * every state, an object `target.criteria` on every assertion, anchors equal
 * to what the schema adapter hands the matcher (plus the explicit list), and
 * no secret placeholder in a criterion (the settle reads the spec before
 * secrets are substituted). A spec that breaks one fails here rather than
 * settling on the wrong set.
 */
describe("the committed specs", () => {
  const specsDir = join(__dirname, "../../specs/pages");
  const specs = readdirSync(specsDir)
    .filter((slug) =>
      existsSync(join(specsDir, slug, "state-machine.derived.json"))
    )
    .map((slug) => ({
      slug,
      doc: JSON.parse(
        readFileSync(join(specsDir, slug, "state-machine.derived.json"), "utf8")
      ) as {
        states?: Array<{
          id?: string;
          assertions?: Array<{ target?: { criteria?: unknown } }>;
        }>;
      },
    }));

  it("finds the specs Spec CI runs, and every one is loadable", () => {
    expect(specs.map((s) => s.slug)).toContain("dashboard");
    expect(specs.length).toBeGreaterThan(1);
    // run-spec-ci.ts's discoverSpecs silently skips a doc this predicate
    // refuses, so a spec that fails it is one Spec CI never runs.
    const unloadable = specs
      .filter(({ doc }) => !isRunnableSpecDoc(doc))
      .map(({ slug }) => slug);
    expect(unloadable).toEqual([]);
  });

  it("gives every state an assertions array of object criteria", () => {
    const offenders: string[] = [];
    for (const { slug, doc } of specs) {
      for (const state of doc.states ?? []) {
        if (!Array.isArray(state.assertions)) {
          offenders.push(`${slug}/${state.id}: no assertions array`);
          continue;
        }
        state.assertions.forEach((assertion, i) => {
          const criteria = assertion.target?.criteria;
          if (
            typeof criteria !== "object" ||
            criteria === null ||
            Array.isArray(criteria)
          ) {
            offenders.push(`${slug}/${state.id}/assertions[${i}]`);
          }
        });
      }
    }
    expect(offenders).toEqual([]);
  });

  it("settles on exactly what the schema adapter hands the matcher, plus the explicit list", () => {
    // The matcher scores `adapted.states[].requiredElements`, built by the same
    // adapter the spec-ci hook exposes (src/lib/ui-bridge/spec-ci-init.tsx). So
    // this compares the settle with the real adapter, both ways: an anchor the
    // matcher does not score could time out every run, and a scored criterion
    // the settle skips is a page snapshotted early.
    const offenders: string[] = [];
    for (const { slug, doc } of specs) {
      const anchors = deriveSettleCriteria(doc).criteria;
      const adapted = adaptIRDocumentToWorkflowConfig({
        ...doc,
        transitions: (doc as { transitions?: unknown[] }).transitions ?? [],
      } as unknown as Parameters<typeof adaptIRDocumentToWorkflowConfig>[0]);
      const scored: unknown[] = adapted.states.flatMap(
        (state) => state.requiredElements as unknown[]
      );
      const meta = (doc as { metadata?: { settleUntilPresent?: unknown } })
        .metadata;
      const explicit: unknown[] = Array.isArray(meta?.settleUntilPresent)
        ? meta.settleUntilPresent
        : [];
      const has = (list: unknown[], item: unknown) =>
        list.some((other) => isDeepStrictEqual(other, item));
      for (const criterion of scored) {
        if (!has(anchors, criterion)) {
          offenders.push(
            `${slug}: scored, not settled: ${JSON.stringify(criterion)}`
          );
        }
      }
      for (const anchor of anchors) {
        if (!has(scored, anchor) && !has(explicit, anchor)) {
          offenders.push(
            `${slug}: settled, not scored: ${JSON.stringify(anchor)}`
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("puts no secret placeholder in an anchor", () => {
    const offenders = specs.flatMap(({ slug, doc }) =>
      deriveSettleCriteria(doc)
        .criteria.filter((anchor) => JSON.stringify(anchor).includes("{{"))
        .map((anchor) => `${slug}: ${JSON.stringify(anchor)}`)
    );
    expect(offenders).toEqual([]);
  });
});
