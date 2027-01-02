import { describe, expect, it } from "vitest";
import { PLAN_LISTS, PLAN_LIST_WORDS, planListOf } from "./planLists";
import { oldestStopped } from "./oldestStopped";
import {
  stoppedStrip,
  type Sentence,
  type StoppedReading,
} from "./stoppedStrip";
import { daysAgo, listOf, row } from "./testData";
import type { PlansProgressAnswer } from "./types";

const textOf = (s: Sentence) =>
  s.map((p) => (typeof p === "string" ? p : p.text)).join("");
const linksOf = (s: Sentence) =>
  s.flatMap((p) => (typeof p === "string" ? [] : [[p.text, p.href]]));

const counted = (
  needs_operator: number | null,
  stopped: number | null,
  more: Partial<PlansProgressAnswer> = {}
): StoppedReading => ({
  kind: "read",
  answer: listOf("stopped", [], {
    counts: { stopped, ends_without_restart: 0, needs_operator },
    total: 0,
    ...more,
  }),
});

describe("the coloured line of the stopped plans", () => {
  it.each<[number | null, number, string, string]>([
    [
      3,
      597,
      "red",
      "3 plans wait for you. 597 have stopped, and nothing is set to start them.",
    ],
    [
      1,
      1,
      "red",
      "1 plan waits for you. 1 has stopped, and nothing is set to start it.",
    ],
    [
      0,
      597,
      "red",
      "No plan waits for you. 597 have stopped, and nothing is set to start them.",
    ],
    [3, 0, "red", "3 plans wait for you. None has stopped."],
    [0, 0, "neutral", "No plan waits for you, and none has stopped."],
    [
      null,
      597,
      "red",
      "How many plans wait for you is not known. 597 have stopped, and nothing is set to start them.",
    ],
    [
      null,
      0,
      "amber",
      "How many plans wait for you is not known. None has stopped.",
    ],
  ])("%s wait for him and %s stopped", (needs, stopped, level, words) => {
    const strip = stoppedStrip(counted(needs, stopped));
    expect(strip.level).toBe(level);
    expect(textOf(strip.headline)).toBe(words);
  });

  it.each<[number, number, number, string, string, string]>([
    [
      3,
      597,
      4,
      "red",
      "3 plans wait for you. At least 597 have stopped, and nothing is set to start them.",
      "4 more plans may have stopped: whether a pull request of them is open is not known.",
    ],
    [
      0,
      1,
      1,
      "red",
      "No plan waits for you. At least 1 has stopped, and nothing is set to start it.",
      "1 more plan may have stopped: whether a pull request of it is open is not known.",
    ],
    [
      0,
      0,
      2,
      "amber",
      "No plan waits for you. Whether any has stopped is not known.",
      "2 plans may have stopped: whether a pull request of them is open is not known.",
    ],
    [
      3,
      0,
      1,
      "red",
      "3 plans wait for you. Whether any has stopped is not known.",
      "1 plan may have stopped: whether a pull request of it is open is not known.",
    ],
  ])(
    "%s wait for the operator, %s stopped and %s may have",
    (needs, stopped, left_out, level, words, more) => {
      const strip = stoppedStrip(counted(needs, stopped, { left_out }));
      expect(strip.level).toBe(level);
      expect(textOf(strip.headline)).toBe(words);
      expect(strip.detail.map(textOf)).toContain(more);
    }
  );

  it("opens the list behind each of its numbers", () => {
    expect(linksOf(stoppedStrip(counted(3, 597)).headline)).toEqual([
      ["3 plans", "/admin/coord/subprojects?show=needs_you"],
      ["597", "/admin/coord/subprojects?show=stopped"],
    ]);
  });

  it("is grey while it is read, and shows no number", () => {
    expect(stoppedStrip({ kind: "reading" })).toEqual({
      level: "neutral",
      headline: ["Reading which plans have stopped…"],
      detail: [],
    });
  });

  it("does not take a list that was not read for an empty one", () => {
    const strip = stoppedStrip({ kind: "not_read" });
    expect(strip.level).toBe("amber");
    expect(textOf(strip.headline)).toBe(
      "How many plans have stopped is not known: the list could not be read."
    );
  });
});

describe("what it says beside an answer that is missing or old", () => {
  it.each<[StoppedReading, string]>([
    [{ kind: "reading" }, "Reading which plans have stopped…"],
    [
      { kind: "not_read" },
      "How many plans have stopped is not known: the list could not be read.",
    ],
  ])("names the plans that wait for the operator (%o)", (reading, rest) => {
    const strip = stoppedStrip(reading, 5);
    expect(strip.level).toBe("red");
    expect(textOf(strip.headline)).toBe(`5 plans wait for you. ${rest}`);
  });

  it("is not calm on an old answer, nor beside a list that was not read", () => {
    const calm = counted(0, 0);
    expect(stoppedStrip(calm, 0).level).toBe("neutral");
    expect(stoppedStrip(calm, 0, { old: true }).level).toBe("amber");
    const strip = stoppedStrip(calm, 0, { unread: true });
    expect(strip.level).toBe("amber");
    expect(strip.detail.map(textOf)).toEqual([
      "A list on this page could not be read.",
    ]);
    expect(stoppedStrip({ kind: "reading" }, 0, { unread: true }).level).toBe(
      "neutral"
    );
  });

  it("says how many of the stopped plans a session is on", () => {
    const answer = listOf("stopped", [
      row({ slug: "a", working_now: true }),
      row({ slug: "b" }),
    ]);
    expect(stoppedStrip({ kind: "read", answer }).detail.map(textOf)).toContain(
      "A session is on 1 of them."
    );
  });

  it("gives its links a name that says where they lead", () => {
    const [, link] = stoppedStrip(counted(3, 597)).headline.filter(
      (p) => typeof p !== "string"
    );
    expect(link).toMatchObject({ text: "597", label: "597: Stopped" });
  });
});

describe("the small text under it", () => {
  const detailOf = (reading: StoppedReading) =>
    stoppedStrip(reading).detail.map(textOf);
  const plans = [
    row({ slug: "a", group: "only_needs_closing" }),
    row({ slug: "b", group: "one_phase_left", document_status: "shipped" }),
    row({ slug: "c", group: "could_not_read" }),
    row({ slug: "d", group: "could_not_read" }),
    row({ slug: "e", group: "one_phase_left" }),
  ];
  const answer = listOf("stopped", plans);

  it("says how many may be finished and how many were not read", () => {
    const strip = stoppedStrip({ kind: "read", answer });
    expect(strip.detail.map(textOf)).toEqual([
      "2 of them may need no more work: 1 only needs closing, and 1 says in its own text that it is finished or replaced.",
      "What 2 of them are missing could not be read.",
    ]);
    expect(strip.detail.flatMap(linksOf)).toEqual([
      ["1 only needs closing", "/admin/coord/subprojects?show=needs_closing"],
      [
        "1 says in its own text that it is finished or replaced",
        "/admin/coord/subprojects?show=say_finished",
      ],
      ["2 of them", "/admin/coord/subprojects?show=could_not_read"],
    ]);
  });

  it.each<[number, number | null, string[]]>([
    [
      26,
      192,
      [
        "218 of them may need no more work: 26 only need closing, and 192 say in their own text that they are finished or replaced.",
      ],
    ],
    [26, 0, ["26 of them only need closing."]],
    [1, 0, ["1 of them only needs closing."]],
    [
      0,
      192,
      ["192 of them say in their own text that they are finished or replaced."],
    ],
    [0, 1, ["1 of them says in its own text that it is finished or replaced."]],
    [0, 0, []],
    [
      26,
      null,
      [
        "26 of them only need closing.",
        "Plans that say they are finished or replaced could not be told apart.",
      ],
    ],
    [
      0,
      null,
      ["Plans that say they are finished or replaced could not be told apart."],
    ],
  ])("%s to close, %s say so", (closing, say, words) => {
    const some = (n: number, more: Parameters<typeof row>[0]) =>
      Array.from({ length: n }, (_, i) => row({ slug: `${i}`, ...more }));
    expect(
      detailOf({
        kind: "read",
        answer: listOf(
          "stopped",
          [
            ...some(closing, { group: "only_needs_closing" }),
            ...some(say ?? 0, { document_status: "shipped" }),
            row({ slug: "open" }),
          ],
          { document_status_read: say !== null }
        ),
      })
    ).toEqual(words);
  });

  it("says that coord is still reading, and that the numbers can change", () => {
    expect(
      detailOf({
        kind: "read",
        answer: listOf("stopped", plans.slice(4), {
          progress_known: { plans: 40, known: 39, reading: true },
        }),
      })
    ).toEqual([
      "Coord is still reading how far 1 of them is. This page asks again every 30 seconds.",
    ]);
  });

  it("says how many plans the list leaves out", () => {
    const counts = { stopped: 7, ends_without_restart: 0, needs_operator: 0 };
    expect(
      detailOf({
        kind: "read",
        answer: listOf("stopped", plans.slice(4), { counts }),
      })
    ).toEqual(["The lists below leave out 6 of them."]);
  });

  it("is silent about plans when none has stopped", () => {
    expect(detailOf(counted(0, 0))).toEqual([]);
    expect(detailOf(counted(0, 0, { document_status_read: false }))).toEqual(
      []
    );
  });
});

describe("while coord does not serve the list", () => {
  const unit = (slug: string, more: Record<string, unknown> = {}) => ({
    slug,
    title: `Plan: ${slug}`,
    last_recorded_change_at: daysAgo(40),
    first_in_progress_at: daysAgo(60),
    age_secs: 1,
    ...more,
  });
  const group = (key: string, units: unknown[], omitted = 0) => ({
    key,
    kind: "repo",
    classes: {},
    named: { stalled: { units, omitted }, waiting_on_gate: null },
  });
  const state = (groups: unknown[], stalled: number | null = 523) => ({
    on_track: {
      state: "read",
      totals: { classes: { stalled } },
      groups,
    },
  });

  it("names the oldest of each repository once, the oldest first", () => {
    const found = oldestStopped(
      state([
        group("qontinui-coord", [
          unit("young", { last_recorded_change_at: daysAgo(20) }),
          unit("both"),
        ]),
        group("qontinui-web", [
          unit("both"),
          unit("never", {
            last_recorded_change_at: null,
            first_in_progress_at: null,
          }),
        ]),
      ])
    );
    expect(found).toEqual({
      total: 523,
      ofEach: 2,
      plans: [
        {
          slug: "both",
          title: "Both",
          repos: ["qontinui-coord", "qontinui-web"],
          changedAt: daysAgo(40),
        },
        {
          slug: "young",
          title: "Young",
          repos: ["qontinui-coord"],
          changedAt: daysAgo(20),
        },
        {
          slug: "never",
          title: "Never",
          repos: ["qontinui-web"],
          changedAt: null,
        },
      ],
    });
  });

  it("is not read when coord could not read it", () => {
    expect(oldestStopped(null)).toBeNull();
    expect(oldestStopped({ on_track: { state: "failed" } })).toBeNull();
    expect(oldestStopped(state([], null))).toBeNull();
  });

  it("says how many have stopped and where to look for the rest", () => {
    const oldest = { total: 523, ofEach: 5, plans: [] };
    const strip = stoppedStrip({ kind: "oldest", oldest });
    expect(strip.level).toBe("red");
    expect(textOf(strip.headline)).toBe(
      "523 plans have stopped, and nothing is set to start them."
    );
    expect(strip.detail.map(textOf)).toEqual([
      "How many plans wait for you is not known here. Look at Gates and Questions.",
    ]);
    expect(strip.detail.flatMap(linksOf)).toEqual([
      ["Gates", "/admin/coord/gates"],
      ["Questions", "/admin/coord/questions"],
    ]);
    expect(
      stoppedStrip({ kind: "oldest", oldest: { ...oldest, total: 0 } })
    ).toMatchObject({ level: "neutral", headline: ["No plan has stopped."] });
  });
});

describe("blocked plans that nothing starts", () => {
  const detailOf = (blocked: number) =>
    stoppedStrip(counted(2, 597, { left_out: 4 }), 2, { blocked }).detail.map(
      textOf
    );
  it("are named after what is said of the stopped ones", () => {
    expect(detailOf(0)).toHaveLength(2);
    expect(detailOf(19)).toEqual([
      ...detailOf(0),
      "19 plans are blocked, and nothing is set to start them.",
    ]);
    expect(detailOf(1).at(-1)).toBe(
      "1 plan is blocked, and nothing is set to start it."
    );
  });
});

describe("the lists of the page", () => {
  it("have a title and an address each", () => {
    expect(planListOf("one_left")).toBe("one_left");
    expect(planListOf("toString")).toBeNull();
    expect(planListOf(null)).toBeNull();
    for (const id of PLAN_LISTS) {
      expect(planListOf(id)).toBe(id);
      expect(PLAN_LIST_WORDS[id].title).not.toBe("");
    }
  });
});
