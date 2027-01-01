import { describe, expect, it } from "vitest";
import {
  activitySecs,
  countPrGroups,
  defaultPrGroup,
  matchesPrQuery,
  isDeployTracked,
  mergedHeadline,
  mergedPrs,
  prGroupOf,
  prRowStatus,
  prsHeadline,
  prsLevel,
  rowReason,
  shortDuration,
  sortPrs,
  type PrListRow,
} from "./prsView";

const pr = (over: Record<string, unknown> = {}): PrListRow =>
  ({
    repo: "qontinui/qontinui-web",
    pr_number: 1,
    branch: "feat/x",
    base_branch: "main",
    pr_state: "open",
    merge_status: "ready",
    blocking_summary: "",
    ...over,
  }) as unknown as PrListRow;

const freshen = (state: string) => ({
  state,
  attempts: 1,
  max_attempts: 6,
  last_attempt_at: null,
  skip: null,
  reason: "x",
});

const level = (rows: PrListRow[]) => prsLevel(countPrGroups(rows));

describe("prGroupOf", () => {
  it.each([
    [{ merge_status: "ci-failed" }, "stuck"],
    [{ merge_status: "conflicts" }, "stuck"],
    [{ merge_status: "behind-base", freshen: freshen("exhausted") }, "stuck"],
    [{ merge_status: "behind-base", freshen: freshen("eligible") }, "moving"],
    [{ merge_status: "predicate-blocked" }, "held"],
    [{ merge_status: "awaiting-specialist-review" }, "held"],
    [{ merge_status: "queued" }, "moving"],
    [{ merge_status: "landed-open", pr_state: "merged" }, "landed"],
    // coord names running checks before the hold; the hold still stops it.
    [
      {
        merge_status: "ci-pending",
        hold: { held_by: "coord", reason: "r", kind: "manual", since: null },
      },
      "held",
    ],
    [{ merge_status: "ci-pending", hold: null }, "moving"],
    // No reading served: nobody observed that coord will update it.
    [{ merge_status: "behind-base" }, "unknown"],
    [{ merge_status: "ci-failed-stale-base" }, "unknown"],
    [{ merge_status: "a-token-of-a-newer-coord" }, "unknown"],
    [{ merge_status: undefined }, "unknown"],
    // A draft stays a draft whatever its checks say.
    [{ merge_status: "ci-failed", pr_state: "draft" }, "draft"],
  ])("%o is %s", (row, group) => {
    expect(prGroupOf(pr(row))).toBe(group);
  });
});

describe("the sentence on top", () => {
  it("names what is stuck, why, and out of how many that are no draft", () => {
    const rows = [
      pr({ merge_status: "ci-failed" }),
      pr({ merge_status: "ci-failed" }),
      pr({ merge_status: "conflicts" }),
      pr({ merge_status: "repo-unreachable" }),
      pr({ merge_status: "predicate-blocked" }),
      pr(),
      pr({ pr_state: "draft", merge_status: "draft" }),
    ];
    expect(prsHeadline(rows)).toBe(
      "4 of 6 open PRs need someone: 2 with failed checks, 1 conflict, 1 other"
    );
    expect(level(rows)).toBe("red");
    expect(defaultPrGroup(countPrGroups(rows))).toBe("stuck");
  });

  it("is never calm while a status is unknown", () => {
    const rows = [pr({ merge_status: "behind-base" }), pr()];
    expect(prsHeadline(rows)).toBe("1 with unknown status");
    expect(level(rows)).toBe("amber");
  });

  it("is calm only when every row moves", () => {
    expect(prsHeadline([pr()])).toBe("Every open PR is moving on its own");
    expect(level([pr()])).toBe("green");
    expect(defaultPrGroup(countPrGroups([pr()]))).toBe("all");
  });

  it("says so when there are only drafts, or nothing", () => {
    expect(prsHeadline([pr({ pr_state: "draft" })])).toBe(
      "No open PRs except drafts"
    );
    expect(prsHeadline([])).toBe("No open PRs");
  });

  it("counts a landed change apart, and names it", () => {
    const landed = pr({ merge_status: "landed-open" });
    expect(countPrGroups([landed, pr()])).toMatchObject({
      landed: 1,
      moving: 1,
    });
    expect(prsHeadline([landed, pr()])).toBe(
      "Every open PR is moving on its own · 1 merged, not closed on GitHub yet"
    );
    expect(prsHeadline([landed])).toBe(
      "Nothing left to land · 1 merged, not closed on GitHub yet"
    );
    expect(prsHeadline([landed, pr({ merge_status: "ci-failed" })])).toBe(
      "1 of 1 open PR needs someone: 1 with failed checks · 1 merged, not closed on GitHub yet"
    );
    expect(prRowStatus(landed)).toMatchObject({
      label: "Merged",
      attention: "none",
    });
  });
});

describe("the merged tab", () => {
  const rows = [
    pr({ pr_number: 1, merge_status: "ci-failed" }),
    pr({
      pr_number: 2,
      merge_status: "merged",
      merged_at: "2026-12-31T10:00:00Z",
      deploy_state: "deployed",
    }),
    pr({
      pr_number: 3,
      merge_status: "merged",
      merged_at: "2026-12-31T12:00:00Z",
      deploy_state: "in-flight",
    }),
    pr({ pr_number: 4, merge_status: "merged" }),
    // The open pass's copy of #3, which GitHub still shows open.
    pr({
      pr_number: 3,
      merge_status: "landed-open",
      merged_at: "2026-12-31T12:00:00Z",
    }),
    // Landed, GitHub still shows it open: inside the 24 hours, and long ago.
    pr({
      pr_number: 5,
      merge_status: "landed-open",
      merged_at: "2026-12-31T11:00:00Z",
      deploy_state: "deployed",
    }),
    pr({
      pr_number: 6,
      merge_status: "landed-open",
      merged_at: "2026-12-20T11:00:00Z",
    }),
  ];
  const now = Date.parse("2026-12-31T20:00:00Z");

  it("drops the open rows the response also carries, newest land first", () => {
    expect(mergedPrs(rows, now).map((p) => p.pr_number)).toEqual([3, 5, 2, 4]);
  });

  it("counts the landed rows and what is not live", () => {
    expect(mergedHeadline(mergedPrs(rows, now))).toEqual({
      level: "amber",
      headline:
        "4 PRs merged in the last 24 hours · 1 not live yet · 1 without a deployment report",
    });
    expect(
      mergedHeadline([pr({ merge_status: "merged", deploy_state: "stale" })])
    ).toEqual({
      level: "red",
      headline:
        "1 PR merged in the last 24 hours · 1 with a deployment problem",
    });
    expect(
      mergedHeadline([pr({ merge_status: "merged", deploy_state: "unknown" })])
        .level
    ).toBe("amber");
    expect(mergedHeadline([]).level).toBe("green");
  });

  it("is not green when a repository that deploys reports nothing", () => {
    const silent = (repo: string, pr_number: number) =>
      pr({ repo, pr_number, merge_status: "merged" });
    expect(
      mergedHeadline([
        silent("qontinui/qontinui-web", 1),
        silent("qontinui/qontinui-coord", 2),
        silent("qontinui/qontinui-runner", 3),
      ])
    ).toEqual({
      level: "amber",
      headline:
        "3 PRs merged in the last 24 hours · 2 without a deployment report · 1 in repositories without tracking",
    });
    // coord never reports on this one, so its silence is no news.
    expect(mergedHeadline([silent("qontinui/qontinui-runner", 3)]).level).toBe(
      "green"
    );
    // coord's own rule: any owner, `qontinui-` and nothing else dropped.
    expect(isDeployTracked("acme/Qontinui-Coord")).toBe(true);
    expect(isDeployTracked("acme/acme-web")).toBe(false);
  });
});

describe("search", () => {
  const row = pr({
    pr_number: 2854,
    branch: "agent/aa-bb/pages-name-the-cause",
    merge_status: "ci-failed",
  });
  it.each([
    "2854",
    "#28",
    "web cause",
    "PAGES",
    "ci failed",
    "failed checks",
    "  ",
  ])("%o finds it", (q) => expect(matchesPrQuery(row, q)).toBe(true));
  it.each(["854", "web clock", "9"])("%o does not", (q) =>
    expect(matchesPrQuery(row, q)).toBe(false)
  );
});

describe("order, names and durations", () => {
  it("puts a row without the time last in every order", () => {
    const rows = [
      pr({ pr_number: 1 }),
      pr({
        pr_number: 2,
        opened_at: "2026-12-30T00:00:00Z",
        last_activity_secs: 5,
      }),
      pr({
        pr_number: 3,
        opened_at: "2026-12-01T00:00:00Z",
        last_activity_secs: 9,
      }),
    ];
    const order = (s: "oldest" | "newest" | "quiet") =>
      sortPrs(rows, s).map((p) => p.pr_number);
    expect(order("oldest")).toEqual([3, 2, 1]);
    expect(order("newest")).toEqual([2, 3, 1]);
    expect(order("quiet")).toEqual([3, 2, 1]);
  });

  it("names failing checks on a row that says it has them, beside a conflict too", () => {
    const failing = { failing_contexts: ["lint"], blocking_summary: "why" };
    expect(rowReason(pr({ merge_status: "ci-failed", ...failing }))).toBe(
      "lint"
    );
    expect(rowReason(pr({ merge_status: "conflicts", ...failing }))).toBe(
      "lint"
    );
    expect(
      rowReason(pr({ merge_status: "conflicts", blocking_summary: "DIRTY" }))
    ).toMatch(/^conflict with main/);
    expect(rowReason(pr())).toBeNull();
  });

  it("a served age keeps ageing after the read", () => {
    const row = pr({ last_activity_secs: 60 });
    expect(activitySecs(row, 1_000, 61_000)).toBe(120);
    expect(activitySecs(row, null, 61_000)).toBe(60);
    expect(activitySecs(pr(), 1_000, 61_000)).toBeNull();
  });

  it("an unknown duration is null, never zero", () => {
    expect(shortDuration(null)).toBeNull();
    expect(shortDuration(NaN)).toBeNull();
    expect(shortDuration(30)).toBe("<1m");
    expect(shortDuration(3 * 86_400 + 5)).toBe("3d");
  });
});
