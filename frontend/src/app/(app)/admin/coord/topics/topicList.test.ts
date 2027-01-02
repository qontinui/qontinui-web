import { describe, expect, it } from "vitest";
import {
  blockerReach,
  needsYouBlockers,
  noneStuckText,
  oldestCheck,
  readableTitle,
  reasonLink,
  sortTopics,
  stuckMembers,
  topicReason,
} from "./topicList";
import type {
  TopicMember,
  TopicSummary,
} from "@/lib/api/operations/coordTopics";

function topic(over: Partial<TopicSummary>): TopicSummary {
  return {
    id: over.slug ?? "x",
    slug: "x",
    title: "X",
    summary: null,
    status: "active",
    parent_topic_id: null,
    headline: "stalled",
    top_reason: "S: gate `g` is late",
    subprojects_total: 1,
    subprojects_working: 0,
    unknown_members: 0,
    last_activity_at: null,
    last_rollup_as_of: "2027-01-02T00:00:00Z",
    ...over,
  };
}

describe("readableTitle", () => {
  it.each([
    ["merge-train-repair", "merge-train-repair", "Merge train repair"],
    ["ci-flakes", "ci-flakes", "CI flakes"],
    ["pr-carry", "pr-carry", "PR carry"],
    [
      "superseded-prs-left-open",
      "superseded-prs-left-open",
      "Superseded PRs left open",
    ],
    ["qontinui-runner", "qontinui-runner", "qontinui-runner"],
    ["merge-train", "Merge train", "Merge train"],
    ["land-first", "", "Land first"],
  ])("%s titled %j reads %j", (slug, title, want) => {
    expect(readableTitle({ slug, title })).toBe(want);
  });
});

describe("topicReason", () => {
  it("keeps the subproject and drops coord's read trouble", () => {
    const t = topic({
      top_reason:
        "Fix main: security job: gates could not be read: only the first 100 of 640 {json}: work_units could not be read: x",
    });
    expect(topicReason(t)).toEqual({
      text: "Held up by: Fix main: security job",
      subproject: "Fix main: security job",
    });
  });

  it("keeps a real reason whole", () => {
    expect(topicReason(topic({}))?.text).toBe("S: gate `g` is late");
  });

  it("words the states coord has no reason for", () => {
    const unknown = { headline: "unknown" };
    expect(
      topicReason(
        topic({
          ...unknown,
          top_reason: "2 of 3 member subproject(s) have no readable verdict",
        })
      )?.text
    ).toBe("2 of 3 confirmed could not be read");
    expect(topicReason(topic({ headline: null, top_reason: null }))?.text).toBe(
      "Not checked yet"
    );
    expect(
      topicReason(topic({ headline: "working", top_reason: null }))
    ).toBeNull();
  });
});

describe("sortTopics", () => {
  it("puts state first, then the widest hold-up, confirmed, and largest", () => {
    const wide = { headline: "needs_you", top_reason: "W: r" };
    const topics = [
      topic({ slug: "waiting", headline: "waiting", top_reason: null }),
      topic({ slug: "never", headline: null, top_reason: null }),
      topic({ slug: "stalled", subprojects_total: 999 }),
      topic({
        slug: "lone",
        headline: "needs_you",
        top_reason: "L: r",
        subprojects_total: 500,
      }),
      topic({
        slug: "wide-suggested",
        ...wide,
        status: "proposed",
        subprojects_total: 50,
      }),
      topic({ slug: "wide-small", ...wide, subprojects_total: 2 }),
      topic({ slug: "wide-large", ...wide, subprojects_total: 30 }),
    ];
    expect(sortTopics(topics, blockerReach(topics)).map((t) => t.slug)).toEqual(
      [
        "wide-large",
        "wide-small",
        "wide-suggested",
        "lone",
        "stalled",
        "never",
        "waiting",
      ]
    );
  });
});

it("the oldest check ignores topics never checked", () => {
  expect(
    oldestCheck([
      { last_rollup_as_of: "2027-01-02T00:10:00Z" },
      { last_rollup_as_of: null },
      { last_rollup_as_of: "2027-01-02T00:05:00Z" },
    ])
  ).toBe("2027-01-02T00:05:00Z");
  expect(oldestCheck([{ last_rollup_as_of: null }])).toBeNull();
});

it("a reason links to its first reference that opens somewhere", () => {
  expect(
    reasonLink([
      { type: "mystery", id: "1", label: "" },
      { type: "pr", id: "o/r#3", label: "" },
    ])
  ).toEqual({
    href: "https://github.com/o/r/pull/3",
    text: "Open the pull request",
    external: true,
    question: null,
  });
  expect(reasonLink([])).toBeNull();
});

it("one subproject is one hold-up though coord's read trouble changed", () => {
  const unread = (n: number) =>
    topic({
      headline: "needs_you",
      top_reason: `S: gates could not be read: only the first 25 of ${n}`,
    });
  expect([...blockerReach([unread(82), unread(83)]).values()]).toEqual([2]);
});

it("one subproject is one hold-up whatever the reason, a colon in its title too", () => {
  const held = (top_reason: string) =>
    topic({ headline: "needs_you", top_reason });
  const topics = [
    held("Plan: the gate: an operator question is waiting: which: a or b?"),
    held("Plan: the gate: gate `g` waits for your approval"),
    held("Plan: the door: session 1 has been idle since noon"),
    held("Other: something new"),
    held("Other: something else"),
  ];
  expect([...blockerReach(topics).values()]).toEqual([2, 1, 2]);
  expect(needsYouBlockers(topics)).toBe(3);
});

it("the subproject the row names comes first, with a real reason too", () => {
  const member = (id: string, title: string, headline: string) =>
    ({
      subproject_id: id,
      subproject_title: title,
      headline,
      state: "confirmed",
    }) as TopicMember;
  expect(
    stuckMembers(
      [
        member("b", "Beta", "stalled"),
        member("a", "Alpha: part 2", "stalled"),
        member("n", "Gamma", "needs_you"),
        member("w", "Delta", "working"),
      ],
      "stalled",
      "Alpha: part 2: gate `g` is late"
    ).map((m) => m.subproject_id)
  ).toEqual(["n", "a", "b"]);
});

it("a member nobody could read is never counted as not held up", () => {
  const member = (headline: string | null, state = "confirmed") =>
    ({ subproject_id: "x", headline, state }) as TopicMember;
  expect(
    noneStuckText([member("done"), member(null), member("odd")], true)
  ).toBe(
    "None of those that could be read is held up now; 2 could not be read."
  );
  expect(noneStuckText([member("done"), member(null, "proposed")], false)).toBe(
    "None of its subprojects is held up now."
  );
  expect(noneStuckText([member("stalled", "rejected")], true)).toBe(
    "It has no confirmed subproject."
  );
});
