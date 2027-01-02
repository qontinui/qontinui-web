import { describe, expect, it } from "vitest";
import { oldestStopped } from "./oldestStopped";
import { daysAgo } from "./testData";

const unit = (slug: string, more: Record<string, unknown> = {}) => ({
  slug,
  title: `Plan: ${slug}`,
  last_recorded_change_at: daysAgo(40),
  ...more,
});
const group = (key: string | null, units: unknown[]) => ({
  key,
  kind: key === null ? "unattributed_repo" : "repo",
  classes: {},
  named: { stalled: { units, omitted: 0 } },
});
const state = (groups: unknown[], stalled: number | null = 9) => ({
  on_track: { state: "read", totals: { classes: { stalled } }, groups },
});

describe("what Home's read knows of the stopped plans", () => {
  it("is how many there are, and the oldest of each repository", () => {
    const read = oldestStopped(
      state([
        group("qontinui-web", [unit("new"), unit("both")]),
        group("qontinui-coord", [
          unit("both"),
          unit("old", { last_recorded_change_at: daysAgo(70) }),
          unit("young", { last_recorded_change_at: daysAgo(20) }),
        ]),
        group(null, [unit("alone", { last_recorded_change_at: daysAgo(90) })]),
      ])
    );
    expect(read).toMatchObject({ total: 9, ofEach: 3 });
    expect(read?.plans.map((p) => [p.slug, p.repos])).toEqual([
      ["alone", []],
      ["old", ["qontinui-coord"]],
      ["new", ["qontinui-web"]],
      ["both", ["qontinui-web", "qontinui-coord"]],
      ["young", ["qontinui-coord"]],
    ]);
  });

  it("counts from the start where no change is recorded, and ends with the undated", () => {
    const read = oldestStopped(
      state([
        group("qontinui-web", [
          unit("undated", { last_recorded_change_at: null }),
          unit("started", {
            last_recorded_change_at: null,
            first_in_progress_at: daysAgo(50),
          }),
        ]),
      ])
    );
    expect(read?.plans.map((p) => [p.slug, p.changedAt])).toEqual([
      ["started", daysAgo(50)],
      ["undated", null],
    ]);
  });

  it("leaves the marks of the text out of a name", () => {
    const read = oldestStopped(
      state([group("a", [unit("x", { title: "Plan: **The** `old` one" })])])
    );
    expect(read?.plans[0]?.title).toBe("The old one");
  });

  it.each([null, {}, { on_track: { state: "error" } }, state([], null)])(
    "is nothing when coord could not count them: %j",
    (answer) => {
      expect(oldestStopped(answer)).toBeNull();
    }
  );
});
