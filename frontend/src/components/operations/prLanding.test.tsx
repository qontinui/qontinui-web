/**
 * One set of pull requests through `/admin/coord/prs` and through
 * `/admin/coord/pipeline`: the same changes stuck, for the same first reason,
 * out of the same total. On 2027-01-01 the pages said 253 and 248, and one
 * named a conflict where the other named failed checks.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MergePipelineData } from "./useMergePipelineData";
import type { PrRow, ProposalDetail, ProposalStatus } from "./mergeTypes";

const emptyData = {
  proposals: [],
  prs: [],
  mergedPrs: [],
  mergedError: null,
  prsError: null,
  prsLoaded: true,
  mergedCount: 0,
  economicsByRepo: {},
  suggestions: [],
  gateBlocks: [],
  gateTotalBlocks: 0,
  gateTotalEvals: null,
  error: null,
  suggestionBusy: null,
  onSuggestionAction: () => {},
  refetch: () => {},
};
const hookData = vi.hoisted(() => ({ current: {} as unknown }));
vi.mock("./useMergePipelineData", () => ({
  useMergePipelineData: () => hookData.current,
  MERGED_LOOKBACK_HOURS: 48,
}));
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: vi.fn() },
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

import { PrsTable } from "@/app/(app)/admin/coord/prs/_components/PrsTable";
import {
  countPrGroups,
  prGroupOf,
  prRowStatus,
  prsHeadline,
  rowReason,
  type PrListRow,
} from "@/app/(app)/admin/coord/prs/prsView";
import { handoverItemOf, handoverText } from "./agentHandover";
import { MergePipeline } from "./MergePipeline";
import { actionLabel } from "./nextStepStatus";
import { agentHandoverText } from "./repoBacklog";
import {
  alsoWords,
  countLandings,
  landingOf,
  LANDING_PROBLEM_LABEL,
  type LandingInput,
} from "./prLanding";
import { PR_ATTENTION_BY_MERGE_STATUS } from "./prMergeStatus";
import {
  buildPipelineRows,
  matchesFilter,
  matchesQuery,
  rowLanding,
  rowStatus,
  type PipelineRow,
} from "./prPipeline";
import { countStuckReasons, deriveRepoBacklog } from "./repoBacklog";

const HOUR = 3600;
const conflict = { mergeable: false, merge_state_status: "DIRTY" } as const;
const failed = {
  ci_lifecycle: "complete",
  ci_conclusion: "failure",
  failing_contexts: ["lint"],
} as const;
const hold = { held_by: "coord", reason: "r", kind: "manual", since: null };
const freshen = (state: string) =>
  ({ state, attempts: 1, max_attempts: 6 }) as PrRow["freshen"];

let next = 0;
function pr(over: Partial<PrRow> = {}): PrRow {
  next += 1;
  return {
    repo: "o/a",
    pr_number: next,
    branch: `b${next}`,
    base_branch: "main",
    head_sha: "abc",
    pr_state: "open",
    mergeable: true,
    merge_state_status: "CLEAN",
    review_decision: null,
    required_checks_satisfied: true,
    last_refreshed_at: null,
    last_predicate_eval_at: null,
    ci_lifecycle: "complete",
    ci_conclusion: "success",
    correlation_id: null,
    merge_status: "ready",
    blocking_summary: "",
    ...over,
  };
}

/** The queue as coord serves it beside these rows: the live attempts only. */
function queueOf(prs: PrRow[]): ProposalDetail[] {
  return prs
    .filter((p) => p.proposal_status && p.proposal_status !== "conflict")
    .map(
      (p) =>
        ({
          proposal_id: `p${p.pr_number}`,
          agent_id: "agent",
          status: p.proposal_status as ProposalStatus,
          requires_clean_ci: true,
          created_at: "2027-01-01T00:00:00Z",
          updated_at: "2027-01-01T00:00:00Z",
          repos: [{ repo: p.repo, branch: p.branch, head_sha: p.head_sha }],
        }) as ProposalDetail
    );
}

const pipelineOf = (prs: PrRow[]): PipelineRow[] =>
  buildPipelineRows(prs, queueOf(prs));
const asListed = (prs: PrRow[]) => prs as unknown as PrListRow[];

describe("what has to be solved first", () => {
  it.each<[string, LandingInput, string, string | null, string | null]>([
    [
      "a conflict before failed checks, whichever coord names",
      { ...conflict, ...failed, merge_status: "ci-failed" },
      "stuck",
      "conflict",
      "also failed checks",
    ],
    [
      "a conflict while coord still reads the checks as running",
      { ...conflict, merge_status: "ci-pending", ci_lifecycle: "pending" },
      "stuck",
      "conflict",
      null,
    ],
    [
      "a conflict the merge train has in line",
      { ...conflict, merge_status: "conflicts", proposal_status: "queued" },
      "stuck",
      "conflict",
      null,
    ],
    [
      "the old base before the checks that ran on it",
      {
        ...failed,
        merge_status: "ci-failed-stale-base",
        freshen: freshen("ineligible"),
      },
      "stuck",
      "behind",
      "also failed checks",
    ],
    [
      "nothing yet when it is not known who updates the old base",
      { ...failed, merge_status: "ci-failed-stale-base" },
      "unknown",
      null,
      null,
    ],
    [
      "an old base nobody touched for two days",
      {
        ...failed,
        merge_status: "ci-failed-stale-base",
        last_activity_secs: 48 * HOUR,
      },
      "stuck",
      "behind",
      "also failed checks",
    ],
    [
      "one failed check while others run",
      {
        merge_status: "ci-pending",
        ci_lifecycle: "pending",
        failing_contexts: ["lint"],
      },
      "stuck",
      "checks",
      null,
    ],
    [
      "nothing when a runner died",
      { ...failed, merge_status: "ci-failed-infra-kill" },
      "held",
      null,
      null,
    ],
    [
      "nothing for a branch the merge train brings up to date itself",
      {
        merge_status: "behind-base",
        freshen: freshen("suppressed"),
        proposal_status: "queued",
      },
      "moving",
      null,
      null,
    ],
    [
      "the overlap, once it lasted too long",
      {
        merge_status: "queued",
        proposal_status: "blocked-by-overlap",
        last_activity_secs: 48 * HOUR,
      },
      "stuck",
      "overlap",
      null,
    ],
    [
      "a hold's own release, behind main or not",
      {
        merge_status: "predicate-blocked",
        merge_state_status: "BEHIND",
        last_activity_secs: 48 * HOUR,
        hold,
      },
      "held",
      null,
      null,
    ],
    [
      "the fix, when a held change has a conflict",
      { ...conflict, merge_status: "conflicts", hold },
      "stuck",
      "conflict",
      null,
    ],
    [
      "coord's own step, when it serves one",
      {
        merge_status: "ready",
        next_step: { action: "fix_red", actor: "agent_session" },
      },
      "stuck",
      "checks",
      null,
    ],
    [
      "nothing on a draft",
      { ...conflict, ...failed, pr_state: "draft", merge_status: "draft" },
      "draft",
      null,
      null,
    ],
  ])("%s", (_name, row, standing, problem, also) => {
    const landing = landingOf(row);
    expect(landing.standing).toBe(standing);
    expect(landing.problem).toBe(problem);
    expect(alsoWords(landing)).toBe(also);
  });
});

describe("the sentence beside the problem", () => {
  const promises = {
    ...conflict,
    ...failed,
    blocking_summary: "CI failed; an override would land this PR as-is",
  };
  it.each(["ci-failed", "ci-failed-stale-base", "ci-pending"])(
    "explains the conflict, not what coord says about %s",
    (merge_status) => {
      const row = pr({
        ...promises,
        merge_status,
        freshen: freshen("eligible"),
      });
      const shown = [
        prRowStatus(asListed([row])[0]!),
        rowStatus(pipelineOf([row])[0]!),
      ];
      for (const status of shown) {
        expect(status.label).toBe("Merge conflict");
        expect(status.reason).toContain("conflict");
        expect(status.reason).not.toMatch(/will update|override|CI failed/);
      }
    }
  );

  it.each([
    ["behind-base", "eligible"],
    ["behind-base", "in_progress"],
    ["ci-failed-stale-base", "in_progress"],
  ] as const)(
    "promises no update on a branch left behind for over a day (%s, %s)",
    (merge_status, state) => {
      const row = pr({
        merge_status,
        merge_state_status: "BEHIND",
        freshen: freshen(state),
        last_activity_secs: 30 * 3600,
      });
      const shown = [
        prRowStatus(asListed([row])[0]!),
        rowStatus(pipelineOf([row])[0]!),
      ];
      for (const status of shown) {
        expect(status.label).toBe("Behind main");
        expect(status.reason).not.toMatch(/will update|is updating/);
      }
    }
  );

  it.each([
    [
      "a failed merge attempt",
      { merge_status: "unknown", mergeable: null, proposal_status: "conflict" },
      "the last merge attempt failed",
    ],
    [
      "requested changes",
      {
        merge_status: "predicate-blocked",
        merge_state_status: "BLOCKED" as const,
        review_decision: "CHANGES_REQUESTED",
      },
      "a reviewer requested changes",
    ],
    [
      "a check to run again",
      {
        ...failed,
        merge_status: "ci-failed",
        blocking_summary: "CI failed: push a fix",
        next_step: { action: "rerun_infra", actor: "operator" },
      },
      "run the check again",
    ],
  ])("says what is known about %s", (_, over, words) => {
    expect(prRowStatus(asListed([pr(over)])[0]!).reason).toContain(words);
  });

  it.each(["o/a", "qontinui/qontinui-runner"])(
    "tells how old a conflict is, alike on both pages (%s)",
    (repo) => {
      const row = pr({
        ...conflict,
        repo,
        merge_status: "conflicts",
        conflict_age_secs: 5 * 86_400,
      });
      const words = "conflict with main for 5d: resolve that first";
      expect(prRowStatus(asListed([row])[0]!).reason).toContain(words);
      expect(rowStatus(pipelineOf([row])[0]!).reason).toContain(words);
    }
  );

  it("names the base of a stacked change in words, not by its ids", () => {
    const row = pr({
      ...conflict,
      merge_status: "conflicts",
      base_branch: "agent/eb2155ed4152-01a11b525a/labels",
    });
    const words = "conflict with the change it is stacked on: resolve";
    expect(prRowStatus(asListed([row])[0]!).reason).toContain(words);
    expect(rowStatus(pipelineOf([row])[0]!).reason).toContain(words);
  });

  it("explains coord's step, not another problem, when it has no summary", () => {
    const row = pr({
      ...conflict,
      ...failed,
      merge_status: "ci-failed",
      blocking_summary: "CI failed on lint",
      next_step: { action: "resolve_conflict", actor: "author" },
    });
    expect(rowReason(asListed([row])[0]!)).toContain("conflict with main");
  });

  it("does not say the train has a change whose attempt failed", () => {
    const row = pr({
      ...failed,
      merge_status: "ci-failed",
      proposal_status: "conflict",
      next_step: { action: "refresh_verdict", actor: "coord" },
    });
    expect(prRowStatus(asListed([row])[0]!).label).not.toBe(
      "in the merge train"
    );
  });

  it("keeps coord's sentence when it is about the problem shown", () => {
    const row = pr({
      ...failed,
      merge_status: "ci-failed",
      blocking_summary: "CI failed: lint",
    });
    expect(prRowStatus(asListed([row])[0]!).reason).toBe("CI failed: lint");
  });

  it("names coord's step, never a red Ready", () => {
    const row = pr({
      merge_status: "ready",
      next_step: {
        action: "retarget",
        actor: "author",
        summary: "Aim at main",
      },
    });
    expect(prRowStatus(asListed([row])[0]!)).toMatchObject({
      label: "Retarget base",
      reason: "Aim at main",
    });
    expect(rowStatus(pipelineOf([row])[0]!).label).toBe("Retarget base");
  });
});

describe("both pages read the same rows alike", () => {
  // Every state coord names, crossed with what GitHub and the train say.
  const grid: PrRow[] = [];
  const tokens = [
    ...Object.keys(PR_ATTENTION_BY_MERGE_STATUS),
    "a-token-of-a-newer-coord",
    undefined,
  ];
  for (const merge_status of tokens)
    for (const github of [
      {},
      conflict,
      failed,
      { ...conflict, ...failed },
      { merge_state_status: "BEHIND" as const },
      { merge_state_status: "BLOCKED" as const },
      {
        merge_state_status: "BLOCKED" as const,
        review_decision: "REVIEW_REQUIRED" as const,
      },
      {
        merge_state_status: "UNSTABLE" as const,
        ci_lifecycle: "pending",
        ci_conclusion: null,
      },
      // The aggregate of the head before this one.
      {
        merge_state_status: "UNSTABLE" as const,
        ci_lifecycle: "pending",
        ci_conclusion: "failure",
      },
      { mergeable: null, merge_state_status: null },
      { merge_state_status: "BEHIND" as const, freshen: freshen("eligible") },
      { merge_state_status: "BEHIND" as const, freshen: freshen("exhausted") },
      { hold },
      { ...conflict, hold },
      ...["author", "operator", "coord", "ci", "nobody", "x"].map((actor) => ({
        next_step: { action: "diagnose", actor },
      })),
    ])
      for (const proposal_status of [
        undefined,
        "queued",
        "awaiting-ci",
        "blocked-by-overlap",
        "conflict",
      ])
        for (const last_activity_secs of [HOUR, 48 * HOUR])
          for (const pr_state of ["open", "draft"])
            grid.push(
              pr({
                ...github,
                ...(merge_status ? { merge_status } : {}),
                ...(merge_status === undefined
                  ? { merge_status: undefined as unknown as string }
                  : {}),
                proposal_status,
                last_activity_secs,
                pr_state,
              })
            );

  const byNumber = new Map(asListed(grid).map((p) => [p.pr_number, p]));
  const rows = pipelineOf(grid);

  it("names the same changes, problems and words", () => {
    expect(rows).toHaveLength(grid.length);
    for (const row of rows) {
      const listed = byNumber.get(row.prNumber!)!;
      const say = JSON.stringify(row.pr);
      const stuck = prGroupOf(listed) === "stuck";
      expect(matchesFilter(row, "attention"), say).toBe(stuck);
      if (!stuck) continue;
      expect(rowLanding(row)?.problem, say).toBe(landingOf(listed).problem);
      expect(rowStatus(row).label, say).toBe(prRowStatus(listed).label);
    }
  });

  it("never shows a red badge on a change neither page counts", () => {
    for (const row of rows) {
      if (matchesFilter(row, "attention")) continue;
      const listed = byNumber.get(row.prNumber!)!;
      const say = JSON.stringify(row.pr);
      expect(rowStatus(row).attention, say).not.toBe("author");
      if (prGroupOf(listed) !== "draft")
        expect(prRowStatus(listed).attention, say).not.toBe("author");
    }
  });

  it("gives the same totals", () => {
    const counts = countLandings(asListed(grid).map(landingOf));
    const groups = countPrGroups(asListed(grid));
    const backlog = deriveRepoBacklog(rows);
    const sum = (of: "open" | "stuck") =>
      backlog.reduce((n, r) => n + r[of], 0);
    expect(counts.stuck).toBeGreaterThan(0);
    expect(sum("stuck")).toBe(groups.stuck);
    expect(sum("open")).toBe(counts.open);
    expect(
      countStuckReasons(rows.filter((r) => matchesFilter(r, "attention")))
    ).toEqual(counts.problems);
  });
});

describe("what the two pages say about one change", () => {
  const step = {
    action: "fix_red",
    actor: "agent_session",
    summary: "Fix the lint check.",
    owner_session: { session_id: "11111111-2222" },
  };

  it.each([
    [
      "with coord's step",
      { ...failed, merge_status: "ci-failed", next_step: step },
    ],
    [
      "with two problems",
      { ...conflict, ...failed, merge_status: "ci-failed" },
    ],
  ])("is the same copied text, %s", (_, over) => {
    const row = pr({ ...over, failing_contexts: ["lint"] });
    const text = handoverText([handoverItemOf(asListed([row])[0]!)]);
    expect(agentHandoverText(pipelineOf([row]))).toBe(text);
    expect(text).toContain("no other session already works on it");
    expect(text).toContain("failing checks: lint");
    if ("next_step" in over)
      expect(text).toContain("session 11111111-2222 works on it");
  });

  it.each([
    ["stuck", { next_step: step }, "Needs someone: Failed checks"],
    [
      "held",
      {
        next_step: { action: "hold", actor: "nobody" },
        hold,
        blocking_summary: "waits for the release window",
      },
      "Held back",
    ],
    [
      "in checks",
      {
        merge_status: "ci-pending",
        merge_state_status: "BLOCKED" as const,
        ci_lifecycle: "pending",
        next_step: {
          action: "wait_ci",
          actor: "ci",
          summary: "push failed: https://x:secret@github.com/o/r",
        },
      },
      "Moving",
    ],
  ])("is the same badge and opened row when it is %s", (_, over, counted) => {
    window.history.replaceState(null, "", "/");
    const prs = [pr({ merge_status: "ready", ...over })];
    const read = () => screen.getByTestId("next-step-detail").textContent;

    const list = render(<PrsTable prs={asListed(prs)} />);
    const badge = screen.getByTestId("next-step-cell").textContent;
    fireEvent.click(screen.getByTestId("pr-row-toggle"));
    const detail = read();
    expect(detail).toContain(`Counted as${counted}`);
    expect(detail).not.toContain("x:secret@");
    const reasons = [
      screen
        .getByTestId("prs-table")
        .textContent!.includes("waits for the release window"),
      true,
    ];
    list.unmount();

    hookData.current = {
      ...emptyData,
      proposals: queueOf(prs),
      prs,
    } satisfies MergePipelineData;
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-all"));
    expect(screen.getByTestId("next-step-cell").textContent).toBe(badge);
    fireEvent.click(
      screen.getByTestId("pipeline-row").querySelector("button")!
    );
    expect(read()).toBe(detail);
    if ("blocking_summary" in over)
      expect(reasons).toEqual([
        true,
        screen
          .getByTestId("pipeline-row")
          .textContent!.includes("waits for the release window"),
      ]);
    expect(
      pipelineOf(prs).every((r) =>
        matchesQuery(r, actionLabel(over.next_step.action))
      )
    ).toBe(true);
  });
});

describe("the two pages on screen", () => {
  it("show the same numbers, reasons and second problem", () => {
    window.history.replaceState(null, "", "/");
    const prs = [
      pr({ ...conflict, ...failed, merge_status: "ci-failed" }),
      pr({ ...conflict, ...failed, merge_status: "ci-failed" }),
      pr({ ...conflict, merge_status: "conflicts", proposal_status: "queued" }),
      pr({ ...failed, merge_status: "ci-failed" }),
      pr({ merge_status: "ready-but-unlanded" }),
      pr({ merge_status: "predicate-blocked" }),
      pr({ merge_status: "unknown" }),
      pr(),
      pr({ pr_state: "draft", merge_status: "draft", ...conflict }),
    ];
    hookData.current = {
      ...emptyData,
      proposals: queueOf(prs),
      prs,
    } satisfies MergePipelineData;

    expect(prsHeadline(asListed(prs))).toBe(
      "5 of 8 open PRs need someone: 3 conflicts (2 also failed checks), 1 with failed checks, 1 other"
    );
    const list = render(<PrsTable prs={asListed(prs)} />);
    expect(screen.getByTestId("prs-group-stuck")).toHaveTextContent("5");
    expect(screen.getAllByTestId("row-also")).toHaveLength(2);
    const options = [
      ...screen.getByTestId("prs-filter-status").querySelectorAll("option"),
    ].map((o) => o.textContent);
    expect(options).toContain("Merge conflict (3)");
    list.unmount();

    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-filter-attention")).toHaveTextContent(
      "5"
    );
    expect(screen.getByTestId("merge-by-repo-counts")).toHaveTextContent(
      "8 open PRs: 5 need someone, 1 held back, 1 unknown, 1 moving, plus 1 draft"
    );
    expect(screen.getByTestId("stuck-reason-conflict")).toHaveTextContent(
      `${LANDING_PROBLEM_LABEL.conflict}3`
    );
    expect(screen.getByTestId("stuck-conflict-and-checks")).toHaveTextContent(
      "2 of the conflicts also have failed checks"
    );
    expect(screen.getAllByTestId("row-also")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("stuck-reason-conflict"));
    expect(screen.getAllByTestId("pipeline-row")).toHaveLength(3);
  });

  it("mark a held change whether it is stuck or still in checks", () => {
    const prs = [
      pr({ ...conflict, merge_status: "conflicts", hold }),
      pr({ merge_status: "ci-pending", ci_lifecycle: "pending", hold }),
      pr({ ...failed, merge_status: "ci-failed" }),
    ];
    hookData.current = { ...hookData.current!, proposals: queueOf(prs), prs };
    render(<MergePipeline />);
    expect(screen.getAllByTestId("row-held")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("pipeline-filter-all"));
    expect(screen.getAllByTestId("row-held")).toHaveLength(2);
  });
});
