import { describe, expect, it } from "vitest";
import type { PrRow, ProposalDetail } from "./mergeTypes";
import { buildPipelineRows, derivePipelineHealth } from "./prPipeline";
import {
  agentHandoverText,
  compareOldestFirst,
  countStuckReasons,
  deriveRepoBacklog,
  hasKnownOwner,
  lastLandedWords,
  stuckReasonOf,
} from "./repoBacklog";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function pr(overrides: Partial<PrRow> = {}): PrRow {
  return {
    repo: "o/a",
    pr_number: 1,
    branch: `b-${overrides.repo ?? "o/a"}-${overrides.pr_number ?? 1}`,
    base_branch: "main",
    head_sha: "abc",
    pr_state: "open",
    mergeable: true,
    merge_state_status: "CLEAN",
    review_decision: null,
    required_checks_satisfied: true,
    last_refreshed_at: ago(0),
    last_predicate_eval_at: null,
    ci_lifecycle: "complete",
    ci_conclusion: "success",
    correlation_id: null,
    opened_at: ago(10),
    ...overrides,
  };
}
const stuck = { mergeable: false, merge_state_status: "DIRTY" } as const;

describe("deriveRepoBacklog", () => {
  it("leaves drafts and landed ones out, and puts the most stuck first", () => {
    const rows = buildPipelineRows(
      [
        pr({ pr_number: 1 }),
        pr({ pr_number: 2, pr_state: "draft", opened_at: ago(900) }),
        pr({ pr_number: 3, pr_state: "merged", merged_at: ago(2) }),
        pr({ pr_number: 4, pr_state: "merged", merged_at: ago(1) }),
        pr({ repo: "o/b", pr_number: 5, ...stuck, opened_at: ago(50) }),
        pr({ repo: "o/done", pr_number: 6, pr_state: "merged" }),
      ],
      []
    );
    const backlog = deriveRepoBacklog(rows);
    expect(backlog.map((r) => [r.repo, r.open, r.stuck])).toEqual([
      ["o/b", 1, 1],
      ["o/a", 1, 0],
    ]);
    expect(backlog[1]?.oldestOpenedMs).toBe(Date.parse(ago(10)));
    expect(backlog[1]?.lastLandedMs).toBe(Date.parse(ago(1)));
  });

  it("counts attempts that are tested or landing, not those in line", () => {
    const attempt = (n: number, status: ProposalDetail["status"]) =>
      ({
        proposal_id: `p${n}`,
        agent_id: "agent",
        status,
        requires_clean_ci: true,
        created_at: ago(1),
        updated_at: ago(1),
        repos: [{ repo: "o/a", branch: `b-o/a-${n}`, head_sha: "x" }],
      }) as ProposalDetail;
    const rows = buildPipelineRows(
      [pr({ pr_number: 1 }), pr({ pr_number: 2 })],
      [attempt(1, "awaiting-ci"), attempt(2, "queued")]
    );
    expect(deriveRepoBacklog(rows)[0]?.testing).toBe(1);
  });

  it("has no oldest when coord gave no open time", () => {
    const rows = buildPipelineRows([pr({ opened_at: null })], []);
    expect(deriveRepoBacklog(rows)[0]?.oldestOpenedMs).toBeNull();
  });
});

describe("lastLandedWords", () => {
  const read = { loaded: true, failed: false, lookbackHours: 48 };
  const repo = deriveRepoBacklog(buildPipelineRows([pr()], []))[0]!;
  it("keeps unread, failed, undated and none apart", () => {
    expect(lastLandedWords(repo, read, NOW)).toBe(">48h");
    expect(lastLandedWords(repo, { ...read, loaded: false }, NOW)).toBe("–");
    expect(
      lastLandedWords(repo, { ...read, loaded: false, failed: true }, NOW)
    ).toBe("not read");
    expect(lastLandedWords({ ...repo, landedUndated: true }, read, NOW)).toBe(
      "?"
    );
    expect(
      lastLandedWords({ ...repo, lastLandedMs: NOW - 180_000 }, read, NOW)
    ).toBe("3m");
  });
});

describe("the list of what needs someone", () => {
  const rows = buildPipelineRows(
    [
      pr({ pr_number: 1, ...stuck, opened_at: ago(5) }),
      pr({ pr_number: 2, ...stuck, opened_at: null }),
      pr({
        pr_number: 3,
        merge_state_status: "UNSTABLE",
        ci_conclusion: "failure",
        failing_contexts: ["lint"],
        opened_at: ago(50),
      }),
    ],
    []
  );

  it("sorts oldest first and an unknown age last", () => {
    expect([...rows].sort(compareOldestFirst).map((r) => r.prNumber)).toEqual([
      3, 1, 2,
    ]);
  });

  it("counts the reasons, most frequent first", () => {
    expect(countStuckReasons(rows)).toEqual([
      { problem: "conflict", count: 2 },
      { problem: "checks", count: 1 },
    ]);
  });

  it("counts a speculative test as in test, like the shared rule", () => {
    const inTest = buildPipelineRows(
      [pr({ pr_number: 1 })],
      [
        {
          proposal_id: "p",
          agent_id: "agent",
          status: "speculative-ci",
          requires_clean_ci: true,
          created_at: ago(1),
          updated_at: ago(1),
          repos: [{ repo: "o/a", branch: "b1", head_sha: "1", pr_number: 1 }],
        } as unknown as ProposalDetail,
      ]
    );
    expect(deriveRepoBacklog(inTest)[0]!.testing).toBe(1);
    expect(derivePipelineHealth(inTest, Date.now()).inFlight).toBe(1);
  });

  it("hands over links and reasons, and asks to check for an owner", () => {
    const text = agentHandoverText(rows);
    expect(text).toContain("These 3 changes");
    expect(text).toContain("no other session already works on it");
    expect(text).toMatch(
      /https:\/\/github\.com\/o\/a\/pull\/3 \(Failed checks: [^)]*\); failing checks: lint/
    );
  });
});

describe("rows coord serves a next step for", () => {
  const row = buildPipelineRows(
    [
      pr({
        next_step: {
          action: "fix_red",
          actor: "agent_session",
          summary: "Fix the lint check.",
          owner_session: { session_id: "11111111-2222" },
        },
      }),
    ],
    []
  )[0]!;

  it("takes reason and copied text from the step the row shows", () => {
    // GitHub alone reads this row as ready.
    expect(row.status.kind).toBe("ready");
    expect(stuckReasonOf(row)).toBe("checks");
    const text = agentHandoverText([row]);
    expect(text).toContain(": Fix the lint check.)");
    expect(text).not.toContain("Ready");
    expect(text).toContain("session 11111111-2222 works on it");
    expect(hasKnownOwner(row)).toBe(true);
  });
});

describe("a change that spans repositories", () => {
  it("counts in each of them, and its text names them all", () => {
    const rows = buildPipelineRows(
      [],
      [
        {
          proposal_id: "g",
          agent_id: "agent",
          status: "conflict",
          requires_clean_ci: true,
          created_at: ago(1),
          updated_at: ago(1),
          repos: [
            { repo: "o/a", branch: "x", head_sha: "1" },
            { repo: "o/b", branch: "x", head_sha: "2" },
          ],
        } as ProposalDetail,
      ]
    );
    expect(
      deriveRepoBacklog(rows).map((r) => [r.repo, r.open, r.stuck])
    ).toEqual([
      ["o/a", 0, 1],
      ["o/b", 0, 1],
    ]);
    expect(agentHandoverText(rows)).toContain("o/a + o/b, branch x");
  });
});
