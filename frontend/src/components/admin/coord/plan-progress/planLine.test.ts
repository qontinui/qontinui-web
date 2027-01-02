import { describe, expect, it } from "vitest";
import {
  asksOf,
  blockedPlanLine,
  findLines,
  oldPlanLine,
  planLine,
} from "./planLine";
import { ask, daysAgo, NOW, row } from "./testData";
import type { PlanListId } from "./planLists";
import type { PlanRow } from "./types";

const none = {
  read_at: daysAgo(0),
  declared: 0,
  confirmed: 0,
  left_count: 0,
  left: [],
  partial: false,
};
const four = { number: 4, label: null, name: "Phase 4 — The last part" };
const oneLeft = {
  ...none,
  declared: 4,
  confirmed: 3,
  left_count: 1,
  left: [four],
};
const allDone = { ...none, declared: 4, confirmed: 4 };

describe("one plan in a list", () => {
  it("has its title, what is confirmed, what is missing and its last change", () => {
    expect(
      planLine("one_left", row({ phases: oneLeft, working_now: true }), NOW)
    ).toMatchObject({
      title: "A plan with four phases",
      mark: "3 of 4 phases",
      reason: "Phase 4: The last part",
      repos: ["qontinui-coord"],
      time: { at: daysAgo(28), was: "changed" },
      atWork: true,
      badge: null,
      missing: ["Phase 4: The last part"],
      missingMore: 0,
    });
  });

  it.each<[PlanListId, Partial<PlanRow>, string]>([
    ["several_left", {}, "Phase 2: The second part, and 2 more"],
    ["stopped", {}, "Phase 2: The second part, and 2 more"],
    ["no_phases", { phases: none }, "1 pull request landed"],
    [
      "no_phases",
      { phases: none, pull_requests_landed: 0 },
      "No pull request landed",
    ],
    [
      "needs_closing",
      { phases: allDone, pull_requests_landed: 3 },
      "3 pull requests landed",
    ],
    [
      "needs_closing",
      { phases: allDone, document_status: "SHIPPED" },
      "Its own text says it is finished",
    ],
    [
      "say_finished",
      { document_status: "superseded" },
      "Its own text says another plan replaced it",
    ],
    [
      "ends_after_wait",
      { waits_count: 2, class: "blocked_on_gate" },
      "Waits for 2 things",
    ],
    [
      "ends_after_wait",
      { waits_count: 1, class: "blocked_on_gate" },
      "Waits for one thing",
    ],
    [
      "ends_after_wait",
      { class: "blocked_on_dependency" },
      "Waits for another plan",
    ],
  ])("says in %s with %j: %s", (list, more, reason) => {
    expect(planLine(list, row(more), NOW).reason).toBe(reason);
  });

  it("names the phases that are missing, and counts the rest", () => {
    const phases = {
      ...row().phases!,
      declared: 9,
      confirmed: 1,
      left_count: 8,
    };
    expect(planLine("several_left", row({ phases }), NOW)).toMatchObject({
      missing: [
        "Phase 2: The second part",
        "Phase 3: The third part",
        "Phase 4: The last part",
      ],
      missingMore: 5,
    });
  });

  it("says how the plan stands when it is opened", () => {
    expect(planLine("several_left", row(), NOW).says).toEqual([
      "Nothing has changed for 28 days, and nothing is set to start it.",
      "1 of 4 phases is confirmed.",
      "The last change was a new status.",
    ]);
  });

  it("has a badge only where plans of several states stand together", () => {
    expect(planLine("found", row(), NOW).badge).toMatchObject({
      kind: "stopped",
      badge: "Stopped",
    });
  });

  it("says less about a plan that only Home's read names", () => {
    expect(
      oldPlanLine({
        slug: "old",
        title: "An old plan",
        repos: ["qontinui-web"],
        changedAt: daysAgo(40),
      })
    ).toEqual({
      slug: "old",
      title: "An old plan",
      asks: [],
      mark: null,
      reason: "",
      repos: ["qontinui-web"],
      time: { at: daysAgo(40), was: "changed" },
      atWork: false,
      badge: null,
      says: [],
      missing: [],
      missingMore: 0,
    });
  });
});

describe("a blocked plan in its list", () => {
  const unit = { slug: "stuck", title: "Plan: Stuck", status: "blocked" };
  const held = row({
    slug: "stuck",
    status: "blocked",
    class: "blocked_on_dependency",
  });
  const block = {
    why: "Coord's note: The runner is not reachable.",
    raw: null,
    ends: null,
    question: null,
    recorded: true,
    since: daysAgo(3),
  };

  it("has coord's note as its reason, and the day it was blocked", () => {
    const line = blockedPlanLine({ unit, row: held }, block, NOW);
    expect(line).toMatchObject({
      slug: "stuck",
      mark: "1 of 4 phases",
      reason: "Coord's note: “The runner is not reachable.”",
      time: { at: daysAgo(3), was: "blocked" },
    });
    // Its state says the same, so the reason stands in its place.
    expect(line.says).toEqual([
      line.reason,
      ...planLine("found", held, NOW).says.slice(1),
    ]);
  });

  it("says what it asks the operator too, when it asks something", () => {
    const asks = { ...held, asks: [ask({ text: "May it go on?" })] };
    expect(blockedPlanLine({ unit, row: asks }, block, NOW).says).toEqual([
      "Coord's note: “The runner is not reachable.”",
      ...planLine("found", asks, NOW).says,
    ]);
    expect(planLine("found", asks, NOW).says[0]).toBe(
      "It waits for your approval: “May it go on?”"
    );
  });

  it.each<[Parameters<typeof blockedPlanLine>[1], string]>([
    [undefined, "Reading its reason…"],
    ["failed", "Its reason could not be read."],
    [{ ...block, recorded: false }, "No reason was recorded."],
  ])("says so while there is none: %j", (state, reason) => {
    expect(blockedPlanLine({ unit, row: held }, state, NOW).reason).toBe(
      reason
    );
  });

  it("claims nothing else about a plan that coord's list does not hold", () => {
    expect(blockedPlanLine({ unit, row: null }, undefined, NOW)).toMatchObject({
      title: "Stuck",
      mark: null,
      time: null,
      missing: [],
    });
  });
});

describe("a plan whose phases were read only in part", () => {
  it("names no missing phase, because others may be missing too", () => {
    const line = planLine(
      "could_not_read",
      row({ phases: { ...oneLeft, partial: true } }),
      NOW
    );
    expect(line).toMatchObject({ missing: [], missingMore: 0 });
  });
});

describe("a search", () => {
  const rows = [
    row({ slug: "a-slug", title: "Plan: The cats" }),
    row({ slug: "b-slug", title: "Plan: The dogs", repos: ["qontinui-web"] }),
    row({ slug: "c-slug", title: "Plan: The birds", phases: oneLeft }),
  ];
  const find = (words: string) =>
    findLines(
      rows.map((r) => planLine("found", r, NOW)),
      words
    ).map((l) => l.slug);

  it.each<[string, string[]]>([
    ["CATS", ["a-slug"]],
    ["b-slug", ["b-slug"]],
    ["qontinui-web", ["b-slug"]],
    ["last part", ["a-slug", "b-slug", "c-slug"]],
    ["part last birds", ["c-slug"]],
    ["nothing like this", []],
  ])("for %j finds %j", (words, slugs) => {
    expect(find(words)).toEqual(slugs);
  });
});

describe("what a plan asks him", () => {
  it("starts with what has waited longest, and counts the rest", () => {
    const old = ask({ text: "The old one?", since: daysAgo(9), gate_id: "g" });
    const read = asksOf(
      row({
        asks: [ask({ since: null }), ask({ since: daysAgo(2) }), old],
      })
    );
    expect(read).toEqual({ first: old, more: 2 });
    expect(asksOf(row({ asks: [] }))).toBeNull();
    expect(asksOf(row({ asks: null }))).toBeNull();
  });
});
