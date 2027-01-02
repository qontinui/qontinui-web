import { describe, expect, it } from "vitest";
import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { readPlanProgress } from "./readPlanProgress";
import {
  answer,
  daysAgo,
  DID_START,
  gate,
  gatesOf,
  input,
  record,
  STARTS,
} from "./testData";
import {
  NOT_READ,
  read,
  READING,
  type PlanProgressInput,
  type ServedPullRequest,
} from "./types";

const phasesOf = (more: Partial<PlanProgressInput> = {}) =>
  readPlanProgress(input(more)).phases;

/** "1 confirmed", "2 nothing_recorded", … */
const states = (more: Partial<PlanProgressInput> = {}) =>
  phasesOf(more).lines.map((l) => `${l.number} ${l.state}`);

const proof = (more: DeliveryView) =>
  read<DeliveryView>({ phases_declared_indices: [1, 2, 3, 4], ...more });

/** The phases of a plan that names these, whatever their shape. */
const named = (phases: unknown, view: DeliveryView = {}) =>
  phasesOf({
    record: read(record({ metadata: { phases } })),
    proof: proof({ phases_declared_indices: [1, 2, 3], ...view }),
  });

const pullRequest = (
  more: Partial<ServedPullRequest> = {}
): ServedPullRequest => ({
  repo: "qontinui/qontinui-coord",
  number: 12,
  title: "feat: the second part",
  state: "open",
  landed_at: null,
  phases: ["2"],
  whole_plan: false,
  cited: true,
  replaced_by: null,
  ...more,
});

const withPullRequests = (...items: ServedPullRequest[]) =>
  read(answer({ pull_requests: { state: "read", items } }));

describe("which phases are confirmed", () => {
  it("counts a landed pull request and a recorded proof, and nothing else", () => {
    const found = phasesOf({
      proof: proof({ phases_delivered: [1], phases_attested: [3] }),
    });
    expect(found.confirmed).toMatchObject({ declared: 4, confirmed: 2 });
    expect(found.confirmed?.left).toEqual([
      { number: "2", name: "The second part" },
      { number: "4", name: "The last part" },
    ]);
    expect(found.lines.map((l) => l.reason)).toEqual([
      "a landed pull request names it",
      null,
      "proof was recorded for it",
      null,
    ]);
  });

  it("does not take a session's word that a phase is complete", () => {
    const done = gate({ ...DID_START, phase_name: "Phase 2" });
    const found = phasesOf({ gates: read(gatesOf([done])) });
    expect(found.confirmed?.confirmed).toBe(1);
    expect(found.lines[1]).toMatchObject({
      state: "worked_on",
      reason: "by a session: reported its work complete",
    });
  });

  it("counts all when one pull request covers the whole plan", () => {
    const found = phasesOf({ proof: proof({ phases_complete_scope: true }) });
    expect(found.confirmed).toMatchObject({ confirmed: 4, wholePlan: true });
  });

  it("does not know it when the proof was not read", () => {
    const found = phasesOf({ proof: NOT_READ });
    expect(found.confirmed).toBeNull();
    expect(found.lines.map((l) => l.state)).toEqual([
      "not_read",
      "not_read",
      "not_read",
      "not_read",
    ]);
  });
});

describe("which phases a plan names", () => {
  it("keeps lettered phases behind the numbered ones", () => {
    const unit = record({
      metadata: {
        phases: [{ index: 1, name: "Phase 1 — The first" }],
        phase_labels: [{ label: "C1", name: "Phase C1 — The cutover" }],
      },
    });
    const found = phasesOf({
      record: read(unit),
      proof: proof({
        phases_declared_indices: [1],
        phases_declared_labels: ["C1"],
        phases_delivered_labels: ["C1"],
      }),
    });
    expect(found.lines.map((l) => [l.number, l.name, l.state])).toEqual([
      ["1", "The first", "nothing_recorded"],
      ["C1", "The cutover", "confirmed"],
    ]);
  });

  it("puts them in the order of their numbers", () => {
    const { lines } = named([
      { index: 2, name: "Phase 2 — Second" },
      { index: 1, name: "Phase 1 — First" },
      { index: 3, name: "Phase 3 — Third" },
    ]);
    expect(lines.map((l) => l.name)).toEqual(["First", "Second", "Third"]);
  });

  it("keeps the names where none of them has a number", () => {
    const names = ["The schema", "The reader"];
    for (const phases of [names, names.map((name) => ({ name }))]) {
      const found = named(phases, {
        phases_declared_indices: [1, 2],
        phases_delivered: [1],
      });
      expect(found.lines.map((l) => [l.number, l.name, l.state])).toEqual([
        ["1", "The schema", "confirmed"],
        ["2", "The reader", "nothing_recorded"],
      ]);
      expect(found.confirmed).toMatchObject({ declared: 2, confirmed: 1 });
    }
  });

  it("does not leave out one whose name coord never got", () => {
    const found = phasesOf({
      proof: proof({ phases_declared_indices: [1, 2, 3, 4, 5] }),
    });
    expect(found.confirmed?.declared).toBe(5);
    expect(found.lines[4]).toMatchObject({ number: "5", name: "" });
  });
});

describe("a plan whose phases coord read only in part", () => {
  const first = { index: 1, name: "Phase 1 — The first" };

  it("has no count when some phases carry no number", () => {
    const found = named([first, { name: "The reader" }, "The page"], {
      phases_declared_indices: null,
      phases_delivered: [1],
    });
    expect(found.confirmed).toBeNull();
    expect(found.lines.map((l) => [l.number, l.name, l.state])).toEqual([
      ["1", "The first", "confirmed"],
      ["", "The reader", "not_read"],
      ["", "The page", "not_read"],
    ]);
    expect(found.lines[1]?.explain).toEqual([
      "Whether this phase is confirmed could not be read.",
    ]);
  });

  it("has no count when it has headings that coord cannot number", () => {
    const found = named([first, { index: 3, name: "Phase 3 — The last" }], {
      phases_declared_indices: [1, 3],
      phases_delivered: [1],
      phases_undeclared: ["Two"],
    });
    expect(found.confirmed).toBeNull();
    expect(found.lines.map((l) => `${l.number} ${l.state}`)).toEqual([
      "1 confirmed",
      "3 nothing_recorded",
      "Two not_read",
    ]);
  });

  it("has no count when coord says that it could not read them", () => {
    for (const gap of [
      "UNREADABLE PHASE DECLARATION: phases is not an array",
      "MALFORMED PHASE KEY: phase_labels",
    ])
      expect(
        named([first], {
          phases_declared_indices: [1],
          phases_delivered: [1],
          evidence_gaps: [gap],
        }).confirmed
      ).toBeNull();
    expect(
      named("Schema, then reader", { phases_declared_indices: null }).confirmed
    ).toBeNull();
  });

  it("has all of them confirmed when one pull request covers the plan", () => {
    const found = named([first, { name: "The reader" }], {
      phases_declared_indices: null,
      phases_complete_scope: true,
    });
    expect(found.confirmed).toMatchObject({ declared: 2, confirmed: 2 });
  });

  it("does not take proof that could not be read for none", () => {
    const gap = {
      phases_declared_indices: [1, 2],
      phases_attested: [],
      evidence_gaps: ["UNESTABLISHED ATTESTATION: read failed: timeout"],
    };
    const phases = [first, { index: 2, name: "Phase 2 — The second" }];
    const found = named(phases, { ...gap, phases_delivered: [1] });
    expect(found.confirmed).toBeNull();
    expect(found.lines.map((l) => l.state)).toEqual(["confirmed", "not_read"]);
    // Coord names the phase whose proof it could not look up.
    const ofTwo = {
      ...gap,
      evidence_gaps: [
        "UNESTABLISHED ATTESTATION: phase attestation for phase 2 could not be resolved: timeout",
      ],
    };
    expect(named(phases, ofTwo).lines.map((l) => l.state)).toEqual([
      "nothing_recorded",
      "not_read",
    ]);
    // With a landed pull request for each of them no proof is missing.
    expect(
      named(phases, { ...gap, phases_delivered: [1, 2] }).confirmed
    ).toMatchObject({ confirmed: 2 });
  });

  it("is not one that names no phases", () => {
    expect(
      phasesOf({
        record: read(record({ metadata: {} })),
        proof: read({
          phases_declared_indices: null,
          evidence_gaps: ["NO PHASE DECLARATION: the plan names none"],
        }),
      }).confirmed
    ).toMatchObject({ declared: 0, confirmed: 0 });
  });

  it("is not taken for one without phases while its record is missing", () => {
    expect(
      phasesOf({ record: NOT_READ, proof: read({}) }).confirmed
    ).toBeNull();
  });
});

describe("what holds up a phase that is not confirmed", () => {
  const forTwo = { phase_name: "Phase 2" };

  it("is the wait that names it", () => {
    const found = phasesOf({
      gates: read(
        gatesOf([
          gate({ ...STARTS, ...forTwo }),
          gate({
            ...forTwo,
            predicate: { kind: "repo_intake", repo: "qontinui/qontinui-web" },
          }),
        ])
      ),
    });
    expect(found.lines[1]).toMatchObject({
      state: "waiting",
      reason: "#4760 lands in qontinui-coord",
      more: 1,
    });
    expect(found.lines[2]?.state).toBe("nothing_recorded");
  });

  it("is the operator when it waits for his answer as well", () => {
    const question = gate({
      ...forTwo,
      predicate: { kind: "question_answered", question_id: "q" },
    });
    expect(
      states({
        gates: read(gatesOf([gate({ ...STARTS, ...forTwo }), question])),
        questions: new Map([
          ["q", read({ text: "Which one?", forOperator: true, open: true })],
        ]),
      })[1]
    ).toBe("2 needs_you");
  });

  it("is an open pull request that names it or the whole plan", () => {
    expect(states({ answer: withPullRequests(pullRequest()) })).toEqual([
      "1 confirmed",
      "2 in_pull_request",
      "3 nothing_recorded",
      "4 nothing_recorded",
    ]);
    expect(
      states({
        answer: withPullRequests(pullRequest({ whole_plan: true, phases: [] })),
      })
    ).toEqual([
      "1 confirmed",
      "2 in_pull_request",
      "3 in_pull_request",
      "4 in_pull_request",
    ]);
  });

  it("is not a pull request that only a gate names", () => {
    expect(
      states({ answer: withPullRequests(pullRequest({ cited: false })) })[1]
    ).toBe("2 nothing_recorded");
  });

  const second = (more: Partial<PlanProgressInput>) => phasesOf(more).lines[1];

  it("can be a pull request that is no longer open", () => {
    const of = (more: Partial<ServedPullRequest>) =>
      second({ answer: withPullRequests(pullRequest(more)) });
    expect(of({ state: null })).toMatchObject({
      state: "landing_not_known",
      reason: "whether #12 in qontinui-coord has landed is not known",
    });
    expect(of({ state: "landed", landed_at: daysAgo(3) })).toMatchObject({
      state: "landed",
      reason: "#12 in qontinui-coord has landed",
      explain: ["Coord does not count that pull request as proof yet."],
    });
    expect(of({ state: "closed" })).toMatchObject({
      state: "pull_request_closed",
      reason: "#12 in qontinui-coord was closed without landing",
    });
    expect(
      of({
        state: "closed",
        replaced_by: { repo: "qontinui/qontinui-web", number: 7 },
      })?.reason
    ).toBe(
      "#12 in qontinui-coord was closed and replaced by #7 in qontinui-web"
    );
  });

  it("can be a wait that can never end", () => {
    const dead = gate({
      ...STARTS,
      ...forTwo,
      verdict: "failed",
      verdict_reason: "PR closed without merging",
    });
    expect(second({ gates: read(gatesOf([dead])) })).toMatchObject({
      state: "cannot_happen",
      reason:
        "#4760 lands in qontinui-coord, but it was closed without landing",
    });
  });

  it("is a session that has just taken it, before its closed pull request", () => {
    const taken = gate({
      ...DID_START,
      ...forTwo,
      continuation_state: "claimed",
    });
    const closed = withPullRequests(pullRequest({ state: "closed" }));
    expect(second({ gates: read(gatesOf([taken])) })).toMatchObject({
      state: "worked_on",
      reason: "by a session: no report yet",
    });
    const both = (end: "open" | "finished") =>
      second({
        answer: read(
          answer({
            pull_requests: {
              state: "read",
              items: [pullRequest({ state: "closed" })],
            },
            sessions: {
              state: "read",
              total: 1,
              unresolved: 0,
              items: [
                {
                  session_id: "s-1",
                  name: "ivy",
                  computer: null,
                  via: "gate",
                  gate_id: null,
                  phase_name: "Phase 2",
                  started_at: daysAgo(2),
                  last_report_at: null,
                  ended_at: null,
                  end,
                  closing_line: null,
                },
              ],
            },
          })
        ),
      });
    expect(both("open")?.reason).toBe("by ivy: not finished yet");
    expect(both("finished")?.state).toBe("pull_request_closed");
    expect(second({ answer: closed })?.pullRequests).toHaveLength(1);
  });

  it("goes by coord's number too when its name has a letter", () => {
    const phases = [
      { index: 1, name: "Phase 1 — The first" },
      { index: 4, name: "Phase 4a — The reader" },
    ];
    const fourth = (more: Partial<PlanProgressInput>, all: unknown = phases) =>
      phasesOf({
        record: read(record({ metadata: { phases: all } })),
        proof: proof({ phases_declared_indices: [1, 4] }),
        ...more,
      }).lines[1];
    const start = read(
      gatesOf([gate({ ...STARTS, phase_name: "Phase 4 start" })])
    );
    expect(fourth({ gates: start })).toMatchObject({
      number: "4a",
      state: "waiting",
    });
    expect(
      fourth({ answer: withPullRequests(pullRequest({ phases: ["4"] })) })
        ?.state
    ).toBe("in_pull_request");
    // "Phase 4" is another phase of this plan.
    expect(
      fourth({ gates: start }, [
        { index: 1, name: "Phase 4 — The writer" },
        phases[1],
      ])?.state
    ).toBe("nothing_recorded");
  });

  it("is on the line with everything that names the phase", () => {
    const whole = pullRequest({ number: 20, whole_plan: true, phases: [] });
    const line = second({ answer: withPullRequests(pullRequest(), whole) });
    expect(line?.pullRequests.map((p) => p.number)).toEqual([20, 12]);
  });

  it("is not 'nothing recorded' while a part that would name it is missing", () => {
    for (const part of [NOT_READ, READING]) {
      expect(states({ gates: part })).toEqual([
        "1 confirmed",
        "2 not_read",
        "3 not_read",
        "4 not_read",
      ]);
      expect(states({ citations: part })[1]).toBe("2 not_read");
    }
    expect(phasesOf({ gates: NOT_READ }).lines[1]?.explain).toEqual([
      "Nothing confirms this phase. Not everything about it was read.",
    ]);
    expect(states({ gates: read(gatesOf([], false)) })[1]).toBe("2 not_read");
  });

  it("says so when nobody knows what its pull requests are for", () => {
    const [, two] = phasesOf({
      citations: read([
        { repo: "qontinui/qontinui-coord", pr_number: 5, merged: true },
      ]),
    }).lines;
    expect(two?.explain).toEqual([
      "Nothing is recorded for this phase. It may still be done: a measurement or a decision leaves no pull request.",
      "Which phases the plan's pull requests are for is not known.",
    ]);
  });

  it("is told of a confirmed phase as more work", () => {
    const more = gate({ ...STARTS, phase_name: "Phase 1" });
    expect(phasesOf({ gates: read(gatesOf([more])) }).lines[0]).toMatchObject({
      state: "confirmed",
      reason: "more is planned: #4760 lands in qontinui-coord",
    });
  });
});

describe("a phase while coord's answer is on its way", () => {
  it("is not one of which nothing is recorded, while a pull request may be for it", () => {
    const cited = read([
      {
        repo: "qontinui/qontinui-coord",
        pr_number: 4784,
        merged: false,
        closed_unmerged: false,
        observed: true,
      },
    ]);
    const second = (answer: typeof READING | typeof NOT_READ) =>
      readPlanProgress(input({ citations: cited, answer })).phases.lines[1]
        ?.state;
    expect(second(READING)).toBe("not_read");
    expect(second(NOT_READ)).toBe("nothing_recorded");
  });
});
