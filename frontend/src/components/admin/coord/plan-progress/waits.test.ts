import { describe, expect, it } from "vitest";
import { didNotStartWords, dueWords, outlookOf } from "./outlook";
import { readWaits, type WaitReading } from "./starts";
import {
  answer,
  daysAgo,
  DID_START,
  gate,
  gatesOf,
  inDays,
  input,
  landing,
  NOW,
  record,
  STARTS,
  UNIT_ID,
} from "./testData";
import {
  NOT_READ,
  read,
  type GateRow,
  type PlanProgressInput,
  type ServedPlanWait,
} from "./types";
import { DAY, HOUR } from "./words";

const WEB = "qontinui/qontinui-web";
const hoursAgo = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

function waitsOf(
  rows: GateRow[],
  more: Partial<PlanProgressInput> = {}
): WaitReading {
  const found = readWaits(input({ gates: read(gatesOf(rows)), ...more }));
  if (!found) throw new Error("The gates were handed over as read.");
  return found;
}

const lines = (w: WaitReading) => w.waits.map((x) => x.line);

/** What the plan's page says about going on. */
function says(rows: GateRow[], more: Partial<PlanProgressInput> = {}) {
  const look = outlookOf(waitsOf(rows, more), NOW);
  return look.kind === "due"
    ? dueWords(look.start, NOW)
    : look.kind === "none"
      ? null
      : look.sentence;
}

const date = (due: string, more: Partial<GateRow> = {}) =>
  gate({
    predicate: { kind: "time_elapsed", since: due, duration_secs: 0 },
    ...more,
  });

describe("what counts as a wait", () => {
  it("shows two gates for the same pull request once", () => {
    const found = waitsOf([gate(), gate(STARTS)]);
    expect(lines(found)).toEqual(["#4760 lands in qontinui-coord"]);
    expect(found.waits[0]?.gates).toHaveLength(2);
  });

  it.each(["pr_ci_red", "pr_conflicting", "alert_open", "branch_reapable"])(
    "leaves out %s, which calls for help or cleans up",
    (kind) => {
      expect(waitsOf([gate({ predicate: { kind } })]).waits).toEqual([]);
    }
  );

  it("leaves out a muted gate and one that was put away", () => {
    expect(
      waitsOf([
        gate({ muted: true, ...STARTS }),
        gate({ archived_at: daysAgo(1), ...STARTS }),
      ])
    ).toMatchObject({ waits: [], starts: [], due: null });
  });

  it("does not let a plan wait for itself", () => {
    const own = gate({
      predicate: {
        kind: "unit_status",
        work_unit_id: UNIT_ID,
        status: "shipped",
      },
      ...STARTS,
    });
    const found = waitsOf([own]);
    expect(found.waits).toEqual([]);
    expect(found.starts).toEqual([]);
    expect(found.afterwards).toEqual([
      "When this plan ships, one more session starts.",
    ]);
    expect(says([own])).toBeNull();
  });

  it("does not let it wait for itself through a second gate either", () => {
    const own = gate({
      gate_id: "own",
      predicate: {
        kind: "unit_status",
        work_unit_id: UNIT_ID,
        status: "shipped",
      },
    });
    const behind = gate({
      predicate: { kind: "gate_cleared", gate_id: "own" },
      ...STARTS,
    });
    expect(says([own, behind])).toBeNull();
  });

  it("does wait for another plan's status", () => {
    const other = gate({
      predicate: {
        kind: "unit_status",
        work_unit_id: "another",
        status: "shipped",
      },
    });
    expect(lines(waitsOf([other]))).toEqual(["Another plan ships"]);
  });

  it("follows a gate that waits for another gate", () => {
    const first = gate({ gate_id: "first" });
    const second = gate({
      predicate: { kind: "gate_cleared", gate_id: "first" },
      ...STARTS,
    });
    expect(says([first, second])).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord."
    );
    expect(lines(waitsOf([first, second]))).toHaveLength(1);
  });

  it("counts a time from the end of another gate", () => {
    const first = gate({ gate_id: "first" });
    const later = gate({
      predicate: {
        kind: "time_elapsed",
        since: "9999-12-31T00:00:00Z",
        since_gate: "first",
        duration_secs: 3 * 86400,
      },
      ...STARTS,
    });
    expect(says([first, later])).toBe(
      "The next session is set to start 3 days after #4760 lands in qontinui-coord."
    );
  });

  it("ends when two gates wait for each other", () => {
    const a = gate({
      gate_id: "a",
      predicate: { kind: "gate_cleared", gate_id: "b" },
    });
    const b = gate({
      gate_id: "b",
      predicate: { kind: "gate_cleared", gate_id: "a" },
    });
    expect(waitsOf([a, b]).waits).toEqual([]);
  });

  it("tells two things apart whose lines read the same", () => {
    const change = (path: string) =>
      gate({ predicate: { kind: "content_matches", repo: WEB, path } });
    const found = waitsOf([change("a/b.ts"), change("a/c.ts")]);
    expect(new Set(lines(found)).size).toBe(1);
    expect(found.waits.map((w) => w.note)).toEqual(["b.ts", "c.ts"]);
  });

  it("does not know them when the gates were not read", () => {
    expect(readWaits(input({ gates: NOT_READ }))).toBeNull();
  });

  it("keeps a failed check apart from the work", () => {
    const [wait] = waitsOf([
      gate({ verdict_reason: "cannot evaluate: GitHub rate-limit" }),
    ]).waits;
    expect(wait?.notChecked).toBe(
      "Last time this could not be checked: GitHub did not allow more requests. This says nothing about the work."
    );
    expect(wait?.impossible).toBeNull();
  });
});

describe("when the next session starts", () => {
  it("is said only when coord promises a session", () => {
    expect(says([gate(STARTS)])).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord."
    );
    expect(says([gate()])).toBe(
      "It waits until #4760 lands in qontinui-coord. After that, nothing is set to start."
    );
  });

  it.each([
    ["a note to somebody", { continuation_action: "notify_only" }],
    ["a merge", { continuation_action: "merge_pr" }],
    ["a start that coord will not make", { continuation_will_dispatch: false }],
    [
      "a start of which coord says nothing",
      { continuation_will_dispatch: null },
    ],
  ])("is not said for %s", (_name, more) => {
    expect(says([gate({ ...STARTS, ...more })])).toMatch(
      /nothing is set to start\.$/
    );
  });

  it("names the day of a date", () => {
    expect(says([date(inDays(4), STARTS)])).toBe(
      "The next session is set to start on 6 January."
    );
    expect(says([date(inDays(4), STARTS), gate(STARTS)])).toBe(
      "The next session is set to start on 6 January, or earlier."
    );
    expect(says([date(daysAgo(2), STARTS)])).toBe(
      "The next session was due on 31 December and has not started."
    );
  });

  it("needs all things when coord says so", () => {
    const a = gate({ gate_id: "a" });
    const b = date(inDays(4), { gate_id: "b" });
    const all = answer({
      starts: {
        state: "read",
        items: [{ gate_id: "a", ended_at: null, needs_gate_ids: ["b"] }],
      },
    });
    expect(says([a, b], { answer: read(all) })).toBe(
      "The next session is set to start when all 2 things below have happened, and not before 6 January."
    );
  });

  it("does not guess whether two gates of one label belong together", () => {
    const label = { ...STARTS, phase_name: "Phase 2" };
    expect(
      says([gate(label), gate({ ...label, predicate: landing(4761) })])
    ).toBe(
      "A session starts after one or all of the 2 things below. Which is not known yet."
    );
  });

  it("takes coord's word for it over the gates", () => {
    const none = answer({ starts: { state: "read", items: [] } });
    expect(says([gate(STARTS)], { answer: read(none) })).toMatch(
      /nothing is set to start\.$/
    );
  });
});

describe("a session that is due", () => {
  const ended = (more: Partial<GateRow> = {}) =>
    gate({ ...STARTS, verdict: "cleared", cleared_at: hoursAgo(3), ...more });

  it.each(["coord_hold.paced:x", "at_cap:64", "thread_pressure:warn:x"])(
    "waits for room, which is no fault, when coord notes %s",
    (note) => {
      expect(says([ended({ continuation_deferred_reason: note })])).toBe(
        "A session has been due since 09:00. Coord starts it when a computer has room."
      );
    }
  );

  it("is named with what else holds it back", () => {
    expect(
      says([ended({ continuation_deferred_reason: "unit_plan_held:x" })])
    ).toBe(
      "A session has been due since 09:00. It has not started yet: another session holds this plan."
    );
    expect(says([ended({ cleared_at: hoursAgo(0.5) })])).toBe(
      "A session has been due since 11:30. Coord starts it when a computer has room."
    );
  });

  it("waits for the gates that hold it back", () => {
    const holder = gate({ gate_id: "holder" });
    expect(says([holder, ended({ dispatch_held_by: ["holder"] })])).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord."
    );
  });

  it("is not lost with its gate while an open gate holds it back", () => {
    const putAway = ended({
      archived_at: daysAgo(0),
      dispatch_held_by: ["holder"],
    });
    const found = waitsOf([gate({ gate_id: "holder" }), putAway]);
    expect(found.failed).toBeNull();
    expect(found.starts).toHaveLength(1);
    expect(waitsOf([putAway]).starts).toEqual([]);
  });

  it("is none while a gate that cannot move the plan holds it back", () => {
    const alarm = gate({
      gate_id: "holder",
      predicate: { kind: "alert_open", alert_key: "x" },
    });
    expect(
      waitsOf([alarm, ended({ dispatch_held_by: ["holder"] })])
    ).toMatchObject({ starts: [], due: null, failed: null });
  });

  it.each([
    ["nothing held it back for an hour", {}],
    [
      "its gate was put away",
      {
        archived_at: daysAgo(0),
        continuation_deferred_reason: "coord_hold.paced:x",
      },
    ],
  ])("is lost when %s", (_name, more) => {
    const found = waitsOf([ended(more)]);
    expect(found.due).toBeNull();
    expect(found.failed?.reason).toBe("coord stopped trying");
  });

  it("is not one that somebody muted", () => {
    expect(waitsOf([ended({ cleared_at: hoursAgo(0.5) })]).due).not.toBeNull();
    expect(
      waitsOf([ended({ cleared_at: hoursAgo(0.5), muted: true })])
    ).toMatchObject({ due: null, failed: null });
  });

  it("is taken from coord's answer when there is one", () => {
    const due = answer({
      starts: {
        state: "read",
        items: [
          { gate_id: "unread", ended_at: hoursAgo(2), needs_gate_ids: [] },
        ],
      },
    });
    expect(says([], { answer: read(due) })).toBe(
      "A session has been due since 10:00. Coord starts it when a computer has room."
    );
  });
});

describe("a session that did not start", () => {
  const failed = (more: Partial<GateRow> = {}) =>
    gate({
      verdict: "cleared",
      cleared_at: daysAgo(30),
      continuation_action: "run_skill",
      continuation_will_dispatch: false,
      continuation_state: "expired",
      continuation_dispatched_at: daysAgo(30),
      ...more,
    });

  it.each([
    ["expired", null, "no computer took it within 7 days"],
    ["spawn_failed", "never started", "the computer could not start it"],
    [
      "spawn_failed",
      "no authenticated Claude account on this runner",
      "nobody was signed in on that computer",
    ],
  ])("because of %s (%s)", (continuation_state, outcome, reason) => {
    const found = waitsOf([
      failed({ continuation_state, continuation_consumed_outcome: outcome }),
    ]);
    expect(found.failed && didNotStartWords(found.failed, NOW)).toBe(
      `A session was due on 3 December, but it did not start: ${reason}.`
    );
  });

  it("is forgotten once a later one has started", () => {
    expect(waitsOf([failed(), gate(DID_START)]).failed).toBeNull();
    expect(
      waitsOf([
        failed({ continuation_dispatched_at: daysAgo(1) }),
        gate(DID_START),
      ]).failed
    ).not.toBeNull();
  });
});

describe("a wait that can never end", () => {
  const dead = gate({
    ...STARTS,
    verdict: "failed",
    verdict_reason: "PR closed without merging",
  });

  it("is said, and nothing is promised after it", () => {
    const look = outlookOf(waitsOf([dead]), NOW);
    expect(look).toEqual({
      kind: "cannot",
      sentence:
        "It waits until #4760 lands in qontinui-coord, but it was closed without landing.",
    });
  });

  it("is known by the gate that failed, whatever it waited for", () => {
    const tests = gate({
      ...STARTS,
      verdict: "failed",
      verdict_reason: "CI check failed: build",
      predicate: { kind: "pr_ci_green", repo: WEB, pr_number: 12 },
    });
    expect(says([tests])).toBe(
      "It waits until the tests of #12 in qontinui-web pass, but they failed."
    );
  });

  it("is left out when something else can still start the plan", () => {
    expect(says([dead, gate({ ...STARTS, predicate: landing(4761) })])).toBe(
      "The next session is set to start when #4761 lands in qontinui-coord."
    );
  });

  it("is old news after a session has started", () => {
    expect(
      waitsOf([{ ...dead, evaluated_at: daysAgo(9) }, gate(DID_START)]).waits
    ).toEqual([]);
  });
});

describe("plans that come first", () => {
  const planAnswer = (...waits: Partial<ServedPlanWait>[]) =>
    answer({
      waits_for_plans: {
        state: "read",
        items: waits.map((more) => ({
          gate_id: null,
          slug: "2026-11-01-another-plan",
          title: "Plan: Another plan",
          status: "in_progress",
          class: "in_progress",
          wanted: "shipped",
          ...more,
        })),
      },
    });
  const first = () => planAnswer({});
  const unitStatus = (status: string) => ({
    kind: "unit_status",
    work_unit_id: "u-1",
    status,
  });

  it("are waits without a session behind them", () => {
    expect(says([], { answer: read(first()) })).toBe(
      "It waits until “Another plan” ships. After that, nothing is set to start."
    );
  });

  it("stay two waits when a gate and the plan want two things of one plan", () => {
    const held = (id: string, wanted: string) => {
      const both = { gate_id: id, wanted };
      const served = planAnswer(both, { gate_id: null, wanted: "shipped" });
      return {
        served,
        row: gate({ gate_id: id, predicate: unitStatus(wanted) }),
      };
    };
    const checked = held("g-1", "vetted");
    expect(
      lines(waitsOf([checked.row], { answer: read(checked.served) })).sort()
    ).toEqual([
      "“Another plan” is checked and ready to build",
      "“Another plan” ships",
    ]);
    const shipped = held("g-1", "shipped");
    expect(
      lines(waitsOf([shipped.row], { answer: read(shipped.served) }))
    ).toEqual(["“Another plan” ships"]);
  });

  it("stay two waits when two gates want two things of a plan nobody names", () => {
    const row = (id: string, wanted: string) =>
      gate({ gate_id: id, predicate: unitStatus(wanted) });
    expect(
      lines(waitsOf([row("g-1", "vetted"), row("g-2", "shipped")])).sort()
    ).toEqual([
      "Another plan is checked and ready to build",
      "Another plan ships",
    ]);
    expect(
      lines(waitsOf([row("g-1", "shipped"), row("g-2", "shipped")]))
    ).toEqual(["Another plan ships"]);
  });

  it("are counted as not read without coord's answer", () => {
    const named = record({ metadata: { depends_on: ["a", "b"] } });
    expect(waitsOf([], { record: read(named) }).unreadDependencies).toBe(2);
    expect(
      waitsOf([], { record: read(named), answer: read(first()) })
        .unreadDependencies
    ).toBe(0);
  });
});

describe("the order of the waits", () => {
  it("puts what starts a session before what does not", () => {
    const found = waitsOf([
      gate({ predicate: landing(1) }),
      gate({ predicate: landing(2), ...STARTS }),
      date(new Date(NOW + 9 * DAY).toISOString()),
    ]);
    expect(lines(found)).toEqual([
      "#2 lands in qontinui-coord",
      "11 January 2027, 12:00",
      "#1 lands in qontinui-coord",
    ]);
  });
});
