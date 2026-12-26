import { describe, expect, it } from "vitest";
import { mergeTrainLine } from "./mergeTrainLine";
import type { PrRow, ProposalDetail } from "./mergeTypes";
import { buildPipelineRows } from "./prPipeline";

const NOW = new Date(2026, 11, 25, 14, 52).getTime();
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

let nextNumber = 1;
function pr(repo: string, overrides: Partial<PrRow> = {}): PrRow {
  const pr_number = nextNumber++;
  return {
    repo: `qontinui/${repo}`,
    pr_number,
    branch: `b-${pr_number}`,
    base_branch: "main",
    head_sha: `sha-${pr_number}`,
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
    opened_at: hoursAgo(5),
    ...overrides,
  };
}

const landed = (repo: string, hours: number, overrides: Partial<PrRow> = {}) =>
  pr(repo, {
    pr_state: "merged",
    merged_at: hoursAgo(hours),
    merge_commit_sha: "f00",
    ...overrides,
  });

function attempt(prs: PrRow[], overrides: Partial<ProposalDetail> = {}) {
  return {
    proposal_id: "p",
    agent_id: "a",
    status: "queued",
    requires_clean_ci: true,
    created_at: hoursAgo(1),
    updated_at: hoursAgo(1),
    repos: prs.map(({ repo, branch, head_sha }) => ({
      repo,
      branch,
      head_sha,
    })),
    ...overrides,
  } as ProposalDetail;
}

const line = (
  prs: PrRow[],
  landedPrs: PrRow[] | null = [],
  proposals: ProposalDetail[] = [],
  landedReadAt: number | null = NOW
) =>
  mergeTrainLine({
    rows: buildPipelineRows(prs, proposals),
    prsReadAt: NOW,
    landed: landedPrs,
    landedReadAt,
    now: NOW,
  });

const finishedCount = (prs: PrRow[], proposals: ProposalDetail[] = []) =>
  Number(/Merge train: (\d+)/.exec(line(prs, [], proposals))?.[1] ?? 0);

describe("mergeTrainLine", () => {
  it("names the figures per repository and ends with the reading time", () => {
    expect(
      line(
        [
          pr("web"),
          pr("web"),
          pr("web", { opened_at: hoursAgo(6 * 24 + 1) }),
          pr("coord"),
          pr("coord"),
          pr("runner"),
          pr("schemas"),
          pr("supervisor"),
        ],
        [landed("coord", 9), landed("coord", 1 / 3), landed("runner", 1)]
      )
    ).toBe(
      "Merge train: 8 finished changes not in main, oldest opened 6 days ago. " +
        "Main last moved: web not in 48 h, coord 20 min ago, runner 1 h ago, " +
        "and 2 more repositories · read 14:52"
    );
  });

  it("says not read before the landed rows are there", () => {
    expect(line([pr("web")], null)).toBe(
      "Merge train: 1 finished change not in main, oldest opened 5 h ago. " +
        "Main last moved: not read · read 14:52"
    );
  });

  it("gives no age from landed rows that are no longer being read", () => {
    const at = (minutes: number) =>
      line([pr("web")], [landed("web", 4)], [], NOW - minutes * 60_000);
    expect(at(2)).toContain("Main last moved: web 4 h ago");
    expect(at(180)).toContain("Main last moved: not read since 11:52");
    expect(line([pr("web")], [], [], null)).toContain(
      "Main last moved: not read ·"
    );
  });

  it("does not claim main stood still when a landing carries no usable time", () => {
    for (const odd of [{ merged_at: null }, { base_branch: "develop" }]) {
      expect(line([pr("web")], [landed("web", 1, odd)])).toContain(
        "Main last moved: web not read"
      );
    }
  });

  it("is unread before the first good read, and says when nothing waits", () => {
    expect(
      mergeTrainLine({
        rows: [],
        prsReadAt: null,
        landed: null,
        landedReadAt: null,
        now: NOW,
      })
    ).toBe("Merge train: not read yet");
    expect(line([])).toBe(
      "Merge train: no finished changes waiting for main · read 14:52"
    );
  });

  it("counts green and queued changes, not drafts, conflicts, red or landed ones", () => {
    const red = { ci_conclusion: "failure" };
    expect(finishedCount([pr("web")])).toBe(1);
    expect(finishedCount([pr("web", { merge_status: "queued", ...red })])).toBe(
      1
    );
    for (const overrides of [
      { pr_state: "draft" },
      { merge_state_status: "DIRTY" },
      { merge_state_status: "DRAFT" },
      { merge_state_status: "UNKNOWN", mergeable: false },
      { merge_status: "conflicts" },
      red,
      { ci_lifecycle: "pending", ci_conclusion: null },
      { failing_contexts: ["security"] },
      { merge_status: "landed-open" },
    ]) {
      expect(
        finishedCount([pr("web", overrides)]),
        JSON.stringify(overrides)
      ).toBe(0);
    }
  });

  it("counts what the train carries, groups included, and not what it skips", () => {
    const pending = { ci_lifecycle: "pending", ci_conclusion: null };
    const a = pr("web", pending);
    const b = pr("coord", pending);
    expect(finishedCount([a, b])).toBe(0);
    expect(finishedCount([a, b], [attempt([a, b])])).toBe(2);
    expect(finishedCount([a], [attempt([a], { status: "conflict" })])).toBe(0);
    const green = pr("web");
    expect(
      finishedCount(
        [green],
        [attempt([green], { park_reason: "conflicting-head" })]
      )
    ).toBe(0);
    const other = pr("coord");
    expect(
      finishedCount(
        [green, other],
        [attempt([green, other], { park_reason: "conflicting-head" })]
      )
    ).toBe(0);
    // One of them also has a live attempt of its own.
    expect(
      finishedCount(
        [green, other],
        [
          attempt([green, other], { park_reason: "conflicting-head" }),
          attempt([green], { proposal_id: "p-2", status: "awaiting-ci" }),
        ]
      )
    ).toBe(1);
  });
});
