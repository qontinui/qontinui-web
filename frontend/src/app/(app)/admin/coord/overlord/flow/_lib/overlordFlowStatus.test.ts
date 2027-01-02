import { describe, expect, it } from "vitest";
import type { FlowUnchangedSession } from "@/lib/api/operations/overlordFlow";
import {
  FULL_FLOW,
  NULL_FLOW,
  RUNNERS_ALL_COVERED,
  RUNNERS_TWO_SHORT,
  SESSION_ID,
  VERSION_DIGEST,
  VERSION_OLD,
} from "../__fixtures__/flow";
import {
  SEGMENT_GAP_PX,
  UNCHANGED_MIN_PASSES,
  closedCountMismatch,
  closedIds,
  countWords,
  deriveFlowHealth,
  durationWords,
  emptyListWords,
  flowQuery,
  groupVersionWords,
  histogramPoints,
  insetSegment,
  judgmentHref,
  laterStopAt,
  messageGap,
  metricWords,
  modeWords,
  percentWords,
  readFlowBody,
  rowName,
  scopeCounts,
  scopeWords,
  unchangedGap,
  unchangedRowKey,
  versionChanges,
  type ClosedSession,
  type ClosedSessions,
  type FlowHealth,
  type FlowView,
  type VersionGroup,
} from "./overlordFlowStatus";

const NOW = new Date(2026, 9, 24, 14, 5).getTime();

/** The first line over an answer in the 7 days' window, unless it says otherwise. */
function health(
  view: FlowView | null,
  over: Partial<Parameters<typeof deriveFlowHealth>[0]> = {}
): FlowHealth {
  return deriveFlowHealth({ view, error: null, hours: 168, now: NOW, ...over });
}

const badges = (h: FlowHealth) => h.badges.map((b) => b.label);

describe("flowQuery", () => {
  it("maps each window onto contract §2's window_hours", () => {
    expect(flowQuery(24)).toBe(
      "window_hours=24&unchanged_min_passes=3&group_by=overlord_version"
    );
    expect(flowQuery(168)).toBe(
      "window_hours=168&unchanged_min_passes=3&group_by=overlord_version"
    );
    expect(flowQuery(720)).toBe(
      "window_hours=720&unchanged_min_passes=3&group_by=overlord_version"
    );
  });
});

describe("the fields coord serves beyond the tiles", () => {
  const view = () => readFlowBody(FULL_FLOW) as FlowView;

  it("reads the census count, the pending nudges and the list-cut flags", () => {
    const v = view();
    expect(v.censusPassesConsidered).toBe(2);
    expect(v.nudge.pending).toBe(1);
    expect(v.unchangedTruncated).toBe(false);
    expect(v.seriesTruncated).toBe(false);
  });

  it("keeps an absent flag unknown, never false", () => {
    const body = { ...FULL_FLOW } as Record<string, unknown>;
    delete body.unchanged_truncated;
    delete body.verdict_series_truncated;
    const v = readFlowBody(body) as FlowView;
    expect(v.unchangedTruncated).toBeUndefined();
    expect(v.seriesTruncated).toBeUndefined();
  });

  it("lists closed sessions newest close first, with the cut flag", () => {
    const closed = view().closed as ClosedSessions;
    expect(closed.truncated).toBe(false);
    expect(closed.sessions.slice(0, 2).map((c) => c.key)).toEqual([
      "terminal:term-3",
      SESSION_ID,
    ]);
  });

  it("makes the whole closed list unknown when any entry cannot be read", () => {
    const ttc = FULL_FLOW.time_to_close;
    const v = readFlowBody({
      ...FULL_FLOW,
      time_to_close: {
        ...ttc,
        sessions: [ttc.sessions[0], { ...ttc.sessions[1], secs: "1800" }],
      },
    }) as FlowView;
    expect(v.closed).toBeNull();
  });

  it.each([
    ["a closed time", { closed_at: "garbage" }],
    ["a first stop", { first_stopped_at: "garbage" }],
    ["a last stop", { stop_episode_started_at: "garbage" }],
  ])("makes the list unknown over an unreadable %s", (_name, bad) => {
    const ttc = FULL_FLOW.time_to_close;
    const v = readFlowBody({
      ...FULL_FLOW,
      time_to_close: { ...ttc, sessions: [{ ...ttc.sessions[0], ...bad }] },
    }) as FlowView;
    expect(v.closed).toBeNull();
  });

  it("takes an absent last stop as not served, not as unreadable", () => {
    const ttc = FULL_FLOW.time_to_close;
    const { stop_episode_started_at: _gone, ...session } = ttc.sessions[0];
    const v = readFlowBody({
      ...FULL_FLOW,
      time_to_close: { ...ttc, sessions: [session] },
    }) as FlowView;
    expect(v.closed?.sessions[0].stopEpisodeStartedAt).toBeNull();
  });

  it("says so when the tile's count and an uncut list disagree", () => {
    const closed = view().closed as ClosedSessions;
    expect(closedCountMismatch(closed, closed.sessions.length)).toBeNull();
    expect(closedCountMismatch(closed, 9)).toBe(
      "9 sessions were closed, but 4 are listed here: some may be missing."
    );
    expect(closedCountMismatch({ ...closed, truncated: true }, 9)).toBeNull();
  });

  it("calls a session by its name, else by the start of its id", () => {
    expect(rowName("fix the gate", SESSION_ID, "term-7")).toBe("fix the gate");
    expect(rowName(null, SESSION_ID, "term-7")).toBe("Session 6f1c2d3e");
    expect(rowName(null, null, "e7e15a51-8e8a")).toBe("Tab e7e15a51");
  });

  it("names a later stop only when the last stop differs from the first", () => {
    const closed = (view().closed as ClosedSessions).sessions;
    const recovered = closed.find((c) => c.key === SESSION_ID) as ClosedSession;
    const straight = closed.find(
      (c) => c.key === "terminal:term-3"
    ) as ClosedSession;
    expect(laterStopAt(recovered)).toBe("2026-10-20T11:00:00Z");
    expect(laterStopAt(straight)).toBeNull();
    expect(
      laterStopAt({ ...recovered, stopEpisodeStartedAt: null })
    ).toBeNull();
  });

  it("reads a closed session's key as a session only when one was proven", () => {
    expect(closedIds(SESSION_ID)).toEqual({
      sessionId: SESSION_ID,
      terminalId: null,
    });
    expect(closedIds("terminal:term-3")).toEqual({
      sessionId: null,
      terminalId: "term-3",
    });
  });

  it("keeps one session on two runners as two rows", () => {
    const row = (FULL_FLOW.unchanged[0] ?? {}) as FlowUnchangedSession;
    expect(unchangedRowKey({ ...row, runner_port: 9876 })).not.toBe(
      unchangedRowKey({ ...row, runner_port: 9877 })
    );
  });

  it("reads the version groups in coord's order, with their three states", () => {
    const groups = view().groups as VersionGroup[];
    expect(groups.map((g) => g.version)).toEqual([VERSION_DIGEST, null]);
    expect(groups[0].versions?.["triage-sessions.py"]).toBe(VERSION_OLD);
    expect(groups[1].versions).toBeNull();
    expect(groups[0]).toMatchObject({
      passes: 2,
      censusPasses: 1,
      closed: 0,
      medianSecs: null,
      latestUnknownShare: 0.5,
    });
    expect(groups[1]).toMatchObject({
      medianSecs: 5400,
      unchanged: 1,
      latestUnknownShare: 0.05,
    });
    expect(groupVersionWords(VERSION_DIGEST)).toBe("9f86d08188");
    expect(groupVersionWords(null)).toBe("not known");
  });

  it("applies the list rules to a version's own unchanged list", () => {
    const group = FULL_FLOW.groups[1];
    const read = (over: object) =>
      (
        (
          readFlowBody({
            ...FULL_FLOW,
            groups: [{ ...group, ...over }],
          }) as FlowView
        ).groups as VersionGroup[]
      )[0];
    // An unreadable entry is unknown, never a count that includes it.
    expect(read({ unchanged: [{}] }).unchanged).toBeUndefined();
    expect(read({ unchanged_truncated: true }).unchangedTruncated).toBe(true);
    expect(read({ unchanged_truncated: undefined }).unchangedTruncated).toBe(
      undefined
    );
    // A pass that screened nothing: coord's explicit null, not an unknown.
    expect(
      read({
        unknown_share: [
          {
            pass_id: "p",
            started_at: "2026-10-23T12:00:00Z",
            rows: 0,
            unknown_rows: 0,
            share: null,
          },
        ],
      }).latestUnknownShare
    ).toBeNull();
  });

  it("reads a version map that cannot be read as not served, keeping the table", () => {
    const read = (overlord_versions: unknown) =>
      (
        (
          readFlowBody({
            ...FULL_FLOW,
            groups: [{ ...FULL_FLOW.groups[0], overlord_versions }],
          }) as FlowView
        ).groups as VersionGroup[]
      )[0].versions;
    expect(read(undefined)).toBeUndefined();
    expect(read({ "triage-sessions.py": null })).toBeUndefined();
    expect(read({ "triage-sessions.py": "" })).toBeUndefined();
    expect(read("abc")).toBeUndefined();
    expect(read(null)).toBeNull();
    expect(read({})).toEqual({});
  });

  it("names what changed since the previous readable version", () => {
    const g = (
      versions: Record<string, string> | null | undefined
    ): VersionGroup =>
      ({ version: versions === null ? null : "d", versions }) as VersionGroup;
    const groups = [
      g({ "triage-sessions.py": "t1", runner_git_sha: "r1" }),
      g(null),
      g({ "triage-sessions.py": "t1", runner_git_sha: "r2" }),
      g(undefined),
      g({
        "triage-sessions.py": "t1",
        runner_git_sha: "r2",
        "next-move.md": "n",
      }),
      g({
        "triage-sessions.py": "t1",
        runner_git_sha: "r2",
        "next-move.md": "n",
      }),
      g({
        "triage-sessions.py": "t1",
        runner_git_sha: "r2",
        "next-move.md": "n2",
        "new.py": "1",
        "newer.py": "1",
      }),
    ];
    expect(versionChanges(groups, 0)).toBeNull();
    expect(versionChanges(groups, 1)).toBeNull();
    // Skips the unknown group to compare against the last readable map.
    expect(versionChanges(groups, 2)).toEqual(["the runner"]);
    expect(versionChanges(groups, 3)).toBeNull();
    // An entry only one side recorded is named: it may differ.
    expect(versionChanges(groups, 4)).toEqual(["/next-move"]);
    expect(versionChanges(groups, 5)).toEqual([]);
    // What the page has no words for is not named, but not hidden either.
    expect(versionChanges(groups, 6)).toEqual(["/next-move", "other parts"]);
  });

  it.each([
    ["absent", undefined],
    ["a group with no version key", [{ passes_considered: 1 }]],
    ["an empty version", [{ overlord_version: "" }]],
    ["a non-object group", [3]],
  ])("makes the groups unknown for %s", (_name, groups) => {
    const v = readFlowBody({ ...FULL_FLOW, groups }) as FlowView;
    expect(v.groups).toBeNull();
  });
});

describe("messageGap", () => {
  it("says that no message was sent only when none was", () => {
    expect(messageGap({ nudged: 0, pending: 0 }, "progress")).toBe(
      "no message was sent"
    );
    expect(messageGap({ nudged: 0, pending: 2 }, "finish")).toBe(
      "no round has looked again yet"
    );
    expect(messageGap({ nudged: 4, pending: 0 }, "progress")).toBe(
      "no later round measured it"
    );
    expect(messageGap({ nudged: 4, pending: 0 }, "finish")).toBe(
      "the tabs are gone after a restart"
    );
  });

  it("gives no reason when a count did not arrive", () => {
    expect(messageGap({ nudged: 0, pending: undefined }, "progress")).toBe(
      null
    );
  });
});

describe("readFlowBody", () => {
  it("refuses a body that is not a flow answer", () => {
    expect(readFlowBody(null)).toBeNull();
    expect(readFlowBody([])).toBeNull();
    expect(readFlowBody({ ok: false })).toBeNull();
    expect(readFlowBody({ error: "x" })).toBeNull();
  });

  it("keeps coord's explicit null apart from an absent field", () => {
    const nulls = readFlowBody(NULL_FLOW)!;
    expect(nulls.timeToClose.medianSecs).toBeNull();
    expect(nulls.nudge.progressRate).toBeNull();

    const absent = readFlowBody({ ok: true })!;
    expect(absent.timeToClose.medianSecs).toBeUndefined();
    expect(absent.nudge.progressRate).toBeUndefined();
    expect(absent.passesConsidered).toBeUndefined();
    expect(absent.unchanged).toBeNull();
    expect(absent.series).toBeNull();
    expect(absent.latestUnknown).toBeUndefined();
  });

  it("treats a null COUNT as unknown, never as a zero", () => {
    const v = readFlowBody({ ok: true, nudge: { nudged: null } })!;
    expect(v.nudge.nudged).toBeUndefined();
  });

  it("keeps a coord that sends no absent_unproven apart from a real zero", () => {
    const read = (ttc: object) =>
      readFlowBody({ ok: true, time_to_close: ttc })!.timeToClose
        .absentUnproven;
    expect(read({ count: 0, absent_unproven: 49 })).toBe(49);
    expect(read({ count: 0, absent_unproven: 0 })).toBe(0);
    expect(read({ count: 0 })).toBeUndefined();
    expect(read({ count: 0, absent_unproven: null })).toBeUndefined();
  });

  it("reads a missing closed_by kind as zero only when the rest add up", () => {
    const complete = readFlowBody({
      ok: true,
      time_to_close: { count: 3, closed_by: { triage: 3 } },
    })!;
    expect(complete.timeToClose.byTriage).toBe(3);
    expect(complete.timeToClose.byAbsent).toBe(0);

    const short = readFlowBody({
      ok: true,
      time_to_close: { count: 5, closed_by: { triage: 3 } },
    })!;
    expect(short.timeToClose.byAbsent).toBeUndefined();

    // A kind that is PRESENT but unreadable is unknown even when the other
    // kind already adds up to the count.
    for (const unreadable of [null, "0"]) {
      const v = readFlowBody({
        ok: true,
        time_to_close: {
          count: 4,
          closed_by: { triage: unreadable, absent: 4 },
        },
      })!;
      expect(v.timeToClose.byTriage).toBeUndefined();
      expect(v.timeToClose.byAbsent).toBe(4);
    }
  });

  it("picks the most recent pass's unknown share whatever the list order", () => {
    expect(readFlowBody(FULL_FLOW)!.latestUnknown?.passId).toBe("p-new");
    expect(
      readFlowBody({
        ...FULL_FLOW,
        unknown_share: [...FULL_FLOW.unknown_share].reverse(),
      })!.latestUnknown?.passId
    ).toBe("p-new");
    expect(
      readFlowBody({ ok: true, unknown_share: [] })!.latestUnknown
    ).toBeNull();
  });

  it("reads the verdict series as UNKNOWN when any pass or count cannot be read", () => {
    const good = {
      pass_id: "p1",
      started_at: "2026-10-23T20:00:00Z",
      histogram: { BUSY: 1 },
    };
    for (const bad of [
      "garbage",
      { ...good, pass_id: null },
      { ...good, histogram: "x" },
      { ...good, histogram: { BUSY: "33" } },
      { ...good, histogram: { BUSY: Number.NaN } },
    ]) {
      expect(
        readFlowBody({ ok: true, verdict_series: [good, bad] })!.series
      ).toBeNull();
    }
    expect(
      readFlowBody({ ok: true, verdict_series: [good] })!.series
    ).toHaveLength(1);
  });

  it("reads an absent or unreadable reason list as an unreadable row", () => {
    const row = FULL_FLOW.unchanged[0]!;
    for (const reason_codes of [undefined, "x", ["a", 1]]) {
      expect(
        readFlowBody({ ok: true, unchanged: [{ ...row, reason_codes }] })!
          .unchanged
      ).toBeNull();
    }
    expect(
      readFlowBody({ ok: true, unchanged: [{ ...row, reason_codes: [] }] })!
        .unchanged![0]!.reason_codes
    ).toEqual([]);
  });

  it("sorts the verdict series oldest first", () => {
    expect(readFlowBody(FULL_FLOW)!.series!.map((p) => p.passId)).toEqual([
      "p-old",
      "p-filtered",
      "p-new",
    ]);
  });

  it("reads the unchanged list as UNKNOWN when any row cannot be read", () => {
    // Dropping the bad row would shrink the list toward the empty all-clear.
    for (const bad of [{ key: "k" }, null, "garbage"]) {
      const v = readFlowBody({
        ok: true,
        unchanged: [bad, FULL_FLOW.unchanged[0]],
      })!;
      expect(v.unchanged).toBeNull();
    }
    expect(
      readFlowBody({ ok: true, unchanged: [FULL_FLOW.unchanged[0]] })!.unchanged
    ).toHaveLength(1);
  });

  it("is never green when an unreadable row was the only stuck session", () => {
    const h = health(
      readFlowBody({
        ...FULL_FLOW,
        full_passes_by_runner: RUNNERS_ALL_COVERED,
        unchanged: [{ ...FULL_FLOW.unchanged[0], terminal_id: null }],
      })
    );
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("Some of the records could not be read.");
  });

  it("keeps a session without a look apart from a look it cannot read", () => {
    const look = {
      intervention_id: "i",
      stop_class: "B",
      verb: "leave",
      mode: "shadow",
      executed: null,
      outcome: null,
      observed_at: "2026-10-23T19:00:00Z",
    };
    const parsed = (last_intervention: unknown) =>
      readFlowBody({
        ...FULL_FLOW,
        unchanged: [{ ...FULL_FLOW.unchanged[0], last_intervention }],
      })?.unchanged?.[0]?.last_intervention;
    expect(parsed(look)).toEqual(look);
    expect(parsed(null)).toBeNull();
    expect(parsed(undefined)).toBeUndefined();
    expect(parsed({ stop_class: "A" })).toBeUndefined();
    expect(parsed("A")).toBeUndefined();
  });
});

describe("latest unknown share", () => {
  const entry = {
    pass_id: "p1",
    started_at: "2026-10-23T20:00:00Z",
    rows: 40,
    unknown_rows: 2,
  };

  it("keeps an absent or non-number share UNKNOWN, never 'no data'", () => {
    for (const share of [undefined, "5%", Number.NaN]) {
      const v = readFlowBody({
        ok: true,
        unknown_share: [{ ...entry, share }],
      })!;
      expect(v.latestUnknown?.share).toBeUndefined();
    }
    const nulled = readFlowBody({
      ok: true,
      unknown_share: [{ ...entry, share: null }],
    })!;
    expect(nulled.latestUnknown?.share).toBeNull();
  });

  it("is unknown when entries arrived and none could be read", () => {
    const v = readFlowBody({
      ok: true,
      unknown_share: [{ pass_id: "p1" }, "garbage", { ...entry, rows: "40" }],
    })!;
    expect(v.latestUnknown).toBeUndefined();
  });

  it("is unknown when any entry is unreadable, even beside readable ones", () => {
    // The unreadable entry may be the newest pass; reporting the older one
    // as "latest" would be a stale number under a present-tense label.
    const v = readFlowBody({
      ok: true,
      unknown_share: [entry, { ...entry, pass_id: "p2", rows: "40" }],
    })!;
    expect(v.latestUnknown).toBeUndefined();
  });

  it("is unknown when an entry's start time cannot be parsed", () => {
    for (const order of [0, 1]) {
      const list = [entry, { ...entry, pass_id: "p2", started_at: "soon" }];
      const v = readFlowBody({
        ok: true,
        unknown_share: order ? list.reverse() : list,
      })!;
      expect(v.latestUnknown).toBeUndefined();
    }
    expect(
      readFlowBody({
        ok: true,
        verdict_series: [
          { pass_id: "p1", started_at: "soon", histogram: { BUSY: 1 } },
        ],
      })!.series
    ).toBeNull();
  });

  it("is 'no pass' (null) only for an empty list", () => {
    expect(
      readFlowBody({ ok: true, unknown_share: [] })!.latestUnknown
    ).toBeNull();
  });
});

describe("pass scope and mode", () => {
  it("keeps an unrecognised scope or mode as null, never a default", () => {
    const v = readFlowBody({
      ok: true,
      verdict_series: [
        {
          pass_id: "p1",
          started_at: "2026-10-23T20:00:00Z",
          scope: "partial",
          mode: "dry-run",
          histogram: { BUSY: 1 },
        },
        {
          pass_id: "p2",
          started_at: "2026-10-23T21:00:00Z",
          scope: "filtered",
          mode: "act",
          histogram: { BUSY: 1 },
        },
        {
          pass_id: "p3",
          started_at: "2026-10-23T22:00:00Z",
          histogram: { BUSY: 1 },
        },
      ],
    })!;
    expect(v.series!.map((p) => [p.scope, p.mode])).toEqual([
      [null, null],
      ["filtered", "act"],
      [null, null],
    ]);
    const points = histogramPoints(v.series!);
    expect(scopeCounts(points)).toEqual({ filtered: 1, unknown: 2 });
    expect(scopeWords(points[0]!.scope)).toBe("not known which tabs");
    expect(modeWords(points[0]!.mode)).toBe("not known whether it acted");
    expect(scopeWords(points[1]!.scope)).toBe("some of the tabs");
    expect(modeWords(points[1]!.mode)).toBe("acted");
  });
});

describe("metric words", () => {
  it("tells a number, a known gap and a number that did not arrive apart", () => {
    const words = (m: number | null | undefined) =>
      metricWords(m, durationWords, "none closed");
    expect(words(5400)).toBe("1 hour and 30 minutes");
    expect(words(null)).toBe("not known: none closed");
    expect(words(undefined)).toBe("not known");
  });

  it("writes durations and percentages out", () => {
    expect(durationWords(42)).toBe("less than a minute");
    expect(durationWords(120)).toBe("2 minutes");
    expect(durationWords(3600)).toBe("1 hour");
    expect(durationWords(20000)).toBe("5 hours and 33 minutes");
    expect(durationWords(90000)).toBe("1 day and 1 hour");
    expect(durationWords(87208)).toBe("1 day");
    expect(percentWords(0)).toBe("0%");
    expect(percentWords(0.004)).toBe("less than 1%");
    expect(percentWords(0.4)).toBe("40%");
    expect(percentWords(0.996)).toBe("more than 99%");
    expect(percentWords(1)).toBe("100%");
  });
});

describe("deriveFlowHealth", () => {
  const view = readFlowBody(FULL_FLOW)!;
  const nothingTheSame = (body: Record<string, unknown>) =>
    readFlowBody({ ...FULL_FLOW, unchanged: [], ...body })!;

  it("tells reading apart from not known before any answer", () => {
    expect(health(null).headline).toBe("Reading the records…");
    const h = health(null, { error: "No connection to the server." });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("Not known: the records could not be read.");
    expect(h.detail).toBe("No connection to the server.");
    expect(badges(h)).toEqual([]);
  });

  it("says from when it is after a failed refresh, and is not green", () => {
    const until = new Date(2026, 9, 24, 14, 2).toISOString();
    const old = { ...view, unchanged: [], until };
    const error = "Coord could not be reached.";
    const h = health(old, { error });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe(
      "The last refresh failed: this is how it stood at 14:02."
    );
    expect(h.detail).toBe(error);
    expect(health({ ...old, until: null }, { error }).headline).toBe(
      "The last refresh failed: this is how it stood before."
    );
  });

  it("does not take a time without a round for good news", () => {
    const h = health(
      { ...view, passesConsidered: 0, unchanged: [] },
      { hours: 24 }
    );
    expect(h.level).toBe("amber");
    expect(h.headline).toBe("No round in the last 24 hours.");
  });

  it("counts the sessions that stayed the same", () => {
    const h = health({ ...view, censusPassesConsidered: 1 });
    expect(h.level).toBe("amber");
    expect(h.headline).toBe(
      "2 sessions have stayed the same in the last 3 rounds."
    );
    expect(badges(h)).toEqual([
      "rounds 3",
      "over all open tabs 2",
      "complete 1",
      "unchanged 2",
    ]);
    const one = health({ ...view, unchanged: view.unchanged!.slice(1) });
    expect(one.headline).toBe(
      "1 session has stayed the same in the last 3 rounds."
    );
    expect(one.detail).toBe(
      "Each round found it in the same state, for the same reasons."
    );
  });

  it.each([true, undefined])(
    "says at least over a list whose cut is %s",
    (unchangedTruncated) => {
      const h = health({ ...view, unchangedTruncated });
      expect(h.headline).toMatch(/^At least 2 sessions have stayed/);
      expect(badges(h)).toContain("unchanged at least 2");
    }
  );

  it("is green only when every runner had enough rounds", () => {
    const h = health(
      nothingTheSame({ full_passes_by_runner: RUNNERS_ALL_COVERED })
    );
    expect(h.level).toBe("green");
    expect(h.headline).toBe(
      "No session has stayed the same in the last 3 rounds."
    );
    expect(h.detail).toBe("3 rounds in the last 7 days.");
  });

  it("is amber over a read that was cut, or may have been", () => {
    for (const [truncated, headline] of [
      [true, "Only the newest rounds could be read."],
      [undefined, "It is not known whether all rounds were read."],
    ] as const) {
      const h = health(
        // Every runner is covered, so ONLY the cut can hold green back.
        nothingTheSame({
          full_passes_by_runner: RUNNERS_ALL_COVERED,
          truncated,
        })
      );
      expect(h.level).toBe("amber");
      expect(h.headline).toBe(headline);
    }
  });

  it.each([
    [
      "two runners with 2 full passes each (a tenant total of 4)",
      { full_passes_considered: 4, full_passes_by_runner: RUNNERS_TWO_SHORT },
      "2 of 2 runners had fewer than 3 rounds over all open tabs.",
    ],
    [
      "a list that was cut",
      { unchanged_truncated: true },
      "The list was cut short.",
    ],
    [
      "a list that may have been cut",
      { unchanged_truncated: undefined },
      "It is not known whether the list is complete.",
    ],
    [
      "absent per-runner counts, however many passes there were",
      { full_passes_considered: 100, full_passes_by_runner: undefined },
      "It is not known how many rounds each runner had.",
    ],
    [
      "per-runner counts of which one cannot be read",
      {
        full_passes_by_runner: [RUNNERS_ALL_COVERED[0], { runner_port: 9877 }],
      },
      "It is not known how many rounds each runner had.",
    ],
    [
      "no runner at all",
      { full_passes_by_runner: [] },
      "No runner had a round in the last 7 days.",
    ],
  ])("does not read an empty list as good news over %s", (_name, body, gap) => {
    const v = nothingTheSame({
      full_passes_by_runner: RUNNERS_ALL_COVERED,
      ...body,
    });
    const h = health(v);
    expect(h.level).toBe("amber");
    expect(h.headline).toBe(
      "It is not known whether a session has stayed the same."
    );
    expect(h.detail).toBe(gap);
    // The list's own sentence reads the same answer, so they cannot disagree.
    expect(emptyListWords(v, false, 168)).toEqual({
      id: "not-confirmed",
      words: `None is listed, but that does not mean that there is none. ${gap}`,
    });
  });

  it("does not call an empty list good news while the rounds are not counted", () => {
    const v = nothingTheSame({
      full_passes_by_runner: RUNNERS_ALL_COVERED,
      passes_considered: undefined,
    });
    expect(emptyListWords(v, false, 168).words).toContain(
      "It is not known how many rounds were read."
    );
  });

  it("uses the threshold coord applied, else the one the page sent", () => {
    const strict = readFlowBody({
      ...FULL_FLOW,
      full_passes_by_runner: RUNNERS_ALL_COVERED,
      params: { unchanged_min_passes: 4, nudge_window_passes: 3 },
    })!;
    expect(strict.unchangedMinPasses).toBe(4);
    expect(unchangedGap(strict, 168)).toBe(
      "1 of 2 runners had fewer than 4 rounds over all open tabs."
    );
    for (const params of [undefined, {}, { unchanged_min_passes: 0 }, "x"]) {
      expect(readFlowBody({ ...FULL_FLOW, params })!.unchangedMinPasses).toBe(
        UNCHANGED_MIN_PASSES
      );
    }
  });
});

describe("histogramPoints", () => {
  it("folds unlisted verdicts into 'other' and keeps the full breakdown", () => {
    const [newest] = histogramPoints(readFlowBody(FULL_FLOW)!.series!).slice(
      -1
    );
    expect(newest!.counts).toEqual({
      BUSY: 33,
      STOPPED: 3,
      FINISHED: 0,
      other: 2,
      UNKNOWN: 2,
    });
    expect(newest!.total).toBe(40);
    expect(newest!.topSeries).toBe("UNKNOWN");
    expect(newest!.breakdown).toEqual([
      ["counted as working", 33],
      ["stopped", 3],
      ["could not be read", 2],
      ["stopped by the usage limit", 2],
    ]);
  });

  it("gives an empty pass a zero total, not a missing bar", () => {
    const [only] = histogramPoints(readFlowBody(NULL_FLOW)!.series!);
    expect(only!.total).toBe(0);
    expect(only!.topSeries).toBeNull();
    expect(only!.breakdown).toEqual([]);
  });
});

describe("topSeries", () => {
  it("is the topmost NON-ZERO segment, whichever verdict it is", () => {
    const [p] = histogramPoints([
      {
        passId: "p",
        startedAt: "2026-10-23T20:00:00Z",
        scope: "full",
        mode: "report",
        histogram: { BUSY: 4, STOPPED: 1 },
      },
    ]);
    expect(p!.topSeries).toBe("STOPPED");
  });
});

describe("insetSegment", () => {
  it("never insets the top segment, so the bar's total stays true", () => {
    expect(insetSegment(10, 20, true)).toEqual({ y: 10, height: 20 });
  });

  it("gives a lower segment's top edge to the gap", () => {
    expect(insetSegment(10, 20, false)).toEqual({
      y: 10 + SEGMENT_GAP_PX,
      height: 20 - SEGMENT_GAP_PX,
    });
  });

  it("keeps a thin lower segment at least 1px tall, never inflating one", () => {
    expect(insetSegment(10, 2, false)).toEqual({ y: 11, height: 1 });
    expect(insetSegment(10, 1.5, false)).toEqual({ y: 10.5, height: 1 });
    expect(insetSegment(10, 0.6, false)).toEqual({ y: 10, height: 0.6 });
    expect(insetSegment(10, 0, false)).toEqual({ y: 10, height: 0 });
  });
});

describe("countWords", () => {
  it("says a whole list's length plainly", () => {
    expect(countWords(3, false)).toBe("3");
    expect(countWords(0, false)).toBe("0");
  });

  it("spells a cut list as a floor, and a floor of 0 as no number", () => {
    expect(countWords(3, true)).toBe("at least 3");
    expect(countWords(0, true)).toBe("not known");
  });
});

describe("judgmentHref", () => {
  const base: FlowUnchangedSession = {
    key: "s",
    claude_session_id: "s",
    terminal_id: "t",
    session_name: null,
    verdict: "STOPPED",
    reason_codes: [],
    consecutive_full_passes: 3,
    first_seen_at: "2026-10-23T08:00:00Z",
    last_seen_at: "2026-10-23T20:00:00Z",
  };
  const judged = {
    intervention_id: "id with/slash",
    stop_class: "B",
    verb: "leave",
    mode: "shadow",
    executed: null,
    outcome: null,
    observed_at: "2026-10-23T19:00:00Z",
  };

  it("opens a recorded judgment on the Activity page, with its id encoded", () => {
    expect(judgmentHref({ ...base, last_intervention: judged })).toBe(
      "/admin/coord/overlord?decision=id+with%2Fslash&session=s"
    );
  });

  it("offers no link when there is no judgment to open", () => {
    expect(judgmentHref({ ...base, last_intervention: null })).toBeNull();
    expect(judgmentHref({ ...base, last_intervention: undefined })).toBeNull();
    expect(judgmentHref(base)).toBeNull();
    expect(
      judgmentHref({
        ...base,
        claude_session_id: null,
        last_intervention: judged,
      })
    ).toBeNull();
  });
});
