import { describe, expect, it } from "vitest";
import {
  NOTHING_READ,
  deriveHomeStrip,
  parseProjectState,
  type DegradationView,
  type RepoGroup,
} from "@/components/admin/coord/coordHomeStatus";
import {
  groupDegradations,
  handlingText,
  longestGapSentence,
  longestWithoutChange,
  noQuestionSentence,
  oldestOnset,
  operatorBadges,
  operatorHeadline,
  orderInitiative,
  orderRepositories,
  parseWaitingQuestions,
  repeatedCount,
  splitApprovalTitle,
  stripShortLine,
} from "./homeTriage";

describe("splitApprovalTitle", () => {
  it("puts the ask first and keeps the plan and phase", () => {
    expect(
      splitApprovalTitle(
        "Plan `2026-07-08-x` — phase `O1 callback` — operator approval: `Add the URL. Keep 'OAuth' on.`"
      )
    ).toEqual({
      ask: "Add the URL. Keep 'OAuth' on.",
      subject: "plan 2026-07-08-x, phase O1 callback",
    });
  });

  it("reads a plan without a phase, another anchor, and a cut title", () => {
    expect(
      splitApprovalTitle("plan: 2026-06-05-y — operator approval: `ARM it?")
    ).toEqual({ ask: "ARM it?", subject: "plan 2026-06-05-y" });
    expect(
      splitApprovalTitle("file_glob: a/b.yml — operator approval: `Widen it`")
    ).toEqual({ ask: "Widen it", subject: "file_glob: a/b.yml" });
  });

  it("leaves any other title, and one with nothing asked, as served", () => {
    expect(splitApprovalTitle("Ship it?")).toBeNull();
    expect(splitApprovalTitle("Plan `x` — operator approval: ``")).toBeNull();
  });
});

const id = (n: number) =>
  `${n.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`;
const owed = (n: number) => ({
  question_id: `r${n}`,
  question: `finished session ${id(n)} still owes gate ${id(n + 99)} (unit:${n})`,
  created_at: `2027-01-01T0${n}:00:00Z`,
  context: JSON.stringify({
    source: "coord.alerts",
    kind: "session_obligation_unresolved",
  }),
});
const gap = {
  question_id: "gap",
  question: "POLICY_GAP: no clause covers this",
  context: 'POLICY_GAP {"policy_gap":{"category":"testing"}}',
};

describe("parseWaitingQuestions", () => {
  it("keeps written questions newest first and counts repeated reports", () => {
    const q = parseWaitingQuestions({
      total: 6,
      questions: [
        owed(1),
        { question_id: "a", question: "Older?", created_at: "2026-12-01" },
        owed(2),
        { question_id: "b", question: "Newer?", created_at: "2026-12-31" },
        owed(3),
        gap,
      ],
    });
    expect(q?.single.map((x) => x.id)).toEqual(["b", "a"]);
    expect(q?.gaps).toBe(1);
    expect(q?.repeated).toEqual([
      { title: "Work that finished sessions left behind", count: 3 },
    ]);
    expect(q && repeatedCount(q)).toBe(3);
    expect(q?.total).toBe(6);
  });

  it("lists questions that only look alike: each is somebody's own", () => {
    const q = parseWaitingQuestions({
      questions: ["12", "13", "14"].map((n) => ({
        question_id: n,
        question: `May I merge PR ${n} (now)?`,
      })),
    });
    expect(q?.single).toHaveLength(3);
    expect(q?.repeated).toEqual([]);
  });

  it("says none wait only when coord's answer says so", () => {
    const say = (body: unknown, counted: number | null = 0) => {
      const q = parseWaitingQuestions(body);
      return q && noQuestionSentence(q, counted);
    };
    const none = "No agent question is waiting.";
    expect(say({ questions: [], total: 0 })).toBe(none);
    expect(say({ questions: [] })).toBe(none);
    expect(say({ questions: [gap], total: 1 }, 1)).toBe(
      "Only policy gaps are waiting."
    );
    expect(say({ questions: [gap, owed(1)], total: 2 }, 2)).toBe(
      "Only policy gaps and automatic reports are waiting."
    );
    expect(say({ questions: [owed(1)], total: 1 })).toBe(
      "Only automatic reports are waiting."
    );
    const empty = parseWaitingQuestions({ questions: [], total: 0 });
    expect(empty && noQuestionSentence(empty, 0, true)).toMatch(
      /^No question could/
    );
    // Four came after an empty read.
    expect(say({ questions: [], total: 0 }, 4)).toMatch(/^No question could/);
    // Coord gave no figure to trust.
    expect(say({ questions: [], total: 0 }, null)).toMatch(
      /^No question could/
    );
    for (const body of [
      { questions: [], total: 5 },
      { questions: [{ question: "no id" }], total: 1 },
      { questions: [owed(1)] },
    ]) {
      expect(say(body)).toMatch(/^No question could be listed here/);
    }
  });

  it("is no reading, never an empty queue, for a body without a list", () => {
    expect(parseWaitingQuestions({ error: "x" })).toBeNull();
    expect(parseWaitingQuestions(null)).toBeNull();
  });
});

function deg(
  n: number,
  headline: string | null,
  rem: DegradationView["autoRemediation"],
  onset: string | null = null
): DegradationView {
  return {
    id: `d${n}`,
    plane: "build_capacity",
    subjectKind: "device",
    subjectName: `box-${n}`,
    subjectId: null,
    headline,
    onsetObservedAt: onset,
    lastSeenAt: null,
    ageSecs: null,
    autoRemediation: rem,
    drill: null,
    declared: false,
    resolvedAt: null,
    durationSecs: null,
  };
}
const BOUND = { bound: true, response: "agent:x" };
const OPERATOR = { bound: false, response: "operator:page" };

describe("groupDegradations", () => {
  it("groups three or more alike, and puts what waits on a person first", () => {
    const groups = groupDegradations([
      deg(1, "offline", BOUND),
      deg(2, "pair", BOUND),
      deg(3, "offline", null),
      deg(4, "pair", BOUND),
      deg(5, "offline", BOUND),
      deg(6, "stuck", OPERATOR),
      deg(7, null, BOUND),
      deg(8, null, BOUND),
      deg(9, null, BOUND),
    ]);
    expect(groups.map((g) => g.rows.map((r) => r.id))).toEqual([
      ["d6"],
      ["d1", "d3", "d5"],
      ["d2"],
      ["d4"],
      ["d7"],
      ["d8"],
      ["d9"],
    ]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });

  it("counts a handling coord did not say as not known, never as nobody", () => {
    expect(handlingText([deg(1, "x", null), deg(2, "x", BOUND)])).toBe(
      "1 not known who handles it, 1 handled by an agent"
    );
    expect(handlingText([deg(1, "x", OPERATOR)])).toBe("waiting on you");
  });

  it("takes the oldest known start, and none when none was served", () => {
    expect(
      oldestOnset([
        deg(1, "x", null, "2026-12-02T00:00:00Z"),
        deg(2, "x", null),
        deg(3, "x", null, "2026-12-01T00:00:00Z"),
      ])
    ).toBe("2026-12-01T00:00:00Z");
    expect(oldestOnset([deg(1, "x", null)])).toBeNull();
  });
});

const unit = (slug: string, ageSecs: number | null) => ({
  slug,
  title: null,
  firstInProgressAt: null,
  lastRecordedChangeAt: null,
  ageSecs,
  ageBasis: null,
});
const repo = (
  key: string,
  stalled: number | null,
  in_flight: number,
  units: ReturnType<typeof unit>[] = []
) =>
  ({
    key,
    classes: { stalled, in_flight },
    named: { stalled: { units, omitted: 0 }, waitingOnGate: null },
  }) as unknown as RepoGroup;

describe("work by state", () => {
  it("orders by what stands still, then what moves; unknown is not last", () => {
    expect(
      orderRepositories([
        repo("quiet", 0, 0),
        repo("busy", 0, 9),
        repo("stuck", 4, 0),
        repo("unknown", null, 0),
      ]).map((g) => g.key)
    ).toEqual(["unknown", "stuck", "busy", "quiet"]);
  });

  it("lists each unit once, longest first, an unknown age last", () => {
    expect(
      longestWithoutChange([
        repo("a", 2, 0, [unit("x", 5), unit("y", null)]),
        repo("b", 2, 0, [unit("x", 5), unit("z", 9)]),
      ]).map((u) => u.slug)
    ).toEqual(["z", "x", "y"]);
  });

  it("says what the longest list cannot rank", () => {
    const a = repo("a", 1, 0, [unit("x", 5)]);
    expect(longestGapSentence([a], 1)).toBeNull();
    const cut = repo("b", 4, 0, [unit("y", null)]);
    cut.named.stalled = { units: [unit("y", null)], omitted: 3 };
    // Counted, neither named nor said to be left out.
    expect(longestGapSentence([repo("d", 10, 0, [unit("x", 5)])], null)).toBe(
      "Not ranked here: up to 9 more that coord did not name."
    );
    // Two repositories, the same units: coord's own total bounds them.
    const twice = ["e", "f"].map((k) => repo(k, 10, 0, [unit("x", 5)]));
    expect(longestGapSentence(twice, 10)).toBe(
      "Not ranked here: up to 9 more that coord did not name."
    );
    // More in total than the repositories account for: the total's figure.
    expect(longestGapSentence([a], 20)).toBe(
      "Not ranked here: up to 19 more that coord did not name."
    );
    expect(longestGapSentence(twice, 0)).toBe(
      "Not ranked here: up to 18 more that coord did not name."
    );
    const unread = repo("c", 2, 0);
    unread.named.stalled = null;
    expect(longestGapSentence([a, cut, unread], null)).toBe(
      "Not ranked here: up to 3 more that coord did not name, an unknown number in 1 repository with no full list, 1 whose age is not known."
    );
  });

  it("puts initiative items with work first", () => {
    const item = (key: string, total: number, inFlight: number) => ({
      key,
      text: key,
      units: { total, inFlight, shipped: 0 },
    });
    expect(
      orderInitiative([
        item("none", 0, 0),
        item("some", 3, 0),
        item("now", 2, 2),
      ]).map((i) => i.key)
    ).toEqual(["now", "some", "none"]);
  });
});

describe("the operator's strip", () => {
  const view = parseProjectState({
    needs_me: {
      state: "read",
      total: 7,
      omitted: 7,
      items: [],
      by_domain: { operator_gate: 2, unclassified: 5 },
    },
    degradations: {
      state: "stale",
      headline: "degraded",
      open: [{ id: "a", headline: "x", declared: false }],
    },
    on_track: {
      state: "read",
      totals: { row_count: 9, classes: { in_flight: 3, stalled: 4 } },
      groups: [],
    },
    correctness: { state: "unknown" },
    does_not_know: [
      { source: "s1", state: "read" },
      { source: "s2", state: "stale" },
    ],
  });
  if (view === null) throw new Error("the fixture is not a project state");
  const strip = deriveHomeStrip(view);
  const three = parseWaitingQuestions({
    total: 4,
    questions: [
      owed(1),
      owed(2),
      owed(3),
      { question_id: "a", question: "Really?" },
    ],
  });

  it("says once, short, what is not fully read", () => {
    expect(stripShortLine(view, strip)).toBe(
      "Degraded: not known who handles it. Not fully read: 1 of 2 sources, the degradations list, correctness."
    );
    expect(stripShortLine(null, strip)).toBeNull();
    expect(stripShortLine(view, { ...strip, detail: "Short." })).toBeNull();
    // No list of decisions: the strip's own sentences stay in sight.
    expect(stripShortLine(NOTHING_READ, strip)).toBeNull();
  });

  it("says at least N for a real but incomplete list", () => {
    const labels = operatorBadges(view, strip, true).map((b) => b.label);
    expect(labels).toEqual([
      "degraded at least 1",
      "in flight 3",
      "4 units with no change in 14 days",
      "machines not healthy –",
    ]);
    expect(operatorBadges(null, strip, true)).toBe(strip.badges);
  });

  it("splits out the automatic reports only when the whole queue was read", () => {
    const split = { approvals: 2, questions: 4 };
    expect(operatorHeadline(strip, split, three, false)).toBe(
      "6 waiting on you — 1 agent question, 2 approvals, 3 automatic reports"
    );
    expect(
      operatorHeadline(
        strip,
        { approvals: 1, questions: 1 },
        parseWaitingQuestions({ questions: [gap], total: 1 }),
        false
      )
    ).toBe("2 waiting on you — 0 agent questions, 1 policy gap, 1 approval");
    for (const headline of [
      operatorHeadline(strip, split, three, true),
      operatorHeadline(strip, null, three, false),
      operatorHeadline(strip, split, null, false),
      operatorHeadline(
        strip,
        split,
        three && { ...three, whole: false },
        false
      ),
      operatorHeadline(strip, { approvals: 2, questions: 1 }, three, false),
    ]) {
      expect(headline).toBe(
        "7 decisions need you — 2 approvals, 5 questions, policy gaps and reports"
      );
    }
  });
});
