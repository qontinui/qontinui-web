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

  it("names the status of the plan after which a session starts", () => {
    const own = gate({
      gate_id: "own",
      predicate: {
        kind: "unit_ready",
        work_unit_id: UNIT_ID,
        ready_status: "vetted",
      },
      ...STARTS,
    });
    const served = answer({
      starts: {
        state: "read",
        items: [{ gate_id: "own", ended_at: null, needs_gate_ids: [] }],
      },
    });
    for (const more of [{}, { answer: read(served) }])
      expect(waitsOf([own], more)).toMatchObject({
        waits: [],
        starts: [],
        afterwards: [
          "When this plan is checked and ready to build, one more session starts.",
        ],
      });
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

  it("can never end when two gates wait for each other", () => {
    const a = gate({
      ...STARTS,
      gate_id: "a",
      predicate: { kind: "gate_cleared", gate_id: "b" },
    });
    const b = gate({
      gate_id: "b",
      predicate: { kind: "gate_cleared", gate_id: "a" },
    });
    expect(waitsOf([a, b]).waits).toHaveLength(1);
    expect(says([a, b])).toBe(
      "It waits until another wait of this plan ends, but the two wait for each other."
    );
  });

  it("goes on with the gate that took the place of another", () => {
    const moved = gate({
      gate_id: "old",
      verdict: "withdrawn",
      lineage: [{ direction: "superseded_by", replacement_gate_id: "new" }],
    } as never);
    const next = gate({ gate_id: "new", predicate: landing(4790) });
    const behind = gate({
      ...STARTS,
      predicate: { kind: "gate_cleared", gate_id: "old" },
    });
    expect(says([moved, next, behind])).toBe(
      "The next session is set to start when #4790 lands in qontinui-coord."
    );
    expect(says([{ ...moved, lineage: [] }, next, behind])).toMatch(
      /nothing is set to start\.$/
    );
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

  it("is never before the end of a pause of its own gate", () => {
    const paused = { ...STARTS, snoozed_until: inDays(18) };
    expect(says([gate(paused)])).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord, and not before 20 January."
    );
    // Another gate for the same date is paused, and this one is not.
    const due = inDays(4);
    expect(
      says([date(due, STARTS), date(due, { snoozed_until: inDays(18) })])
    ).toBe("The next session is set to start on 6 January.");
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
      "The next session is set to start when both things below have happened, and not before 6 January."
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

  it("says that coord holds it back when the gate that does so has no line", () => {
    const alarm = gate({
      gate_id: "holder",
      predicate: { kind: "alert_open", alert_key: "x" },
    });
    const held = ended({ dispatch_held_by: ["holder"] });
    for (const rows of [[alarm, held], [held]])
      expect(says(rows)).toBe(
        "A session has been due since 09:00. It has not started yet: coord holds it back until another wait ends."
      );
  });

  it.each([
    "operator force-clear: no longer needed",
    "agent force-clear (x): done by hand",
    "backfilled by gate-doctor: coord ff-land provenance (work already landed)",
  ])("is none after a gate that was ended by force: %s", (verdict_reason) => {
    for (const hours of [0.3, 72])
      expect(
        waitsOf([ended({ verdict_reason, cleared_at: hoursAgo(hours) })])
      ).toMatchObject({ starts: [], due: null, failed: null });
  });

  it.each([
    ["out_of_focus:r3", "this project does other work first"],
    ["all_online_drained", "no computer takes new work at the moment"],
    ["something_new", "coord holds it back, and this page cannot say why"],
  ])("has words of its own for %s", (note, words) => {
    expect(
      says([ended({ continuation_deferred_reason: `coord_hold.${note}` })])
    ).toContain(`It has not started yet: ${words}.`);
  });

  it.each([
    ["sent 20 minutes ago", 0.33, {}, "no computer took it"],
    [
      "turned down 58 times",
      30,
      {
        continuation_deferred_count: 58,
        continuation_deferred_at: hoursAgo(1),
      },
      "it was turned down 58 times",
    ],
    [
      "turned down, the last time 4 days ago",
      120,
      {
        continuation_deferred_count: 2,
        continuation_deferred_at: hoursAgo(96),
      },
      "it was turned down, and no computer looks at it any more",
    ],
  ])("did not start when it was %s", (_name, hours, more, reason) => {
    const found = waitsOf([
      ended({
        cleared_at: hoursAgo(hours),
        continuation_dispatched_at: hoursAgo(hours),
        ...(Object.keys(more).length > 0
          ? { continuation_deferred_reason: "at_cap:64" }
          : {}),
        ...more,
      }),
    ]);
    expect(found.due).toBeNull();
    expect(found.failed?.reason).toBe(reason);
  });

  it("is still due while a computer may yet take it", () => {
    const sent = (more: Partial<GateRow>) =>
      waitsOf([ended({ continuation_dispatched_at: hoursAgo(0.1), ...more })]);
    expect(sent({}).due).not.toBeNull();
    expect(
      sent({
        continuation_dispatched_at: hoursAgo(5),
        continuation_deferred_reason: "at_cap:64",
        continuation_deferred_count: 5,
        continuation_deferred_at: hoursAgo(1),
      }).due
    ).not.toBeNull();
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
    ["expired", null, "coord gave it up"],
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

  it.each([
    ["ttl_7d_elapsed", "no computer took it within 7 days"],
    ["never_dispatched_at_clearance", "coord never sent it to a computer"],
  ])("because it expired (%s)", (continuation_expired_reason, reason) => {
    expect(waitsOf([failed({ continuation_expired_reason })]).failed).toEqual({
      at: Date.parse(daysAgo(30)),
      reason,
    });
  });

  it("is forgotten once any session has gone on, but not after an alarm", () => {
    const sessions = (gate_id: string | null) =>
      read(
        answer({
          sessions: {
            state: "read",
            total: 1,
            unresolved: 0,
            items: [
              {
                session_id: "s-1",
                name: null,
                computer: null,
                via: "gate",
                gate_id,
                phase_name: null,
                started_at: daysAgo(2),
                last_report_at: null,
                ended_at: null,
                end: null,
                closing_line: null,
              },
            ],
          },
        })
      );
    const alarm = gate({
      ...DID_START,
      gate_id: "alarm",
      predicate: { kind: "pr_ci_red", repo: WEB, pr_number: 1 },
    });
    expect(waitsOf([failed()], { answer: sessions(null) }).failed).toBeNull();
    expect(
      waitsOf([failed(), alarm], { answer: sessions("alarm") }).failed
    ).not.toBeNull();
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

  it("promises no session in its own line, nor beside it", () => {
    const [wait] = waitsOf([dead]).waits;
    expect(wait?.follows).toBe("nothing");
    const pair = answer({
      starts: {
        state: "read",
        items: [{ gate_id: "a", ended_at: null, needs_gate_ids: ["dead"] }],
      },
    });
    const both = waitsOf(
      [
        gate({ ...STARTS, gate_id: "a", predicate: landing(1) }),
        { ...dead, gate_id: "dead" },
      ],
      { answer: read(pair) }
    );
    expect(both.waits.map((w) => w.follows)).toEqual(["nothing", "nothing"]);
  });

  it("is two when two things cannot happen", () => {
    expect(
      says([dead, { ...dead, gate_id: "x", predicate: landing(4761) }])
    ).toMatch(/The other thing it waits for cannot happen either\.$/);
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

describe("gates that hang on each other", () => {
  const ownStatus = (more: Partial<GateRow> = {}) =>
    gate({
      gate_id: "own",
      predicate: {
        kind: "unit_status",
        work_unit_id: UNIT_ID,
        status: "vetted",
      },
      ...more,
    });
  const ended = (more: Partial<GateRow> = {}): Partial<GateRow> => ({
    verdict: "cleared",
    cleared_at: daysAgo(1),
    ...more,
  });
  const threeDaysAfter = (id: string, more: Partial<GateRow> = {}) =>
    gate({
      predicate: {
        kind: "time_elapsed",
        since: "9999-12-31T00:00:00Z",
        since_gate: id,
        duration_secs: 3 * 86_400,
      },
      ...more,
    });

  it("name the day once the first of them has ended", () => {
    const rows = [
      gate({ gate_id: "first", ...ended() }),
      threeDaysAfter("first", STARTS),
    ];
    const [wait] = waitsOf(rows).waits;
    expect(wait?.dueAt).toBe(NOW + 2 * DAY);
    expect(wait?.line).not.toContain("after");
    expect(says(rows)).toBe("The next session is set to start on 4 January.");
  });

  it("are waits once the plan itself has moved on", () => {
    const after = threeDaysAfter("own", STARTS);
    expect(waitsOf([ownStatus(), after]).waits).toEqual([]);
    expect(says([ownStatus(ended()), after])).toBe(
      "The next session is set to start on 4 January."
    );
  });

  it("start the session that was to follow the plan's own status", () => {
    const own = ownStatus({
      ...STARTS,
      ...ended({ cleared_at: hoursAgo(0.2) }),
    });
    const served = answer({
      starts: {
        state: "read",
        items: [
          { gate_id: "own", ended_at: hoursAgo(0.2), needs_gate_ids: [] },
        ],
      },
    });
    expect(waitsOf([own], { answer: read(served) }).due?.since).toBe(
      NOW - 0.2 * HOUR
    );
  });

  it("count a session once that two gates start together", () => {
    const own = ownStatus({ ...STARTS, label: "Build Phase 2" });
    const other = gate({ gate_id: "a", ...STARTS, label: "Build Phase 2" });
    const served = answer({
      starts: {
        state: "read",
        items: [{ gate_id: "a", ended_at: null, needs_gate_ids: ["own"] }],
      },
    });
    const lines = waitsOf([own, other], { answer: read(served) }).afterwards;
    expect(lines.join(" ")).not.toContain("2 more sessions");
  });

  it("name the status at the head of the chain", () => {
    const second = gate({
      predicate: { kind: "gate_cleared", gate_id: "own" },
      ...STARTS,
    });
    expect(waitsOf([ownStatus(), second]).afterwards).toEqual([
      "When this plan is checked and ready to build, one more session starts.",
    ]);
  });

  it("do not count one that has ended since coord answered", () => {
    const served = (needs: string[]) =>
      read(
        answer({
          starts: {
            state: "read",
            items: [{ gate_id: "a", ended_at: null, needs_gate_ids: needs }],
          },
        })
      );
    const a = gate({ gate_id: "a", ...STARTS });
    const b = gate({ gate_id: "b", ...ended(), predicate: landing(4761) });
    expect(says([a, b], { answer: served(["b"]) })).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord."
    );
    const over = gate({
      gate_id: "a",
      ...STARTS,
      ...ended({ cleared_at: hoursAgo(0.5) }),
    });
    expect(waitsOf([over], { answer: served([]) }).due?.since).toBe(
      NOW - 0.5 * HOUR
    );
  });
});

describe("what must not go missing", () => {
  it("is a wait whose verdict this page does not know", () => {
    expect(says([gate({ ...STARTS, verdict: "paused" })])).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord."
    );
  });

  it("is a start that was lost beside a wait that still holds", () => {
    const dead = gate({
      ...STARTS,
      verdict: "failed",
      verdict_reason: "PR closed without merging",
    });
    const look = outlookOf(
      waitsOf([dead, gate({ predicate: landing(9) })]),
      NOW
    );
    expect(look).toEqual({
      kind: "waits_only",
      sentence:
        "It waits until #9 lands in qontinui-coord. After that, nothing is set to start.",
      lost: "A session was to follow. It waits until #4760 lands in qontinui-coord, but it was closed without landing.",
    });
  });

  it("is that a date has passed", () => {
    expect(says([date(daysAgo(5))])).toMatch(
      /^It waits for a date that has passed: 28 December 2026/
    );
  });

  it("is a second approval with the same text", () => {
    const predicate = { kind: "operator_approval", prompt: "Delete it?" };
    const found = waitsOf([
      gate({ predicate, clearance_audience: "agent" }),
      gate({ predicate, clearance_audience: "operator" }),
    ]);
    expect(lines(found).sort()).toEqual([
      "An agent approves “Delete it?”",
      "You approve “Delete it?”",
    ]);
  });

  it("is a plan that comes first, in whatever shape it is named", () => {
    const named = (depends_on: unknown) =>
      waitsOf([], { record: read(record({ metadata: { depends_on } })) })
        .unreadDependencies;
    expect(named("one-plan")).toBe(1);
    expect(named(["one", "two"])).toBe(2);
    expect(named(undefined)).toBe(0);
    expect(named({ plan: "one" })).toBeNull();
  });

  it("is the second of two plans that coord cannot name", () => {
    const unnamed: ServedPlanWait = {
      slug: null,
      title: null,
      status: null,
      class: null,
      wanted: "shipped",
      gate_id: null,
    };
    const served = answer({
      waits_for_plans: { state: "read", items: [unnamed, unnamed] },
    });
    expect(waitsOf([], { answer: read(served) }).waits).toHaveLength(2);
  });
});

describe("what coord's answer and its gates say together", () => {
  const served = (...items: [string, string | null, ...string[]][]) =>
    read(
      answer({
        starts: {
          state: "read",
          items: items.map(([gate_id, ended_at, ...needs_gate_ids]) => ({
            gate_id,
            ended_at,
            needs_gate_ids,
          })),
        },
      })
    );
  const ended = { verdict: "cleared", cleared_at: hoursAgo(1) } as const;

  it("is no start once its gate says that the session started", () => {
    const began = gate({
      gate_id: "a",
      ...STARTS,
      ...ended,
      continuation_will_dispatch: false,
      continuation_state: "work_completed",
      continuation_dispatched_at: hoursAgo(1),
      continuation_consumed_at: hoursAgo(1),
    });
    expect(
      waitsOf([began], { answer: served(["a", hoursAgo(1)]) })
    ).toMatchObject({ starts: [], due: null });
  });

  it("does not hold a start for a gate that somebody withdrew", () => {
    const a = gate({ gate_id: "a", ...STARTS });
    const gone = gate({
      gate_id: "b",
      verdict: "withdrawn",
      predicate: landing(4761),
    });
    expect(says([a, gone], { answer: served(["a", null, "b"]) })).toBe(
      "The next session is set to start when #4760 lands in qontinui-coord."
    );
  });

  it("is no wait for the plan's own status, but follows it", () => {
    const own = gate({
      gate_id: "own",
      predicate: {
        kind: "unit_ready",
        work_unit_id: UNIT_ID,
        ready_status: "vetted",
      },
    });
    const a = gate({ gate_id: "a", ...STARTS });
    expect(
      waitsOf([own, a], { answer: served(["a", null, "own"]) })
    ).toMatchObject({
      starts: [],
      afterwards: [
        "When this plan is checked and ready to build, one more session starts.",
      ],
    });
  });

  it("is not due before the pause of the gate behind it is over", () => {
    const first = gate({ gate_id: "first", ...ended });
    const paused = gate({
      predicate: { kind: "gate_cleared", gate_id: "first" },
      ...STARTS,
      snoozed_until: inDays(18),
    });
    expect(says([first, paused])).toBe(
      "The next session is set to start on 20 January."
    );
  });

  it("does not cut a wait of 36 hours to a day", () => {
    const first = gate({ gate_id: "first" });
    const later = gate({
      predicate: {
        kind: "time_elapsed",
        since: "9999-12-31T00:00:00Z",
        since_gate: "first",
        duration_secs: 36 * 3600,
      },
      ...STARTS,
    });
    expect(says([first, later])).toBe(
      "The next session is set to start 1 day and 12 hours after #4760 lands in qontinui-coord."
    );
  });
});
