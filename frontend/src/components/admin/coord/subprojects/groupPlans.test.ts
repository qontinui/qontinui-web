import { describe, expect, it } from "vitest";
import type { NamedPlans } from "@/components/admin/coord/plan-progress/planRows";
import {
  ask,
  daysAgo,
  NOW,
  row,
} from "@/components/admin/coord/plan-progress/testData";
import type { PlanRow } from "@/components/admin/coord/plan-progress/types";
import type { SubprojectDetailResponse } from "@/lib/api/operations/coordSubprojects";
import { namesOfPlans, readGroup, type PlansReading } from "./groupPlans";
import { because, gateOfGroup, group, member, unit } from "./testGroup";

const HIS = "2026-12-01-needs-him";
const WAITS = ["a", "b", "c", "d"].map((x) => `2026-12-0${2}-waits-${x}`);
const THEN_STOPS = "2026-12-03-waits-then-stops";
const SHIPPED = "2026-11-20-shipped";

const DONE: Partial<PlanRow> = {
  status: "shipped",
  class: "shipped",
  phases: {
    read_at: daysAgo(0),
    declared: 4,
    confirmed: 4,
    left_count: 0,
    left: [],
    partial: false,
  },
};

const ROWS: PlanRow[] = [
  row({ slug: SHIPPED, title: "Plan: Shipped", ...DONE }),
  ...WAITS.map((slug) =>
    row({
      slug,
      title: `Plan: ${slug}`,
      class: "waiting_on_gate",
      starts_next: true,
      waits_count: 1,
    })
  ),
  row({
    slug: THEN_STOPS,
    title: "Plan: Waits, then stops",
    class: "waiting_on_gate",
    waits_count: 1,
  }),
  row({
    slug: HIS,
    title: "Plan: Needs him",
    class: "waiting_on_gate",
    asks: [ask({ kind: "question", text: "Which one?", question_id: "q-1" })],
  }),
];

const units = (rows: readonly PlanRow[]) =>
  rows.map((r) =>
    unit(r.slug, { title: r.title, project_state_class: r.class })
  );

/** What coord's list by name answered for these plans. */
function named(
  rows: readonly PlanRow[],
  others: NamedPlans["plans"] = new Map(),
  more: Partial<NamedPlans> = {}
): NamedPlans {
  return {
    plans: new Map([
      ...rows.map((r) => [r.slug, { state: "read", row: r }] as const),
      ...others,
    ]),
    reading: false,
    served: true,
    ...more,
  };
}

const read = (
  detail: SubprojectDetailResponse,
  plans: PlansReading = "reading"
) => readGroup(detail, plans, NOW);
const seven = (more: Parameters<typeof group>[0] = {}) =>
  group({ work_units: units(ROWS), ...more });

describe("the name of a group", () => {
  it("is the one that a person gave it", () => {
    const given = seven({
      subproject: { title: "One lifecycle", title_source: "explicit" },
    });
    expect(read(given)).toMatchObject({
      title: "One lifecycle",
      alsoCalled: null,
    });
  });

  it("is the plan that its first session is named after, and how many more", () => {
    const stored = `${THEN_STOPS}: Phase 2, the scr…`;
    const named = seven({
      subproject: { title: stored },
      sessions: [member({ name: `${THEN_STOPS}: Phase 2, the script` })],
    });
    expect(read(named)).toMatchObject({
      title: "“Waits, then stops” and 6 more plans",
      alsoCalled: stored,
    });
  });

  it("is its oldest plan when its first session names none of them", () => {
    expect(read(seven()).title).toBe("“Shipped” and 6 more plans");
    const two = group({
      work_units: [
        unit("shepherd-a-pull-request", { title: "No date" }),
        unit(HIS, { title: "Plan: Needs him" }),
      ],
    });
    expect(read(two).title).toBe("“Needs him” and 1 more plan");
  });

  it("is the plan's own when it has one plan", () => {
    const one = group({
      work_units: [unit(HIS, { title: "Plan: **One** `two`" })],
    });
    expect(read(one)).toMatchObject({
      title: "“One two”",
      alsoCalled: "gallant-straw-chipmunk",
    });
  });

  it("does not say an old name that is the plan's own", () => {
    const called = (
      stored: string,
      title = "The runner embeds `memories` for one tenant"
    ) =>
      read(
        group({
          subproject: { title: stored },
          work_units: [unit(HIS, { title })],
        })
      ).alsoCalled;
    expect(called("The runner embeds memories for…")).toBeNull();
    expect(called("the runner embeds memories for one tenant")).toBeNull();
    expect(called("The runner embeds more")).toBe("The runner embeds more");
    const dated = "Plan: One lane for all (2026-12-12)";
    expect(called("One lane for all", dated)).toBeNull();
    expect(called("One lane for all (2026-12…", dated)).toBeNull();
    expect(called("Plan: one lane for all plans", dated)).toBeNull();
    expect(called("One lane for some", dated)).toBe("One lane for some");
  });

  it("is the stored one without a plan, and never cut", () => {
    const full = "Phase 4 of the recorded trees: the script reads what runs";
    const cut = group({
      subproject: { title: "Phase 4 of the recorded trees: the scr…" },
      sessions: [member({ name: full })],
    });
    expect(read(cut)).toMatchObject({ title: full, alsoCalled: null });
    const other = group({
      subproject: { title: "A name that is cu…" },
      sessions: [member({ name: "A different one" })],
    });
    expect(read(other).title).toBe("A name that is cu…");
  });
});

describe("how large a group is", () => {
  it("is its number of sessions, since the day it was made", () => {
    const old = group({
      subproject: { sessions: { live: 0, total: 66 }, created_at: daysAgo(37) },
      sessions: [member({ first_seen: daysAgo(38) })],
    });
    expect(read(old).size).toBe("66 sessions since 26 November.");
  });

  it("is the least when coord could not count them", () => {
    const uncounted = group({
      subproject: { sessions: { live: null, total: null } },
      sessions: [member(), member({ agent_session_id: "b" })],
    });
    expect(read(uncounted).size).toBe("At least 2 sessions since 26 November.");
  });
});

describe("the plans whose state is asked for", () => {
  it("are those of the group, and the one its first session is named after", () => {
    const one = (name: string) =>
      namesOfPlans(
        group({ work_units: [unit(HIS)], sessions: [member({ name })] })
      );
    expect(one("gallant-straw-chipmunk")).toEqual([HIS]);
    expect(one(`Repair (plan ${SHIPPED}).`)).toEqual([HIS, SHIPPED]);
    expect(one(`${HIS}: Phase 2`)).toEqual([HIS]);
    expect(one(`scout-${SHIPPED}`)).toEqual([HIS]);
  });

  it("do not include a name of which only the start is known", () => {
    const cut = group({
      subproject: { title: `${SHIPPED}-and-mo…` },
      sessions: [],
    });
    expect(namesOfPlans(cut)).toEqual([]);
    const whole = group({ subproject: { title: SHIPPED }, sessions: [] });
    expect(namesOfPlans(whole)).toEqual([SHIPPED]);
  });
});

describe("the line about the plans of a group", () => {
  it("says how many are in which state, the most urgent first", () => {
    const { line, plans } = read(seven(), named(ROWS));
    expect(line).toEqual({
      tone: "red",
      headline: "1 of its 7 plans needs you.",
      detail: ["1 waits and then stops, 4 wait, 1 is shipped."],
    });
    expect(plans.map((p) => p.line.slug)).toEqual([
      HIS,
      THEN_STOPS,
      ...WAITS,
      SHIPPED,
    ]);
    expect(plans[0]?.line.badge?.badge).toBe("Needs you");
  });

  it("is calm when all of them are shipped", () => {
    const rows = ["a", "b"].map((x) => row({ slug: x, ...DONE }));
    expect(read(group({ work_units: units(rows) }), named(rows)).line).toEqual({
      tone: "green",
      headline: "All its 2 plans are shipped.",
      detail: [],
    });
  });

  it("has the sentences of the plan when there is one", () => {
    const rows = [row({ slug: HIS })];
    const { line } = read(group({ work_units: units(rows) }), named(rows));
    expect(line.tone).toBe("red");
    expect(line.headline).toBe("Its one plan has stopped.");
    expect(line.detail[0]).toBe(
      "Nothing has changed for 28 days, and nothing is set to start it."
    );
  });

  it("is grey while coord's list is on its way", () => {
    const { line, plans } = read(seven(), "reading");
    expect(line).toEqual({
      tone: "grey",
      headline: "Reading how far its 7 plans got…",
      detail: [],
    });
    expect(plans.map((p) => p.line.reason)).toEqual(
      Array(7).fill("Reading how far it got…")
    );
    expect(read(group({ work_units: [unit(HIS)] })).line.headline).toBe(
      "Reading how far its plan got…"
    );
  });

  it("says of a plan that has just joined that it is being read", () => {
    const joined = unit("just-joined", { title: "Just joined" });
    const { line, plans } = read(
      group({ work_units: [...units(ROWS), joined] }),
      named(ROWS)
    );
    expect(line.detail[0]).toBe(
      "1 waits and then stops, 4 wait, 1 is still being read, 1 is shipped."
    );
    expect(plans.find((p) => p.line.slug === "just-joined")?.line.reason).toBe(
      "Reading how far it got…"
    );
  });

  it("says when coord is still reading some of them", () => {
    const reading = named(ROWS, new Map(), { reading: true });
    expect(read(seven(), reading).line.detail).toEqual([
      "1 waits and then stops, 4 wait, 1 is shipped.",
      "Coord is still reading how far some of them got.",
    ]);
  });

  it("puts the newest change first among those in the same state", () => {
    const rows = [9, 1, 4].map((days) =>
      row({
        slug: `changed-${days}-days-ago`,
        last_change: { at: daysAgo(days), kind: "status" },
      })
    );
    const { plans } = read(group({ work_units: units(rows) }), named(rows));
    expect(plans.map((p) => p.line.slug)).toEqual([
      "changed-1-days-ago",
      "changed-4-days-ago",
      "changed-9-days-ago",
    ]);
  });

  it("puts the one that waited longest first among those that need him", () => {
    const asking = (slug: string, days: number) =>
      row({ slug, asks: [ask({ since: daysAgo(days) })] });
    const rows = [asking("new", 2), asking("old", 9), asking("middle", 4)];
    const { plans, line } = read(
      group({ work_units: units(rows) }),
      named(rows)
    );
    expect(plans.map((p) => p.line.slug)).toEqual(["old", "middle", "new"]);
    expect(line.headline).toBe("All its 3 plans need you.");
  });
});

describe("plans that could not be read", () => {
  const many = Array.from({ length: 153 }, (_, i) =>
    row({
      slug: `plan-${i}`,
      class: "waiting_on_gate",
      starts_next: true,
      waits_count: 1,
    })
  );
  const halfRead = (first: PlanRow[] = []) => {
    const rows = [...first, ...many.slice(first.length)];
    const failed = rows
      .slice(100)
      .map((r) => [r.slug, { state: "not_read" }] as const);
    return read(
      group({ work_units: units(rows) }),
      named(rows.slice(0, 100), new Map(failed))
    );
  };

  it("leave it open whether one of them needs him", () => {
    const { line, plans } = halfRead();
    expect(line).toEqual({
      tone: "amber",
      headline:
        "Not known whether a plan here needs you: 53 of its 153 plans could not be read.",
      detail: ["100 wait.", "The page asks again every minute."],
    });
    expect(plans).toHaveLength(153);
    expect(plans[0]?.line).toMatchObject({
      badge: null,
      reason: "How far it got could not be read",
    });
  });

  it("do not hide one that needs him", () => {
    const { line } = halfRead([row({ slug: "his", asks: [ask()] })]);
    expect(line).toEqual({
      tone: "red",
      headline: "1 of its 153 plans needs you.",
      detail: ["99 wait.", "Whether 53 others need you could not be read."],
    });
  });

  it("are all of them when none came", () => {
    const none = new Map(
      ROWS.map((r) => [r.slug, { state: "not_read" } as const])
    );
    expect(read(seven(), named([], none)).line).toEqual({
      tone: "amber",
      headline:
        "Not known whether a plan here needs you: none of its 7 plans could be read.",
      detail: ["The page asks again every minute."],
    });
  });
});

describe("where coord answers its list by name with a 404", () => {
  const notServed = named([], new Map(), { served: false });

  it("counts by what the group's own answer says, and says what is not known", () => {
    const { line, plans } = read(
      group({
        work_units: [
          unit("a", { title: "A", project_state_class: "shipped" }),
          unit("b", { title: "B", project_state_class: "stalled" }),
          unit("c", { title: "C" }),
          unit("d", { title: "D", project_state_class: null }),
          unit("e", {
            title: "E",
            project_state_class: "blocked_on_dependency",
            phases_remaining: null,
          }),
          unit("f", { title: "F", project_state_class: "in_flight" }),
        ],
      }),
      notServed
    );
    expect(line).toEqual({
      tone: "red",
      headline: "1 of its 6 plans has stopped.",
      detail: [
        "1 is in progress, 2 wait, 1 has no known status, 1 is shipped.",
        "Whether one of them needs you, or will not start, is not known here. Open a plan to see.",
      ],
    });
    expect(
      plans.map((p) => [p.line.title, p.line.badge, p.line.reason])
    ).toEqual([
      ["B", null, "Stopped · phases 2, 4 left"],
      ["F", null, "In progress · phases 2, 4 left"],
      ["C", null, "Waiting · phases 2, 4 left"],
      ["E", null, "Waiting · phases left unknown"],
      ["D", null, "Status not known · phases 2, 4 left"],
      ["A", null, "Shipped · phases 2, 4 left"],
    ]);
  });

  it("says the same of its one plan", () => {
    const one = read(group({ work_units: [unit("a")] }), notServed);
    expect(one.line).toMatchObject({
      tone: "amber",
      headline: "Its one plan waits.",
      detail: [
        "Whether it needs you, or will not start, is not known here. Open it to see.",
      ],
    });
  });
});

describe("finished plans where coord answers its list with a 404", () => {
  it("leave nothing open that is not known here", () => {
    const finished = group({
      work_units: [
        unit("a", { project_state_class: "shipped" }),
        unit("b", { project_state_class: "closed_other" }),
      ],
    });
    const notServed = named([], new Map(), { served: false });
    expect(read(finished, notServed).line).toEqual({
      tone: "green",
      headline: "1 of its 2 plans is shipped.",
      detail: ["1 is closed."],
    });
  });
});

describe("a work unit that is no plan for coord's list", () => {
  it("stands there with what the group's answer says of it", () => {
    const shepherd = unit("shepherd-x", {
      title: "Shepherd",
      status: "vetted",
    });
    const { plans, line } = read(
      group({ work_units: [...units(ROWS), shepherd] }),
      named(ROWS, new Map([["shepherd-x", { state: "no_such_plan" }]]))
    );
    expect(line.detail).toEqual([
      "1 waits and then stops, 5 wait, 1 is shipped.",
    ]);
    expect(plans.find((p) => p.line.slug === "shepherd-x")?.line).toMatchObject(
      {
        badge: null,
        reason: "Waiting · phases 2, 4 left",
      }
    );
  });
});

describe("the plan that the group is named after and that is not in it", () => {
  const outside = group({
    work_units: units(ROWS),
    sessions: [member({ name: "2026-11-26-the-acceptance-results: Phase 5" })],
  });
  const slug = "2026-11-26-the-acceptance-results";

  it("has its own line, and is not counted", () => {
    const plan = row({ slug, title: "Plan: The acceptance results" });
    const group = read(outside, named([...ROWS, plan]));
    expect(group.outside?.line).toMatchObject({
      slug,
      title: "The acceptance results",
    });
    expect(group.outside?.line.badge?.badge).toBe("Stopped");
    expect(group.line.headline).toBe("1 of its 7 plans needs you.");
    expect(group.plans).toHaveLength(7);
  });

  it("is left out when there is no such plan, or nothing is known of it", () => {
    const none = new Map([[slug, { state: "no_such_plan" } as const]]);
    expect(read(outside, named(ROWS, none)).outside).toBeNull();
    expect(read(outside, "reading").outside).toBeNull();
    expect(read(seven(), named(ROWS)).outside).toBeNull();
  });

  it("is not said for a plan that is in it", () => {
    const own = seven({ sessions: [member({ name: `${HIS}: Phase 5` })] });
    expect(read(own, named(ROWS)).outside).toBeNull();
  });
});

describe("what a group asks him", () => {
  const question = because(
    "needs_operator",
    "an operator question is waiting: Should the old holds be removed?",
    { refs: [{ type: "question", id: "q-9", label: "Should the…" }] }
  );
  const approval = because(
    "needs_operator",
    "gate `Phase 1b held` waits for your approval",
    { refs: [{ type: "gate", id: "g-7", label: "Phase 1b held" }] }
  );

  it("is what its plans ask, and what none of them asks", () => {
    const { asks, line } = read(
      seven({
        verdict: { headline: "needs_you", reasons: [question, approval] },
        gates: [
          gateOfGroup({ gate_id: "g-7", phase_name: "Phase 1b: the disk" }),
        ],
      }),
      named(ROWS)
    );
    expect(asks.map((a) => [a.title, a.ask.text, a.ask.kind])).toEqual([
      ["Needs him", "Which one?", "question"],
      [null, "Should the old holds be removed?", "question"],
      [null, "Phase 1b: the disk", "approval"],
    ]);
    expect(asks[1]?.ask.question_id).toBe("q-9");
    expect(asks[2]?.ask.gate_id).toBe("g-7");
    expect(line).toEqual({
      tone: "red",
      headline: "1 of its 7 plans needs you, and 2 more things wait for you.",
      detail: ["1 waits and then stops, 4 wait, 1 is shipped."],
    });
  });

  it("stands there once when a plan asks the same", () => {
    const rows = [
      row({ slug: HIS, asks: [ask({ kind: "question", question_id: "q-9" })] }),
    ];
    const { asks } = read(
      group({
        work_units: units(rows),
        verdict: { headline: "needs_you", reasons: [question] },
      }),
      named(rows)
    );
    expect(asks).toHaveLength(1);
  });

  it("is said first while its plans are still being read", () => {
    const { line, asks } = read(
      seven({ verdict: { headline: "needs_you", reasons: [question] } })
    );
    expect(asks).toHaveLength(1);
    expect(line).toEqual({
      tone: "red",
      headline: "A question waits for you.",
      detail: ["Reading how far its 7 plans got…"],
    });
  });

  it("is said first when none of its plans needs him", () => {
    const calm = ROWS.filter((r) => r.slug !== HIS);
    const { line } = read(
      group({
        work_units: units(calm),
        verdict: { headline: "needs_you", reasons: [approval] },
      }),
      named(calm)
    );
    expect(line).toEqual({
      tone: "red",
      headline: "An approval waits for you.",
      detail: ["Of its 6 plans 1 waits and then stops, 4 wait, 1 is shipped."],
    });
  });
});

describe("the line about a group without a plan", () => {
  const withReasons = (
    ...reasons: ReturnType<typeof because>[]
  ): Parameters<typeof group>[0] => ({
    verdict: { headline: "stalled", reasons },
  });

  it("says why nothing moves it, and since when", () => {
    const { line, plans } = read(
      group(
        withReasons(
          because("source_unreadable", "gates could not be read: …"),
          because(
            "continuation_not_running",
            "gate `x` cleared but its continuation is not running: cancelled — withdrawn; nothing will dispatch it"
          )
        )
      )
    );
    expect(plans).toEqual([]);
    expect(line).toEqual({
      tone: "red",
      headline:
        "Nothing moves this group: a session that should have gone on with it was called off.",
      detail: ["The last activity was 12 days ago.", "It belongs to no plan."],
    });
  });

  it.each([
    [
      "continuation_not_running",
      "gate `x` cleared but its continuation is not running: claimed, but the spawn FAILED: never started",
      "a session that should have gone on with it never started",
    ],
    [
      "continuation_not_running",
      "gate `x` cleared but its continuation is not running: unheard of",
      "no session went on with it when one should have",
    ],
    [
      "gate_should_have_fired",
      "gate `x` has been open longer than it should be",
      "it has waited for something longer than it should",
    ],
    [
      "gate_unsatisfiable",
      "gate `x` waits on qontinui/qontinui-coord#4099, which closed without landing",
      "it waits for #4099 in qontinui-coord, which was closed without landing",
    ],
    [
      "gate_unsatisfiable",
      "?",
      "it waits for something that can no longer happen",
    ],
    ["abandoned", "…", "its work is not finished, and no session is on it"],
  ])("has words for %s: %s", (kind, summary, words) => {
    expect(read(group(withReasons(because(kind, summary)))).line.headline).toBe(
      `Nothing moves this group: ${words}.`
    );
  });

  it("gives coord's note for a reason it does not know, but no machine text", () => {
    const of = (summary: string) =>
      read(group(withReasons(because("brand_new", summary)))).line.headline;
    expect(of("The runner was sold.")).toBe(
      "Nothing moves this group. Coord's note: “The runner was sold.”"
    );
    expect(of('failed: {"error": 1}')).toBe(
      "Nothing moves this group. This page has no words for the reason."
    );
  });

  it("is not known when only checks failed", () => {
    const only = group({
      verdict: {
        headline: "stalled",
        reasons: [
          because("source_unreadable", "{}"),
          because("undetermined", "coord could not establish it"),
        ],
      },
    });
    expect(read(only).line).toEqual({
      tone: "amber",
      headline: "Whether anything moves it is not known.",
      detail: ["The last activity was 12 days ago.", "It belongs to no plan."],
    });
  });

  it.each([
    ["done", "grey", "Nothing is open in it any more."],
    ["working", "grey", "A session is working on it."],
    ["waiting", "amber", "It waits for something that can still happen."],
    ["needs_you", "red", "It waits for you."],
    ["unknown", "amber", "Whether anything moves it is not known."],
    ["a new word", "amber", "Whether anything moves it is not known."],
  ])("says %s in words", (headline, tone, words) => {
    expect(read(group({ verdict: { headline } })).line).toMatchObject({
      tone,
      headline: words,
    });
  });

  it("says how much of it was read", () => {
    const part = group({
      members_read: 25,
      members_total: 64,
      subproject: {
        last_activity_at: null,
        sessions: { live: 0, total: 66 },
      },
    });
    expect(read(part).line.detail).toEqual([
      "It belongs to no plan.",
      "Only the gates of 25 of its 66 sessions were read.",
    ]);
    const all = group({ members_read: 12, members_total: 12 });
    expect(read(all).line.detail).toHaveLength(2);
  });

  it("does not claim that it has no plan when they were not sent", () => {
    const unsent = group({ work_units: undefined });
    expect(read(unsent).line.detail).toEqual([
      "The last activity was 12 days ago.",
      "Whether it has a plan could not be read.",
    ]);
  });

  it("names what waits for him first", () => {
    const { line } = read(
      group({
        verdict: {
          headline: "needs_you",
          reasons: [
            because("needs_operator", "gate `Deploy` waits for your approval", {
              refs: [{ type: "gate", id: "g", label: "Deploy" }],
            }),
          ],
        },
      })
    );
    expect(line).toMatchObject({
      tone: "red",
      headline: "An approval waits for you.",
      detail: ["The last activity was 12 days ago.", "It belongs to no plan."],
    });
  });
});
