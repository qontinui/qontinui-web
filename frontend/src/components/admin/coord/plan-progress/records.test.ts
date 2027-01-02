/** What a plan asks, and its pull requests, sessions and changes. */
import { describe, expect, it } from "vitest";
import type { CitationRow } from "@/lib/api/operations/coordPlans";
import { readPlanProgress } from "./readPlanProgress";
import { pullRequestWords } from "./pullRequests";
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
  READING,
  valueOf,
  type PlanProgressInput,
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

  it("have the open ones first, and then the newest", () => {
    const numbers = (rows: CitationRow[]) =>
      valueOf(progress({ citations: read(rows) }).pullRequests)?.map(
        (p) => p.number
      );
    expect(
      numbers([
        cited({ pr_number: 1, merged: true }),
        cited({ pr_number: 3, merged: true }),
        cited({ pr_number: 2 }),
      ])
    ).toEqual([2, 3, 1]);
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
    const before = session({ session_id: "s-2", last_report_at: daysAgo(17) });
    expect(
      last(
        { ...before, ended_at: daysAgo(17) },
        session({ closing_line: "All tests pass." })
      )
    ).toBe(
      "build the second part worked on it last, 16 days ago: “All tests pass”. 1 other before."
    );
    expect(last(session({ end: "gave_up", closing_line: "No access" }))).toBe(
      "build the second part worked on it last, 16 days ago, and gave up: “No access”."
    );
  });

  it("are one when one session answered two gates", () => {
    const found = sessionsOf(
      session({ gate_id: "g-1" }),
      session({ gate_id: "g-2" })
    );
    expect(found?.lines).toHaveLength(1);
    expect(found).toMatchObject({ total: 1, exact: true });
  });

  it("do not hide the traces that coord cannot place", () => {
    const sessions = {
      state: "read",
      total: 0,
      unresolved: 3,
      items: [],
    } as const;
    expect(
      valueOf(progress({ answer: read(answer({ sessions })) }).sessions)
        ?.unresolved
    ).toBe(3);
  });

  it("have a plain name when coord made theirs out of ids", () => {
    const name = "gate-continuation:claim:pr:qontinui/qontinui-coord#143";
    expect(last(session({ name }))).toBe(
      "The session for #143 in qontinui-coord worked on it last, 16 days ago."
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
    expect(
      last(session({ last_report_at: daysAgo(15) }), other, session(forgotten))
    ).toBe(
      "build the second part worked on it last, 15 days ago. Up to 2 others before."
    );
    expect(
      last(session({ last_report_at: daysAgo(15) }), session(forgotten))
    ).toBe(
      "build the second part worked on it last, 15 days ago. Up to 1 other before."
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
      [
        "Its status went from “checked and ready to build” to “In progress”",
        null,
      ],
    ]);
    expect(found.lastChangeAt).toBe(Date.parse(daysAgo(3)));
  });

  const reasonOf = (reason: string) => {
    const history = [
      {
        from_status: "draft",
        to_status: "in_progress",
        transitioned_at: daysAgo(5),
        reason,
      },
    ];
    const [change] = progress({
      record: read(record({}, { history })),
    }).changes.items;
    return [change?.reason ?? null, change?.raw ?? null];
  };
  const LONG = `It waits because ${"the other part is not ready, and ".repeat(9)}so on.`;

  it.each<[string, string | null, string | null]>([
    // What a person wrote.
    ["Put back: too slow", "Coord's note: “Put back: too slow”", null],
    // The change itself says it already.
    [
      "implement-plan started by session eeac576c-4fe2-416e-b45d-8f6b790af857",
      null,
      "implement-plan started by session eeac576c-4fe2-416e-b45d-8f6b790af857",
    ],
    ["implement-plan started.", null, null],
    [
      "implement-plan started, session 32cf8993",
      null,
      "implement-plan started, session 32cf8993",
    ],
    [
      "implementation started in plan lane web/auto-16 batch 1 because the other is full",
      null,
      "implementation started in plan lane web/auto-16 batch 1 because the other is full",
    ],
    // What agents write for each other stands as it is, behind a press.
    [
      "vet-imp: checked by a fresh-context subagent",
      null,
      "vet-imp: checked by a fresh-context subagent",
    ],
    [
      "Goes on in 0a8f67e0-1111-4222-8333-444455556666 on main",
      null,
      "Goes on in 0a8f67e0-1111-4222-8333-444455556666 on main",
    ],
    ["vetted: 10 defects fixed", null, "vetted: 10 defects fixed"],
    ["Held by repo_intake", null, "Held by repo_intake"],
    ["Goes on in a328e451", null, "Goes on in a328e451"],
    [LONG, null, LONG],
  ])("says why, never half a sentence: %s", (note, reason, raw) => {
    expect(reasonOf(note)).toEqual([reason, raw]);
  });

  it("is no change when the status stays the same", () => {
    const history = ["in_progress", "vetted"].map((from_status) => ({
      from_status,
      to_status: "in_progress",
      transitioned_at: daysAgo(from_status === "vetted" ? 9 : 2),
      reason: null,
    }));
    const { changes } = progress({ record: read(record({}, { history })) });
    expect(changes.items.map((c) => c.what)).toEqual([
      "Its status went from “checked and ready to build” to “In progress”",
    ]);
    expect(changes.cut).toBe(false);
  });

  it("says when coord sends no more of them", () => {
    const history = Array.from({ length: 10 }, (_, i) => ({
      from_status: i % 2 ? "draft" : "in_progress",
      to_status: i % 2 ? "in_progress" : "draft",
      transitioned_at: daysAgo(i + 1),
      reason: null,
    }));
    const cut = (n: number) =>
      progress({
        record: read(record({}, { history: history.slice(0, n) })),
      }).changes.cut;
    expect([cut(9), cut(10)]).toEqual([false, true]);
  });

  it("names a commit that landed without a pull request", () => {
    // Coord names it only among the citations, and without a day.
    const citations = read([
      {
        repo: "qontinui/qontinui-coord",
        pr_number: null,
        commit_sha: "a1b2c3d4",
        merged: true,
      },
    ]);
    const served = progress({ citations, answer: read(answer()) });
    expect(served.pullRequests).toEqual(progress({ citations }).pullRequests);
    expect(valueOf(served.pullRequests)?.map(pullRequestWords)).toEqual([
      "a commit in qontinui-coord",
    ]);
  });

  it("names what it could not look into", () => {
    expect(progress({ record: NOT_READ }).changes).toMatchObject({
      onTheWay: [],
      unread: expect.arrayContaining(["changes of its status"]),
    });
  });
});

describe("what only part of the answers tell", () => {
  const cited = read([
    { repo: "qontinui/qontinui-coord", pr_number: 4784, merged: true },
  ]);

  it("is still being read while coord may name the day", () => {
    const days = "the days its pull requests landed";
    const reading = progress({ citations: cited, answer: READING }).changes;
    expect(reading.onTheWay).toContain(days);
    expect(reading.unread).not.toContain(days);
    expect(progress({ citations: cited }).changes.unread).toContain(days);
  });

  it("is not whole while a part of the proof or of the commits is missing", () => {
    const unread = (more: Partial<PlanProgressInput>) =>
      progress(more).changes.unread;
    const proof = { phases_declared_indices: [1], phases_attested: [1] };
    expect(unread({ proof: read(proof) })).toContain("proof of its phases");
    expect(
      unread({ proof: read({ ...proof, phases_attested_detail: [] }) })
    ).not.toContain("proof of its phases");
    const commits = "commits that landed without a pull request";
    const served = { answer: read(answer()) };
    expect(unread({ ...served, citations: NOT_READ })).toContain(commits);
    expect(unread({ ...served, citations: read([]) })).not.toContain(commits);
  });

  it("dates a reason that may be over by now", () => {
    const [change] = progress({
      record: read(
        record(
          {},
          {
            history: [
              {
                from_status: "in_progress",
                to_status: "blocked",
                transitioned_at: daysAgo(3),
                reason: "HELD behind qontinui/qontinui-coord#4760",
              },
            ],
          }
        )
      ),
    }).changes.items;
    expect(change?.reason ?? "").toMatch(/^The reason then: /);
  });

  it("is the number that the list of phases shows", () => {
    const { changes, phases } = progress({
      record: read(
        record({
          metadata: {
            phases: [
              { index: 1, name: "Phase 1 — a" },
              { index: 2, name: "Phase 1b — b" },
            ],
          },
        })
      ),
      proof: read({
        phases_declared_indices: [1, 2],
        phases_attested: [2],
        phases_attested_detail: [
          {
            phase_index: 2,
            attested_at: daysAgo(3),
            evidence_kind: "pr",
            resolution: "resolved",
          },
        ],
      }),
    });
    expect(phases.lines.map((l) => l.number)).toEqual(["1", "1b"]);
    expect(changes.items[0]?.what).toBe("Phase 1b was recorded as done");
  });

  it.each([
    ["pull_request", "opened one of its pull requests"],
    ["worktree", "worked on its code"],
    ["declared", "said that it works on this plan"],
  ] as const)("says what a session did that came by %s", (via, did) => {
    const one: ServedSession = {
      session_id: null,
      name: null,
      computer: null,
      via,
      gate_id: null,
      phase_name: null,
      started_at: daysAgo(5),
      last_report_at: null,
      ended_at: null,
      end: null,
      closing_line: null,
    };
    const { sessions } = progress({
      answer: read(
        answer({
          sessions: { state: "read", total: 1, unresolved: 0, items: [one] },
        })
      ),
    });
    const known = valueOf(sessions);
    expect(known && lastSessionWords(known, NOW)).toBe(
      `The last session ${did}, 5 days ago. What became of it is not known.`
    );
  });

  it("does not say that a session ended which never reported", () => {
    const [line] =
      valueOf(
        progress({
          answer: read(
            answer({
              sessions: {
                state: "read",
                total: 1,
                unresolved: 0,
                items: [
                  {
                    session_id: "s",
                    name: null,
                    computer: null,
                    via: "gate",
                    gate_id: null,
                    phase_name: null,
                    started_at: daysAgo(5),
                    last_report_at: null,
                    ended_at: null,
                    end: "never_reported",
                    closing_line: null,
                  },
                ],
              },
            })
          ),
        }).sessions
      )?.lines ?? [];
    expect(line).toMatchObject({ over: null, end: "never reported" });
  });

  it("keeps a note that says more than that the work started", () => {
    const note = "implement-plan started over: the first try broke the table";
    const { changes } = progress({
      record: read(
        record(
          {},
          {
            history: [
              {
                from_status: "vetted",
                to_status: "in_progress",
                transitioned_at: daysAgo(5),
                reason: note,
              },
            ],
          }
        )
      ),
    });
    expect(changes.items[0]?.raw).toBe(note);
  });
});

describe("one session with two lines", () => {
  const line = (more: Partial<ServedSession>): ServedSession => ({
    session_id: "s-1",
    name: null,
    computer: "node3",
    via: "gate",
    gate_id: "g-1",
    phase_name: "Phase 2",
    started_at: daysAgo(9),
    last_report_at: daysAgo(1),
    ended_at: daysAgo(8),
    end: "finished",
    closing_line: "The second part is done.",
    ...more,
  });
  const both = progress({
    answer: read(
      answer({
        sessions: {
          state: "read",
          total: 2,
          unresolved: 0,
          items: [
            line({}),
            line({
              gate_id: "g-2",
              phase_name: "Phase 3",
              name: "build it",
              started_at: daysAgo(3),
              ended_at: daysAgo(1),
              end: "gave_up",
              closing_line: "No access",
            }),
          ],
        },
      })
    ),
  });

  it("ended as the later one says, and worked on the phases of both", () => {
    const sessions = valueOf(both.sessions);
    expect(sessions?.total).toBe(1);
    expect(sessions?.lines).toHaveLength(1);
    expect(sessions?.lines[0]).toMatchObject({
      name: "build it",
      phases: ["2", "3"],
      end: "gave up",
      closingLine: "No access",
    });
    expect(sessions?.entries).toHaveLength(2);
  });

  it("is told of each phase by its own line", () => {
    const of = (number: string) =>
      both.phases.lines.find((l) => l.number === number)?.sessions;
    expect(of("2")).toMatchObject([
      { closingLine: "The second part is done." },
    ]);
    expect(of("3")).toMatchObject([
      { closingLine: "No access", end: "gave up" },
    ]);
  });
});
