/** One test for each row of the plan's table of states, and for their order. */
import { describe, expect, it } from "vitest";
import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { progressWords } from "./planFacts";
import { stateWords } from "./planState";
import { readPlanProgress } from "./readPlanProgress";
import {
  answer,
  daysAgo,
  gate,
  gatesOf,
  inDays,
  input,
  landing,
  NOW,
  record,
  STARTS,
} from "./testData";
import {
  NOT_READ,
  read,
  READING,
  type GateRow,
  type PlanProgressAnswer,
  type PlanProgressInput,
  type PlanRecord,
  type ServedSession,
} from "./types";
import { HOUR } from "./words";

const stateOf = (more: Partial<PlanProgressInput> = {}) =>
  readPlanProgress(input(more)).state;

const gates = (...rows: GateRow[]) => read(gatesOf(rows));

const allConfirmed = read<DeliveryView>({
  phases_declared_indices: [1, 2, 3, 4],
  phases_delivered: [1, 2, 3, 4],
});

/** The plan went from one status to another, so many days ago. */
function moved(
  from: string,
  to: string,
  days: number,
  more: Partial<PlanRecord["unit"]> = {},
  reason: string | null = null
) {
  return read(
    record(
      { status: to, ...more },
      {
        history: [
          {
            from_status: from,
            to_status: to,
            transitioned_at: daysAgo(days),
            reason,
          },
        ],
      }
    )
  );
}

const shipped = moved("in_progress", "shipped", 28);
const saysShipped = read(record({}, { documentStatus: "shipped" }));
const openPullRequest = read([
  {
    repo: "qontinui/qontinui-coord",
    pr_number: 4784,
    merged: false,
    closed_unmerged: false,
    observed: true,
  },
]);
const question = gate({
  predicate: { kind: "question_answered", question_id: "q" },
});
const hisQuestion = new Map([
  ["q", read({ text: "Which table may go?", forOperator: true, open: true })],
]);
const failedStart = gate({
  continuation_expired_reason: "ttl_7d_elapsed",
  verdict: "cleared",
  cleared_at: daysAgo(30),
  continuation_action: "run_skill",
  continuation_will_dispatch: false,
  continuation_state: "expired",
  continuation_dispatched_at: daysAgo(30),
});
const deadWait = gate({
  ...STARTS,
  verdict: "failed",
  verdict_reason: "PR closed without merging",
});

describe("the state of a plan", () => {
  it("1: needs you, whatever its status is", () => {
    const asked = { gates: gates(question), questions: hisQuestion };
    expect(stateOf(asked)).toMatchObject({
      kind: "needs_you",
      tone: "red",
      badge: "Needs you",
      sentence: "It waits for your answer: “Which table may go?”",
      action: null,
    });
    expect(stateOf({ ...asked, record: shipped }).sentence).toBe(
      "Marked shipped 28 days ago, but it still waits for your answer: “Which table may go?”"
    );
  });

  it("2: not known, when a part it needs could not be read", () => {
    const unread = stateOf({ gates: NOT_READ });
    expect(unread).toMatchObject({
      kind: "not_known",
      tone: "amber",
      sentence:
        "Cannot tell how this plan stands. What it waits for could not be read.",
    });
    expect(unread.detail).toEqual([
      "Known: Its status is “In progress”. 1 of 4 phases is confirmed.",
    ]);
    expect(stateOf({ proof: NOT_READ }).detail).toEqual([
      "Known: Its status is “In progress”. Nothing is set to start it.",
    ]);
  });

  it("is being read while a question is, unless coord says what he is asked", () => {
    const asked = {
      gates: gates(question),
      questions: new Map([["q", READING]]),
    };
    expect(stateOf(asked).kind).toBe("reading");
    expect(stateOf({ ...asked, answer: read(answer()) }).kind).toBe(
      "waits_then_stops"
    );
  });

  it("is being read while a part it needs is on its way", () => {
    expect(stateOf({ gates: READING })).toMatchObject({
      kind: "reading",
      tone: "grey",
      sentence: "Reading the plan…",
    });
  });

  it("3: shipped, when nothing speaks against it", () => {
    expect(stateOf({ record: shipped, proof: allConfirmed })).toMatchObject({
      kind: "shipped",
      tone: "green",
      badge: "Shipped",
      sentence: "Shipped 28 days ago.",
    });
  });

  it.each<[string, Partial<PlanProgressInput>, string]>([
    ["a phase is open", {}, "3 of 4 phases are not confirmed"],
    [
      "a pull request is open",
      { proof: allConfirmed, citations: openPullRequest },
      "#4784 in qontinui-coord is still open",
    ],
    [
      "a session is still to start",
      { proof: allConfirmed, gates: gates(gate(STARTS)) },
      "a session is still set to start for it",
    ],
    [
      "it still waits",
      { proof: allConfirmed, gates: gates(gate()) },
      "it still waits for something",
    ],
    [
      "it has no phases",
      {
        proof: read({}),
        record: moved("in_progress", "shipped", 28, { metadata: {} }),
      },
      "it names no phases, so nothing confirms it",
    ],
  ])("4: only marked shipped, when %s", (_name, more, but) => {
    expect(stateOf({ record: shipped, ...more })).toMatchObject({
      kind: "marked_shipped",
      tone: "amber",
      badge: "Marked shipped",
      sentence: `Marked shipped 28 days ago, but ${but}.`,
      action: "check_and_close",
    });
  });

  it("5: closed, with a word about a start that is left", () => {
    const replaced = moved("in_progress", "superseded", 12);
    expect(stateOf({ record: replaced })).toMatchObject({
      kind: "closed",
      tone: "grey",
      sentence: "Closed 12 days ago: another plan replaced it.",
    });
    expect(
      stateOf({ record: replaced, gates: gates(gate(STARTS)) }).detail[0]
    ).toBe("But a session is still set to start for it.");
  });

  it("6: working, when a session reported within the last hour", () => {
    expect(
      stateOf({
        gates: gates(gate(STARTS)),
        workingNow: read([
          {
            session_id: "s",
            name: "build the second part",
            reported_at: new Date(NOW - HOUR / 5).toISOString(),
          },
        ]),
      })
    ).toMatchObject({
      kind: "working",
      tone: "grey",
      sentence: "build the second part reported work on it 12 minutes ago.",
    });
  });

  it("7: start is due, and amber after an hour", () => {
    const due = (hours: number) =>
      gates(
        gate({
          ...STARTS,
          verdict: "cleared",
          cleared_at: new Date(NOW - hours * HOUR).toISOString(),
          continuation_deferred_reason: "at_cap:64",
        })
      );
    expect(stateOf({ gates: due(0.5) })).toMatchObject({
      kind: "start_due",
      tone: "grey",
      badge: "Start is due",
      sentence:
        "A session has been due since 11:30. Coord starts it when a computer has room.",
    });
    expect(stateOf({ gates: due(2) }).tone).toBe("amber");
  });

  it("8: waiting, when a session starts afterwards", () => {
    expect(stateOf({ gates: gates(gate(STARTS)) })).toMatchObject({
      kind: "waiting",
      tone: "amber",
      badge: "Waiting",
      sentence:
        "The next session is set to start when #4760 lands in qontinui-coord.",
      action: null,
    });
  });

  it("9: waits, then stops, when none does", () => {
    expect(stateOf({ gates: gates(gate()) })).toMatchObject({
      kind: "waits_then_stops",
      tone: "amber",
      badge: "Waits, then stops",
      sentence:
        "It waits until #4760 lands in qontinui-coord. After that, nothing is set to start.",
      action: "go_on_anyway",
    });
  });

  it("10: did not start, also when a pull request is open", () => {
    expect(
      stateOf({ gates: gates(failedStart), citations: openPullRequest })
    ).toMatchObject({
      kind: "did_not_start",
      tone: "red",
      badge: "Did not start",
      sentence:
        "A session was due on 3 December, but it did not start: no computer took it within 7 days.",
      action: "go_on",
    });
  });

  it("11: pull request open, unless coord counts it as stopped", () => {
    expect(stateOf({ citations: openPullRequest })).toMatchObject({
      kind: "pull_request_open",
      tone: "amber",
      sentence:
        "#4784 in qontinui-coord has not landed. Nothing is set to start afterwards.",
      action: "go_on_anyway",
    });
    const stalled = answer({
      pull_requests: {
        state: "read",
        items: [
          {
            repo: "qontinui/qontinui-coord",
            number: 4784,
            title: null,
            state: "open",
            landed_at: null,
            phases: null,
            whole_plan: null,
            cited: true,
            replaced_by: null,
          },
        ],
      },
    });
    expect(stateOf({ answer: read(stalled) }).kind).toBe("stopped");
    // Nobody closes a plan over an open pull request without being told.
    expect(
      stateOf({ answer: read(stalled), proof: allConfirmed })
    ).toMatchObject({
      kind: "needs_closing",
      detail: expect.arrayContaining([
        "#4784 in qontinui-coord has not landed.",
      ]),
    });
  });

  it("12: cannot go on, when its wait can never end", () => {
    expect(stateOf({ gates: gates(deadWait) })).toMatchObject({
      kind: "cannot_go_on",
      tone: "red",
      badge: "Cannot go on",
      sentence:
        "It waits until #4760 lands in qontinui-coord, but it was closed without landing.",
      action: "go_on",
    });
  });

  it("13: blocked, with the reason", () => {
    const blocked = moved("in_progress", "blocked", 9, {}, "No licence yet");
    expect(stateOf({ record: blocked })).toMatchObject({
      kind: "blocked",
      tone: "red",
      badge: "Blocked",
      sentence: "Marked as blocked 9 days ago, and nothing is set to start it.",
      detail: ["Coord's note: “No licence yet”", "1 of 4 phases is confirmed."],
      action: "go_on",
    });
    expect(
      stateOf({ record: blocked, gates: gates(gate(STARTS)) })
    ).toMatchObject({
      kind: "waiting",
      detail: expect.arrayContaining([
        "It is marked as blocked. Coord's note: “No licence yet”",
      ]),
    });
  });

  it("14: only needs closing, when every phase is confirmed", () => {
    expect(stateOf({ proof: allConfirmed })).toMatchObject({
      kind: "needs_closing",
      tone: "grey",
      badge: "Only needs closing",
      sentence:
        "All 4 phases are confirmed, but nobody marked the plan as shipped.",
      action: "check_and_close",
    });
  });

  it("15: says it is finished, when its own text does", () => {
    expect(stateOf({ record: saysShipped })).toMatchObject({
      kind: "says_finished",
      tone: "grey",
      badge: "Says it is finished",
      sentence:
        "Its own text says it is finished, but 3 of 4 phases are not confirmed.",
      action: "check_and_close",
    });
    expect(
      stateOf({ record: read(record({}, { documentStatus: "superseded" })) })
    ).toMatchObject({
      badge: "Says it was replaced",
      sentence:
        "Its own text says another plan replaced it, but it is still open here.",
    });
    expect(
      stateOf({ record: read(record({}, { documentStatus: "obsolete" })) })
    ).toMatchObject({ badge: "Says it is not needed" });
  });

  it("15 takes the place of 10, 12, 16 and 17, and of no other", () => {
    const says = (more: Partial<PlanProgressInput>) =>
      stateOf({ record: saysShipped, ...more }).kind;
    const recent = read(
      record(
        {},
        {
          documentStatus: "shipped",
          history: [
            {
              from_status: "vetted",
              to_status: "in_progress",
              transitioned_at: daysAgo(4),
            },
          ],
        }
      )
    );
    expect(says({ gates: gates(failedStart) })).toBe("says_finished");
    expect(says({ gates: gates(deadWait) })).toBe("says_finished");
    expect(says({ record: recent })).toBe("says_finished");
    expect(says({ gates: gates(gate(STARTS)) })).toBe("waiting");
    expect(says({ gates: gates(gate()) })).toBe("waits_then_stops");
    expect(says({ citations: openPullRequest, record: recent })).toBe(
      "pull_request_open"
    );
    expect(says({ proof: allConfirmed })).toBe("needs_closing");
  });

  it("16: stopped, after 14 days without a change", () => {
    expect(stateOf()).toMatchObject({
      kind: "stopped",
      tone: "red",
      badge: "Stopped",
      sentence:
        "Nothing has changed for 50 days, and nothing is set to start it.",
      detail: ["1 of 4 phases is confirmed."],
      action: "go_on",
    });
  });

  it("16: takes coord's word for it, and its time", () => {
    const counted = answer({
      last_change: { state: "read", at: daysAgo(3), kind: "phase_recorded" },
    });
    expect(stateOf({ answer: read(counted) })).toMatchObject({
      kind: "stopped",
      sentence:
        "Nothing has changed for 3 days, and nothing is set to start it.",
      detail: [
        "1 of 4 phases is confirmed.",
        "The last change was proof recorded for a phase.",
      ],
    });
  });

  it("16: is not decided while coord's answer is on its way", () => {
    expect(stateOf({ answer: READING }).kind).toBe("reading");
  });

  it("17: in progress, before those 14 days are over", () => {
    const recent = moved("vetted", "in_progress", 4, {
      first_in_progress_at: daysAgo(4),
    });
    expect(stateOf({ record: recent })).toMatchObject({
      kind: "in_progress",
      tone: "amber",
      badge: "In progress",
      sentence: "It waits for nothing, and no session is set to start.",
      action: "go_on",
    });
  });

  it("17: names the last session once coord serves them", () => {
    const withSession = (end: "open" | "finished") =>
      answer({
        class: { state: "read", class: "in_progress", rule: "" },
        sessions: {
          state: "read",
          total: 1,
          unresolved: 0,
          items: [
            {
              session_id: "s",
              name: "build the second part",
              computer: "node3",
              via: "gate",
              gate_id: null,
              phase_name: "Phase 2",
              started_at: daysAgo(5),
              last_report_at: daysAgo(4),
              ended_at: null,
              end,
              closing_line: null,
            },
          ],
        },
      });
    expect(stateOf({ answer: read(withSession("open")) }).sentence).toBe(
      "build the second part last reported 4 days ago and has not said that it finished. No other session is set to start."
    );
    expect(stateOf({ answer: read(withSession("finished")) }).sentence).toBe(
      "No session has reported work on it for 4 days, and none is set to start."
    );
  });

  it("18: put back, when work on it is recorded", () => {
    expect(
      stateOf({ record: moved("in_progress", "draft", 23) })
    ).toMatchObject({
      kind: "put_back",
      tone: "grey",
      badge: "Put back",
      sentence:
        "Put back to draft 23 days ago, and nothing is set to start it.",
    });
    expect(
      stateOf({
        record: moved("draft", "vetted", 23, { first_in_progress_at: null }),
      }).sentence
    ).toBe(
      "Work on it is recorded, but its status is still “checked and ready to build”. Nothing is set to start it."
    );
  });

  it("19: not started, when nothing is recorded", () => {
    expect(
      stateOf({
        record: moved("draft", "vetted", 27, { first_in_progress_at: null }),
        proof: read({ phases_declared_indices: [1, 2, 3, 4] }),
        answer: read(answer()),
      })
    ).toMatchObject({
      kind: "not_started",
      tone: "grey",
      badge: "Not started",
      sentence: "Nothing is set to start it.",
      detail: ["It was checked and ready to build 27 days ago."],
    });
    // Without coord's answer a session may have worked on it.
    expect(
      stateOf({
        record: moved("draft", "vetted", 27, { first_in_progress_at: null }),
        proof: read({ phases_declared_indices: [1, 2, 3, 4] }),
      }).detail
    ).toContain("Whether anybody worked on it is not known.");
    // It is offered to start, so what should come first is said here.
    const named = moved("draft", "vetted", 27, {
      first_in_progress_at: null,
      metadata: { depends_on: ["a"] },
    });
    expect(stateOf({ record: named }).detail).toContain(
      "It names 1 plan that comes first. Whether it has shipped is not known."
    );
    // Nor is it known while coord cannot place the traces of some.
    const sessions = { state: "read", total: 0, unresolved: 1, items: [] };
    expect(
      stateOf({
        record: moved("draft", "vetted", 27, { first_in_progress_at: null }),
        proof: read({ phases_declared_indices: [1, 2, 3, 4] }),
        answer: read(answer({ sessions } as Partial<PlanProgressAnswer>)),
      }).detail
    ).toContain("Whether anybody worked on it is not known.");
  });

  it("20: status not known, for any other word and for none", () => {
    expect(
      stateOf({ record: read(record({ status: "napping" })) })
    ).toMatchObject({
      kind: "unknown_status",
      tone: "amber",
      badge: "Status not known",
      sentence: "The status says “napping”. This page does not know this word.",
    });
    expect(stateOf({ record: read(record({ status: "" })) }).sentence).toBe(
      "No status is recorded for this plan."
    );
  });
});

/** What the page works out while coord's own answer is not there. */
it("does not call a plan stopped without a recorded change of its status", () => {
  const kindWith = (history: PlanRecord["history"]) =>
    readPlanProgress(
      input({
        record: read(record({ created_at: daysAgo(20) }, { history })),
        workingNow: read([]),
      })
    ).state.kind;
  const change = {
    from_status: "vetted",
    to_status: "in_progress",
    transitioned_at: daysAgo(19),
    reason: null,
  };
  expect(kindWith([change])).toBe("stopped");
  expect(kindWith([])).toBe("not_known");
  expect(kindWith(null)).toBe("not_known");
});

describe("what a red or a green mark needs", () => {
  it("is never red while nobody knows whether a session works on it", () => {
    for (const more of [
      {},
      { gates: gates(failedStart) },
      { gates: gates(deadWait) },
      { record: moved("in_progress", "blocked", 9) },
    ])
      expect(stateOf({ ...more, workingNow: NOT_READ })).toMatchObject({
        kind: "not_known",
        tone: "amber",
      });
  });

  it("is never green while a part is missing", () => {
    for (const more of [
      { gates: NOT_READ },
      { proof: NOT_READ },
      { citations: NOT_READ },
    ])
      expect(
        stateOf({ record: shipped, proof: allConfirmed, ...more }).kind
      ).toBe("not_known");
  });
});

describe("the word and the sentence of a state", () => {
  const words = (more: Partial<PlanProgressInput>) => stateWords(stateOf(more));

  it("stand one after the other", () => {
    expect(words({})).toBe(
      "Stopped. Nothing has changed for 50 days, and nothing is set to start it."
    );
  });

  it("are one where the sentence holds the word", () => {
    expect(words({ record: saysShipped })).toMatch(
      /^Its own text says it is finished, but /
    );
    expect(words({ record: READING })).toBe("Reading the plan…");
  });
});

describe("the sentences below it", () => {
  it("say that sessions did not get it done, when several did not", () => {
    const silent = (days: number): ServedSession => ({
      session_id: `s-${days}`,
      name: "build it",
      computer: null,
      via: "gate",
      gate_id: null,
      phase_name: null,
      started_at: daysAgo(days),
      last_report_at: null,
      ended_at: daysAgo(days),
      end: "gave_up",
      closing_line: null,
    });
    const detail = (...items: ServedSession[]) =>
      stateOf({
        answer: read(
          answer({
            sessions: {
              state: "read",
              total: items.length,
              unresolved: 0,
              items,
            },
          })
        ),
      }).detail.join(" ");
    expect(detail(silent(20), silent(30))).toContain(
      "The last 2 sessions did not report their work complete."
    );
    expect(detail(silent(20))).not.toContain("did not report their work");
  });

  it("are at most four", () => {
    const much = stateOf({
      gates: gates(
        gate({ predicate: landing(1) }),
        gate({
          predicate: {
            kind: "time_elapsed",
            since: inDays(3),
            duration_secs: 0,
          },
        })
      ),
      record: read(
        record({
          status: "blocked",
          metadata: { depends_on: ["a"], phases: [{ index: 1, name: "One" }] },
        })
      ),
      workingNow: NOT_READ,
    });
    expect(much.detail).toHaveLength(4);
  });
});

describe("what one part must not hide of another", () => {
  const reading = { answer: READING };

  it("is that every phase is confirmed, where a start failed or a wait is dead", () => {
    const failed = stateOf({ gates: gates(failedStart), proof: allConfirmed });
    expect(failed.kind).toBe("needs_closing");
    expect(failed.detail).toContain(
      "A session was due on 3 December, but it did not start: no computer took it within 7 days."
    );
    const dead = stateOf({ gates: gates(deadWait), proof: allConfirmed });
    expect(dead.kind).toBe("needs_closing");
    expect(dead.detail).toContain(
      "It waits until #4760 lands in qontinui-coord, but it was closed without landing."
    );
  });

  it("is that a failed start can still be disproved by what is on its way", () => {
    expect(stateOf({ gates: gates(failedStart), ...reading }).kind).toBe(
      "reading"
    );
    expect(stateOf({ gates: gates(failedStart) }).kind).toBe("did_not_start");
  });

  it("is that work on a plan can still turn up", () => {
    const vetted = read(
      record(
        { status: "vetted", first_in_progress_at: null },
        { history: null }
      )
    );
    const proof = read<DeliveryView>({
      phases_declared_indices: [1, 2],
      phases_delivered: [],
      phases_attested: [],
    });
    const plan = { record: vetted, proof };
    expect(stateOf({ ...plan, ...reading }).kind).toBe("reading");
    expect(stateOf(plan).kind).toBe("not_started");
  });

  it("is what the plan's own text says, whatever its status is", () => {
    const says = "Its own text says it is finished.";
    for (const status of ["blocked", "vetted", "draft"])
      expect(
        stateOf({
          record: read(record({ status }, { documentStatus: "SHIPPED 2027" })),
        }).detail
      ).toContain(says);
  });

  it("is that the reason of a block was not read", () => {
    const blocked = (history: PlanRecord["history"]) =>
      stateOf({ record: read(record({ status: "blocked" }, { history })) })
        .detail[0];
    expect(blocked(null)).toBe("Why could not be read.");
    expect(blocked([])).toBe("No reason was recorded.");
  });

  it("is that more gates may follow an approval", () => {
    const approval = gate({
      predicate: { kind: "operator_approval", prompt: "Delete it?" },
      clearance_audience: "operator",
    });
    const after = "Nothing is set to start afterwards.";
    expect(stateOf({ gates: gates(approval) }).detail).toContain(after);
    expect(
      stateOf({ gates: read(gatesOf([approval], false)) }).detail
    ).not.toContain(after);
  });
});

describe("the words of a status", () => {
  it("are the page's own where coord has one of its own", () => {
    const record_ = read(record({ status: "vetted_unattested" }));
    expect(stateOf({ record: record_, gates: NOT_READ }).detail[0]).toContain(
      "Its status is “checked and ready to build”."
    );
  });

  it("say of a closed text only that it is closed", () => {
    expect(
      stateOf({
        record: read(record({}, { documentStatus: "CLOSED 2026-12-01" })),
      }).sentence
    ).toMatch(/^Its own text says it is closed, but it is still open here/);
  });

  it("do not name a phase that has no number", () => {
    const words = progressWords({
      declared: 2,
      confirmed: 1,
      wholePlan: false,
      left: [{ number: "", name: "The reader" }],
    });
    expect(words).toBe("1 of 2 phases is confirmed. Missing: The reader.");
  });
});

describe("what stands beside the state", () => {
  const working = read([
    {
      session_id: "s",
      name: "build the second part",
      reported_at: new Date(NOW - HOUR / 5).toISOString(),
    },
  ]);

  it("is a session that works on a plan that is over", () => {
    const at = "But build the second part reported work on it 12 minutes ago.";
    const closed = read(record({ status: "superseded" }));
    for (const plan of [shipped, closed])
      expect(stateOf({ record: plan, workingNow: working }).detail).toContain(
        at
      );
    expect(stateOf({ record: shipped }).detail).not.toContain(at);
  });

  it("is the newest of several sessions, and how many they are", () => {
    const at = (session_id: string, hours: number) => ({
      session_id,
      name: session_id,
      reported_at: new Date(NOW - hours * HOUR).toISOString(),
    });
    const both = read([at("one", 5 / 6), at("two", 1 / 30)]);
    expect(stateOf({ record: shipped, workingNow: both }).detail).toContain(
      "But 2 sessions report work on it. The last report was 2 minutes ago."
    );
  });

  it("is a session of ours inside a sentence, with a small letter", () => {
    const ours = read([
      {
        session_id: "s",
        name: "gate-continuation:claim:pr:qontinui/qontinui-coord#143",
        reported_at: new Date(NOW - HOUR / 5).toISOString(),
      },
    ]);
    expect(stateOf({ record: shipped, workingNow: ours }).detail).toContain(
      "But the session for #143 in qontinui-coord reported work on it 12 minutes ago."
    );
  });

  it("is an open pull request of a plan that was put back", () => {
    const pull_requests = {
      state: "read",
      items: [
        {
          repo: "qontinui/qontinui-coord",
          number: 4784,
          title: null,
          state: "open",
          landed_at: null,
          phases: null,
          whole_plan: null,
          cited: true,
          replaced_by: null,
        },
      ],
    } as const;
    expect(
      stateOf({
        record: moved("in_progress", "draft", 23),
        answer: read(
          answer({
            pull_requests: {
              ...pull_requests,
              items: [...pull_requests.items],
            },
          })
        ),
      })
    ).toMatchObject({
      kind: "put_back",
      detail: expect.arrayContaining([
        "#4784 in qontinui-coord has not landed.",
      ]),
    });
  });

  it("is that the plans before one that nobody started were not read", () => {
    const vetted = record({
      status: "vetted",
      first_in_progress_at: null,
      metadata: { depends_on: ["a", "b"] },
    });
    const { kind, detail } = stateOf({
      record: read(vetted),
      proof: read({ phases_declared_indices: [1, 2, 3, 4] }),
    });
    expect(kind).toBe("not_started");
    expect(detail).toContain(
      "It names 2 plans that come first. Whether they have shipped is not known."
    );
  });

  it("is that another session starts beside the question", () => {
    const asked = (start: GateRow) =>
      stateOf({
        gates: gates(question, start),
        questions: hisQuestion,
      }).detail.join(" ");
    const will = asked(gate({ ...STARTS, phase_name: "Phase 3" }));
    expect(will).toContain("session");
    expect(will).not.toContain("Nothing is set to start afterwards.");
  });

  it("offers to close a blocked plan of which every phase is confirmed", () => {
    const blocked = read(record({ status: "blocked" }));
    expect(stateOf({ record: blocked, proof: allConfirmed }).action).toBe(
      "check_and_close"
    );
  });

  it("is that traces of sessions could not be placed", () => {
    const sessions = {
      state: "read",
      total: 0,
      unresolved: 3,
      items: [],
    } as const;
    const { sentence } = stateOf({
      record: moved("vetted", "in_progress", 2),
      answer: read(
        answer({
          sessions,
          class: "in_flight",
          last_change: { state: "read", at: daysAgo(2), kind: "status" },
        })
      ),
    });
    expect(sentence).toBe(
      "Whether 3 sessions worked on it is not known, and none is set to start."
    );
  });
});
