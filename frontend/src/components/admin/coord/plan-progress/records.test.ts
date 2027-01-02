/** What a plan asks, and its pull requests, sessions and changes. */
import { describe, expect, it } from "vitest";
import type { CitationRow } from "@/lib/api/operations/coordPlans";
import { readPlanProgress } from "./readPlanProgress";
import { lastSessionWords } from "./sessions";
import {
  answer,
  ask,
  daysAgo,
  DID_START,
  gate,
  gatesOf,
  input,
  NOW,
  record,
  STARTS,
} from "./testData";
import {
  NOT_READ,
  read,
  valueOf,
  type PlanProgressInput,
  type ServedPullRequest,
  type ServedSession,
} from "./types";

const progress = (more: Partial<PlanProgressInput> = {}) =>
  readPlanProgress(input(more));

describe("what the operator is asked", () => {
  const approval = (more = {}) =>
    gate({
      predicate: { kind: "operator_approval", prompt: "May it go?" },
      clearance_audience: "operator",
      ...more,
    });
  const asks = (more: Partial<PlanProgressInput>) =>
    valueOf(progress(more).asks)?.items.map((a) => [
      a.open.kind,
      a.open.text,
      a.open.then,
    ]);

  it("is an open approval that only he may give", () => {
    expect(asks({ gates: read(gatesOf([approval(STARTS)])) })).toEqual([
      ["approval", "May it go?", "session"],
    ]);
    expect(asks({ gates: read(gatesOf([approval()])) })).toEqual([
      ["approval", "May it go?", "nothing"],
    ]);
  });

  it.each([
    ["an agent may give", { clearance_audience: "agent" }],
    ["was given", { verdict: "cleared", cleared_at: daysAgo(1) }],
    ["is muted", { muted: true }],
  ])("is not one that %s", (_name, more) => {
    expect(asks({ gates: read(gatesOf([approval(more)])) })).toEqual([]);
  });

  it("is an open question to him, and not one to an agent", () => {
    const question = gate({
      predicate: { kind: "question_answered", question_id: "q" },
    });
    const withQuestion = (forOperator: boolean, open = true) =>
      asks({
        gates: read(gatesOf([question])),
        questions: new Map([
          ["q", read({ text: "Which table?", forOperator, open })],
        ]),
      });
    expect(withQuestion(true)).toEqual([
      ["question", "Which table?", "nothing"],
    ]);
    expect(withQuestion(false)).toEqual([]);
    expect(withQuestion(true, false)).toEqual([]);
  });

  it("is taken from coord's answer, the longest wait first", () => {
    const items = [
      ask({ text: "The second?", since: daysAgo(2) }),
      ask({ text: "The first?", since: daysAgo(9), kind: "question" }),
    ];
    expect(
      asks({ answer: read(answer({ decisions: { state: "read", items } })) })
    ).toEqual([
      ["question", "The first?", null],
      ["approval", "The second?", null],
    ]);
  });

  it("says so when an approval has no text", () => {
    for (const prompt of ["", { a: 1 }])
      expect(
        progress({
          gates: read(
            gatesOf([
              approval({ predicate: { kind: "operator_approval", prompt } }),
            ])
          ),
        }).state.sentence
      ).toBe("It waits for your approval: something that has no text.");
  });

  it("is not known when nothing was read", () => {
    expect(progress({ gates: NOT_READ }).asks.state).toBe("not_read");
  });

  it("is known only in part when a question could not be read", () => {
    const asked = (question_id: string) =>
      gate({ predicate: { kind: "question_answered", question_id } });
    const found = progress({
      gates: read(gatesOf([asked("q"), asked("r")])),
      questions: new Map([
        ["q", read({ text: "Which table?", forOperator: true, open: true })],
        ["r", NOT_READ],
      ]),
    });
    expect(valueOf(found.asks)).toMatchObject({
      items: [{ open: { text: "Which table?" } }],
      others: "not_read",
    });
    expect(found.state.detail).toContain(
      "Whether anything else waits for you could not be read."
    );
  });

  it("is one question, however many gates wait for its answer", () => {
    const question = gate({
      predicate: { kind: "question_answered", question_id: "q" },
    });
    expect(
      asks({
        gates: read(gatesOf([question, { ...question, gate_id: "other" }])),
        questions: new Map([
          ["q", read({ text: "Which table?", forOperator: true, open: true })],
        ]),
      })
    ).toHaveLength(1);
  });
});

describe("the pull requests of a plan", () => {
  const cited = (more: Partial<CitationRow>): CitationRow => ({
    repo: "qontinui/qontinui-coord",
    pr_number: 7,
    merged: false,
    closed_unmerged: false,
    observed: true,
    ...more,
  });

  it.each<[string, Partial<CitationRow>, string | null]>([
    ["open", {}, "open"],
    ["landed", { merged: true }, "landed"],
    ["closed", { closed_unmerged: true }, "closed"],
    ["never seen", { observed: false }, null],
    ["not known", { merged: null }, null],
    [
      "not known for a reason",
      { closed_unmerged: true, delivery_state_unknown_reason: "no rows" },
      null,
    ],
  ])("as cited: %s", (_name, more, state) => {
    expect(
      valueOf(progress({ citations: read([cited(more)]) }).pullRequests)?.[0]
        ?.state
    ).toBe(state);
  });

  it("come from coord's answer, without those that only a gate names", () => {
    const served: ServedPullRequest = {
      repo: "qontinui/qontinui-coord",
      number: 8,
      title: "feat: it",
      state: "landed",
      landed_at: daysAgo(3),
      phases: [],
      whole_plan: false,
      cited: true,
      replaced_by: null,
    };
    const items = [served, { ...served, number: 9, cited: false }];
    const found = valueOf(
      progress({
        citations: read([cited({ pr_number: 8, document_citation: true })]),
        answer: read(answer({ pull_requests: { state: "read", items } })),
      }).pullRequests
    );
    // Only its citation knows that it changed nothing but the plan's text.
    expect(found?.map((p) => [p.number, p.state, p.planTextOnly])).toEqual([
      [8, "landed", true],
    ]);
  });

  it("are not known when neither was read", () => {
    expect(progress({ citations: NOT_READ }).pullRequests.state).toBe(
      "not_read"
    );
  });
});

describe("the sessions of a plan", () => {
  const session = (more: Partial<ServedSession> = {}): ServedSession => ({
    session_id: "s-1",
    name: "build the second part",
    computer: "node3",
    via: "gate",
    gate_id: "g-1",
    phase_name: "Phase 2",
    started_at: daysAgo(17),
    last_report_at: daysAgo(16),
    ended_at: daysAgo(16),
    end: "finished",
    closing_line: null,
    ...more,
  });
  const forgotten: Partial<ServedSession> = {
    session_id: null,
    name: null,
    last_report_at: null,
    ended_at: null,
    started_at: daysAgo(16),
  };
  const sessionsOf = (...items: ServedSession[]) =>
    valueOf(
      progress({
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
      }).sessions
    );
  const last = (...items: ServedSession[]) => {
    const found = sessionsOf(...items);
    return found && lastSessionWords(found, NOW);
  };

  it("are named with what the last one did", () => {
    expect(last(session())).toBe(
      "build the second part worked on it last, 16 days ago."
    );
    expect(last(session({ closing_line: "All tests pass." }), session())).toBe(
      "build the second part worked on it last, 16 days ago: “All tests pass”. 1 other before."
    );
    expect(last(session({ end: "gave_up", closing_line: "No access" }))).toBe(
      "build the second part worked on it last, 16 days ago, and gave up: “No access”."
    );
  });

  it("have a plain name when coord made theirs out of ids", () => {
    const name = "gate-continuation:claim:pr:qontinui/qontinui-coord#143";
    expect(last(session({ name }))).toBe(
      "Work on #143 in qontinui-coord worked on it last, 16 days ago."
    );
  });

  it("have a sentence for one that coord no longer knows by name", () => {
    expect(last(session(forgotten))).toBe(
      "The last session worked on phase 2, 16 days ago. Its name is no longer known."
    );
    expect(last(session({ ...forgotten, phase_name: null }))).toBe(
      "The last session worked on it, 16 days ago. Its name is no longer known."
    );
  });

  it("say what their last known time was", () => {
    const lastOf = (more: Partial<ServedSession>) => {
      const line = sessionsOf(session(more))?.lines[0];
      return [line?.lastWas, line?.lastAt];
    };
    expect(lastOf({ last_report_at: daysAgo(3), ended_at: null })).toEqual([
      "reported",
      Date.parse(daysAgo(3)),
    ]);
    expect(
      lastOf({ last_report_at: daysAgo(3), ended_at: daysAgo(2) })
    ).toEqual(["ended", Date.parse(daysAgo(2))]);
    expect(
      lastOf({
        started_at: daysAgo(9),
        last_report_at: null,
        ended_at: null,
      })
    ).toEqual(["started", Date.parse(daysAgo(9))]);
  });

  it("are counted exactly only while coord knows them all by name", () => {
    const other = session({ session_id: "s-2" });
    expect(sessionsOf(session(), other)).toMatchObject({
      total: 2,
      exact: true,
    });
    // The start of a gate and a pull request can be the same session.
    expect(sessionsOf(session(), session(forgotten))).toMatchObject({
      total: 2,
      exact: false,
    });
    expect(last(session(), other, session(forgotten))).toBe(
      "build the second part worked on it last, 16 days ago. Up to 2 others before."
    );
    expect(last(session(), session(forgotten))).toBe(
      "build the second part worked on it last, 16 days ago. Up to 1 other before."
    );
  });

  it("are not said to have worked when they never reported", () => {
    expect(last(session({ ...forgotten, end: "never_reported" }))).toBe(
      "The last session was started for phase 2, 16 days ago, and never reported."
    );
  });

  it("are not said to have worked when only their start is known", () => {
    expect(last(session({ ...forgotten, end: null }))).toBe(
      "The last session was started for phase 2, 16 days ago. What became of it is not known."
    );
    expect(last(session({ end: null }))).toBe(
      "build the second part worked on it last, 16 days ago."
    );
  });

  it("do not count as over while one is open, nor when nobody knows", () => {
    expect(sessionsOf(session({ end: "open" }))?.lines[0]).toMatchObject({
      over: false,
      end: "not finished yet",
    });
    expect(sessionsOf(session({ end: null }))?.lines[0]).toMatchObject({
      over: null,
      end: "end not known",
      incomplete: false,
    });
  });

  it("are only those of the gates without coord's answer, and say so", () => {
    const found = valueOf(
      progress({
        gates: read(gatesOf([gate(DID_START), gate(DID_START), gate()])),
      }).sessions
    );
    expect(found).toMatchObject({ others: "not_read", total: 2 });
    expect(found && lastSessionWords(found, NOW)).toBe(
      "Its gates started 2 sessions, the last one 3 days ago. Others are not known."
    );
  });

  it("are not said to be none when nobody asked coord for all of them", () => {
    const found = valueOf(progress().sessions);
    expect(found && lastSessionWords(found, NOW)).toBeNull();
    expect(last()).toBe("No session is known to have worked on it.");
  });
});

describe("words that coord may add", () => {
  const added = {
    session_id: "s-1",
    name: "build it",
    computer: null,
    via: "a_new_way",
    gate_id: null,
    phase_name: null,
    started_at: daysAgo(3),
    last_report_at: null,
    ended_at: null,
    end: "a_new_end",
    closing_line: "relayed_gate_outcome: pass",
  } as unknown as ServedSession;

  it("are said in general words, and no word is made up", () => {
    const sessions = {
      state: "read" as const,
      total: 1,
      unresolved: 0,
      items: [added],
    };
    const found = progress({ answer: read(answer({ sessions })) }).sessions;
    expect(valueOf(found)?.lines[0]).toMatchObject({
      what: "worked for this plan",
      end: "end not known",
      over: null,
      closingLine: null,
    });
  });
});

describe("what happened to a plan", () => {
  it("is told newest first, in one wording", () => {
    const history = [
      {
        from_status: "vetted",
        to_status: "in_progress",
        transitioned_at: daysAgo(50),
        reason: "derived: phase evidence",
      },
      {
        from_status: null,
        to_status: "",
        transitioned_at: daysAgo(60),
        reason: null,
      },
    ];
    const found = progress({
      record: read(record({}, { history })),
      proof: read({
        phases_attested_detail: [
          {
            phase_index: 1,
            attested_at: daysAgo(20),
            evidence_kind: "pr",
            resolution: "resolved",
          },
          {
            phase_index: 2,
            attested_at: daysAgo(10),
            evidence_kind: "pr",
            resolution: "retracted",
          },
        ],
      }),
      gates: read(gatesOf([gate({ ...DID_START, phase_name: "Phase 2" })])),
    });
    expect(found.changes.items.map((c) => [c.what, c.reason])).toEqual([
      ["A session was started for phase 2", null],
      ["Phase 1 was recorded as done", null],
      ["Its status went from “Vetted” to “In progress”", null],
    ]);
    expect(found.lastChangeAt).toBe(Date.parse(daysAgo(3)));
  });

  it("names what it could not look into", () => {
    expect(progress({ record: NOT_READ }).changes).toMatchObject({
      onTheWay: [],
      unread: expect.arrayContaining(["changes of its status"]),
    });
  });
});
