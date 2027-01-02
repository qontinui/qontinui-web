import { describe, expect, it } from "vitest";
import { planListContents } from "./planListContents";
import { daysAgo, listOf, NOW, row } from "./testData";
import type { BlockedPlans, PlanLists } from "./usePlanLists";
import type { PlansProgressAnswer } from "./types";

const slot = <T>(value: T | null, failed = false) => ({
  value,
  at: value === null ? null : NOW,
  failed,
  refresh: async () => {},
});

const contents = (more: Partial<PlanLists> = {}) =>
  planListContents(
    {
      stopped: slot<never>(null),
      needsYou: slot<never>(null),
      endsAfterWait: slot<never>(null),
      blocked: slot<never>(null),
      refresh: async () => {},
      ...more,
    },
    new Map(),
    NOW
  );

const PLANS = [
  row({ slug: "one", group: "one_phase_left" }),
  row({
    slug: "two",
    group: "not_read_yet",
    progress: "not_read_yet",
    phases: null,
    pull_requests_landed: null,
  }),
];
const stopped = (more: Partial<PlansProgressAnswer> = {}) => ({
  stopped: slot({
    kind: "read" as const,
    answer: listOf("stopped", PLANS, {
      counts: { stopped: 2, ends_without_restart: 0, needs_operator: 0 },
      ...more,
    }),
  }),
});

describe("how many plans a list has", () => {
  it("is the least for a section while coord still reads, and exact for the rest", () => {
    const { of } = contents(
      stopped({ progress_known: { plans: 2, known: 1, reading: true } })
    );
    expect(of("one_left")).toMatchObject({ total: 1, atLeast: true });
    expect(of("still_reading")).toMatchObject({ total: 1, atLeast: false });
    expect(of("stopped")).toMatchObject({ total: 2, atLeast: false });
  });

  it("is the least for plans that wait, when the answer leaves some out", () => {
    const { of } = contents({
      endsAfterWait: slot(
        listOf("ends_without_restart", [row()], { left_out: 3 })
      ),
    });
    expect(of("ends_after_wait")).toMatchObject({
      total: 1,
      atLeast: true,
    });
  });

  it("is exact when everything was read", () => {
    const { of } = contents(stopped());
    expect(of("one_left")).toMatchObject({ total: 1, atLeast: false });
  });

  it("names the stopped plans that the answer leaves out", () => {
    const { of } = contents(
      stopped({
        counts: { stopped: 5, ends_without_restart: 0, needs_operator: 0 },
      })
    );
    expect(of("stopped")).toMatchObject({
      total: 5,
      note: "3 more are not in this list.",
    });
    expect(of("one_left").atLeast).toBe(true);
  });

  it("is the least when coord cut the list", () => {
    const view = (truncated: boolean) =>
      contents({
        needsYou: slot(
          listOf("needs_operator", PLANS, { total: null, truncated })
        ),
      }).of("needs_you");
    expect(view(true)).toMatchObject({ total: 2, atLeast: true });
    expect(view(false)).toMatchObject({ total: 2, atLeast: false });
  });

  it("is the least for blocked plans while a start of others is not known", () => {
    const blocked = (more: Partial<BlockedPlans>) =>
      contents({
        blocked: slot({
          plans: [{ unit: { slug: "b" } as never, row: null }],
          unknown: 0,
          startsKnown: true,
          more: false,
          reading: false,
          late: false,
          ...more,
        }),
      }).of("blocked");
    expect(blocked({ unknown: 2 })).toMatchObject({
      total: 1,
      atLeast: true,
      note: "For 2 more blocked plans it is not known whether something is set to start them.",
    });
    expect(blocked({})).toMatchObject({ atLeast: false, note: null });
    expect(blocked({ more: true })).toMatchObject({ total: 1, atLeast: true });
    expect(blocked({ late: true })).toMatchObject({ late: true });
  });
});

const FRESH = { more: false, reading: false, late: false };

describe("where coord answers its list of stopped plans with a 404", () => {
  const old = (slug: string) => ({
    slug,
    title: `The ${slug}`,
    repos: [],
    changedAt: daysAgo(90),
  });
  const oldest = (total: number) => ({
    stopped: slot({
      kind: "oldest" as const,
      oldest: { total, ofEach: 5, plans: [old("first"), old("second")] },
    }),
  });

  it("holds the oldest that Home knows, and no section", () => {
    const { of } = contents(oldest(9));
    expect(of("stopped")).toMatchObject({
      state: "read",
      total: 9,
      note: "Only 2 of 9 are known here: the 5 oldest of each repository. They are the oldest, not the most important.",
    });
    expect(of("one_left")).toMatchObject({ state: "not_served", total: null });
    expect(contents(oldest(2)).of("stopped").note).toBeNull();
  });

  it("finds them, and blocked plans of which only the name is known", () => {
    const { all } = contents({
      ...oldest(2),
      blocked: slot({
        plans: [{ unit: { slug: "stuck" } as never, row: null }],
        unknown: 0,
        startsKnown: false,
        ...FRESH,
      }),
    });
    expect(all().map((line) => line.slug)).toEqual([
      "first",
      "second",
      "stuck",
    ]);
  });
});

describe("a list whose last refresh failed", () => {
  it("keeps what was read and says that it is late", () => {
    const answer = listOf("needs_operator", PLANS);
    const { of } = contents({
      needsYou: slot(answer, true),
      blocked: slot(
        { plans: [], unknown: 0, startsKnown: true, ...FRESH },
        true
      ),
    });
    expect(of("needs_you")).toMatchObject({ state: "read", late: true });
    expect(of("blocked")).toMatchObject({ state: "read", late: true });
    expect(of("ends_after_wait")).toMatchObject({
      state: "reading",
      late: false,
    });
  });
});

describe("every plan of the page", () => {
  it("is there once, also when two lists hold it", () => {
    const { all } = contents({
      ...stopped(),
      needsYou: slot(listOf("needs_operator", [PLANS[0]!])),
      blocked: slot({
        plans: [
          {
            unit: { slug: "b" } as never,
            row: row({
              slug: "b",
              last_change: { at: daysAgo(1), kind: null },
            }),
          },
        ],
        unknown: 0,
        startsKnown: true,
        ...FRESH,
      }),
    });
    expect(all().map((line) => line.slug)).toEqual(["one", "two", "b"]);
  });
});
