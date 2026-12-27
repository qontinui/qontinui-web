import { describe, it, expect } from "vitest";
import {
  buildRepoTrainRows,
  buildTrainSummary,
  deriveMergePace,
  deriveQueueTime,
  deriveRepoChurn,
  effectiveMergeStatus,
  fallbackMergeStatus,
  formatChurnValue,
  formatDuration,
  perRepoCapHint,
  slotScopeNote,
} from "./trainActivity";
import { redactSecrets } from "./mergeTypes";
import type {
  MergeEconomics,
  PrRow,
  ProposalDetail,
  RepoIntake,
  TrainHealth,
} from "./mergeTypes";

// A fixed clock so every age assertion is exact rather than flaky.
const NOW = Date.parse("2026-07-25T12:00:00.000Z");
const ago = (secs: number) => new Date(NOW - secs * 1000).toISOString();

function proposal(overrides: Partial<ProposalDetail> = {}): ProposalDetail {
  return {
    proposal_id: "p1",
    agent_id: "a1",
    status: "queued",
    requires_clean_ci: true,
    created_at: ago(600),
    updated_at: ago(600),
    repos: [{ repo: "qontinui/web", branch: "feat/x", head_sha: "abc" }],
    ...overrides,
  };
}

function pr(overrides: Partial<PrRow> = {}): PrRow {
  return {
    repo: "qontinui/web",
    pr_number: 1,
    branch: "feat/x",
    base_branch: "main",
    head_sha: "abc",
    pr_state: "open",
    mergeable: true,
    merge_state_status: "CLEAN",
    review_decision: null,
    required_checks_satisfied: true,
    last_refreshed_at: ago(300),
    last_predicate_eval_at: ago(300),
    ci_lifecycle: "complete",
    ci_conclusion: "success",
    correlation_id: null,
    ...overrides,
  };
}

describe("redactSecrets", () => {
  // Verified against live coord data on 2026-07-25: merge_proposals.error
  // stores the failing clone command verbatim, credentials included.
  it("strips the token out of a coord clone-failure error", () => {
    const raw =
      "dry-rebase setup failed for synth/term: git clone " +
      "https://x-access-token:gho_0000EXAMPLEONLYNOTAREALTOKEN0000@github.com/synth/term.git " +
      "-> /root/.qontinui/coord-merge-scratch/synth/term failed: remote: Repository not found.";
    const out = redactSecrets(raw);
    expect(out).not.toContain("gho_0000EXAMPLEONLYNOTAREALTOKEN0000");
    expect(out).toContain("https://***:***@github.com/synth/term.git");
    // The diagnostic content must survive — redaction, not truncation.
    expect(out).toContain("Repository not found");
  });

  it("strips a bare token not embedded in a URL", () => {
    expect(redactSecrets("header was ghp_abcdefghij0123456789xyz")).toBe(
      "header was gh*_***"
    );
    expect(redactSecrets("token github_pat_11ABCDEFG0123456789_abcdefg")).toBe(
      "token github_pat_***"
    );
  });

  it("strips a tokenless credential URL (the other git form)", () => {
    // `https://<token>@host` carries no colon, so the userinfo regex that
    // required `user:pass@` let any non-`gh*_`-prefixed token straight through.
    const out = redactSecrets(
      "git clone https://0123456789abcdef0123456789abcdef01234567@github.com/o/r.git failed"
    );
    expect(out).not.toContain("0123456789abcdef");
    expect(out).toContain("https://***@github.com/o/r.git");
  });

  it("strips an Authorization header", () => {
    // coord's git-door push carries an agent JWT via `http.extraHeader`, and
    // the whole command lands in the error text.
    const out = redactSecrets(
      "git -c http.extraHeader='Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def' push failed"
    );
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(out).toContain("Bearer ***");
  });

  it("leaves ordinary prose alone", () => {
    // The unanchored rule mangled coord's own error text: "token
    // authentication failed" and "basic reachability check failed" both
    // contain a keyword followed by a long word. Redaction, not truncation.
    for (const prose of [
      "token authentication failed for user bob",
      "basic reachability check failed after 3 attempts",
      "bearer of this proposal is unknown, investigating",
    ]) {
      expect(redactSecrets(prose)).toBe(prose);
    }
  });

  it("still strips credential-shaped token flags", () => {
    // The fixture values keep the `EXAMPLE-TOKEN` prefix ON PURPOSE. They have
    // to be credential-SHAPED to exercise the rule, which means gitleaks'
    // `generic-api-key` detector matches them too — an opaque-looking value
    // after a `token=` assignment failed the secret scan on this very PR. The
    // repo's .gitleaks.toml already allowlists
    // `(example|dummy|test|…)[-_]?(token|secret|key)`, so naming them this way
    // keeps the scan honest for everyone else instead of widening the config
    // for us. Do not "tidy" the prefix away — and do not quote a real-shaped
    // example in this comment, which trips the scanner just as readily.
    expect(redactSecrets("--token EXAMPLE-TOKEN-VALUE-0001 failed")).toBe(
      "--token *** failed"
    );
    expect(redactSecrets("token=EXAMPLE-TOKEN-VALUE-0001")).toBe("token=***");
  });

  it("passes through clean text and nullish values unchanged", () => {
    expect(redactSecrets("candidate CI: failure,failure")).toBe(
      "candidate CI: failure,failure"
    );
    expect(redactSecrets(null)).toBeNull();
    expect(redactSecrets(undefined)).toBeUndefined();
  });
});

describe("formatDuration", () => {
  it("renders compact units and a dash for unknown", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(90)).toBe("1m");
    expect(formatDuration(3 * 3600)).toBe("3h");
    expect(formatDuration(50 * 3600)).toBe("2d");
    expect(formatDuration(null)).toBe("—");
  });
});

describe("fallbackMergeStatus", () => {
  // coord only emits merge_status from 2026-06-18; an older deploy sends
  // nothing and the tab must still classify rather than render "unknown".
  it("mirrors the classifier's precedence on raw PrRow signals", () => {
    expect(fallbackMergeStatus(pr({ pr_state: "draft" }))).toBe("draft");
    expect(fallbackMergeStatus(pr({ ci_conclusion: "failure" }))).toBe(
      "ci-failed"
    );
    expect(fallbackMergeStatus(pr({ ci_lifecycle: "pending" }))).toBe(
      "ci-pending"
    );
    expect(fallbackMergeStatus(pr({ merge_state_status: "DIRTY" }))).toBe(
      "conflicts"
    );
    expect(fallbackMergeStatus(pr({ merge_state_status: "BEHIND" }))).toBe(
      "behind-base"
    );
    expect(
      fallbackMergeStatus(pr({ review_decision: "REVIEW_REQUIRED" }))
    ).toBe("review-required");
    expect(fallbackMergeStatus(pr())).toBe("ready-but-unlanded");
  });

  // The arm this exercises used to share `review-required` with the review
  // decision above, so a PR blocked purely on CI was labelled with a human's
  // name. The `pr()` baseline is otherwise clean and green, so nothing earlier
  // in the cascade can absorb these cases.
  it("separates an unsatisfied required check from a review block", () => {
    expect(fallbackMergeStatus(pr({ required_checks_satisfied: false }))).toBe(
      "required-checks-missing"
    );
    // Both true: review wins — a human is the longer pole.
    expect(
      fallbackMergeStatus(
        pr({
          review_decision: "REVIEW_REQUIRED",
          required_checks_satisfied: false,
        })
      )
    ).toBe("review-required");
    // `null` is "coord could not prove it" (no rollup, no required contexts
    // published, or a truncated page), NOT "unsatisfied". It must fall through
    // to the later arms, or every PR on a repo with no required contexts reads
    // as permanently blocked.
    expect(fallbackMergeStatus(pr({ required_checks_satisfied: null }))).toBe(
      "ready-but-unlanded"
    );
  });

  it("prefers coord's own verdict when present", () => {
    expect(
      effectiveMergeStatus(pr({ merge_status: "blast-radius-block" }))
    ).toBe("blast-radius-block");
    // Draft would win the fallback, but coord's token is authoritative.
    expect(
      effectiveMergeStatus(pr({ pr_state: "draft", merge_status: "ci-failed" }))
    ).toBe("ci-failed");
  });
});

describe("buildRepoTrainRows — current activity", () => {
  it("reports the most-advanced in-flight phase and its dwell", () => {
    const rows = buildRepoTrainRows(
      [
        proposal({
          proposal_id: "p-land",
          status: "landing",
          updated_at: ago(120),
        }),
        proposal({ proposal_id: "p-q", status: "queued", updated_at: ago(30) }),
      ],
      [],
      null,
      NOW
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.activity.kind).toBe("landing");
    expect(row.activity.proposalId).toBe("p-land");
    expect(row.activity.dwellSecs).toBe(120);
    // The queued sibling is reported as waiting behind the driver.
    expect(row.activity.behind).toBe(1);
    expect(row.inFlightCount).toBe(2);
  });

  it("treats conflict and shadow-landed as PARKED, never as activity", () => {
    // `/merge/queue` returns everything that is not merged/cancelled, so these
    // accumulate for weeks — a live coord had 76 such rows.
    const rows = buildRepoTrainRows(
      [
        proposal({ status: "conflict", error: "boom", updated_at: ago(86400) }),
        proposal({ proposal_id: "p2", status: "shadow-landed" }),
      ],
      [],
      null,
      NOW
    );
    const row = rows[0]!;
    expect(row.activity.kind).toBe("idle");
    expect(row.inFlightCount).toBe(0);
    expect(row.conflictCount).toBe(1);
    // Parked still counts as the last time the train touched this repo.
    expect(row.lastActivityAt).not.toBeNull();
  });

  it("names the overlapping files that serialized a proposal", () => {
    const rows = buildRepoTrainRows(
      [
        proposal({
          status: "blocked-by-overlap",
          repos: [
            {
              repo: "qontinui/web",
              branch: "feat/x",
              head_sha: "abc",
              overlap_paths: ["src/a.ts", "src/b.ts"],
            },
          ],
        }),
      ],
      [],
      null,
      NOW
    );
    const row = rows[0]!;
    expect(row.activity.kind).toBe("blocked-by-overlap");
    expect(row.activity.detail).toContain("src/a.ts");
    expect(row.activity.overlapPaths).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("redacts credentials out of the surfaced proposal error", () => {
    const rows = buildRepoTrainRows(
      [
        proposal({
          status: "conflict",
          error:
            "git clone https://x-access-token:gho_AAAAAAAAAAAAAAAAAAAA@github.com/o/r.git failed",
        }),
      ],
      [],
      null,
      NOW
    );
    expect(rows[0]!.lastError).not.toContain("gho_AAAAAAAAAAAAAAAAAAAA");
    expect(rows[0]!.lastError).toContain("***:***@github.com");
  });
});

describe("buildRepoTrainRows — why it is paused", () => {
  it("ranks the orchestrator stall above ordinary CI waits", () => {
    const health: TrainHealth = {
      ready_unmerged: {
        count: 1,
        max_age_seconds: 5400,
        prs: [{ repo: "qontinui/web", pr_number: 7, age_seconds: 5400 }],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 7 }),
        pr({ pr_number: 8, ci_lifecycle: "pending", ci_conclusion: null }),
      ],
      health,
      NOW
    );
    const row = rows[0]!;
    expect(row.reasons[0]!.code).toBe("orchestrator-stalled");
    expect(row.reasons[0]!.oldestSecs).toBe(5400);
    expect(row.severity).toBe("blocking");
    // The health-derived stall replaces the generic per-PR bucket rather than
    // double-reporting the same PR.
    expect(
      row.reasons.filter((r) => r.code === "orchestrator-stalled")
    ).toHaveLength(1);
    expect(row.reasons.map((r) => r.code)).toContain("ci-pending");
  });

  it("says so explicitly when nothing is in flight — coord is at fault", () => {
    const health: TrainHealth = {
      ready_unmerged: {
        count: 1,
        prs: [{ repo: "qontinui/web", pr_number: 7, age_seconds: 100 }],
      },
    };
    const rows = buildRepoTrainRows([], [pr({ pr_number: 7 })], health, NOW);
    expect(rows[0]!.reasons[0]!.detail).toContain("NO proposal is in flight");
  });

  it("attributes the stall to slot contention when a proposal IS in flight", () => {
    const health: TrainHealth = {
      ready_unmerged: {
        count: 1,
        prs: [{ repo: "qontinui/web", pr_number: 7, age_seconds: 100 }],
      },
    };
    const rows = buildRepoTrainRows(
      [proposal({ status: "awaiting-ci" })],
      [pr({ pr_number: 7 })],
      health,
      NOW
    );
    expect(rows[0]!.reasons[0]!.detail).toContain("slot contention");
  });

  it("gives a coord-landed phantom-open its own row state, never the unknown-token alarm", () => {
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 11, merge_status: "landed-open" }),
        pr({ pr_number: 12, merge_status: "landed-open" }),
        pr({
          pr_number: 13,
          merge_status: "ci-failed",
          ci_conclusion: "failure",
        }),
      ],
      null,
      NOW
    );
    const row = rows[0]!;
    const landed = row.reasons.find((r) => r.code === "landed-open");
    expect(landed).toBeDefined();
    expect(landed!.label).toBe("Landed, awaiting close");
    expect(landed!.severity).toBe("info");
    expect(landed!.prCount).toBe(2);
    expect(landed!.prNumbers).toEqual([11, 12]);
    expect(landed!.detail).toContain("pr_merge_phantom_open_stuck");

    // THE POINT. Without the `STATUS_TO_REASON` row the token falls into the
    // unknown-token catch-all, which is graded `blocking` — so a landed PR
    // renders RED. (It does not headline HERE: `unrecognized-status` ranks
    // below `ci-failed`, and this fixture has a red PR. The single-population
    // case below is where it takes the headline as well.)
    expect(row.reasons.map((r) => r.code)).not.toContain("unrecognized-status");

    // …and it must not become the repo's headline either: the red CI PR is
    // still what explains this repo.
    expect(row.reasons[0]!.code).toBe("ci-failed");
    expect(row.severity).toBe("blocking");
  });

  it("does not raise a repo's severity on landed-open alone", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 11, merge_status: "landed-open" })],
      null,
      NOW
    );
    const row = rows[0]!;
    expect(row.reasons[0]!.code).toBe("landed-open");
    expect(row.severity).toBe("info");
  });

  it("never calls a landed-open PR 'ready but unlanded', even when coord's health read still lists it", () => {
    // The unclosed path. coord's `ready_unmerged` is built from `looks_ready`,
    // which reads the FROZEN merge-state / CI signals and carries no
    // land-stamp term — so a phantom-open whose signals froze CLEAN and green
    // is still in that list. Left unfiltered, `orchestrator-stalled` fires at
    // `blocking`, rank 3, "The train should have taken it" — the loudest wrong
    // answer, outranking and out-shouting the new `info` chip at rank 18.
    const health: TrainHealth = {
      ready_unmerged: {
        count: 1,
        max_age_seconds: 7200,
        prs: [{ repo: "qontinui/web", pr_number: 11, age_seconds: 7200 }],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 11, merge_status: "landed-open" })],
      health,
      NOW
    );
    const row = rows[0]!;
    expect(row.reasons.map((r) => r.code)).not.toContain(
      "orchestrator-stalled"
    );
    expect(row.reasons[0]!.code).toBe("landed-open");
    expect(row.severity).toBe("info");
    expect(row.readyUnmerged).toHaveLength(0);
  });

  it("still raises the stall for a ready-unmerged PR that is NOT landed-open", () => {
    // The other direction, so the filter above cannot be a blanket mute: the
    // alarm must survive for every PR the land-stamp does not exonerate.
    const health: TrainHealth = {
      ready_unmerged: {
        count: 2,
        max_age_seconds: 7200,
        prs: [
          { repo: "qontinui/web", pr_number: 11, age_seconds: 7200 },
          { repo: "qontinui/web", pr_number: 12, age_seconds: 3600 },
        ],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 11, merge_status: "landed-open" }),
        pr({ pr_number: 12 }),
      ],
      health,
      NOW
    );
    const row = rows[0]!;
    const stall = row.reasons.find((r) => r.code === "orchestrator-stalled");
    expect(stall).toBeDefined();
    expect(stall!.prNumbers).toEqual([12]);
    expect(row.severity).toBe("blocking");
  });

  it("gives terminal-proposal-held its own blocked reason, never the stall alarm or the unknown-token row", () => {
    // The HELD half split out of `ready-but-unlanded`: coord diagnosed a
    // terminal proposal it will not re-cut. It must not read as an
    // orchestrator stall, and it must not fall into `unrecognized-status`.
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 21, merge_status: "terminal-proposal-held" }),
        pr({ pr_number: 22, merge_status: "terminal-proposal-held" }),
      ],
      null,
      NOW
    );
    const row = rows[0]!;
    const codes = row.reasons.map((r) => r.code);
    expect(codes).not.toContain("orchestrator-stalled");
    expect(codes).not.toContain("unrecognized-status");
    const held = row.reasons.find((r) => r.code === "terminal-proposal-held");
    expect(held).toBeDefined();
    expect(held!.label).toBe("Terminal proposal held");
    expect(held!.severity).toBe("blocking");
    expect(held!.prNumbers).toEqual([21, 22]);
    expect(held!.detail).toContain("blocking summary");
  });

  it("gives dependency-upstream-closed its own blocking reason, outranking ci-pending, never the unknown-token row", () => {
    // coord's dead-edge token (qontinui-coord#2819): the dep label names a
    // CLOSED, unlanded upstream, so the hold never clears on its own. Left
    // unmapped it fell into `unrecognized-status` — "a token this bundle
    // cannot name", ranked below every real diagnosis — for a state coord
    // fully diagnosed.
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 31, merge_status: "ci-pending" }),
        pr({ pr_number: 32, merge_status: "dependency-upstream-closed" }),
      ],
      null,
      NOW
    );
    const row = rows[0]!;
    const codes = row.reasons.map((r) => r.code);
    expect(codes).not.toContain("unrecognized-status");
    expect(codes.indexOf("dependency-upstream-closed")).toBeLessThan(
      codes.indexOf("ci-pending")
    );
    const dead = row.reasons.find(
      (r) => r.code === "dependency-upstream-closed"
    );
    expect(dead).toBeDefined();
    expect(dead!.label).toBe("Depends on a closed PR");
    expect(dead!.severity).toBe("blocking");
    expect(dead!.prNumbers).toEqual([32]);
    expect(dead!.detail).toContain("re-anchor the label");
  });

  it("gives ci-failed-infra-kill and ci-failed-stale-base their own reasons, never ci-failed's author copy or the unknown-token row", () => {
    // Both are reds coord exonerates the author from: an infra-kill (every
    // failing check run was a self-hosted runner kill with zero failed steps,
    // qontinui-coord#2723) and a red on a stale base (coord's BEHIND freshen
    // MAY clear it; whether it will is UNKNOWN). Unmapped they fell into `unrecognized-status`; folded
    // into `ci-failed` they would read as "red CI, the author's move".
    const rows = buildRepoTrainRows(
      [],
      [
        pr({
          pr_number: 41,
          merge_status: "ci-failed-infra-kill",
          failing_contexts: ["build (self-hosted)"],
        }),
        pr({ pr_number: 42, merge_status: "ci-failed-stale-base" }),
        pr({ pr_number: 43, merge_status: "ci-pending" }),
      ],
      null,
      NOW
    );
    const row = rows[0]!;
    const codes = row.reasons.map((r) => r.code);
    expect(codes).not.toContain("unrecognized-status");
    expect(codes).not.toContain("ci-failed");

    const kill = row.reasons.find((r) => r.code === "ci-failed-infra-kill");
    expect(kill).toBeDefined();
    expect(kill!.label).toBe("CI red: runner killed");
    // `blocking` is this axis's "operator action needed" grade: nothing
    // re-runs a killed job on a timer yet.
    expect(kill!.severity).toBe("blocking");
    expect(kill!.prNumbers).toEqual([41]);
    expect(kill!.detail).toContain("not the author's code");
    expect(kill!.detail).toContain("(build (self-hosted))");
    expect(kill!.detail).toContain("once the runner is healthy");

    const stale = row.reasons.find((r) => r.code === "ci-failed-stale-base");
    expect(stale).toBeDefined();
    expect(stale!.label).toBe("CI red on a stale base");
    expect(stale!.severity).toBe("waiting");
    expect(stale!.prNumbers).toEqual([42]);
    expect(stale!.detail).toContain("not the author's move");
    // Coord served no `freshen` on this row: no promise it will update it.
    expect(stale!.detail).toContain("Whether coord will update it is UNKNOWN.");
    expect(stale!.detail).not.toMatch(/coord freshens/);

    // The infra kill blocks the train; the stale-base red waits (on a freshen
    // that may or may not come), with `behind-base`; both outrank a plain running CI.
    expect(codes.indexOf("ci-failed-infra-kill")).toBeLessThan(
      codes.indexOf("ci-failed-stale-base")
    );
    expect(codes.indexOf("ci-failed-stale-base")).toBeLessThan(
      codes.indexOf("ci-pending")
    );
    expect(row.severity).toBe("blocking");
  });

  it("exonerates a terminal-proposal-held PR from coord's ready_unmerged stall list", () => {
    // coord's health `ready_unmerged` reads frozen CLEAN/green signals and
    // carries no verdict, so a held PR may still be listed there. It must not
    // re-raise `orchestrator-stalled` — while a genuine stall beside it does.
    const health: TrainHealth = {
      ready_unmerged: {
        count: 2,
        max_age_seconds: 7200,
        prs: [
          { repo: "qontinui/web", pr_number: 21, age_seconds: 7200 },
          { repo: "qontinui/web", pr_number: 12, age_seconds: 3600 },
        ],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 21, merge_status: "terminal-proposal-held" }),
        pr({ pr_number: 12 }),
      ],
      health,
      NOW
    );
    const row = rows[0]!;
    const stall = row.reasons.find((r) => r.code === "orchestrator-stalled");
    expect(stall).toBeDefined();
    expect(stall!.prNumbers).toEqual([12]);
    const held = row.reasons.find((r) => r.code === "terminal-proposal-held");
    expect(held!.prNumbers).toEqual([21]);
    expect(row.readyUnmerged.map((r) => r.pr_number)).toEqual([12]);
  });

  it("promotes a day-old conflict to a strand", () => {
    const rows = buildRepoTrainRows(
      [],
      [
        pr({
          pr_number: 9,
          merge_status: "conflicts",
          conflict_age_secs: 3 * 86400,
        }),
      ],
      null,
      NOW
    );
    const codes = rows[0]!.reasons.map((r) => r.code);
    expect(codes).toContain("conflict-strand");
    expect(codes).not.toContain("conflicts");
  });

  it("leaves a fresh conflict as an ordinary conflict", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 9, merge_status: "conflicts", conflict_age_secs: 600 })],
      null,
      NOW
    );
    expect(rows[0]!.reasons.map((r) => r.code)).toContain("conflicts");
  });

  it("treats absent conflict_age_secs as no evidence, not as not-stranded", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 9, merge_status: "conflicts" })],
      null,
      NOW
    );
    const conflict = rows[0]!.reasons.find((r) => r.code === "conflicts");
    expect(conflict).toBeDefined();
    expect(conflict!.oldestSecs).toBeNull();
  });

  it("flags a merge-suppressed repo even with no PRs and no proposals", () => {
    // `dry_run` is coord's LEGACY wire key for "judged landable, not pushed";
    // the reason it raises must describe merge enablement, not the retired
    // tri-state whose controls no longer exist anywhere in the dashboard.
    const rows = buildRepoTrainRows([], [], {
      dry_run: { would_merge_blocked_by_dry_run: 2, repos: ["qontinui/web"] },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.frozenDryRun).toBe(true);
    const reason = rows[0]!.reasons[0]!;
    expect(reason.code).toBe("dry-run-freeze");
    expect(reason.label).toBe("Merges suppressed");
    expect(reason.detail).not.toMatch(/rollout_state|dry.?run|set to live/i);
  });

  it("does not treat train-accepted PRs as a pause", () => {
    // `ready` / `queued` mean coord HAS the PR — progress, not a stall.
    const rows = buildRepoTrainRows(
      [proposal({ status: "awaiting-ci" })],
      [
        pr({
          pr_number: 3,
          merge_status: "queued",
          proposal_status: "awaiting-ci",
        }),
      ],
      null,
      NOW
    );
    expect(rows[0]!.reasons).toHaveLength(0);
  });

  it("reports no-candidates for an idle repo whose PRs are all draft", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 4, pr_state: "draft" })],
      null,
      NOW
    );
    const codes = rows[0]!.reasons.map((r) => r.code);
    expect(codes).toContain("draft");
    expect(rows[0]!.severity).toBe("info");
  });

  it("ignores merged and closed PR rows", () => {
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 5, pr_state: "merged" }),
        pr({ pr_number: 6, pr_state: "closed" }),
      ],
      null,
      NOW
    );
    expect(rows).toHaveLength(0);
  });
});

describe("buildRepoTrainRows — ordering", () => {
  it("puts active repos first, then blocking, then waiting", () => {
    const rows = buildRepoTrainRows(
      [
        proposal({
          proposal_id: "act",
          status: "landing",
          repos: [{ repo: "org/active", branch: "b", head_sha: "s" }],
        }),
      ],
      [
        pr({
          repo: "org/waiting",
          pr_number: 1,
          ci_lifecycle: "pending",
          ci_conclusion: null,
        }),
        pr({ repo: "org/blocked", pr_number: 2, ci_conclusion: "failure" }),
      ],
      null,
      NOW
    );
    expect(rows.map((r) => r.repo)).toEqual([
      "org/active",
      "org/blocked",
      "org/waiting",
    ]);
  });
});

describe("regressions found in review", () => {
  it("does not accuse the orchestrator of stalling on a PR it is working", () => {
    // The bug: with no coord `merge_status` (deploys before 2026-06-18),
    // fallbackMergeStatus returned `ready-but-unlanded` for every green PR,
    // so a row read "Candidate CI running" AND "coord failed to take this PR"
    // at once. The proposal is matched on (repo, head_sha) — coord's own key.
    const rows = buildRepoTrainRows(
      [
        proposal({
          status: "awaiting-ci",
          repos: [
            { repo: "qontinui/web", branch: "feat/x", head_sha: "HEAD1" },
          ],
        }),
      ],
      [pr({ pr_number: 3, head_sha: "HEAD1" })],
      null,
      NOW
    );
    expect(rows[0]!.activity.kind).toBe("awaiting-ci");
    expect(rows[0]!.reasons.map((r) => r.code)).not.toContain(
      "orchestrator-stalled"
    );
  });

  it("still flags a stall when no proposal exists at the PR's head", () => {
    // The other half: a green PR whose head has NO proposal genuinely is the
    // orchestrator-stalled case, and a force-push (new head) must re-expose it.
    const rows = buildRepoTrainRows(
      [
        proposal({
          status: "awaiting-ci",
          repos: [{ repo: "qontinui/web", branch: "feat/x", head_sha: "OLD" }],
        }),
      ],
      [pr({ pr_number: 3, head_sha: "NEWHEAD" })],
      null,
      NOW
    );
    expect(rows[0]!.reasons.map((r) => r.code)).toContain(
      "orchestrator-stalled"
    );
  });

  it("prefers coord's own proposal_status over the queue reconstruction", () => {
    const rows = buildRepoTrainRows(
      [],
      [
        pr({
          pr_number: 3,
          proposal_status: "queued",
          proposal_age_secs: 120,
        }),
      ],
      null,
      NOW
    );
    // Fresh `queued` proposal ⇒ coord accepted it ⇒ progress, not a pause.
    expect(rows[0]!.reasons.map((r) => r.code)).not.toContain(
      "orchestrator-stalled"
    );
  });

  it("does not treat an unknown proposal age as fresh", () => {
    // coord's gate is `(Some(status), Some(age)) => … , _ => false`. "We can't
    // tell if it is stale" must not read as "it is fresh".
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 3, proposal_status: "queued" })],
      null,
      NOW
    );
    expect(rows[0]!.reasons.map((r) => r.code)).toContain(
      "orchestrator-stalled"
    );
  });

  it("flags a proposal wedged past the landed timeout as a stall", () => {
    // The false NEGATIVE the first fix introduced: a proposal stuck in
    // `awaiting-ci` for days (lost check-run webhooks, phantom required
    // contexts) rendered as "Candidate CI for 3d" with no reason and no colour.
    // coord calls anything older than PER_PR_LANDED_TIMEOUT (30m) stale.
    const rows = buildRepoTrainRows(
      [
        proposal({
          status: "awaiting-ci",
          created_at: ago(3 * 86400),
          updated_at: ago(3 * 86400),
          repos: [{ repo: "qontinui/web", branch: "b", head_sha: "H" }],
        }),
      ],
      [pr({ pr_number: 3, head_sha: "H" })],
      null,
      NOW
    );
    expect(rows[0]!.activity.kind).toBe("awaiting-ci");
    expect(rows[0]!.reasons.map((r) => r.code)).toContain(
      "orchestrator-stalled"
    );
    expect(rows[0]!.severity).toBe("blocking");
  });

  it("does not treat a failed-candidate-CI proposal as in-train", () => {
    // `conflict` is not one of coord's in-flight statuses. Treating any
    // non-null status as in-flight made a green PR whose candidate CI failed
    // read as "nothing to do".
    const rows = buildRepoTrainRows(
      [],
      [
        pr({
          pr_number: 3,
          proposal_status: "conflict",
          proposal_age_secs: 60,
        }),
      ],
      null,
      NOW
    );
    expect(rows[0]!.reasons.map((r) => r.code)).toContain(
      "orchestrator-stalled"
    );
    expect(rows[0]!.reasons.map((r) => r.code)).not.toContain("no-candidates");
  });

  it("keeps a repo visible when coord reports a status we do not know", () => {
    // `ProposalStatus` is coord's enum. An unrecognised non-terminal status
    // must not drop the leg and silently erase the whole repo from the board.
    const rows = buildRepoTrainRows(
      [proposal({ status: "some-future-phase" as never })],
      [],
      null,
      NOW
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.activity.kind).toBe("some-future-phase");
    expect(rows[0]!.inFlightCount).toBe(1);
  });

  it("still explains a PR whose merge_status we do not recognise", () => {
    // `STATUS_TO_REASON` is keyed on bare `string` and explicitly partial, so
    // a coord newer than this bundle emits tokens the map has no row for.
    // Dropping those PRs made them VANISH from the breakdown — a train visibly
    // stalled with no reason stated at all. `MergeStatusToken` silently lacked
    // `repo-unreachable` for over a month without a build error, so the
    // compiler is not the net here; this fallback is.
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 9, merge_status: "some-future-token" })],
      null,
      NOW
    );
    const reason = rows[0]!.reasons.find(
      (r) => r.code === "unrecognized-status"
    )!;
    expect(reason).toBeDefined();
    expect(reason.prNumbers).toEqual([9]);
    expect(reason.prCount).toBe(1);
    expect(reason.severity).toBe("blocking");
    // The label is derived from the raw token — all the meaning we have.
    expect(reason.label).toBe("Some future token");
    expect(reason.detail).toContain("some-future-token");
  });

  it("does not invent a pause reason for train-accepted PRs", () => {
    // `ready`/`queued` are absent from `STATUS_TO_REASON` DELIBERATELY (they
    // are progress). The unrecognised-token fallback must not sweep them up.
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 10, merge_status: "ready" }),
        pr({ pr_number: 11, merge_status: "queued" }),
      ],
      null,
      NOW
    );
    expect(rows[0]!.reasons.map((r) => r.code)).not.toContain(
      "unrecognized-status"
    );
  });

  it("reports an unsatisfied required check without naming a reviewer", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 12, merge_status: "required-checks-missing" })],
      null,
      NOW
    );
    const reason = rows[0]!.reasons.find(
      (r) => r.code === "required-checks-missing"
    )!;
    expect(reason).toBeDefined();
    expect(reason.label).toBe("Required checks missing");
    // A surviving `required_checks_satisfied === false` is a genuine block per
    // coord's own post-reconciliation invariant, so this is not a `waiting`.
    expect(reason.severity).toBe("blocking");
    expect(reason.detail).toContain("No review is required");
    expect(reason.prNumbers).toEqual([12]);
  });

  it("does not report a hydration timestamp as a blocked-for age", () => {
    // `last_refreshed_at` is when coord re-read the row (minutes), not how
    // long CI has been red (days). No age beats a wrong age.
    const rows = buildRepoTrainRows(
      [],
      [
        pr({
          pr_number: 4,
          ci_conclusion: "failure",
          last_refreshed_at: ago(240),
        }),
      ],
      null,
      NOW
    );
    const red = rows[0]!.reasons.find((r) => r.code === "ci-failed")!;
    expect(red.oldestSecs).toBeNull();
  });

  it("admits ignorance when coord reports no conflict age", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 9, merge_status: "conflicts" })],
      null,
      NOW
    );
    const c = rows[0]!.reasons.find((r) => r.code === "conflicts")!;
    expect(c.detail).toMatch(/may be stranded/i);
  });

  it("orders proposals chronologically, not lexicographically", () => {
    // chrono's RFC3339 output has variable fractional-second width, so
    // `…59.999500Z` sorts BEFORE `…59.999Z` as a string. The later proposal
    // must still win the driver tie-break.
    const rows = buildRepoTrainRows(
      [
        proposal({
          proposal_id: "older",
          status: "awaiting-ci",
          updated_at: "2026-07-25T11:59:59.999Z",
        }),
        proposal({
          proposal_id: "newer",
          status: "awaiting-ci",
          updated_at: "2026-07-25T12:00:00.500100Z",
        }),
      ],
      [],
      Date.parse("2026-07-25T12:30:00Z")
    );
    expect(rows[0]!.activity.proposalId).toBe("newer");
  });

  it("does not let an empty error string suppress the real one", () => {
    const rows = buildRepoTrainRows(
      [proposal({ status: "conflict", error: "", updated_at: ago(10) })],
      [],
      {
        ready_unmerged: {
          count: 1,
          prs: [
            {
              repo: "qontinui/web",
              pr_number: 1,
              latest_proposal_error: "candidate CI: failure,failure",
            },
          ],
        },
      },
      NOW
    );
    expect(rows[0]!.lastError).toBe("candidate CI: failure,failure");
  });
});

describe("slot-cap saturation", () => {
  const slots = (over: Partial<NonNullable<TrainHealth["slots"]>> = {}) => ({
    configured_cap: 3,
    effective_cap: 3,
    dynamic: false,
    online_ci_runners: null,
    occupied: 3,
    available: 0,
    saturated: true,
    queued_depth: 4,
    oldest_queued_wait_seconds: 2400,
    per_repo_cap: 2,
    repos: [],
    repos_at_cap: [],
    ...over,
  });

  it("explains a long gap as a capacity limit, not a fault", () => {
    const s = buildTrainSummary({ slots: slots() }, [], NOW);
    const b = s.banners.find((x) => x.code === "slots-saturated");
    expect(b?.detail).toContain("3/3 slots occupied");
    expect(b?.detail).toContain("oldest waiting 40m");
    expect(b?.detail).toContain("not a fault");
    expect(b?.detail).toContain(
      "a slot frees up when the proposal in it lands or drops out"
    );
    // No setting is the cure for a state that is normal.
    expect(b?.detail).not.toContain("COORD_MERGE_SLOTS");
    // Nobody has to act: slots free themselves.
    expect(b?.severity).toBe("waiting");

    const dynamic = buildTrainSummary(
      { slots: slots({ dynamic: true, online_ci_runners: 3 }) },
      [],
      NOW
    ).banners.find((x) => x.code === "slots-saturated");
    expect(dynamic?.detail).toBe(b?.detail);
  });

  it("does not alarm when the queue drains quickly", () => {
    const s = buildTrainSummary(
      { slots: slots({ oldest_queued_wait_seconds: 20 }) },
      [],
      NOW
    );
    expect(s.banners.find((x) => x.code === "slots-saturated")?.severity).toBe(
      "waiting"
    );
  });

  it("stays silent when every slot is busy but nothing is waiting", () => {
    // Full throughput is not a stall; alarming here trains the eye to ignore
    // the banner.
    const s = buildTrainSummary(
      { slots: slots({ queued_depth: 0, oldest_queued_wait_seconds: null }) },
      [],
      NOW
    );
    expect(s.banners.map((b) => b.code)).not.toContain("slots-saturated");
  });

  it("flags a collapsed dynamic cap as a total halt", () => {
    const s = buildTrainSummary(
      {
        slots: slots({
          dynamic: true,
          effective_cap: 0,
          occupied: 0,
          online_ci_runners: 0,
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "no-ci-runners");
    expect(b?.severity).toBe("blocking");
    expect(b?.detail).toContain("cannot dispatch anything");
  });

  it("surfaces the free-slots-but-starved case", () => {
    // The case operators misread as "coord is broken".
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos_at_cap: ["qontinui/qontinui-runner"],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b?.detail).toContain("1 slot is free");
    expect(b?.detail).toContain("qontinui-runner");
    expect(b?.detail).toContain("by design");
  });

  it("names the per-repo cap as the reason on the starved repo's row", () => {
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 3,
              at_repo_cap: true,
              oldest_queued_wait_seconds: 900,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      NOW
    );
    const row = rows[0]!;
    expect(row.reasons[0]!.code).toBe("repo-cap-starved");
    expect(row.reasons[0]!.detail).toContain("COORD_MERGE_PER_REPO_CAP=2");
    expect(row.reasons[0]!.detail).toContain("1 global slot is free");
    expect(row.reasons[0]!.oldestSecs).toBe(900);
  });

  it("distinguishes a global slot wait from a per-repo skip", () => {
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 2,
              at_repo_cap: false,
              oldest_queued_wait_seconds: 600,
            },
          ],
        }),
      },
      NOW
    );
    expect(rows[0]!.reasons[0]!.code).toBe("slots-saturated");
    expect(rows[0]!.reasons[0]!.detail).toContain("All 3 global merge slots");
  });

  it("gives a queued proposal the actual constraint, not just 'waiting'", () => {
    const rows = buildRepoTrainRows(
      [proposal({ status: "queued" })],
      [],
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 1,
              at_repo_cap: true,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      NOW
    );
    expect(rows[0]!.activity.kind).toBe("queued");
    expect(rows[0]!.activity.detail).toContain("per-repo cap (2/2 in flight)");
    expect(rows[0]!.activity.detail).toContain("1 free global slot");
  });

  // --- A2 candidate-CI distress narrowing (coord #1550 / #1614). ----------
  // `at_repo_cap` and `repos_at_cap` are derived by coord against each repo's
  // EFFECTIVE cap, which A2 temporarily reduces while a repo's candidate CI
  // keeps failing. Quoting `per_repo_cap` beside them states a threshold the
  // dequeue is not applying AND names the wrong remedy, so every site that
  // prints a per-repo cap must read `narrowed_repo_cap` first.

  it("quotes the narrowed cap, not the configured one, on a queued proposal", () => {
    const rows = buildRepoTrainRows(
      [proposal({ status: "queued" })],
      [],
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 3,
              at_repo_cap: true,
              narrowed_repo_cap: 1,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      NOW
    );
    const detail = rows[0]!.activity.detail;
    // The pre-fix bug printed "(1/2 in flight)" — a pair that cannot both be
    // true, since at_repo_cap was derived against 1.
    expect(detail).toContain("per-repo cap (1/1 in flight)");
    expect(detail).not.toContain("1/2 in flight");
    expect(detail).toContain("TEMPORARILY narrowed from 2");
    expect(detail).toContain("candidate CI");
  });

  it("names candidate CI, not the fairness filter, as the hold on a narrowed repo", () => {
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 4,
              at_repo_cap: true,
              narrowed_repo_cap: 1,
              oldest_queued_wait_seconds: 900,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      NOW
    );
    const reason = rows[0]!.reasons[0]!;
    expect(reason.code).toBe("repo-cap-starved");
    expect(reason.label).toBe("At narrowed per-repo cap");
    expect(reason.detail).toContain("narrowed from COORD_MERGE_PER_REPO_CAP=2");
    expect(reason.detail).toContain("until its candidate CI recovers");
    // The remedy must NOT be "wait for one to finish", and the fairness filter
    // must not be credited for an A2 hold.
    expect(reason.detail).not.toContain("until one finishes");
    expect(reason.detail).not.toContain("fairness filter working as designed");
  });

  it("explains a narrowed repo in the fleet banner", () => {
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 4,
              at_repo_cap: true,
              narrowed_repo_cap: 1,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b?.detail).toContain("narrowed cap of 1");
    expect(b?.detail).toContain("candidate CI");
    expect(b?.detail).not.toContain("COORD_MERGE_PER_REPO_CAP=2");
    expect(b?.detail).not.toContain("by design");
  });

  it("leaves an un-narrowed repo's prose byte-identical", () => {
    // A term that is narrowing nothing must change nothing, prose included.
    const rows = buildRepoTrainRows(
      [proposal({ status: "queued" })],
      [],
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 1,
              at_repo_cap: true,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      NOW
    );
    expect(rows[0]!.activity.detail).toContain("per-repo cap (2/2 in flight)");
    expect(rows[0]!.activity.detail).not.toContain("TEMPORARILY narrowed");
    expect(rows[0]!.reasons[0]!.label).toBe("At per-repo cap");
    expect(rows[0]!.reasons[0]!.detail).toContain("COORD_MERGE_PER_REPO_CAP=2");
    expect(rows[0]!.reasons[0]!.detail).toContain("until one finishes");
  });

  // --- The FLEET readout of the per-repo cap (the fourth render site). ------
  // The Slots stat's hint prints a per-repo cap too. It was not reached by the
  // narrowing fix above, whose grep stayed inside this module and never opened
  // `MergeTrainActivity.tsx` — the same too-narrow-grep miss that left this
  // whole family of sites wrong in the first place.

  it("prints the plain configured per-repo cap when nothing is narrowed", () => {
    expect(perRepoCapHint(slots())).toBe("per-repo cap 2");
  });

  it("names the narrowed repo in the fleet per-repo cap hint", () => {
    const hint = perRepoCapHint(
      slots({
        repos: [
          {
            repo: "qontinui/web",
            in_flight: 1,
            queued: 3,
            at_repo_cap: true,
            narrowed_repo_cap: 1,
          },
        ],
      })
    );
    // "per-repo cap 2" alone contradicts the "1/1 in flight" the row below
    // prints for the same repo; the operator must not have to guess which is
    // the number the dequeue is applying.
    expect(hint).toContain("web is held at 1");
    expect(hint).toContain("candidate CI");
  });

  it("counts, rather than lists, several narrowed repos", () => {
    const hint = perRepoCapHint(
      slots({
        repos: [
          {
            repo: "qontinui/web",
            in_flight: 1,
            queued: 3,
            at_repo_cap: true,
            narrowed_repo_cap: 1,
          },
          {
            repo: "qontinui/qontinui-runner",
            in_flight: 1,
            queued: 2,
            at_repo_cap: true,
            narrowed_repo_cap: 1,
          },
        ],
      })
    );
    expect(hint).toContain("2 repos are held below it");
  });

  it("ignores a narrowed_repo_cap that is not actually narrower", () => {
    // coord omits the key rather than echoing the configured cap, so a value
    // equal to it means a producer that stopped honouring that — and it must
    // not be announced as a narrowing.
    const hint = perRepoCapHint(
      slots({
        repos: [
          {
            repo: "qontinui/web",
            in_flight: 1,
            queued: 3,
            at_repo_cap: true,
            narrowed_repo_cap: 2,
          },
        ],
      })
    );
    expect(hint).toBe("per-repo cap 2");
  });

  // --- queued_blocked_by_cap: the partial case `at_repo_cap` cannot state. ---
  // coord scopes `at_repo_cap` to the HEAD of a repo's queue. A repo whose head
  // is admitted while proposals behind it are skipped by the same cap reports
  // `at_repo_cap: false`, and every cap explanation above keys off that flag —
  // so the console said nothing at all about the cap for those proposals.

  it("explains queued proposals held behind a cap the repo is not AT", () => {
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 4,
              at_repo_cap: false,
              queued_blocked_by_cap: 3,
              oldest_queued_wait_seconds: 900,
            },
          ],
          repos_at_cap: [],
        }),
      },
      NOW
    );
    const r = rows[0]!.reasons.find(
      (x) => x.code === "queued-behind-repo-cap"
    )!;
    expect(r).toBeDefined();
    expect(r.label).toBe("Held behind the per-repo cap");
    expect(r.detail).toContain("3 of its 4 waiting proposals");
    expect(r.detail).toContain("COORD_MERGE_PER_REPO_CAP=2");
    // The point of the reason: free slots are not the remedy.
    expect(r.detail).toContain("Freeing a global slot does NOT release them");
    expect(r.prCount).toBe(3);
    expect(r.oldestSecs).toBe(900);
  });

  it("does not repeat itself on a repo that IS at its cap", () => {
    // `repo-cap-starved` already tells the whole story there; two reasons for
    // one cause is how a reason list stops being read.
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 3,
              at_repo_cap: true,
              queued_blocked_by_cap: 3,
            },
          ],
          repos_at_cap: ["qontinui/web"],
        }),
      },
      NOW
    );
    const codes = rows[0]!.reasons.map((r) => r.code);
    expect(codes).toContain("repo-cap-starved");
    expect(codes).not.toContain("queued-behind-repo-cap");
  });

  it("names the narrowed cap for proposals held behind it", () => {
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 0,
              queued: 4,
              at_repo_cap: false,
              queued_blocked_by_cap: 3,
              narrowed_repo_cap: 1,
            },
          ],
          repos_at_cap: [],
        }),
      },
      NOW
    );
    const r = rows[0]!.reasons.find(
      (x) => x.code === "queued-behind-repo-cap"
    )!;
    expect(r.label).toBe("Held behind a narrowed per-repo cap");
    expect(r.detail).toContain("narrowed from COORD_MERGE_PER_REPO_CAP=2");
    // A narrowed cap does not widen when in-flight work finishes.
    expect(r.detail).toContain("candidate CI recovers");
  });

  it("adds the cap reason ALONGSIDE a slot wait, not instead of it", () => {
    // Both are true at once, and they have different remedies: a freed slot
    // releases the head, the repo's own cap still skips the rest.
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 4,
              at_repo_cap: false,
              queued_blocked_by_cap: 3,
            },
          ],
        }),
      },
      NOW
    );
    const codes = rows[0]!.reasons.map((r) => r.code);
    expect(codes).toContain("slots-saturated");
    expect(codes).toContain("queued-behind-repo-cap");
    // The total stop outranks the partial one.
    expect(codes.indexOf("slots-saturated")).toBeLessThan(
      codes.indexOf("queued-behind-repo-cap")
    );
  });

  it("stays silent when coord omits queued_blocked_by_cap", () => {
    // An older coord does not send the field. Absence is an old producer, and
    // must not be rendered as a cap claim either way.
    const rows = buildRepoTrainRows(
      [],
      [],
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 4,
              at_repo_cap: false,
            },
          ],
          repos_at_cap: [],
        }),
      },
      NOW
    );
    expect(rows[0]!.reasons.map((r) => r.code)).not.toContain(
      "queued-behind-repo-cap"
    );
  });

  it("shows a starved repo even when it has no in-flight leg or PR row", () => {
    // A repo with only queued proposals is exactly the starved case; it must
    // not vanish from the board for lack of another signal.
    const rows = buildRepoTrainRows([], [], {
      slots: slots({
        repos: [
          { repo: "org/starved", in_flight: 0, queued: 5, at_repo_cap: false },
        ],
      }),
    });
    expect(rows.map((r) => r.repo)).toContain("org/starved");
  });

  it("still reports a slot wait when coord omits the per-repo breakdown", () => {
    // `slots.repos` is optional. Keying the reason off it alone made a
    // saturated fleet read as "this repo has nothing waiting" — the queued
    // legs are already in hand from the merge queue.
    const rows = buildRepoTrainRows(
      [
        proposal({ status: "queued" }),
        proposal({ proposal_id: "q2", status: "queued" }),
      ],
      [],
      { slots: slots({ repos: undefined, repos_at_cap: undefined }) },
      NOW
    );
    const r = rows[0]!.reasons.find((x) => x.code === "slots-saturated");
    expect(r).toBeDefined();
    expect(r!.prCount).toBe(2);
  });

  it("derives the at-cap banner from repos[] when the summary list is absent", () => {
    // Both fields are optional; a deploy sending only one must not give half
    // the signal.
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos_at_cap: undefined,
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 3,
              at_repo_cap: true,
            },
          ],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b?.detail).toContain("web");
  });

  it("merges the ready-unmerged bucket rather than replacing it", () => {
    // coord's ready_unmerged is tenant-scoped and can be narrower than the
    // locally-derived bucket; the extra PRs must not vanish from the reasons.
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 1 }), pr({ pr_number: 2 })],
      {
        ready_unmerged: {
          count: 1,
          prs: [{ repo: "qontinui/web", pr_number: 1, age_seconds: 900 }],
        },
      },
      NOW
    );
    const stalls = rows[0]!.reasons.filter(
      (r) => r.code === "orchestrator-stalled"
    );
    const covered = stalls.flatMap((r) => r.prNumbers);
    expect(covered).toContain(1);
    expect(covered).toContain(2);
  });

  // --- The fleet banner keys off the cap-blocked COUNT, not the flag. -------
  // #1147 mirrored `queued_blocked_by_cap` and read it on the per-repo ROW but
  // left this banner keyed off `at_repo_cap` and gated on `available > 0` — the
  // two corrections coord had already made to its own `compute_headline`.

  it("banners the partial cap case, where no repo is AT its cap", () => {
    // 0 in flight + 3 queued against a cap of 2: the dequeue skips one, and
    // `at_repo_cap` is (correctly) false because `in_flight >= cap` is false.
    // Keyed off the flag, this banner rendered nothing at all.
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          queued_depth: 3,
          repos_at_cap: [],
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 0,
              queued: 3,
              at_repo_cap: false,
              queued_blocked_by_cap: 1,
            },
          ],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b).toBeDefined();
    expect(b!.detail).toContain("2 slots are free");
    expect(b!.detail).toContain("1 waiting proposal across 1 repo (web)");
    // Number agreement follows the SUBJECT of each clause: the proposals for
    // "is skipped", the repos for "it is at or past".
    expect(b!.detail).toContain("is skipped by the dequeue: it is at or past");
    expect(b!.detail).toContain("waits on its own in-flight proposals");
    expect(b!.detail).toContain("COORD_MERGE_PER_REPO_CAP=2");
  });

  it("still banners the cap when every slot is busy", () => {
    // The guard `available > 0` is FALSE for a saturated train by construction,
    // so the one banner saying "a free slot will not release these" was
    // suppressed exactly when `slots-saturated` sat above it. Both causes hold at once; both must be said.
    const s = buildTrainSummary(
      {
        slots: slots({
          repos_at_cap: ["qontinui/web"],
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 4,
              at_repo_cap: true,
              queued_blocked_by_cap: 4,
            },
          ],
        }),
      },
      [],
      NOW
    );
    const codes = s.banners.map((b) => b.code);
    expect(codes).toContain("slots-saturated");
    expect(codes).toContain("repo-cap-starved");
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b!.detail).toContain("Every global merge slot is busy");
    expect(b!.detail).toContain("even once one frees");
    expect(b!.detail).toContain("4 waiting proposals");
    // The saturated lead must NOT claim free slots it does not have.
    expect(b!.detail).not.toContain("slots are free");
  });

  it("names only the repos the cap is actually skipping", () => {
    // A repo at its cap with NOTHING queued has `queued_blocked_by_cap: 0`:
    // the dequeue is skipping none of its work, so naming it under "the
    // dequeue skips their waiting work" was a claim coord was not making.
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos_at_cap: ["qontinui/idle", "qontinui/web"],
          repos: [
            {
              repo: "qontinui/idle",
              in_flight: 2,
              queued: 0,
              at_repo_cap: true,
              queued_blocked_by_cap: 0,
            },
            {
              repo: "qontinui/web",
              in_flight: 2,
              queued: 2,
              at_repo_cap: true,
              queued_blocked_by_cap: 2,
            },
          ],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b!.detail).toContain("across 1 repo (web)");
    expect(b!.detail).not.toContain("idle");
  });

  it("carries the A2 narrowing clause into the count-keyed banner", () => {
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos_at_cap: [],
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 4,
              at_repo_cap: false,
              queued_blocked_by_cap: 4,
              narrowed_repo_cap: 1,
            },
          ],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b!.detail).toContain("the reduced cap coord is enforcing for them");
    expect(b!.detail).toContain("narrowed cap of 1");
    expect(b!.detail).not.toContain("COORD_MERGE_PER_REPO_CAP=2");
    expect(b!.detail).not.toContain("by design");
  });

  it("says nothing when coord reports the cap skipping nothing", () => {
    // A zero coord ASSERTS is not the same as a field it never sent. With the
    // count present and 0, there is no cap story to tell.
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 1,
          available: 2,
          saturated: false,
          repos_at_cap: [],
          repos: [
            {
              repo: "qontinui/web",
              in_flight: 1,
              queued: 0,
              at_repo_cap: false,
              queued_blocked_by_cap: 0,
            },
          ],
        }),
      },
      [],
      NOW
    );
    expect(s.banners.map((b) => b.code)).not.toContain("repo-cap-starved");
  });

  it("keeps the legacy flag-keyed copy byte-identical", () => {
    // A coord predating `queued_blocked_by_cap` sends the flag and nothing
    // else. Degrading to silence there would lose today's signal, and a
    // producer that tells us less must not make the copy worse.
    const s = buildTrainSummary(
      {
        slots: slots({
          occupied: 2,
          available: 1,
          saturated: false,
          repos_at_cap: ["qontinui/qontinui-runner"],
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "repo-cap-starved");
    expect(b!.detail).toBe(
      "1 slot is free, but 1 repo (qontinui-runner) already hold " +
        "COORD_MERGE_PER_REPO_CAP=2 in-flight proposals, so the dequeue skips " +
        "their waiting work. Fairness filter, by design \u2014 it stops one busy " +
        "repo monopolising the train."
    );
  });

  it("treats absent slot data as unknown, never as not-saturated", () => {
    const s = buildTrainSummary({ last_merged_at: ago(60) }, [], NOW);
    expect(s.slots).toBeNull();
    expect(s.banners.map((b) => b.code)).not.toContain("slots-saturated");
    expect(s.banners.map((b) => b.code)).not.toContain("repo-cap-starved");
  });

  // --- occupancy_over_cap: the invariant tripwire nothing was reading. ------
  // coord always serializes it and documents it as having to read 0 forever.
  // Unread, the console rendered the impossible `4/3` as an ordinary ratio and
  // repeated the silence the Prometheus gauge already kept through three
  // incidents.

  it("raises a blocking banner when the slot count exceeds the ceiling", () => {
    const s = buildTrainSummary(
      {
        slots: slots({
          configured_cap: 3,
          effective_cap: 3,
          occupied: 4,
          occupancy_over_cap: 1,
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "occupancy-over-cap");
    expect(b?.severity).toBe("blocking");
    expect(b?.detail).toContain("4 permit-holding proposals");
    expect(b?.detail).toContain("ceiling of 3");
    expect(b?.detail).toContain("coord defect");
  });

  it("ranks the tripwire above the capacity readings it undermines", () => {
    // Every slot number on the tab comes from the suspect count, so an
    // operator must read "these numbers are wrong" before "the train is at
    // capacity" — otherwise they chase a throughput ceiling that may not exist.
    const s = buildTrainSummary(
      { slots: slots({ occupied: 4, occupancy_over_cap: 1 }) },
      [],
      NOW
    );
    const codes = s.banners.map((b) => b.code);
    expect(codes.indexOf("occupancy-over-cap")).toBeLessThan(
      codes.indexOf("slots-saturated")
    );
  });

  it("stays silent on a healthy invariant and on a coord that omits it", () => {
    // 0 is coord ASSERTING the invariant holds; absence is an older producer
    // saying nothing. Neither may raise the banner — and absence must not be
    // back-derived from `occupied > configured_cap`, which is coord's
    // comparison to make, not ours.
    for (const over of [
      { occupancy_over_cap: 0 },
      { occupancy_over_cap: undefined },
    ]) {
      const s = buildTrainSummary({ slots: slots(over) }, [], NOW);
      expect(s.banners.map((b) => b.code)).not.toContain("occupancy-over-cap");
    }
  });

  // --- tenant_scoped: the scope the Slots stat used to assert wrongly. ------
  // `/pr-merge/health` observes with `Some(tenant_id)` ALWAYS, so under any
  // coord that reports the field the cap is the TENANT's while the occupancy
  // beside it stays fleet-wide. The stat hardcoded "occupancy and cap are
  // fleet-wide", pairing a fleet-wide numerator with a tenant-scoped
  // denominator — the same shape as quoting a configured per-repo cap beside a
  // flag derived against a narrowed one.

  it("says the cap is the tenant's when coord scoped the observation", () => {
    const note = slotScopeNote(slots({ tenant_scoped: true }));
    expect(note).toContain("Occupancy is fleet-wide");
    expect(note).toContain("YOUR TENANT's");
  });

  it("says both are fleet-wide only when coord reports an untenanted read", () => {
    const note = slotScopeNote(slots({ tenant_scoped: false }));
    expect(note).toContain("both fleet-wide");
  });

  it("reports the scope as unknown when coord omits tenant_scoped", () => {
    // Absence is UNKNOWN, not fleet-wide. Picking either scope on no evidence
    // is the absence-as-fact error the whole module exists to avoid.
    const note = slotScopeNote(slots());
    expect(note).toContain("unknown");
    expect(note).not.toContain("YOUR TENANT's");
    expect(note).not.toContain("both fleet-wide");
  });

  it("names the tenant's own fleet when its dynamic cap collapses to 0", () => {
    // Scope changes the remedy and the blast radius: tenanted, the runners to
    // bring back are the tenant's own and other tenants keep landing.
    const s = buildTrainSummary(
      {
        slots: slots({
          dynamic: true,
          effective_cap: 0,
          occupied: 0,
          online_ci_runners: 0,
          tenant_scoped: true,
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "no-ci-runners");
    expect(b?.detail).toContain("YOUR TENANT's runners");
    expect(b?.detail).toContain("other tenants may be landing normally");
  });

  it("keeps the no-runners copy unchanged when the scope is unknown", () => {
    // A coord too old to report the scope must not have a tenant claim put in
    // its mouth — the copy is byte-identical to before the field existed.
    const s = buildTrainSummary(
      {
        slots: slots({
          dynamic: true,
          effective_cap: 0,
          occupied: 0,
          online_ci_runners: 0,
        }),
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "no-ci-runners");
    expect(b?.detail).toBe(
      `The slot cap is dynamic (COORD_MERGE_SLOT_CAP_DYNAMIC=1) and no CI ` +
        `runner is online, so the effective cap is 0 — the train cannot ` +
        `dispatch anything at all, regardless of how many PRs are ready.`
    );
  });
});

describe("buildTrainSummary", () => {
  it("computes the pause clock from last_merged_at", () => {
    const s = buildTrainSummary({ last_merged_at: ago(7200) }, [], NOW);
    expect(s.sinceLastMergeSecs).toBe(7200);
    expect(s.healthMissing).toBe(false);
  });

  it("marks health missing when the proxy degraded to {}", () => {
    const s = buildTrainSummary({}, [], NOW);
    expect(s.healthMissing).toBe(true);
    expect(s.sinceLastMergeSecs).toBeNull();
    // No banners are invented from an empty body.
    expect(s.banners).toHaveLength(0);
  });

  it("raises a blocking banner for a stale leader lease", () => {
    const s = buildTrainSummary(
      { leader: { lease_fresh: false, heartbeat_age_seconds: 1200 } },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "leader-lease-stale");
    expect(b?.severity).toBe("blocking");
    expect(b?.detail).toContain("20m");
  });

  it("raises the merge-suppression banner (coord issue #776)", () => {
    const s = buildTrainSummary(
      {
        last_merged_at: ago(100),
        dry_run: { would_merge_blocked_by_dry_run: 3, repos: ["qontinui/web"] },
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "dry-run-freeze");
    expect(b?.severity).toBe("blocking");
    expect(b?.detail).toContain("3 ready PRs");
    // Must not name the retired tri-state, and must point at the two settings
    // that can actually cause this — including `auto_merge_enabled`, which
    // defaults off and is out of this plan's scope.
    expect(b?.detail).not.toMatch(/rollout_state|dry.?run/i);
    expect(b?.detail).toMatch(/auto-merge/i);
  });

  it("detects the suppressed-train signature: evaluating but not landing", () => {
    const s = buildTrainSummary(
      {
        last_merged_at: ago(4 * 3600),
        last_predicate_eval_at: ago(60),
        ready_unmerged: { count: 5, max_age_seconds: 9000, prs: [] },
      },
      [],
      NOW
    );
    expect(s.banners.map((b) => b.code)).toContain("suppressed-train");
  });

  it("does not count a terminal-proposal-held PR as ready in the summary", () => {
    // coord's `ready_unmerged` reads frozen CLEAN/green signals, so a held PR
    // is still listed. The rows already exonerate it; the summary KPI and the
    // `suppressed-train` banner must not put it back one level up.
    const health: TrainHealth = {
      last_merged_at: ago(4 * 3600),
      last_predicate_eval_at: ago(60),
      ready_unmerged: {
        count: 1,
        max_age_seconds: 9000,
        prs: [{ repo: "qontinui/web", pr_number: 21, age_seconds: 9000 }],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 21, merge_status: "terminal-proposal-held" })],
      health,
      NOW
    );
    const s = buildTrainSummary(health, rows, NOW);
    expect(s.readyUnmergedCount).toBe(0);
    expect(s.readyUnmergedMaxAgeSecs).toBeNull();
    expect(s.banners.map((b) => b.code)).not.toContain("suppressed-train");
  });

  it("still raises suppressed-train for a genuine ready-but-unlanded PR beside a held one", () => {
    // Anti-vacuity: the exoneration subtracts only the held entry.
    const health: TrainHealth = {
      last_merged_at: ago(4 * 3600),
      last_predicate_eval_at: ago(60),
      ready_unmerged: {
        count: 2,
        max_age_seconds: 9000,
        prs: [
          { repo: "qontinui/web", pr_number: 21, age_seconds: 9000 },
          { repo: "qontinui/web", pr_number: 12, age_seconds: 4000 },
        ],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [
        pr({ pr_number: 21, merge_status: "terminal-proposal-held" }),
        pr({ pr_number: 12, merge_status: "ready-but-unlanded" }),
      ],
      health,
      NOW
    );
    const s = buildTrainSummary(health, rows, NOW);
    expect(s.readyUnmergedCount).toBe(1);
    // The raw max belonged to the held PR; the remaining one's age wins.
    expect(s.readyUnmergedMaxAgeSecs).toBe(4000);
    expect(s.banners.map((b) => b.code)).toContain("suppressed-train");
  });

  it("keeps coord's oldest-ready age when the held PR was younger and coord counts unlisted PRs", () => {
    // count > listed prs: the unlisted PRs may own the max, so the raw max
    // stands unless a dropped PR provably owned it.
    const health: TrainHealth = {
      ready_unmerged: {
        count: 3,
        max_age_seconds: 9000,
        prs: [{ repo: "qontinui/web", pr_number: 21, age_seconds: 1200 }],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 21, merge_status: "terminal-proposal-held" })],
      health,
      NOW
    );
    const s = buildTrainSummary(health, rows, NOW);
    expect(s.readyUnmergedCount).toBe(2);
    expect(s.readyUnmergedMaxAgeSecs).toBe(9000);
  });

  it("reports the oldest-ready age as unknown when the held PR owned the max and nothing listed remains", () => {
    const health: TrainHealth = {
      ready_unmerged: {
        count: 3,
        max_age_seconds: 9000,
        prs: [{ repo: "qontinui/web", pr_number: 21, age_seconds: 9000 }],
      },
    };
    const rows = buildRepoTrainRows(
      [],
      [pr({ pr_number: 21, merge_status: "terminal-proposal-held" })],
      health,
      NOW
    );
    const s = buildTrainSummary(health, rows, NOW);
    expect(s.readyUnmergedCount).toBe(2);
    expect(s.readyUnmergedMaxAgeSecs).toBeNull();
  });

  it("does NOT call a long gap suppressed when nothing is ready", () => {
    // A quiet fleet with no landable work is idle, not broken.
    const s = buildTrainSummary(
      {
        last_merged_at: ago(4 * 3600),
        last_predicate_eval_at: ago(60),
        ready_unmerged: { count: 0, prs: [] },
      },
      [],
      NOW
    );
    expect(s.banners.map((b) => b.code)).not.toContain("suppressed-train");
    expect(s.banners.map((b) => b.code)).toContain("healthy");
  });

  it("warns loudly when hydration is disabled", () => {
    const s = buildTrainSummary(
      {
        last_merged_at: ago(60),
        hydration_enabled: false,
        pr_state_stale_backlog: 12,
      },
      [],
      NOW
    );
    const b = s.banners.find((x) => x.code === "hydration-stale");
    expect(b?.severity).toBe("blocking");
    expect(b?.detail).toContain("12 rows already overdue");
  });

  it("counts in-flight proposals and active repos from the rows", () => {
    const rows = buildRepoTrainRows(
      [
        proposal({
          status: "landing",
          repos: [{ repo: "a/b", branch: "x", head_sha: "s" }],
        }),
        proposal({
          status: "awaiting-ci",
          repos: [{ repo: "c/d", branch: "y", head_sha: "t" }],
        }),
      ],
      [],
      null,
      NOW
    );
    const s = buildTrainSummary({ last_merged_at: ago(30) }, rows, NOW);
    expect(s.activeRepoCount).toBe(2);
    expect(s.inFlightCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Candidate-CI churn on the Train tab (plan
// 2026-07-27-coord-green-candidates-discarded-always-zero, F3). Per-repo
// readings come from coord's `/pr-merge/economics` row for the repo, resolved
// through the SAME key normalizer the severity model uses; the fleet totals on
// the summary are the SAME reading the health strip renders. null is UNKNOWN
// — `—` on the surface — and never 0.
// ---------------------------------------------------------------------------
describe("candidate-CI churn — per-repo rows", () => {
  const WEB = "qontinui/web";
  const CORE = "qontinui/core";

  const measured: MergeEconomics = {
    green_candidates_discarded: 15,
    base_mismatch_discards: 13,
    candidate_ci_minutes_per_land: 47.4,
    second_slot: { total_ci_minutes_per_land: 61.9 },
    proposal_age_at_land_p90_secs: 29_880,
    proposal_age_at_land_sample_size: 6,
    proposal_age_at_land_basis: "first proposal on the branch to land",
    green_candidates_discarded_basis: "green candidates discarded in 24h",
    base_mismatch_discards_basis: "base moved under the candidate",
    coverage_note: "24h window",
  };
  const unknown: MergeEconomics = {
    green_candidates_discarded: null,
    base_mismatch_discards: null,
    candidate_ci_minutes_per_land: null,
    proposal_age_at_land_p90_secs: null,
    coverage_note: "no candidate CI observed in window",
  };

  it("measured: carries the four values and coord's basis per value", () => {
    const [row] = buildRepoTrainRows([], [pr({ repo: WEB })], null, NOW, {
      [WEB]: measured,
    });
    expect(row.churn.greenDiscarded).toEqual({
      value: 15,
      note: "green candidates discarded in 24h",
    });
    expect(row.churn.baseMoveDiscards).toEqual({
      value: 13,
      note: "base moved under the candidate",
    });
    expect(row.churn.ciMinutesPerLand).toEqual({
      value: 61.9,
      note: "61.9 CI minutes per landed change in the merge train: 47.4 for test runs right before landing and 14.5 for test runs started early, while the changes ahead were still waiting. The early part is somewhat too high, because it counts every workflow from start to end. Tests on the pull request's own branch are not counted.",
    });
    // The age's hover is coord's basis, prefixed with the lands behind it.
    expect(row.churn.proposalAgeAtLandP90).toEqual({
      value: 29_880,
      note: "6 lands — first proposal on the branch to land",
    });
  });

  it("train CI minutes per land: the sum, with both parts named", () => {
    const minutes = (econ: MergeEconomics) =>
      deriveRepoChurn(econ).ciMinutesPerLand;
    const both = minutes({
      candidate_ci_minutes_per_land: 613.4,
      second_slot: { total_ci_minutes_per_land: 956.6 },
    });
    expect(both.value).toBe(956.6);
    expect(both.note).toContain(
      "613.4 for test runs right before landing and 343.2 for test runs started early"
    );
    // The part that coord did read never stands in for the sum.
    expect(
      minutes({
        candidate_ci_minutes_per_land: 613.4,
        lands_in_window: 3,
        second_slot: {
          total_ci_minutes_per_land: null,
          total_ci_minutes_per_land_basis:
            "null — the speculative attempts could not be read",
        },
      })
    ).toEqual({
      value: null,
      note: "The sum is unknown: the speculative attempts could not be read. Test runs right before landing alone took 613.4 CI minutes per landed change.",
    });
    expect(
      minutes({ candidate_ci_minutes_per_land: null, lands_in_window: 0 })
    ).toEqual({
      value: null,
      note: "Unknown: nothing landed in the time coord looked at.",
    });
  });

  it("proposal→land p90: null (nothing landed) stays null with coord's basis, never 0", () => {
    const churn = deriveRepoChurn({
      proposal_age_at_land_p90_secs: null,
      proposal_age_at_land_sample_size: 0,
      proposal_age_at_land_basis: "per proposal that LANDED",
      coverage_note: "24h window",
    });
    expect(churn.proposalAgeAtLandP90.value).toBeNull();
    expect(churn.proposalAgeAtLandP90.note).toBe(
      "0 lands — per proposal that LANDED"
    );
    // A coord predating the field says so — not the CI coverage note.
    const old = deriveRepoChurn({ coverage_note: "24h window" });
    expect(old.proposalAgeAtLandP90).toEqual({
      value: null,
      note: "coord did not serve proposal→land age for this repo (its build predates the field)",
    });
    // A sample count without a basis still reaches the hover.
    expect(
      deriveRepoChurn({
        proposal_age_at_land_p90_secs: 60,
        proposal_age_at_land_sample_size: 3,
      }).proposalAgeAtLandP90.note
    ).toBe("3 lands");
    // A measured 0 is 0; a negative (clock skew) is unknown.
    expect(
      deriveRepoChurn({ proposal_age_at_land_p90_secs: 0 }).proposalAgeAtLandP90
        .value
    ).toBe(0);
    const skew = deriveRepoChurn({
      proposal_age_at_land_p90_secs: -5,
      proposal_age_at_land_sample_size: 3,
      proposal_age_at_land_basis: "b",
    }).proposalAgeAtLandP90;
    expect(skew.value).toBeNull();
    // The dash explains itself — it is not a reading over three lands.
    expect(skew.note).toBe(
      "coord served a negative age (-5 s) — clock skew, shown as unknown"
    );
    // An explicit null with no metadata: coord's contract is "nothing landed".
    expect(
      deriveRepoChurn({ proposal_age_at_land_p90_secs: null })
        .proposalAgeAtLandP90.note
    ).toBe("nothing landed in the window");
    // One land reads singular.
    expect(
      deriveRepoChurn({
        proposal_age_at_land_p90_secs: 60,
        proposal_age_at_land_sample_size: 1,
        proposal_age_at_land_basis: "b",
      }).proposalAgeAtLandP90.note
    ).toBe("1 land — b");
  });

  it("resolves a short-name row against coord's owner/name key", () => {
    // coord keys by `owner/name`; a row source carrying the short name must
    // still find its economics — through `economicsFor`, not a second spelling.
    const [row] = buildRepoTrainRows([], [pr({ repo: WEB })], null, NOW, {
      web: measured,
    });
    expect(row.churn.greenDiscarded.value).toBe(15);
  });

  it("partially unknown: null values stay null with the coverage note, measured ones stay measured", () => {
    const rows = buildRepoTrainRows(
      [],
      [pr({ repo: WEB, pr_number: 1 }), pr({ repo: CORE, pr_number: 2 })],
      null,
      NOW,
      { [WEB]: measured, [CORE]: unknown }
    );
    const core = rows.find((r) => r.repo === CORE)!;
    const web = rows.find((r) => r.repo === WEB)!;
    expect(core.churn.greenDiscarded).toEqual({
      value: null,
      note: "no candidate CI observed in window",
    });
    expect(core.churn.greenDiscarded.value).not.toBe(0);
    expect(core.churn.baseMoveDiscards.value).toBeNull();
    expect(core.churn.ciMinutesPerLand.value).toBeNull();
    expect(core.churn.proposalAgeAtLandP90.value).toBeNull();
    expect(web.churn.greenDiscarded.value).toBe(15);
  });

  it("all unknown / no economics row: every reading is null and says why", () => {
    for (const [econ, why] of [
      [{}, "coord served no merge economics for this repo"],
      // No map at all: coord has not answered yet, which is not "served none".
      [undefined, expect.stringContaining("Still reading")],
    ] as const) {
      const [row] = buildRepoTrainRows(
        [],
        [pr({ repo: WEB })],
        null,
        NOW,
        econ
      );
      for (const reading of [
        row.churn.greenDiscarded,
        row.churn.baseMoveDiscards,
        row.churn.ciMinutesPerLand,
        row.churn.proposalAgeAtLandP90,
      ]) {
        expect(reading.value).toBeNull();
        expect(reading.note).toEqual(why);
      }
    }
  });

  it("deriveRepoChurn: a measured 0 is 0, a non-finite value is unknown", () => {
    const zero = deriveRepoChurn({ green_candidates_discarded: 0 });
    expect(zero.greenDiscarded.value).toBe(0);
    expect(zero.greenDiscarded.note).toBeNull();
    const nan = deriveRepoChurn({
      green_candidates_discarded: Number.NaN,
      coverage_note: "  ",
    });
    expect(nan.greenDiscarded.value).toBeNull();
    // A blank coverage note is no note.
    expect(nan.greenDiscarded.note).toBeNull();
  });

  it("formatChurnValue: — for unknown, whole for a count, one decimal for a rate", () => {
    expect(formatChurnValue(null)).toBe("—");
    expect(formatChurnValue(0)).toBe("0");
    expect(formatChurnValue(15)).toBe("15");
    expect(formatChurnValue(47.4)).toBe("47.4");
    expect(formatChurnValue(47.44)).toBe("47.4");
  });
});

describe("deriveMergePace", () => {
  const day = { window_hours: 24, lands_in_window: 3 };

  it("says how often the train merges and how long most tests take", () => {
    expect(
      deriveMergePace({
        ...day,
        candidate_ci_p90_secs: 14_150.6,
        sample_size: 13,
      })
    ).toEqual({
      text: "train merges every 8 h, most tests take under 3 h 56 min",
      detail:
        "3 changes merged by the train in the last 24 hours. 9 of 10 merge test runs finished within 3 h 56 min (13 runs).",
    });
  });

  it("nothing merged is a fact, not an unknown", () => {
    expect(
      deriveMergePace({
        ...day,
        lands_in_window: 0,
        candidate_ci_p90_secs: 3_400,
      }).text
    ).toBe("train merged nothing in 24 h, most tests take under 57 min");
  });

  it("names an unmeasured test time and an unknown pace", () => {
    for (const p90 of [null, undefined, 0]) {
      expect(deriveMergePace({ ...day, candidate_ci_p90_secs: p90 }).text).toBe(
        "train merges every 8 h, test time unknown"
      );
    }
    expect(deriveMergePace(undefined).text).toBe("merge pace unknown");
    expect(deriveMergePace({ lands_in_window: 3 }).text).toBe(
      "merge pace unknown"
    );
  });
});

describe("deriveQueueTime", () => {
  const intake = (over: Partial<RepoIntake> = {}) => ({
    repo_intake: {
      verdict: "HOLD",
      backlog_days: 47.17,
      open_nondraft_prs: 155,
      lands_per_day: 3.29,
      window_days: 7,
      max_days: 3,
      basis: "pr_backlog",
      ...over,
    },
  });
  const RULE =
    "Above 3 days coord asks for no new pull requests here; new work goes into shared branches, which this number does not count.";

  it("puts the days beside the limit, and says what the limit asks for", () => {
    expect(deriveQueueTime(intake())).toMatchObject({
      text: "backlog takes 47 days, limit 3 days",
      detail: `155 open pull requests, 3.3 landed a day over the last 7 days. ${RULE}`,
      over: true,
    });
    expect(
      deriveQueueTime(intake({ verdict: "LAUNCH", backlog_days: 0.4 }))
    ).toMatchObject({
      text: "backlog takes 0.4 days, limit 3 days",
      over: false,
    });
  });

  it("does not round a backlog onto the limit it is over", () => {
    expect(deriveQueueTime(intake({ backlog_days: 3.04 }))?.text).toBe(
      "backlog takes 3.04 days, limit 3 days"
    );
  });

  it("says first that nothing landed, and which pace coord then counts with", () => {
    const q = deriveQueueTime(
      intake({ lands_per_day: 0, open_nondraft_prs: 1, backlog_days: 1 })
    );
    expect(q?.text).toBe(
      "nothing landed in 7 days, backlog takes 1 day, limit 3 days"
    );
    expect(q?.numbers).toBe(
      "1 open pull request, 0 landed a day over the last 7 days. Coord counts at least one landing a day."
    );
  });

  it("an unread or unsent backlog is unknown with its reason, never a zero", () => {
    expect(
      deriveQueueTime(
        intake({
          verdict: "UNKNOWN",
          reason: "open_prs_unread",
          backlog_days: null,
        })
      )
    ).toMatchObject({
      text: "backlog unknown",
      detail:
        "Coord could not count the open pull requests or the landed changes of this repository (open prs unread).",
      over: false,
      days: null,
    });
    for (const econ of [undefined, {}, { repo_intake: null }]) {
      expect(deriveQueueTime(econ)).toMatchObject({
        text: "backlog unknown",
        detail: "Coord sent no backlog for this repository.",
      });
    }
  });

  it("says nothing where changes land without pull requests", () => {
    expect(deriveQueueTime(intake({ basis: "lands_without_prs" }))).toBeNull();
  });
});

describe("candidate-CI churn — fleet totals on the summary", () => {
  const WEB = "qontinui/web";
  const CORE = "qontinui/core";
  const RUNNER = "qontinui/runner";

  it("measured everywhere: sums with no unknowns", () => {
    const s = buildTrainSummary(null, [], NOW, {
      [WEB]: { green_candidates_discarded: 15, base_mismatch_discards: 13 },
      [CORE]: { green_candidates_discarded: 3, base_mismatch_discards: 1 },
    });
    expect(s.churn.greenDiscarded).toBe(18);
    expect(s.churn.greenDiscardedUnknownRepos).toBe(0);
    expect(s.churn.baseMoveDiscards).toBe(14);
    expect(s.churn.baseMoveDiscardsUnknownRepos).toBe(0);
  });

  it("partially unknown: sums the measured repos and counts the rest", () => {
    const s = buildTrainSummary(null, [], NOW, {
      [WEB]: { green_candidates_discarded: 15, base_mismatch_discards: 13 },
      [RUNNER]: { green_candidates_discarded: null, base_mismatch_discards: 2 },
    });
    expect(s.churn.greenDiscarded).toBe(15);
    expect(s.churn.greenDiscardedUnknownRepos).toBe(1);
    // The two counters are independent: RUNNER measured base-move discards.
    expect(s.churn.baseMoveDiscards).toBe(15);
    expect(s.churn.baseMoveDiscardsUnknownRepos).toBe(0);
  });

  it("all unknown, or no economics at all: null totals — never 0", () => {
    const allNull = buildTrainSummary(null, [], NOW, {
      [WEB]: { green_candidates_discarded: null },
      [CORE]: {},
    });
    expect(allNull.churn.greenDiscarded).toBeNull();
    expect(allNull.churn.greenDiscardedUnknownRepos).toBe(2);
    expect(allNull.churn.baseMoveDiscards).toBeNull();

    const none = buildTrainSummary(null, [], NOW);
    expect(none.churn.greenDiscarded).toBeNull();
    expect(none.churn.greenDiscarded).not.toBe(0);
    expect(none.churn.greenDiscardedUnknownRepos).toBe(0);
  });

  it("counts repos from the economics map, not from the train rows", () => {
    // A repo with measured churn but no train signal (nothing in flight, no
    // open PR) has no row — its discards must still be in the fleet total.
    const rows = buildRepoTrainRows([], [pr({ repo: WEB })], null, NOW, {
      [WEB]: { green_candidates_discarded: 1 },
      [CORE]: { green_candidates_discarded: 9 },
    });
    expect(rows.map((r) => r.repo)).toEqual([WEB]);
    const s = buildTrainSummary(null, rows, NOW, {
      [WEB]: { green_candidates_discarded: 1 },
      [CORE]: { green_candidates_discarded: 9 },
    });
    expect(s.churn.greenDiscarded).toBe(10);
  });
});

// Plan 2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act:
// a freshen token coord SERVED a refusal for is graded as the PR pages grade it.
describe("freshen-token severity follows coord's served reading", () => {
  const served = (state: string) => ({
    state: state as "exhausted",
    attempts: 6,
    max_attempts: 6,
    last_attempt_at: null,
    skip: null,
    reason: "served",
  });
  const reasonFor = (code: string, prs: ReturnType<typeof pr>[]) =>
    buildRepoTrainRows([], prs, null, NOW)[0]!.reasons.find(
      (r) => r.code === code
    );

  for (const code of ["behind-base", "ci-failed-stale-base"] as const) {
    for (const state of ["exhausted", "ineligible", "suppressed", "disabled"]) {
      it(`${code} with a served ${state} is blocking`, () => {
        const reason = reasonFor(code, [
          pr({ pr_number: 1, merge_status: code, freshen: served(state) }),
          pr({ pr_number: 2, merge_status: code }),
        ]);
        expect(reason!.severity).toBe("blocking");
      });
    }

    it(`${code} with only eligible / unknown / absent readings stays waiting`, () => {
      const reason = reasonFor(code, [
        pr({ pr_number: 1, merge_status: code, freshen: served("eligible") }),
        pr({ pr_number: 2, merge_status: code, freshen: served("unknown") }),
        pr({ pr_number: 3, merge_status: code }),
      ]);
      expect(reason!.severity).toBe("waiting");
    });
  }
});

describe("holds, stacks and the queue before main", () => {
  const rowOf = (
    prs: PrRow[],
    proposals: ProposalDetail[] = [],
    health: TrainHealth | null = null
  ) => buildRepoTrainRows(proposals, prs, health, NOW)[0]!;

  it("counts held PRs per merge rule, in words", () => {
    const held = (pr_number: number, block_reason_code?: string) =>
      pr({ pr_number, merge_status: "predicate-blocked", block_reason_code });
    const row = rowOf([
      held(1, "main-red"),
      held(2, "main-red"),
      held(3, "held"),
      held(4, "new-rule"),
      held(5),
    ]);
    const reason = row.reasons.find((r) => r.code === "predicate-blocked")!;
    expect(reason).toMatchObject({ severity: "waiting", prCount: 5 });
    expect(reason.detail).toContain(
      "main is red 2, new-rule 1, on hold 1, reason not read 1"
    );
  });

  it("base-not-default blocks, the same token on a healthy stack waits", () => {
    const base = { merge_status: "base-not-default" };
    expect(rowOf([pr(base)]).reasons[0]).toMatchObject({
      code: "base-not-default",
      label: "Aimed at another branch",
      severity: "blocking",
    });
    expect(
      rowOf([pr({ ...base, rebase_block: "stacked_on_open_parent" })])
        .reasons[0]
    ).toMatchObject({ code: "stacked-on-open-parent", severity: "waiting" });
  });

  it("is calm about the queue and names it in the headline", () => {
    const row = rowOf([pr({ merge_status: "queued" })]);
    expect(row.severity).toBe("info");
    expect(row.headline).toBe("Idle — 1 in the queue");
  });

  it.each([
    { merge_status: "predicate-blocked" },
    { merge_status: "base-not-default" },
    { merge_status: "queued" },
    {
      merge_status: "ready-but-unlanded",
      rebase_block: "stacked_on_open_parent",
    },
  ])("$merge_status is never Ready but unlanded", (fields) => {
    const health = {
      ready_unmerged: {
        prs: [{ repo: "qontinui/web", pr_number: 1, age_seconds: 9 }],
      },
    } as unknown as TrainHealth;
    const row = rowOf([pr(fields)], [], health);
    expect(row.reasons.map((r) => r.code)).not.toContain(
      "orchestrator-stalled"
    );
  });

  it("a repo with only skipped attempts is idle and shows why", () => {
    const row = rowOf(
      [pr({ merge_status: "ready" })],
      [proposal({ status: "queued", park_reason: "conflicting-head" })]
    );
    expect(row.activity.kind).toBe("idle");
    expect(row.inFlightCount).toBe(0);
    expect(row.reasons.map((r) => r.code)).toEqual(["conflicts"]);
  });

  it("names abandoned checks instead of a merge rule", () => {
    const row = buildRepoTrainRows(
      [],
      [
        pr({
          merge_status: "predicate-blocked",
          block_reason_code: "ci-abandoned",
        }),
      ],
      null,
      NOW
    )[0]!;
    expect(row.reasons).toMatchObject([
      { code: "ci-abandoned", severity: "blocking", label: "Checks abandoned" },
    ]);
    expect(row.reasons[0]!.detail).toContain("push a commit");
  });

  it("a skipped bundle blames no repository, and a live attempt outranks it", () => {
    const ready = pr({ merge_status: "ready" });
    const leg = proposal({}).repos[0]!;
    const bundle = proposal({
      proposal_id: "bundle",
      status: "queued",
      park_reason: "conflicting-head",
      repos: [leg, { ...leg, repo: "qontinui/other", head_sha: "x" }],
    });
    const web = (proposals: ProposalDetail[]) =>
      buildRepoTrainRows(proposals, [ready], null, NOW).find(
        (r) => r.repo === ready.repo
      )!;
    expect(web([bundle]).reasons).toMatchObject([
      { code: "bundle-skipped", severity: "waiting" },
    ]);
    // Its own conflict says more than the bundle, in either order.
    const own = proposal({
      proposal_id: "own",
      status: "queued",
      park_reason: "conflicting-head",
    });
    for (const both of [
      [bundle, own],
      [own, bundle],
    ]) {
      expect(web(both).reasons[0]!.code).toBe("conflicts");
    }
    const carried = web([bundle, proposal({ status: "awaiting-ci" })]);
    expect(carried.activity.kind).not.toBe("idle");
    expect(carried.reasons).toEqual([]);
  });

  it("a stacked attempt reads its stack, not a wait for a slot", () => {
    const row = rowOf(
      [pr({ merge_status: "ready" })],
      [proposal({ status: "queued", park_reason: "stack-member" })]
    );
    expect(row.activity.label).toBe("Waits for the change it is stacked on");
    expect(row.activity.detail).not.toContain("slot");
  });
});
