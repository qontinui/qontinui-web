import { describe, expect, it } from "vitest";
import { indexDifficulty } from "@/components/admin/coord/planDifficulty";
import {
  NO_FILTER,
  caution,
  deriveReadyPlans,
  describePrerequisites,
  filterPlans,
  inWords,
  readPrerequisites,
  readyInstructions,
  repoOptions,
  whyFirst,
  type PrerequisiteStatus,
  type ReadyPlan,
  type ReadyPlanRow,
} from "./readyPlans";

const row = (
  slug: string,
  metadata: Record<string, unknown> = {},
  over: Partial<ReadyPlanRow> = {}
): ReadyPlanRow => ({
  slug,
  title: `Plan: ${slug}`,
  status: "vetted",
  live_sessions: [],
  metadata,
  ...over,
});
const slugs = (plans: readonly ReadyPlan[]) => plans.map((p) => p.item.slug);
const one = (r: ReadyPlanRow): ReadyPlan => {
  const { first, rest, waiting, taken } = deriveReadyPlans([r]);
  return [...first, ...rest, ...waiting, ...taken][0]!;
};

describe("which plan stands where", () => {
  const got = deriveReadyPlans([
    row("2026-12-01-old"),
    row("2026-12-20-new"),
    row("2026-11-01-needed"),
    row("2026-10-01-goal", { initiative_item: "trust-instruments" }),
    row("2026-12-02-after", { depends_on: ["2026-11-01-needed"] }),
    row(
      "2026-12-03-taken",
      { initiative_item: "x" },
      {
        live_sessions: [{}] as unknown as ReadyPlanRow["live_sessions"],
      }
    ),
    row("shepherd-pr-1"),
    row("2026-12-20-new"),
  ]);

  it("puts a goal first, then a plan others wait for, then the newest", () => {
    expect(slugs(got.first)).toEqual(["2026-10-01-goal", "2026-11-01-needed"]);
    expect(slugs(got.rest)).toEqual(["2026-12-20-new", "2026-12-01-old"]);
  });

  it("keeps a plan that names another first, or has a session, out of them", () => {
    expect(slugs(got.waiting)).toEqual(["2026-12-02-after"]);
    expect(slugs(got.taken)).toEqual(["2026-12-03-taken"]);
  });

  it("puts a plan with something to look at below the clean ones", () => {
    const { first, rest } = deriveReadyPlans([
      row("2026-12-09-moved", { initiative_item: "a" }, { vet_state: "moved" }),
      row("2026-12-01-clean", { initiative_item: "a" }),
      row(
        "2026-12-08-again",
        {},
        { first_in_progress_at: "2026-12-08T10:00:00Z" }
      ),
      row("2026-12-02-plain"),
    ]);
    expect(slugs(first)).toEqual(["2026-12-01-clean", "2026-12-09-moved"]);
    expect(slugs(rest)).toEqual(["2026-12-02-plain", "2026-12-08-again"]);
  });

  it("does not make a plan wait for itself", () => {
    const slug = "2026-12-01-self";
    const { rest, first } = deriveReadyPlans([
      row(slug, { depends_on: [slug] }),
    ]);
    expect(slugs([...first, ...rest])).toEqual([slug]);
    expect(whyFirst([...first, ...rest][0]!)).toBeNull();
  });

  it("reads metadata of an unexpected shape as nothing said", () => {
    const plan = one(
      row("2026-12-01-odd", {
        depends_on: "x",
        repos: null,
        phases: 3,
        initiative_item: 7,
        area: " ",
      })
    );
    expect(plan).toMatchObject({
      dependsOn: [],
      repos: [],
      steps: 0,
      goal: null,
      area: null,
    });
  });
});

describe("the words on a row", () => {
  it("names the goal and the plans that wait", () => {
    expect(inWords("trust-instruments")).toBe("Trust instruments");
    const plan = one(
      row("2026-12-01-a", { initiative_item: "trust-instruments" })
    );
    expect(whyFirst(plan)).toBe("Goal: Trust instruments");
    expect(whyFirst({ ...plan, waitedOnBy: 1 })).toBe(
      "Goal: Trust instruments · 1 plan waits for it"
    );
    expect(whyFirst({ ...plan, goal: null, waitedOnBy: 4 })).toBe(
      "4 plans wait for it"
    );
    expect(whyFirst({ ...plan, goal: null })).toBeNull();
  });

  it("says that sessions were not read, never that there are none", () => {
    const plan = one(row("2026-12-01-a", {}, { live_sessions: null }));
    expect(plan.item.work.kind).toBe("unknown");
    expect(caution(plan)).toBe("Sessions not read");
  });
});

describe("what must come first", () => {
  const plan = one(row("2026-12-01-a", { depends_on: ["p", "q"] }));
  const read = (...pairs: [string, PrerequisiteStatus][]) =>
    readPrerequisites(plan, new Map(pairs));

  it.each([
    [read(), "pending", "Checking what comes first…"],
    [
      read(["p", { status: "shipped" }]),
      "pending",
      "Checking what comes first…",
    ],
    [
      read(["p", { status: "shipped" }], ["q", { status: "superseded" }]),
      "free",
      "Nothing in the way any more",
    ],
    [
      read(["p", { status: "draft" }], ["q", null]),
      "waiting",
      "Waits for 1 plan",
    ],
    [
      read(["p", { status: "shipped" }], ["q", null]),
      "unknown",
      "What comes first was not read",
    ],
  ])("reading %#", (reading, kind, words) => {
    expect(reading.kind).toBe(kind);
    expect(describePrerequisites(reading)).toBe(words);
  });
});

describe("filters", () => {
  const { rest } = deriveReadyPlans([
    row("2026-12-02-a", {
      repos: ["qontinui/web", "web"],
      area: "merge-train",
    }),
    row("2026-12-01-b", { repos: ["coord", "web"] }),
  ]);
  const index = indexDifficulty({
    items: [{ slug: "2026-12-01-b", difficulty: "low" }],
    model_tiers: {},
  } as unknown as Parameters<typeof indexDifficulty>[0]);

  it("finds by every word, repository and difficulty", () => {
    const find = (over: object) =>
      slugs(filterPlans(rest, { ...NO_FILTER, ...over }, index));
    expect(find({})).toHaveLength(2);
    expect(find({ q: "TRAIN merge" })).toEqual(["2026-12-02-a"]);
    expect(find({ repo: "coord" })).toEqual(["2026-12-01-b"]);
    expect(find({ difficulty: "low" })).toEqual(["2026-12-01-b"]);
    expect(find({ q: "nothing" })).toEqual([]);
  });

  it("counts a plan once per repository, the most named first", () => {
    expect(repoOptions(rest)).toEqual([
      { repo: "web", count: 2 },
      { repo: "coord", count: 1 },
    ]);
  });
});

describe("the instructions a session starts with", () => {
  it("are the plan alone when nothing stands against it", () => {
    const text = readyInstructions(one(row("2026-12-01-clean")));
    expect(text).toContain("Plan: 2026-12-01-clean");
    expect(text).not.toMatch(/has changed|started this plan|come first/);
  });

  it("carry what the row says to look at first", () => {
    const text = readyInstructions(
      one(
        row(
          "2026-12-02-after",
          { depends_on: ["2026-12-01-before"] },
          { vet_state: "moved", first_in_progress_at: "2026-12-08T10:00:00Z" }
        )
      )
    );
    expect(text).toContain(
      "The code this plan was checked against has changed"
    );
    expect(text).toContain("A session started this plan before");
    expect(text).toContain("2026-12-01-before");
  });

  it("say so when the sessions of the plan were not read", () => {
    const text = readyInstructions(
      one(row("2026-12-01-a", {}, { live_sessions: null }))
    );
    expect(text).toContain(
      "another session works on this plan now is not known"
    );
  });
});
