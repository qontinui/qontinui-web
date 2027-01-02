import { describe, expect, it } from "vitest";
import { daysAgo, NOW } from "@/components/admin/coord/plan-progress/testData";
import { HOUR } from "@/components/admin/coord/plan-progress/words";
import type { SubprojectHistoryEntry } from "@/lib/api/operations/coordSubprojects";
import { groupChanges } from "./groupChanges";
import { group, start, unit } from "./testGroup";

describe("what happened in a group", () => {
  const event = (
    at: string,
    name: string,
    detail: Record<string, unknown> = {}
  ): SubprojectHistoryEntry => ({ at, event: name, detail });
  const joined = (at: string, id: string, via = "gate_continuation") =>
    event(at, "member_added", {
      member_kind: "session",
      agent_session_id: id,
      joined_via: via,
    });
  const whatOf = (
    history: SubprojectHistoryEntry[],
    more: Parameters<typeof group>[0] = {}
  ) => groupChanges(group({ history, ...more }))?.map((c) => c.what);

  it("is one line a day for each kind of thing, the newest first", () => {
    const note = { cleared: false };
    expect(
      whatOf([
        event(daysAgo(9), "created"),
        joined(daysAgo(9), "a", "root"),
        joined(daysAgo(3), "b"),
        joined(daysAgo(3), "c"),
        event(daysAgo(2), "note_written", note),
        event(daysAgo(2), "note_written", note),
        event(daysAgo(1), "closed", { status: "done" }),
      ])
    ).toEqual([
      "It was marked as done.",
      "Its note was written, 2 times.",
      "2 sessions joined.",
      "1 session joined.",
      "It was made.",
    ]);
  });

  it("has the time of the last one of its day", () => {
    const at = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
    const lines = groupChanges(
      group({
        history: [event(at(5), "note_written"), event(at(2), "note_written")],
      })
    );
    expect(lines?.map((l) => [l.at, l.what])).toEqual([
      [NOW - 2 * HOUR, "Its note was written, 2 times."],
    ]);
  });

  it("names the plans", () => {
    const plan = (slug: string) =>
      event(daysAgo(3), "member_added", {
        member_kind: "work_unit",
        work_unit_id: `unit-of-${slug}`,
      });
    const work_units = ["a", "b", "c", "d"].map((slug) =>
      unit(slug, { title: `Plan: ${slug.toUpperCase()}` })
    );
    expect(whatOf([plan("a")], { work_units })).toEqual([
      "The plan “A” joined.",
    ]);
    expect(whatOf(["a", "b"].map(plan), { work_units })).toEqual([
      "The plans “A” and “B” joined.",
    ]);
    expect(whatOf(["a", "b", "c", "d"].map(plan), { work_units })).toEqual([
      "The plans “A”, “B” and 2 more joined.",
    ]);
    expect(whatOf(["x", "y"].map(plan))).toEqual(["2 plans joined."]);
  });

  it("names what left, but not the place that a start held until it reported", () => {
    const left = (detail: Record<string, unknown>) =>
      event(daysAgo(1), "member_removed", detail);
    expect(
      whatOf([
        left({ agent_session_id: null, work_unit_id: null }),
        left({ agent_session_id: "a", work_unit_id: null }),
        left({ agent_session_id: null, work_unit_id: "x" }),
      ])
    ).toEqual(["1 plan left.", "1 session left."]);
  });

  it("counts a start once, also when it reported later", () => {
    const began = event(daysAgo(1), "member_added", {
      member_kind: "session",
      agent_session_id: null,
      coord_session_id: "c-1",
    });
    expect(whatOf([began, joined(daysAgo(1), "a")])).toEqual([
      "1 session joined.",
    ]);
    expect(whatOf([began], { sessions: [start(daysAgo(1))] })).toEqual([
      "1 session joined.",
    ]);
  });

  it("tells splits and merges apart from the rest", () => {
    expect(
      whatOf([
        joined(daysAgo(1), "a", "merge"),
        joined(daysAgo(1), "b", "merge"),
        joined(daysAgo(1), "c", "split"),
        joined(daysAgo(1), "d"),
        event(daysAgo(0), "closed", { status: "merged" }),
      ])
    ).toEqual([
      "It was merged into another group.",
      "1 session joined.",
      "1 session came from another group.",
      "2 sessions came with a merged group.",
    ]);
  });

  it("says when its note was emptied, and passes over what it does not know", () => {
    expect(
      whatOf([
        event(daysAgo(1), "note_written", { cleared: true }),
        event(daysAgo(0), "brand_new", { a: { b: 1 } }),
        event("no date", "created"),
      ])
    ).toEqual(["Its note was emptied."]);
  });

  it("is not known when it was not sent", () => {
    expect(groupChanges(group({ history: undefined }))).toBeNull();
  });
});
