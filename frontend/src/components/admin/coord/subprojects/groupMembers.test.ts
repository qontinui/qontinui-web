import { describe, expect, it } from "vitest";
import { daysAgo, NOW } from "@/components/admin/coord/plan-progress/testData";
import {
  calledWords,
  cameFrom,
  gatesWords,
  groupGates,
  groupNote,
  groupPullRequests,
  groupSessions,
  pullRequestsWords,
  rowsOf,
  sessionLabel,
  sessionOf,
  sessionsWords,
  STARTS,
  withEarlierParts,
} from "./groupMembers";
import {
  FIRST_SESSION,
  gateOfGroup,
  group,
  member,
  pullRequest,
  start,
  unit,
  unreadPart,
} from "./testGroup";

const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();

describe("a part of a group that coord could not read", () => {
  const unread = (...sources: string[]) => ({
    verdict: { sources: sources.map(unreadPart) },
  });

  it("is not empty, and keeps the rows that came all the same", () => {
    const none = group({ sessions: [], ...unread("sessions") });
    expect(rowsOf(none, "sessions")).toBeNull();
    expect(rowsOf(none, "gates")).toEqual([]);
    expect(groupSessions(none, NOW)).toBeNull();
    const some = group({ gates: [gateOfGroup()], ...unread("gates") });
    expect(rowsOf(some, "gates")).toHaveLength(1);
    expect(gatesWords(some, groupGates(some))).toBe(
      "1 still waits. There may be more."
    );
    const noGate = group(unread("gates"));
    expect(gatesWords(noGate, groupGates(noGate))).toBe(
      "None is known. Not all of its gates could be read."
    );
  });

  it("stays as an earlier answer had it", () => {
    const before = group({ work_units: [unit("a")], gates: [gateOfGroup()] });
    const next = group({ sessions: [], ...unread("work_units", "sessions") });
    const { detail, kept } = withEarlierParts(next, before);
    expect(kept).toEqual(["work_units", "sessions"]);
    expect(detail.work_units).toEqual(before.work_units);
    expect(detail.sessions).toEqual(before.sessions);
    // That it has no gate any more was read.
    expect(detail.gates).toEqual([]);
    expect(withEarlierParts(next, null)).toEqual({ detail: next, kept: [] });
    const nothing = group({ sessions: [] });
    expect(withEarlierParts(next, nothing).kept).toEqual([]);
  });
});

describe("the sessions of a group", () => {
  const one = (more: Parameters<typeof member>[0]) =>
    groupSessions(group({ sessions: [member(more)] }), NOW)?.[0];

  it.each([
    [{ liveness: "closed", session_status: "finished" }, "finished", true],
    [{ liveness: "closed", session_status: null }, "closed", true],
    [{ liveness: "closed", session_status: "blocked" }, "closed", true],
    [{ liveness: "live", session_status: null }, "not finished yet", false],
    [{ liveness: "live", session_status: "finished" }, "finished", true],
    [{ liveness: "stale", session_status: null }, "went silent", true],
    [{ liveness: "new word", session_status: null }, "end not known", null],
  ])("says of %o how it ended", (more, end, over) => {
    expect(one(more)).toMatchObject({ end, over });
  });

  it.each([
    ["waiting_human", "waits for a person"],
    ["blocked", "is blocked"],
    ["stalled", "has stalled"],
  ])("says of a live one that is %s", (session_status, end) => {
    expect(one({ liveness: "live", session_status })).toMatchObject({
      end,
      over: false,
      stands: `It ${end}.`,
    });
  });

  it("does not take a dismissal for its last words", () => {
    const dismissed = { finish_reason: "dismissed" };
    expect(one({ ...dismissed, session_status: "finished" })).toMatchObject({
      end: "dismissed",
      over: true,
      stands: "Somebody dismissed it.",
      closingLine: null,
      incomplete: false,
    });
  });

  it("marks one that ended without saying that it is finished", () => {
    const marked = (liveness: string, session_status: string | null) =>
      one({ liveness, session_status })?.incomplete;
    expect(marked("closed", "finished")).toBe(false);
    expect(marked("closed", null)).toBe(true);
    expect(marked("live", null)).toBe(false);
  });

  it("says that one never reported when its start is a week old", () => {
    const end = (added: string, more = {}) =>
      groupSessions(group({ sessions: [start(added, more)] }), NOW)?.[0];
    expect(end(daysAgo(6))).toMatchObject({
      end: "not reported yet",
      over: false,
      stands: "It has not reported yet.",
      lastWas: "started",
    });
    expect(end(daysAgo(8))).toMatchObject({
      end: "never reported",
      over: true,
    });
    const closed = { liveness: "closed", session_status: "working" };
    expect(end(minutesAgo(5), closed)?.end).toBe("never reported");
  });

  it.each([
    ["root", null, "started this group"],
    ["gate_continuation", "id", "started by one of its gates"],
    ["operator_move", null, "was moved here by hand"],
    ["merge", null, "came with a merged group"],
    ["split", null, "came from another group"],
    [
      "anchor",
      "claim:pr:qontinui/qontinui-coord#4071",
      "went on with #4071 in qontinui-coord",
    ],
    ["anchor", "unit:7bd2:3", "went on with work of this group"],
    ["work_evidence", "13e3", "worked on the code of this group"],
    ["brand_new", null, "belongs to this group"],
  ])("says for %s (%s) how it came here", (joined_via, via_ref, what) => {
    expect(one({ joined_via, via_ref })?.what).toBe(what);
  });

  it.each([
    ["gate_continuation", "g-1", "/admin/coord/gates?gate=g-1"],
    ["gate_continuation", null, undefined],
    [
      "anchor",
      "claim:pr:qontinui/qontinui-coord#4071",
      "https://github.com/qontinui/qontinui-coord/pull/4071",
    ],
    [
      "work_evidence",
      "qontinui/qontinui-coord#12",
      "https://github.com/qontinui/qontinui-coord/pull/12",
    ],
    ["anchor", "unit:7bd2:3", undefined],
    ["root", null, undefined],
  ])("links for %s (%s) what made it come", (joined_via, via_ref, href) => {
    expect(cameFrom({ joined_via, via_ref })?.href).toBe(href);
  });

  it("calls one without a name so, and not another one", () => {
    const detail = group({ sessions: [member({ name: null })] });
    expect(calledWords(sessionOf(detail, FIRST_SESSION))).toBe(
      "a session without a name"
    );
    expect(calledWords(sessionOf(detail, "other"))).toBe("another session");
    const [line] = groupSessions(detail, NOW) ?? [];
    expect(line && sessionLabel(line, NOW)).toBe(
      "the session without a name on spaceship, started 26 November"
    );
  });

  it("gives it a plain name when coord made its own out of ids", () => {
    const name = "gate-continuation:claim:pr:qontinui/qontinui-coord#143";
    expect(one({ name })?.name).toBe("The session for #143 in qontinui-coord");
    expect(
      sessionOf(group({ sessions: [member({ name })] }), FIRST_SESSION).name
    ).toBe("The session for #143 in qontinui-coord");
  });

  it("gives its name, its computer, its times and its last words", () => {
    expect(
      one({
        name: "Repair",
        device_name: "node3",
        finish_reason: " All landed. ",
        first_seen: daysAgo(4),
        last_seen: daysAgo(3),
        closed_at: daysAgo(2),
      })
    ).toMatchObject({
      key: FIRST_SESSION,
      id: FIRST_SESSION,
      name: "Repair",
      computer: "node3",
      startedAt: Date.parse(daysAgo(4)),
      lastAt: Date.parse(daysAgo(2)),
      lastWas: "ended",
      closingLine: "All landed.",
    });
    expect(one({ closed_at: null, last_seen: daysAgo(3) })?.lastWas).toBe(
      "reported"
    );
  });

  it("lists those that have not ended first, then the newest", () => {
    const sessions = [
      member({ agent_session_id: "old", closed_at: daysAgo(9) }),
      member({ agent_session_id: "new", closed_at: daysAgo(1) }),
      member({
        agent_session_id: "open",
        liveness: "live",
        session_status: null,
        closed_at: null,
        last_seen: daysAgo(5),
      }),
    ];
    expect(groupSessions(group({ sessions }), NOW)?.map((s) => s.id)).toEqual([
      "open",
      "new",
      "old",
    ]);
  });

  const words = (
    sessions: ReturnType<typeof member>[] | undefined,
    total: number | null = sessions?.length ?? null
  ) => {
    const detail = group({
      sessions,
      subproject: { sessions: { live: 0, total } },
    });
    return sessionsWords(detail, groupSessions(detail, NOW));
  };
  const live = member({ liveness: "live", session_status: null });
  const silent = member({ liveness: "stale", session_status: null });

  it.each([
    [[member()], 1, "1 session. It has ended."],
    [[live], 1, "1 session. It has not ended yet."],
    [[member(), member()], 2, "2 sessions. All have ended."],
    [[member(), live], 2, "2 sessions. One has not ended yet."],
    [
      [live, live, silent],
      3,
      "3 sessions. 2 have not ended yet, one went silent.",
    ],
    [
      [member(), silent, silent],
      3,
      "3 sessions. 2 went silent, the others have ended.",
    ],
    [[silent], 1, "1 session. It went silent."],
    [[silent, silent], 2, "2 sessions. 2 went silent."],
    [
      [member(), member({ liveness: "?", session_status: null })],
      2,
      "2 sessions. Of one the end is not known, the others have ended.",
    ],
    [[member(), member()], null, "At least 2 sessions. All have ended."],
    [[], 0, "No session belongs to it."],
    [[], null, "No session belongs to it."],
    [[], 3, "3 sessions. None of them is listed."],
    [
      [start(daysAgo(9))],
      1,
      "No session has reported. It has 1 start that never reported.",
    ],
    [
      [member(), start(daysAgo(9)), start(daysAgo(1)), start(daysAgo(1))],
      4,
      "1 session. It has ended. Not counted: 1 start that never reported and 2 starts that have not reported yet.",
    ],
  ])("counts them: %#", (sessions, total, line) => {
    expect(words(sessions, total)).toBe(line);
  });

  it("does not say that a start without a day never reported", () => {
    const [line] =
      groupSessions(group({ sessions: [start("broken")] }), NOW) ?? [];
    expect(line?.end).toBe("not reported yet");
  });

  it("does not count what was not sent", () => {
    expect(groupSessions(group({ sessions: undefined }), NOW)).toBeNull();
    expect(words(undefined)).toBe("Which sessions it has could not be read.");
  });
});

describe("the gates of a group", () => {
  const one = (more: Parameters<typeof gateOfGroup>[0]) =>
    groupGates(group({ gates: [gateOfGroup(more)] }))?.[0];
  const mover = (state: string) => ({ state, summary: '{"raw": 1}' });

  it("have the name that they were given, and the word for what they wait for", () => {
    expect(one({ phase_name: "Phase 5: **the** `lane`" })).toMatchObject({
      name: "Phase 5: the lane",
      tag: "Pull request",
      open: true,
    });
    expect(one({ phase_name: null })?.name).toBe("A pull request lands");
    expect(one({ phase_name: " ", predicate_kind: "odd_one" })).toMatchObject({
      name: "A condition is met that this page cannot put into words",
      tag: "Other",
    });
  });

  it.each([
    [
      { continuation_state: "never_dispatched" },
      "waits",
      [
        "Waits until a pull request lands.",
        "Whether a session starts after it is not known here.",
      ],
    ],
    [
      { continuation_state: "cancelled" },
      "waits, its session was called off",
      ["Waits until a pull request lands.", "Its session was called off."],
    ],
    [
      { continuation_state: "brand_new" },
      "waits, whether a session starts after it is not known here",
      [
        "Waits until a pull request lands.",
        "Whether a session starts after it is not known here.",
      ],
    ],
    [
      { attribution: "uncertain" },
      "waits",
      [
        "Waits until a pull request lands.",
        "Whether a session starts after it is not known here.",
        "Whether it belongs to this group is not certain: it was set on the same computer at that time.",
      ],
    ],
    [
      { continuation_state: null },
      "waits, no session starts after it",
      ["Waits until a pull request lands.", "No session starts after it."],
    ],
    [
      { mover: mover("not_watched") },
      "waits, nothing is known to move it",
      [
        "Waits until a pull request lands.",
        "Nothing is known to move it.",
        "Whether a session starts after it is not known here.",
      ],
    ],
    [
      { mover: mover("retired") },
      "waits, nothing is known to move it",
      [
        "Waits until a pull request lands.",
        "Its pull request was closed, so this wait cannot end by itself.",
        "Whether a session starts after it is not known here.",
      ],
    ],
    [
      { mover: mover("unknown"), predicate_kind: "operator_approval" },
      "waits",
      [
        "Waits until somebody approves something.",
        "Whether anything moves it is not known.",
        "Whether a session starts after it is not known here.",
      ],
    ],
    [
      { mover: mover("landed") },
      "is about to end",
      [
        "Waits until a pull request lands.",
        "That has happened. The next check ends the wait.",
        "Whether a session starts after it is not known here.",
      ],
    ],
  ])("say while they are open what follows: %o", (more, reason, says) => {
    expect(one(more)).toMatchObject({ open: true, reason, says });
  });

  it.each([
    ["not_watched", true],
    ["retired", true],
    ["landed", false],
    ["unknown", false],
  ] as const)("are stuck when nothing can end them: %s", (state, isStuck) => {
    expect(one({ mover: mover(state) })?.stuck).toBe(isStuck);
  });

  it.each([
    ["cleared", "work_completed", "over, a session did its work after it"],
    ["cleared", "spawned", "over, a session started after it"],
    ["cleared", "work_abandoned", "over, the session after it gave up"],
    [
      "cleared",
      "work_unreported",
      "over, the session after it did not say how its work ended",
    ],
    ["cleared", "spawn_failed", "over, the session after it never started"],
    ["cleared", "cancelled", "over, its session was called off"],
    ["cleared", "never_dispatched", "over, no session has started after it"],
    ["cleared", "expired", "over, the start of its session has expired"],
    ["cleared", null, "over"],
    ["cleared", "brand_new", "over, what followed is not known"],
    ["withdrawn", "cancelled", "taken back"],
    ["failed", null, "can no longer end"],
  ])("say when they are over how it went: %s, %s", (verdict, state, reason) => {
    expect(one({ verdict, continuation_state: state })).toMatchObject({
      open: false,
      reason,
    });
  });

  it("neither wait nor are over when nobody knows how they stand", () => {
    const odd = gateOfGroup({ gate_id: "odd", verdict: "brand_new" });
    const over = gateOfGroup({ gate_id: "over", verdict: "cleared" });
    const waits = gateOfGroup({ gate_id: "waits" });
    expect(one({ verdict: "brand_new" })).toMatchObject({
      open: null,
      stuck: false,
      reason: "how it stands is not known",
      says: [
        "Waits or waited until a pull request lands.",
        "How it stands is not known.",
      ],
    });
    const line = (...gates: ReturnType<typeof gateOfGroup>[]) => {
      const detail = group({ gates });
      return gatesWords(detail, groupGates(detail));
    };
    expect(line(odd)).toBe("How it stands is not known.");
    expect(line(over, odd)).toBe(
      "None is known to wait. Of 1 it is not known how it stands."
    );
    expect(line(odd, waits)).toBe(
      "1 still waits. Of 1 it is not known how it stands."
    );
    expect(
      groupGates(group({ gates: [over, odd, waits] }))?.map((g) => g.id)
    ).toEqual(["waits", "odd", "over"]);
  });

  // `ContinuationState` in coord's gates.rs, in its order.
  const STATES = [
    "never_dispatched",
    "published_awaiting_spawn",
    "published_deferred",
    "listed_not_acted",
    "claimed",
    "spawned",
    "spawn_failed",
    "spawn_failed_redriving",
    "work_completed",
    "work_abandoned",
    "work_unreported",
    "consumed_unrecognized_outcome",
    "cancelled",
    "expired",
    "expired_pending_sweep",
    "held_by_sibling",
  ];
  it("have words for each state that coord gives the start behind them", () => {
    expect(Object.keys(STARTS).sort()).toEqual([...STATES].sort());
    for (const continuation_state of STATES)
      for (const verdict of ["open", "cleared"]) {
        const { says = [] } = one({ verdict, continuation_state }) ?? {};
        expect(says.join(" ")).not.toContain("what followed is not known");
        // A session is announced only when one was asked for.
        expect(says).not.toContain("Then a session starts.");
      }
  });

  it("have coord's own sentence beside the words of the page", () => {
    expect(one({})?.note).toBe("open; run_skill is armed");
    expect(one({ mover: { state: "watched", summary: " " } })?.note).toBeNull();
  });

  it("say how many of those that wait may belong elsewhere", () => {
    const detail = group({
      gates: [
        gateOfGroup(),
        gateOfGroup(),
        gateOfGroup({ attribution: "uncertain" }),
        gateOfGroup({ attribution: "uncertain", verdict: "cleared" }),
      ],
    });
    expect(gatesWords(detail, groupGates(detail))).toBe(
      "3 still wait, 1 of them may belong elsewhere."
    );
  });

  it("keep coord's own words for the last line", () => {
    expect(one({})?.raw).toBe(
      "pr_merged · open · watched · never_dispatched · 132fc978-0000-4000-8000-000000000001"
    );
  });

  it("stand with the open ones first, those that nothing moves before all", () => {
    const gates = [
      gateOfGroup({ gate_id: "over", verdict: "cleared" }),
      gateOfGroup({ gate_id: "waits" }),
      gateOfGroup({ gate_id: "stuck", mover: mover("not_watched") }),
    ];
    expect(groupGates(group({ gates }))?.map((g) => g.id)).toEqual([
      "stuck",
      "waits",
      "over",
    ]);
  });

  it("are counted, with what was not read", () => {
    const words = (more: Parameters<typeof group>[0]) => {
      const detail = group(more);
      return gatesWords(detail, groupGates(detail));
    };
    const over = gateOfGroup({ verdict: "cleared" });
    expect(words({ gates: [] })).toBe("It has none.");
    expect(words({ gates: [over] })).toBe("None waits any more.");
    expect(words({ gates: [gateOfGroup(), over] })).toBe("1 still waits.");
    expect(
      words({
        gates: [gateOfGroup(), gateOfGroup()],
        members_read: 25,
        members_total: 64,
        subproject: { sessions: { live: 0, total: 66 } },
      })
    ).toBe(
      "2 still wait. Only 25 of its 64 sessions were read, so there may be more."
    );
    expect(
      words({
        gates: [],
        members_read: 25,
        members_total: 66,
        subproject: { sessions: { live: 0, total: null } },
      })
    ).toBe(
      "None is known. Only 25 of its sessions were read, so there may be more."
    );
    expect(words({ gates: Array(100).fill(over) })).toBe(
      "None of the 100 listed waits any more. There may be more."
    );
    expect(words({ gates: undefined })).toBe(
      "Which gates it has could not be read."
    );
  });
});

describe("the pull requests of a group", () => {
  it("stand with the open ones first, each with who wrote it", () => {
    const detail = group({
      sessions: [member({ name: "Repair" })],
      prs: [
        pullRequest(1, { state: "closed", author_agent_session_id: null }),
        pullRequest(2),
        pullRequest(5, { state: "open" }),
        pullRequest(3, { state: "draft", author_agent_session_id: "other" }),
        pullRequest(4, { state: null }),
      ],
    });
    expect(
      groupPullRequests(detail)?.map((p) => [p.number, p.state, p.author])
    ).toEqual([
      [5, "open", { id: FIRST_SESSION, name: "Repair", own: true }],
      [3, "open, a draft", { id: "other", name: null, own: false }],
      [2, "landed", { id: FIRST_SESSION, name: "Repair", own: true }],
      [1, "closed", null],
      [4, "not known", { id: FIRST_SESSION, name: "Repair", own: true }],
    ]);
  });

  it("are counted", () => {
    const words = (more: Parameters<typeof group>[0]) => {
      const detail = group(more);
      return pullRequestsWords(detail, groupPullRequests(detail));
    };
    expect(words({ prs: [] })).toBe("None is known.");
    expect(words({ prs: undefined })).toBe("They could not be read.");
    expect(
      words({
        prs: [
          pullRequest(1),
          pullRequest(2, { state: "draft" }),
          pullRequest(3, { state: "closed" }),
        ],
      })
    ).toBe("3 pull requests: 1 open, 1 landed, 1 closed.");
    expect(words({ prs: [pullRequest(1)], prs_total: 207 })).toBe(
      "At least 207 pull requests. Of the 1 listed: 1 landed."
    );
  });
});

describe("the note of a group", () => {
  it("has its author and its time", () => {
    const by = (next_steps_note_by: string | null) =>
      groupNote(
        group({
          subproject: {
            next_steps_note: " Repair #4099. ",
            next_steps_note_by,
            next_steps_note_at: daysAgo(3),
          },
        })
      );
    expect(by(`session:${FIRST_SESSION}`)).toEqual({
      text: "Repair #4099.",
      by: { id: FIRST_SESSION, name: "gallant-straw-chipmunk", own: true },
      at: Date.parse(daysAgo(3)),
    });
    expect(by("session:other")?.by).toEqual({
      id: "other",
      name: null,
      own: false,
    });
    expect(by("operator:someone@example.test")?.by).toBeNull();
  });

  it("is none when it is empty", () => {
    expect(groupNote(group())).toBeNull();
    expect(
      groupNote(group({ subproject: { next_steps_note: "  " } }))
    ).toBeNull();
  });
});
