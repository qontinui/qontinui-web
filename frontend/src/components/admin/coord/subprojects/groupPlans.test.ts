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
import {
  because,
  gateOfGroup,
  group,
  member,
  start,
  unit,
  unreadPart,
} from "./testGroup";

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

describe("a name that coord made out of ids", () => {
  const called = (title: string, more: Parameters<typeof group>[0] = {}) => {
    const {
      title: words,
      alsoCalled,
      nameOfIds,
    } = read(group({ ...more, subproject: { title } }));
    expect(alsoCalled).toBeNull();
    return [words, nameOfIds];
  };
  const gate = "Continuation of gate 132fc978";

  it("becomes words, and the stored one is kept for the last line", () => {
    expect(called(gate, { gates: [gateOfGroup()] })).toEqual([
      "Work after “Phase 5 resume”",
      gate,
    ]);
    const change = "gate-continuation:claim:pr:qontinui/qontinui-web#143";
    expect(called(change)).toEqual([
      "The session for #143 in qontinui-web",
      change,
    ]);
    expect(called(gate)).toEqual(["A group without a name", gate]);
    const id = "132fc978-0000-4000-8000-000000000001";
    expect(called(id)).toEqual(["A group without a name", id]);
  });
});

describe("the other name of a group with a plan", () => {
  const named = (title: string) => {
    const { alsoCalled, nameOfIds } = read(seven({ subproject: { title } }));
    return [alsoCalled, nameOfIds];
  };

  it("holds no ids", () => {
    const ids =
      "gate-continuation:unit:13e31111-0000-4000-8000-000000000001:Phase 5";
    expect(named(ids)).toEqual(["Session “Phase 5”", ids]);
    const change = "gate-continuation:claim:pr:qontinui/qontinui-web#143";
    expect(named(change)).toEqual([
      "The session for #143 in qontinui-web",
      change,
    ]);
    expect(named("gallant-straw")).toEqual(["gallant-straw", null]);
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

  it("is not said when nothing is known of it", () => {
    const sizes = (more: Parameters<typeof group>[0]) =>
      read(
        group({
          ...more,
          subproject: {
            sessions: { live: null, total: null },
            ...more?.subproject,
          },
        })
      ).size;
    expect(sizes({ sessions: [] })).toBe("Made on 26 November.");
    expect(sizes({ sessions: [start(daysAgo(1))] })).toBe(
      "Made on 26 November."
    );
    expect(sizes({ sessions: [], subproject: { created_at: "" } })).toBe("");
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

  const SHIPPED_ONE = [row({ slug: "a", ...DONE })];
  const shipped = (more: Parameters<typeof group>[0]) =>
    read(group({ work_units: units(SHIPPED_ONE), ...more }), named(SHIPPED_ONE))
      .line;

  it("is not green while a gate of the group stands still", () => {
    const mover = { state: "not_watched", summary: "" };
    expect(shipped({ gates: [gateOfGroup({ mover })] })).toMatchObject({
      tone: "amber",
      headline:
        "Its one plan is shipped, but 1 gate still waits and nothing is known to move it.",
    });
    expect(shipped({ gates: [gateOfGroup()] }).tone).toBe("green");
    const over = gateOfGroup({ mover, verdict: "cleared" });
    expect(shipped({ gates: [over] }).tone).toBe("green");
  });

  it("is not green when what waits there could not be read", () => {
    const line = shipped({ verdict: { sources: [unreadPart("questions")] } });
    expect(line.tone).toBe("grey");
    expect(line.detail).toContain(
      "Whether something here waits for you could not be read."
    );
  });

  it("says when not all of its plans could be read", () => {
    const line = shipped({ verdict: { sources: [unreadPart("work_units")] } });
    expect(line.detail).toContain("Not all of its plans could be read.");
  });

  it("says when the plans' own texts could not be read, while one is open", () => {
    const said = (rows: PlanRow[]) =>
      read(
        group({ work_units: units(rows) }),
        named(rows, undefined, { textsUnread: true })
      ).line.detail;
    expect(said(ROWS)).toContain(
      "Whether their own texts say that they are finished could not be read."
    );
    expect(said(ROWS.slice(1, 2))).toContain(
      "Whether its own text says that it is finished could not be read."
    );
    expect(said(ROWS.slice(0, 1))).not.toContain("own text");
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

  it("are told apart from those whose answer says too little", () => {
    const rows = ["a", "b"].map((slug) => row({ slug, asks: null }));
    const all = [...rows, row({ slug: "c" })];
    const { line } = read(
      group({ work_units: units(all) }),
      named(rows, new Map([["c", { state: "not_read" } as const]]))
    );
    expect(line.headline).toBe(
      "Not known whether a plan here needs you: 1 of its 3 plans could not be read."
    );
    expect(line.detail).toContain("How far 2 others got is not known.");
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

describe("plans that were read, and yet nobody knows how far they are", () => {
  it("are not said to be unread, nor asked for again", () => {
    const one = [row({ slug: "a", asks: null })];
    expect(read(group({ work_units: units(one) }), named(one)).line).toEqual({
      tone: "amber",
      headline: "How far its plan got is not known.",
      detail: expect.not.arrayContaining(["The page asks again every minute."]),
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
        "1 is in progress, 2 wait, 1 is marked as shipped.",
        "How far 1 other got is not known.",
        "Whether one of them needs you, or will not start, is not known here. Open a plan to see.",
      ],
    });
    expect(
      plans.map((p) => [p.line.title, p.line.badge, p.line.reason])
    ).toEqual([
      ["B", null, "Stopped · phases 2, 4 left"],
      ["D", null, "In progress · phases 2, 4 left"],
      ["F", null, "In progress · phases 2, 4 left"],
      ["C", null, "Waiting · phases 2, 4 left"],
      ["E", null, "Waiting · phases left unknown"],
      ["A", null, "Marked shipped · phases 2, 4 left"],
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
  const line = (phases_remaining: number[] | null) =>
    read(
      group({
        work_units: [
          unit("a", { project_state_class: "shipped", phases_remaining }),
          unit("b", {
            project_state_class: "closed_other",
            phases_remaining: [],
          }),
        ],
      }),
      named([], new Map(), { served: false })
    ).line;

  it("are never green: whether they are confirmed is not known here", () => {
    expect(line([2, 4])).toEqual({
      tone: "amber",
      headline: "1 of its 2 plans is marked as shipped.",
      detail: [
        "1 is closed.",
        "Whether its work is confirmed is not known here. Open a plan to see.",
      ],
    });
    expect(line([]).tone).toBe("grey");
  });

  it("are nothing to ask about when all of them are closed", () => {
    const closed = group({
      work_units: [unit("b", { project_state_class: "closed_other" })],
    });
    expect(read(closed, named([], new Map(), { served: false })).line).toEqual({
      tone: "grey",
      headline: "Its one plan is closed.",
      detail: [],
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

  it("is in words when nobody gave the approval a name", () => {
    const reason = because("needs_operator", "…", {
      refs: [
        { type: "gate", id: "g-7", label: "operator_approval gate 1a2b3c4d" },
      ],
    });
    const text = (more: Parameters<typeof group>[0]) =>
      read(
        group({
          ...more,
          verdict: { headline: "needs_you", reasons: [reason] },
        })
      ).asks[0]?.ask.text;
    expect(text({})).toBe("Somebody approves something");
    const gate = gateOfGroup({
      gate_id: "g-7",
      phase_name: null,
      predicate_kind: "operator_approval",
    });
    expect(text({ gates: [gate] })).toBe("Somebody approves something");
  });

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

const lost = (continuation_state: string, summary: string) =>
  because("continuation_not_running", summary, {
    detail: { continuation_state },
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
          lost("cancelled", "gate `x` is not running: …")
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
    // The cause stands in the state. The text can say anything.
    [
      lost("spawn_failed", "spawn FAILED: the allocation was cancelled"),
      "a session that should have gone on with it never started",
    ],
    [
      lost("expired", "gate `cancelled` cleared but …"),
      "the start of a session that should have gone on with it has expired",
    ],
    [
      lost("unheard of", "gate `cancelled` cleared but …"),
      "no session went on with it when one should have",
    ],
    [
      because("gate_should_have_fired", "gate `x` has been open longer"),
      "it has waited for something longer than it should",
    ],
    [
      because(
        "gate_unsatisfiable",
        "gate `after qontinui/qontinui-web#12 lands` waits on qontinui/qontinui-coord#4099, which closed without landing",
        {
          refs: [
            { type: "gate", id: "g", label: "after qontinui/qontinui-web#12" },
            { type: "pr", id: "qontinui/qontinui-coord#4099", label: "raw" },
          ],
        }
      ),
      "it waits for #4099 in qontinui-coord, which was closed without landing",
    ],
    [
      because("gate_unsatisfiable", "waits on o/r#7, closed without landing"),
      "it waits for something that can no longer happen",
    ],
    [
      because("abandoned", "…"),
      "its work is not finished, and no session is on it",
    ],
  ])("has words for a reason: %#", (reason, words) => {
    expect(read(group(withReasons(reason))).line.headline).toBe(
      `Nothing moves this group: ${words}.`
    );
  });

  it("says the reason when coord cannot say how the group stands", () => {
    const { line } = read(
      group({
        verdict: {
          headline: "unknown",
          reasons: [
            because("undetermined", "…"),
            because("finish_undeclared", "…"),
          ],
        },
      })
    );
    expect(line).toMatchObject({
      tone: "amber",
      headline:
        "One of its sessions ended without saying whether its work is finished.",
    });
  });

  it("says what is open in a group that somebody marked as done", () => {
    const closed = (more: Parameters<typeof group>[0]) =>
      read(
        group({
          ...more,
          subproject: {
            status: "done",
            closed_at: daysAgo(4),
            ...more?.subproject,
          },
          verdict: { headline: "done" },
        })
      ).line;
    expect(
      closed({
        gates: [gateOfGroup(), gateOfGroup({ verdict: "cleared" })],
        sessions: [member({ liveness: "live", session_status: null })],
      })
    ).toMatchObject({
      tone: "amber",
      headline:
        "It was marked as done on 29 December. 1 gate still waits and 1 session has not ended.",
    });
    expect(closed({})).toMatchObject({
      tone: "grey",
      headline: "It was marked as done on 29 December.",
    });
    expect(
      closed({ subproject: { status: "archived", closed_at: null } }).headline
    ).toBe("It was archived.");
  });

  it("says that something may wait for the operator when that was not read", () => {
    const working = (source: string) =>
      read(
        group({
          verdict: { headline: "working", sources: [unreadPart(source)] },
        })
      ).line.detail;
    const words = "Whether something here waits for you could not be read.";
    expect(working("questions")).toContain(words);
    expect(working("gates")).toContain(words);
    expect(working("sessions")).not.toContain(words);
  });

  it("does not say that it has no plan when coord could not look", () => {
    const { line, plans } = read(
      group({ verdict: { sources: [unreadPart("work_units")] } })
    );
    expect(plans).toEqual([]);
    expect(line.detail).toContain("Whether it has a plan could not be read.");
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

  it("stands without a reason, where coord sends none", () => {
    const bare = group();
    Object.assign(bare.verdict ?? {}, {
      headline: "stalled",
      reasons: undefined,
    });
    expect(read(bare).line.headline).toBe(
      "Whether anything moves it is not known."
    );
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
      "Only the gates of 25 of its 64 sessions were read.",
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

describe("a group whose plans are all shipped", () => {
  const ROW = [row({ slug: "a", ...DONE })];
  const state = (verdict: Parameters<typeof group>[0]["verdict"]) =>
    read(group({ work_units: units(ROW), verdict }), named(ROW)).line;

  it("is green only while coord finds nothing that stands still", () => {
    expect(state({ headline: "done" }).tone).toBe("green");
    expect(state({ headline: "done" }).detail).not.toContain("Shipped.");
    const still = state({
      headline: "stalled",
      reasons: [
        because("source_unreadable", "raw"),
        because("continuation_not_running", "raw", {
          detail: { continuation_state: "cancelled" },
        }),
      ],
    });
    expect(still.tone).toBe("amber");
    expect(still.detail.join(" ")).toContain("But coord found this: ");
    expect(state({ headline: "needs_you" })).toMatchObject({
      tone: "red",
      headline:
        "Its one plan is shipped, but something in the group waits for you.",
    });
    for (const headline of ["unknown", null as unknown as string])
      expect(state({ headline }).tone).toBe("grey");
  });

  it("vouches for nothing that was not read", () => {
    expect(state({ sources: [unreadPart("work_units")] }).tone).toBe("amber");
    expect(state({ sources: [unreadPart("sessions")] }).tone).toBe("grey");
  });
});
