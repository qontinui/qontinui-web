import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

const getMock = vi.fn();
const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    // The banner reads through `lib/api/operations/alerts.ts`, which calls
    // `httpClient.fetch` with `GET`: that read is served by `getMock` (its
    // parsed body as a 200 Response; a rejection passes through). Any OTHER
    // method lands on `fetchMock`, so "never POSTs" still means exactly that.
    fetch: async (url: string, init: { method?: string } = {}) =>
      init.method === "GET"
        ? new Response(JSON.stringify((await getMock(url, init)) ?? null))
        : fetchMock(url, init),
  },
}));

import { GLOSSARY } from "@qontinui/shared-types/glossary";
import {
  FixedPresentationMode,
  NAVIGATION_ONLY_ATTRIBUTE,
  PresentationScopeProvider,
  captionSegments,
  sessionMachineAliases,
  type CaptionText,
  type PresentationScopeState,
} from "@/components/presentation";
import {
  DEPLOY_RED_PROVENANCE_SOURCE,
  RED_MAIN_PROVENANCE_SOURCE,
  WITHHELD_REPOSITORY,
  RedMainBanner,
  bannerHeadline,
  blockingSinceLabel,
  blockingReasonText,
  compareRedMainRows,
  type RedMainBeside,
  presentationDeployHeadline,
  plainDuration,
  presentationHeadline,
  claimChip,
  compactPrincipal,
  presentableClaimant,
  redMainRowView,
  redMainRowViews,
  remediationText,
  parseAlertClaim,
  parseBaselineFreshness,
  parseFixSession,
  parseRedMainAlerts,
  redMainIsThisDeploy,
  failedRunsUrl,
  operatorDetails,
  operatorRowFacts,
  longestSince,
  ownerPhrase,
  phoneSummary,
  sinceLabel,
  truncateAgentId,
  type AlertClaimState,
  type FixSessionState,
  type RedMainAlert,
  type RedMainLens,
  type RedMainRowView,
} from "./RedMainBanner";

/** One line of an operator's details as the words on screen. */
function detail(
  a: RedMainAlert,
  key: string,
  nowMs: number,
  ...beside: [RedMainBeside?, boolean?]
): string | undefined {
  const line = operatorDetails(a, nowMs, ...beside).find((l) => l.key === key);
  return line && plain(line.text);
}

/** The merge train's vocabulary and glyphs, which no operator row may speak. */
const AGENT_WORDS =
  /main-red|candidate|rebased|push baseline|proposal|push-only|re-prove|🔴|⚠️/;

/** Opens the (only, or n-th) row's details and returns the panel. */
function openDetails(n = 0): HTMLElement {
  fireEvent.click(screen.getAllByTestId("red-main-details-toggle")[n]!);
  return screen.getByTestId("red-main-details");
}

/** Caption copy as the words on screen, glossary terms included. */
function plain(text: CaptionText): string {
  return captionSegments(text)
    .map((segment) =>
      typeof segment === "string"
        ? segment
        : (segment.text ?? GLOSSARY[segment.term].term)
    )
    .join("");
}

/**
 * Tests for the red-main banner (plan
 * `2026-07-06-coord-red-main-auto-remediation-and-dashboard-alert.md`).
 * Phase 1 (D2) is the pure parse/headline contract. Plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 8 removed the "Spawn fix session" control and made the banner say
 * whether an agent holds the alert's claim, and who — with an older coord
 * that sends no claim fields rendered as UNKNOWN, never as unclaimed.
 */
describe("parseRedMainAlerts", () => {
  const redRow = {
    id: 1,
    alert_key: "red_main:jspinak/qontinui-runner",
    severity: "critical",
    kind: "red_main",
    summary: "Main CI for jspinak/qontinui-runner is RED",
    first_seen_at: "2026-07-06T01:00:00Z",
    detail: {
      repo: "jspinak/qontinui-runner",
      workflows: ["CI", "release"],
      blocked_pr_count: 8,
      queued_proposal_count: 3,
      fix_session: "none",
    },
  };

  it("extracts repo, workflows, blast radius, since and remediation state", () => {
    const got = parseRedMainAlerts([redRow]);
    expect(got).toEqual<RedMainAlert[]>([
      {
        alertKey: "red_main:jspinak/qontinui-runner",
        kind: "red_main",
        repo: "jspinak/qontinui-runner",
        workflows: ["CI", "release"],
        blockedPrCount: 8,
        queuedProposalCount: 3,
        since: "2026-07-06T01:00:00Z",
        fixSession: { kind: "none" },
        // No `claimed` / `claim` on the row: an older coord.
        claim: { kind: "unknown", cause: "not-reported" },
        baselineFreshness: "unread",
        staleWorkflows: [],
        blocksMerging: null,
        blockingWorkflows: [],
      },
    ]);
  });

  it("parses an object fix_session", () => {
    const got = parseRedMainAlerts([
      {
        ...redRow,
        detail: {
          ...redRow.detail,
          auto_fix_red_main: true,
          fix_session: {
            state: "running",
            agent_id: "11111111-2222-3333-4444-555555555555",
            spawned_at: "2026-07-06T01:05:00Z",
          },
        },
      },
    ]);
    expect(got[0].fixSession).toEqual<FixSessionState>({
      kind: "running",
      agentId: "11111111-2222-3333-4444-555555555555",
      spawnedAt: "2026-07-06T01:05:00Z",
    });
  });

  it("ignores non-red_main keys and resolved rows", () => {
    expect(
      parseRedMainAlerts([
        { ...redRow, alert_key: "pr_merge_train_stalled:a/b" },
        { ...redRow, resolved_at: "2026-07-06T02:00:00Z" },
      ])
    ).toEqual([]);
  });

  it("falls back to the alert-key repo when detail is missing or malformed", () => {
    // A malformed detail payload must never hide a live episode.
    const got = parseRedMainAlerts([
      { alert_key: "red_main:owner/repo", detail: undefined },
      {
        alert_key: "red_main:owner/other",
        detail: { workflows: "not-a-list" },
      },
    ]);
    expect(got.map((a) => a.repo)).toEqual(["owner/other", "owner/repo"]);
    for (const a of got) {
      expect(a.workflows).toEqual([]);
      expect(a.blockedPrCount).toBe(0);
      // An absent queue depth is UNREAD, never 0.
      expect(a.queuedProposalCount).toBeNull();
      // Missing / malformed remediation state degrades to "none", and a row
      // with no claim fields has an UNKNOWN claim.
      expect(a.fixSession).toEqual({ kind: "none" });
      expect(a.claim).toEqual({ kind: "unknown", cause: "not-reported" });
    }
  });

  it("reads coord's explicit null, and any malformed count, as UNREAD — never 0", () => {
    // coord (qontinui-coord#2545) writes JSON null when it could not count.
    for (const raw of [null, "3", -1, 2.5, Number.NaN]) {
      const [a] = parseRedMainAlerts([
        { ...redRow, detail: { ...redRow.detail, queued_proposal_count: raw } },
      ]);
      expect(a.queuedProposalCount).toBeNull();
    }
    const [zero] = parseRedMainAlerts([
      { ...redRow, detail: { ...redRow.detail, queued_proposal_count: 0 } },
    ]);
    // A measured zero stays zero.
    expect(zero.queuedProposalCount).toBe(0);
  });

  it("sorts per-repo so the banner stack is stable across polls", () => {
    const got = parseRedMainAlerts([
      { ...redRow, alert_key: "red_main:z/last", detail: { repo: "z/last" } },
      { ...redRow, alert_key: "red_main:a/first", detail: { repo: "a/first" } },
    ]);
    expect(got.map((a) => a.repo)).toEqual(["a/first", "z/last"]);
  });

  it("tolerates a non-array body", () => {
    expect(parseRedMainAlerts(undefined)).toEqual([]);
    expect(parseRedMainAlerts(null)).toEqual([]);
    expect(parseRedMainAlerts({ alerts: [] })).toEqual([]);
  });
});

describe("parseFixSession", () => {
  it("maps the literal placeholder to none", () => {
    expect(parseFixSession("none")).toEqual({ kind: "none" });
  });

  it("treats any non-none string as an active self-heal", () => {
    expect(parseFixSession("auto-rerun-failed-jobs:29677365432")).toEqual({
      kind: "self_heal",
      raw: "auto-rerun-failed-jobs:29677365432",
    });
  });

  it("maps an object with a known state, carrying agent id + spawn time", () => {
    expect(
      parseFixSession({
        state: "stalled",
        agent_id: "abc",
        spawned_at: "2026-07-06T01:05:00Z",
      })
    ).toEqual({
      kind: "stalled",
      agentId: "abc",
      spawnedAt: "2026-07-06T01:05:00Z",
    });
  });

  it("degrades missing / malformed payloads to none", () => {
    expect(parseFixSession(undefined)).toEqual({ kind: "none" });
    expect(parseFixSession(null)).toEqual({ kind: "none" });
    expect(parseFixSession({ state: "bogus" })).toEqual({ kind: "none" });
    expect(parseFixSession(42)).toEqual({ kind: "none" });
  });
});

describe("parseAlertClaim", () => {
  it("reads coord's claimed verdict and names the claimant", () => {
    expect(
      parseAlertClaim({
        claimed: true,
        claim: {
          claimed_by: "agent:11111111-2222-3333-4444-555555555555",
          claimed_at: "2026-09-18T11:00:00Z",
          claim_expires_at: "2026-09-18T13:00:00Z",
        },
      })
    ).toEqual<AlertClaimState>({
      kind: "claimed",
      claimedBy: "agent:11111111-2222-3333-4444-555555555555",
      claimedAt: "2026-09-18T11:00:00Z",
      expiresAt: "2026-09-18T13:00:00Z",
    });
  });

  it("is unclaimed when coord says so", () => {
    expect(parseAlertClaim({ claimed: false, claim: null })).toEqual({
      kind: "unclaimed",
    });
  });

  it("is UNKNOWN, not unclaimed, when coord could not read the lease", () => {
    // `fleet_health.rs` `alert_row_claim`: lease columns unreadable, or a
    // row's claim undecodable, renders `claimed: null, claim: null`.
    expect(parseAlertClaim({ claimed: null, claim: null })).toEqual({
      kind: "unknown",
      cause: "unreadable",
    });
  });

  it("is UNKNOWN for every row when the body says claims_scrape_up: false", () => {
    expect(parseAlertClaim({ claimed: false, claim: null }, false)).toEqual({
      kind: "unknown",
      cause: "unreadable",
    });
    expect(parseAlertClaim({ claimed: true }, false).kind).toBe("unknown");
  });

  it("is UNKNOWN, not unclaimed, when coord sends no claim fields", () => {
    // An older coord build. Absent claim fields say nothing about who is
    // working on it.
    expect(parseAlertClaim({})).toEqual({
      kind: "unknown",
      cause: "not-reported",
    });
  });

  it("trusts coord's verdict over a lease it did not name", () => {
    expect(parseAlertClaim({ claimed: true })).toEqual({
      kind: "claimed",
      claimedBy: undefined,
      claimedAt: undefined,
      expiresAt: undefined,
    });
  });

  it("never infers a verdict from a lease object alone", () => {
    expect(
      parseAlertClaim({
        claim: {
          claimed_by: "session:abc",
          claim_expires_at: "2099-01-01T00:00:00Z",
        },
      }).kind
    ).toBe("unknown");
  });
});

describe("compactPrincipal", () => {
  it("keeps the principal kind and shortens only the id", () => {
    expect(compactPrincipal("agent:11111111-2222-3333-4444-555555555555")).toBe(
      "agent:11111111…"
    );
    expect(compactPrincipal("device:c79a07d5")).toBe("device:c79a07d5");
    expect(compactPrincipal("no-prefix-but-quite-long")).toBe("no-prefi…");
  });
});

describe("truncateAgentId", () => {
  it("passes short ids through and ellipsizes long ones", () => {
    expect(truncateAgentId("short")).toBe("short");
    expect(truncateAgentId("11111111-2222-3333")).toBe("11111111…");
  });
});

describe("sinceLabel", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");

  it("renders minutes, hours and days", () => {
    expect(sinceLabel("2026-07-06T11:35:00Z", now)).toBe("25m");
    expect(sinceLabel("2026-07-06T08:30:00Z", now)).toBe("3h 30m");
    expect(sinceLabel("2026-07-03T12:00:00Z", now)).toBe("3d");
  });

  it("never goes negative on clock skew and survives bad input", () => {
    expect(sinceLabel("2026-07-06T12:05:00Z", now)).toBe("0m");
    expect(sinceLabel(undefined, now)).toBe("unknown");
    expect(sinceLabel("not-a-date", now)).toBe("not-a-date");
  });
});

/** A red main with nothing unusual about it. */
function redMain(extra: Partial<RedMainAlert> = {}): RedMainAlert {
  return {
    alertKey: "red_main:jspinak/qontinui-runner",
    kind: "red_main",
    repo: "jspinak/qontinui-runner",
    workflows: ["CI"],
    blockedPrCount: 8,
    queuedProposalCount: 3,
    since: "2026-07-06T09:00:00Z",
    fixSession: { kind: "none" },
    claim: { kind: "unknown", cause: "not-reported" },
    baselineFreshness: "unread",
    staleWorkflows: [],
    blocksMerging: null,
    blockingWorkflows: [],
    ...extra,
  };
}

describe("operatorRowFacts", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");

  it("says which repository, for how long, who has it, what it holds up and what fails", () => {
    const row = operatorRowFacts(redMain(), now);
    expect(row).toEqual({
      headline: "jspinak/qontinui-runner main is RED for 3h 0m",
      owner: "not known if an agent has it",
      impact: "8 PRs affected",
      workflows: "failing: CI",
    });
    const words = Object.values(row).join(" ");
    expect(words).not.toMatch(AGENT_WORDS);
    // The falsified claim (coord FALSIFIED_RED_MAIN_PHRASES) must never return.
    expect(words.toLowerCase()).not.toContain("no merges will land");
  });

  it("counts one PR in the singular, and says nothing of none", () => {
    expect(operatorRowFacts(redMain({ blockedPrCount: 1 }), now).impact).toBe(
      "1 PR affected"
    );
    expect(
      operatorRowFacts(redMain({ blockedPrCount: 0 }), now).impact
    ).toBeNull();
    // ...while the details state the count either way.
    expect(detail(redMain({ blockedPrCount: 0 }), "merges", now)).toContain(
      "0 open pull requests are affected"
    );
  });

  it("leaves out an age it cannot compute", () => {
    for (const since of [undefined, "not-a-time"]) {
      expect(operatorRowFacts(redMain({ since }), now).headline).toBe(
        "jspinak/qontinui-runner main is RED"
      );
    }
  });

  it("names two failing workflows and counts the rest, which the details name", () => {
    const many = redMain({ workflows: ["CI", "lint", "e2e", "release"] });
    expect(operatorRowFacts(many, now).workflows).toBe(
      "failing: CI, lint and 2 more"
    );
    expect(detail(many, "workflows", now)).toBe(
      "failing: CI, lint, e2e, release"
    );
    expect(detail(redMain(), "workflows", now)).toBeUndefined();
  });
});

describe("ownerPhrase", () => {
  const claimed = (claimedBy?: string): AlertClaimState => ({
    kind: "claimed",
    claimedBy,
  });

  it.each<[AlertClaimState, FixSessionState["kind"], string]>([
    [claimed("device:d:session:s"), "none", "an agent has it"],
    [claimed("agent:a"), "none", "an agent has it"],
    [claimed("device:d"), "none", "a machine has it"],
    [claimed("operator:o"), "none", "the operator has it"],
    [claimed("robot:r"), "none", "someone has it"],
    [claimed(), "none", "someone has it"],
    [{ kind: "unclaimed" }, "none", "no agent has it"],
    [
      { kind: "unknown", cause: "unreadable" },
      "none",
      "not known if an agent has it",
    ],
    [
      claimed("device:d:session:s"),
      "stalled",
      "an agent has it, the last fix attempt stalled",
    ],
    [
      { kind: "unclaimed" },
      "failed",
      "no agent has it, the last fix attempt failed",
    ],
    [{ kind: "unclaimed" }, "running", "an agent is fixing it"],
    [{ kind: "unclaimed" }, "self_heal", "its failed checks are re-running"],
  ])("%j with fix %s → %s", (claim, kind, phrase) => {
    expect(ownerPhrase(claim, { kind })).toBe(phrase);
  });
});

describe("operatorDetails — merge queue", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");

  it("says an unread depth is not known instead of rendering 0", () => {
    const line = detail(redMain({ queuedProposalCount: null }), "queue", now);
    expect(line).toBe("How many merges are queued is not known.");
    expect(line).not.toMatch(/\b(0|no) merge/i);
  });

  it("counts a read depth", () => {
    const queue = (queuedProposalCount: number) =>
      detail(redMain({ queuedProposalCount }), "queue", now);
    expect(queue(0)).toBe("No merge is queued.");
    expect(queue(1)).toBe("1 merge queued.");
    expect(queue(3)).toBe("3 merges queued.");
  });
});

describe("operatorDetails — claim and fix attempt", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");

  it("names the claimant in full, with ages instead of raw timestamps", () => {
    const a = redMain({
      claim: {
        kind: "claimed",
        claimedBy: "device:d-1:session:s-1",
        claimedAt: "2026-07-06T10:30:00.123456Z",
        expiresAt: "2026-07-06T15:15:00Z",
      },
      fixSession: {
        kind: "stalled",
        agentId: "abc",
        spawnedAt: "2026-07-06T09:00:00Z",
      },
    });
    expect(detail(a, "claim", now)).toBe(
      "Claimed by device:d-1:session:s-1, 1h 29m ago. The claim ends in 3h 15m unless it is renewed."
    );
    // A claim read before an outage can be past its end by now.
    expect(detail(a, "claim", Date.parse("2026-07-06T16:00:00Z"))).toContain(
      "By its last known time the claim has ended."
    );
    expect(detail(a, "fix", now)).toBe(
      "The last fix attempt by agent abc stalled, started 3h 0m ago."
    );
  });

  it("says when nobody is named, when nobody has it, and when it is not known", () => {
    expect(detail(redMain({ claim: { kind: "claimed" } }), "claim", now)).toBe(
      "Claimed, but coord did not say by whom."
    );
    expect(
      detail(redMain({ claim: { kind: "unclaimed" } }), "claim", now)
    ).toBe("No agent holds a claim on this red main yet.");
    expect(detail(redMain(), "claim", now)).toContain("is unknown");
  });
});

describe("failedRunsUrl", () => {
  it("builds a link only from an owner/name", () => {
    expect(failedRunsUrl("a/b.c-d")).toBe(
      "https://github.com/a/b.c-d/actions?query=branch%3Amain+is%3Afailure"
    );
    for (const bad of ["b", "a/b/c", "a/b?x", "//evil.example", ""]) {
      expect(failedRunsUrl(bad), bad).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// Plan 2026-10-03-coord-red-main-watcher-error-leaves-a-stale-red-baseline-
// blocking-the-repo Phase 3b — coord's `detail.baseline_freshness` evidence.
// ---------------------------------------------------------------------------

/** One `detail.baseline_freshness.workflows[]` row, as coord serializes it. */
function wfRow(workflow: string, verdict: string) {
  const newer = verdict === "unobserved" ? null : 9;
  return {
    workflow,
    baseline_run_id: 5,
    verdict,
    newer_run_id: newer,
    newer_event: newer === null ? null : "schedule",
    newer_conclusion:
      newer === null
        ? null
        : verdict === "contradicted"
          ? "success"
          : "failure",
  };
}

describe("parseBaselineFreshness", () => {
  it("reads every workflow contradicted as all_contradicted", () => {
    expect(
      parseBaselineFreshness({
        read: "ok",
        all_contradicted: true,
        workflows: [
          wfRow("CI", "contradicted"),
          wfRow("release", "contradicted"),
        ],
      })
    ).toEqual({
      baselineFreshness: "all_contradicted",
      staleWorkflows: ["CI", "release"],
    });
  });

  it("reads some contradicted as partial, naming only the stale ones", () => {
    expect(
      parseBaselineFreshness({
        read: "ok",
        all_contradicted: false,
        workflows: [
          wfRow("CI", "contradicted"),
          wfRow("release", "corroborated"),
        ],
      })
    ).toEqual({ baselineFreshness: "partial", staleWorkflows: ["CI"] });
    // An unobserved row is not a pass: the repo stays partial, not all-contradicted.
    expect(
      parseBaselineFreshness({
        read: "ok",
        all_contradicted: false,
        workflows: [wfRow("CI", "contradicted"), wfRow("lint", "unobserved")],
      }).baselineFreshness
    ).toBe("partial");
  });

  it("reads evidence that contradicts nothing as not_contradicted", () => {
    expect(
      parseBaselineFreshness({
        read: "ok",
        all_contradicted: false,
        workflows: [wfRow("CI", "corroborated"), wfRow("lint", "unobserved")],
      })
    ).toEqual({ baselineFreshness: "not_contradicted", staleWorkflows: [] });
  });

  it("reads coord's unread marker and an absent field as unread", () => {
    expect(parseBaselineFreshness({ read: "unread" }).baselineFreshness).toBe(
      "unread"
    );
    expect(parseBaselineFreshness(undefined).baselineFreshness).toBe("unread");
    expect(parseBaselineFreshness(null).baselineFreshness).toBe("unread");
  });

  it("reads malformed evidence as unread — never as contradicted", () => {
    const malformed: unknown[] = [
      "contradicted",
      { read: "ok", all_contradicted: true }, // no workflows
      { read: "ok", all_contradicted: true, workflows: [] }, // nothing to contradict
      { all_contradicted: true, workflows: [wfRow("CI", "contradicted")] }, // no read
      {
        read: "ok",
        all_contradicted: true,
        workflows: [wfRow("CI", "contradicted"), null],
      },
      {
        read: "ok",
        all_contradicted: true,
        workflows: [{ verdict: "contradicted" }],
      },
      { read: "ok", all_contradicted: true, workflows: [wfRow("CI", "stale")] },
      // The flag and the rows disagree, in either direction.
      {
        read: "ok",
        all_contradicted: true,
        workflows: [wfRow("CI", "corroborated")],
      },
      {
        read: "ok",
        all_contradicted: false,
        workflows: [wfRow("CI", "contradicted")],
      },
      { read: "ok", workflows: [wfRow("CI", "contradicted")] },
    ];
    for (const raw of malformed) {
      expect(parseBaselineFreshness(raw)).toEqual({
        baselineFreshness: "unread",
        staleWorkflows: [],
      });
    }
  });

  it("is carried onto the parsed alert", () => {
    const [got] = parseRedMainAlerts([
      {
        alert_key: "red_main:a/b",
        detail: {
          repo: "a/b",
          workflows: ["CI"],
          baseline_freshness: {
            read: "ok",
            all_contradicted: true,
            workflows: [wfRow("CI", "contradicted")],
          },
        },
      },
    ]);
    expect(got.baselineFreshness).toBe("all_contradicted");
    expect(got.staleWorkflows).toEqual(["CI"]);
  });
});

describe("bannerHeadline — baseline freshness", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");
  const base = redMain({
    alertKey: "red_main:a/b",
    repo: "a/b",
    workflows: ["CI", "release"],
  });
  const unread = bannerHeadline(base, now);

  it("renders UNKNOWN, never RED or green, when every red is contradicted", () => {
    const a = redMain({
      ...base,
      baselineFreshness: "all_contradicted",
      staleWorkflows: ["CI", "release"],
    });
    const headline = bannerHeadline(a, now);
    expect(headline).toBe(
      "a/b main status UNKNOWN: its failed checks passed on a newer run"
    );
    for (const words of [headline, detail(a, "merges", now)!]) {
      expect(words).toContain("UNKNOWN");
      expect(words).not.toMatch(/main is red/i);
      expect(words).not.toMatch(/main is green/i);
    }
  });

  it("keeps RED on partial evidence and names the recovered workflows in the details", () => {
    const a = redMain({
      ...base,
      baselineFreshness: "partial",
      staleWorkflows: ["CI"],
    });
    expect(bannerHeadline(a, now)).toBe(unread);
    expect(detail(a, "merges", now)).toContain(
      "1 failing check has since passed on a newer run (CI)."
    );
  });

  it("renders unread and not-contradicted evidence alike", () => {
    expect(unread).toBe("a/b main is RED for 3h 0m");
    expect(
      bannerHeadline({ ...base, baselineFreshness: "not_contradicted" }, now)
    ).toBe(unread);
  });

  it("renders a malformed payload as unread, not contradicted", () => {
    const [parsed] = parseRedMainAlerts([
      {
        alert_key: "red_main:a/b",
        first_seen_at: "2026-07-06T09:00:00Z",
        detail: {
          repo: "a/b",
          workflows: ["CI", "release"],
          blocked_pr_count: 4,
          queued_proposal_count: 2,
          baseline_freshness: {
            read: "ok",
            all_contradicted: true,
            workflows: "CI",
          },
        },
      },
    ]);
    expect(parsed.baselineFreshness).toBe("unread");
    expect(bannerHeadline(parsed, now)).toBe(unread);
  });
});

// ---------------------------------------------------------------------------
// Plan 2026-09-18 Phase 8 — the banner reports the claim, and spawns nothing.
// ---------------------------------------------------------------------------

describe("<RedMainBanner> claim and remediation", () => {
  const REPO = "jspinak/qontinui-runner";

  function alertRow(extra: Record<string, unknown> = {}, detail = {}) {
    return {
      id: 1,
      alert_key: `red_main:${REPO}`,
      severity: "critical",
      kind: "red_main",
      summary: `Main CI for ${REPO} is RED`,
      first_seen_at: "2026-07-06T01:00:00Z",
      detail: {
        repo: REPO,
        workflows: ["CI"],
        blocked_pr_count: 3,
        fix_session: "none",
        ...detail,
      },
      ...extra,
    };
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  it("offers nothing but its details: no spawn, no dismiss, never a POST", async () => {
    getMock.mockResolvedValue([alertRow()]);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    expect(screen.queryByTestId("red-main-spawn-fix")).toBeNull();
    // The one button opens the story in place; the row stays either way.
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(`Details: ${REPO}, main`);
    fireEvent.click(buttons[0]!);
    expect(screen.getByTestId("red-main-details")).toBeInTheDocument();
    fireEvent.click(buttons[0]!);
    expect(screen.queryByTestId("red-main-details")).toBeNull();
    expect(screen.getByTestId("red-main-banner-row")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the agent holding the claim", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    getMock.mockResolvedValue([
      alertRow({
        claimed: true,
        claim: {
          claimed_by: "agent:11111111-2222-3333-4444-555555555555",
          claimed_at: "2026-07-06T01:05:00Z",
          claim_expires_at: future,
        },
      }),
    ]);
    render(<RedMainBanner />);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip).toHaveAttribute("data-claim-state", "claimed");
    // The row says what kind of owner; the id is a detail.
    expect(chip.textContent).toBe("an agent has it");
    expect(screen.getByTestId("red-main-banner-row")).not.toHaveTextContent(
      "11111111"
    );
    openDetails();
    expect(screen.getByTestId("red-main-detail-claim")).toHaveTextContent(
      "Claimed by agent:11111111-2222-3333-4444-555555555555"
    );
  });

  it("says plainly when no agent has claimed it", async () => {
    getMock.mockResolvedValue([alertRow({ claimed: false, claim: null })]);
    render(<RedMainBanner />);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip).toHaveAttribute("data-claim-state", "unclaimed");
    expect(chip.textContent).toBe("no agent has it");
  });

  it("renders coord's unreadable claim (claimed: null) as unknown, and says why", async () => {
    getMock.mockResolvedValue({
      alerts: [alertRow({ claimed: null, claim: null })],
      claims_scrape_up: true,
    });
    render(<RedMainBanner />);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip).toHaveAttribute("data-claim-state", "unknown");
    expect(chip).toHaveAttribute("data-claim-unknown-cause", "unreadable");
    expect(chip.textContent).toBe("not known if an agent has it");
    expect(chip.getAttribute("title")).toContain("could not read");
  });

  it("renders every claim unknown when the body says claims_scrape_up: false", async () => {
    getMock.mockResolvedValue({
      alerts: [alertRow({ claimed: false, claim: null })],
      claims_scrape_up: false,
    });
    render(<RedMainBanner />);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip).toHaveAttribute("data-claim-state", "unknown");
    expect(chip.textContent).not.toMatch(/^no agent/);
  });

  it("renders an older coord's missing claim fields as unknown, not unclaimed", async () => {
    getMock.mockResolvedValue([alertRow()]);
    render(<RedMainBanner />);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip).toHaveAttribute("data-claim-state", "unknown");
    expect(chip).toHaveAttribute("data-claim-unknown-cause", "not-reported");
    expect(chip.textContent).toBe("not known if an agent has it");
    expect(chip.textContent).not.toMatch(/^no agent/);
    expect(chip.getAttribute("title")).toContain(
      "does not report alert claims"
    );
  });

  it("renders a contradicted red baseline as UNKNOWN in the mounted banner", async () => {
    getMock.mockResolvedValue([
      alertRow(
        {},
        {
          baseline_freshness: {
            read: "ok",
            all_contradicted: true,
            workflows: [
              {
                workflow: "CI",
                baseline_run_id: 1,
                verdict: "contradicted",
                newer_run_id: 2,
                newer_event: "schedule",
                newer_conclusion: "success",
              },
            ],
          },
        }
      ),
    ]);
    render(<RedMainBanner />);

    const banner = await screen.findByTestId("red-main-banner");
    expect(banner.textContent).toContain("main status UNKNOWN");
    expect(banner.textContent).not.toMatch(/main is red/i);
    expect(banner.textContent).not.toMatch(/main is green/i);
    expect(
      banner.querySelector('[data-baseline-freshness="all_contradicted"]')
    ).not.toBeNull();
    const workflows = screen.getByTestId("red-main-workflows");
    expect(workflows.textContent).toBe("failed before: CI");
    expect(banner.textContent).not.toContain("failing:");
  });

  it("keeps RED on partial evidence and names only what still fails in the mounted banner", async () => {
    getMock.mockResolvedValue([
      alertRow(
        {},
        {
          workflows: ["CI", "release"],
          baseline_freshness: {
            read: "ok",
            all_contradicted: false,
            workflows: [
              {
                workflow: "CI",
                baseline_run_id: 1,
                verdict: "contradicted",
                newer_run_id: 2,
                newer_event: "schedule",
                newer_conclusion: "success",
              },
              {
                workflow: "release",
                baseline_run_id: 3,
                verdict: "corroborated",
                newer_run_id: 4,
                newer_event: "schedule",
                newer_conclusion: "failure",
              },
            ],
          },
        }
      ),
    ]);
    render(<RedMainBanner />);

    const banner = await screen.findByTestId("red-main-banner");
    expect(banner.textContent).toMatch(/main is RED/);
    expect(banner.textContent).not.toContain("main status UNKNOWN");
    expect(screen.getByTestId("red-main-workflows").textContent).toBe(
      "failing: release"
    );
    expect(openDetails()).toHaveTextContent(
      "1 failing check has since passed on a newer run (CI)."
    );
    expect(
      banner.querySelector('[data-baseline-freshness="partial"]')
    ).not.toBeNull();
  });

  it("shows coord's own active remediation, read only", async () => {
    getMock.mockResolvedValue([
      alertRow({}, { fix_session: { state: "running", agent_id: "abc" } }),
    ]);
    render(<RedMainBanner />);

    expect(await screen.findByTestId("red-main-claim")).toHaveTextContent(
      "an agent is fixing it"
    );
    openDetails();
    expect(screen.getByTestId("red-main-detail-fix")).toHaveTextContent(
      "A fix by agent abc is running."
    );
  });

  it("shows no remediation note when none is active", async () => {
    getMock.mockResolvedValue([alertRow()]);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    openDetails();
    expect(screen.queryByTestId("red-main-detail-fix")).toBeNull();
  });

  it("links the details to the failing runs and the CI page", async () => {
    getMock.mockResolvedValue([alertRow()]);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    openDetails();
    expect(screen.getByTestId("red-main-runs-link")).toHaveAttribute(
      "href",
      failedRunsUrl(REPO)
    );
    expect(screen.getByTestId("red-main-ci-link")).toHaveAttribute(
      "href",
      "/admin/coord/ci"
    );
  });

  it("keeps the two most pressing rows open and names the others in one line", async () => {
    // Only the last one holds up pull requests, so it must not be folded.
    const repos = ["a/one", "a/two", "b/three", "c/four"];
    getMock.mockResolvedValue(
      repos.map((repo) => ({
        ...alertRow({}, { repo, blocked_pr_count: repo === "c/four" ? 5 : 0 }),
        alert_key: `red_main:${repo}`,
      }))
    );
    render(<RedMainBanner />);

    const more = await screen.findByTestId("red-main-more");
    expect(screen.getAllByTestId("red-main-banner-row")).toHaveLength(2);
    expect(more).toHaveTextContent("2 more alerts: a/two, b/three");
    expect(screen.getAllByTestId("red-main-banner-row")[1]).toHaveTextContent(
      "c/four main is RED"
    );
    fireEvent.click(more);
    expect(screen.getAllByTestId("red-main-banner-row")).toHaveLength(4);
    fireEvent.click(more);
    expect(screen.getAllByTestId("red-main-banner-row")).toHaveLength(2);
  });

  it("starts two rows or more as one phone line that opens to all of them", async () => {
    getMock.mockResolvedValue(
      ["a/one", "a/two", "b/three"].map((repo) => ({
        ...alertRow({ claimed: repo !== "a/two" }, { repo }),
        alert_key: `red_main:${repo}`,
      }))
    );
    render(<RedMainBanner />);

    const line = await screen.findByTestId("red-main-phone-summary");
    expect(line).toHaveTextContent("3 mains red · 1 has no agent · longest ");
    // Classes, because jsdom lays nothing out: the line is for a phone only,
    // and the rows are off the phone until it is pressed.
    expect(line.parentElement).toHaveClass("sm:hidden");
    const rows = document.getElementById(
      line.getAttribute("aria-controls") ?? ""
    );
    expect(rows).toHaveClass("max-sm:hidden");
    expect(line).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(rows).not.toHaveClass("max-sm:hidden");
    expect(screen.getAllByTestId("red-main-banner-row")).toHaveLength(3);
  });

  it("reads a running fix as held, and an unread claim never as nobody", () => {
    const pick = (v: RedMainRowView) => [v.ownership, v.fixStuck];
    const view = (claim: AlertClaimState, kind: FixSessionState["kind"]) =>
      pick(
        redMainRowView(
          {
            ...(parseRedMainAlerts([alertRow()])[0] as RedMainAlert),
            claim,
            fixSession: { kind },
          },
          0,
          { presenting: false }
        )
      );
    expect(view({ kind: "unclaimed" }, "running")).toEqual(["held", false]);
    expect(view({ kind: "unclaimed" }, "failed")).toEqual(["nobody", true]);
    expect(view({ kind: "unknown", cause: "unreadable" }, "stalled")).toEqual([
      "unknown",
      true,
    ]);
    expect(view({ kind: "claimed" }, "stalled")).toEqual(["held", true]);
  });

  it("leaves a single row as it is, with no phone line", async () => {
    getMock.mockResolvedValue([alertRow()]);
    render(<RedMainBanner />);
    const row = await screen.findByTestId("red-main-banner-row");
    expect(screen.queryByTestId("red-main-phone-summary")).toBeNull();
    expect(row.closest(".max-sm\\:hidden")).toBeNull();
  });
});

describe("longestSince", () => {
  const now = Date.parse("2026-07-06T04:00:00Z");
  it("ages the oldest red, never one whose state is unknown", () => {
    expect(
      longestSince(
        [
          {
            since: "2026-07-05T01:00:00Z",
            baselineFreshness: "all_contradicted",
          },
          { since: "2026-07-06T01:00:00Z", baselineFreshness: "unread" },
          { since: "2026-07-06T03:00:00Z", baselineFreshness: "unread" },
          { since: "not a date", baselineFreshness: "unread" },
        ],
        now
      )
    ).toBe("3h");
    expect(
      longestSince([{ since: undefined, baselineFreshness: "unread" }], now)
    ).toBeNull();
  });
});

describe("phoneSummary", () => {
  type Row = Parameters<typeof phoneSummary>[0][number];
  const row = (over: Partial<Row> = {}): Row => ({
    kind: "red_main",
    baselineFreshness: "unread",
    ownership: "held",
    fixStuck: false,
    ...over,
  });

  it("counts main branches, unknown ones and deploys apart", () => {
    expect(phoneSummary([row(), row()]).headline).toBe("2 mains red");
    expect(phoneSummary([row(), row()], true).headline).toBe(
      "2 main branches failing"
    );
    const unknown = row({ baselineFreshness: "all_contradicted" });
    expect(phoneSummary([unknown]).headline).toBe("1 main unknown");
    const lost = row({ ownership: "nobody", fixStuck: true });
    expect(phoneSummary([lost]).owners).toBe("no agent has it, 1 fix stuck");
    expect(
      phoneSummary([
        row(),
        row({ baselineFreshness: "all_contradicted" }),
        row({ kind: "deploy_red" }),
      ]).headline
    ).toBe("1 main red, 1 unknown, 1 deploy red");
  });

  it.each<[(Row["ownership"] | "stuck")[], string]>([
    [["held", "held"], "each is being handled"],
    [["held", "stuck"], "1 fix stuck"],
    [["nobody", "nobody"], "none has an agent"],
    [["nobody", "stuck"], "1 has no agent, 1 fix stuck"],
    [["held"], "being handled"],
    [["nobody"], "no agent has it"],
    [["unknown"], "not known if an agent has it"],
    [["unknown", "unknown"], "not known if any has an agent"],
    [
      ["nobody", "unknown", "held"],
      "1 has no agent, not known if 1 has an agent",
    ],
  ])("%j: %s", (owners, text) => {
    expect(
      phoneSummary(
        owners.map((o) =>
          o === "stuck" ? row({ fixStuck: true }) : row({ ownership: o })
        )
      ).owners
    ).toBe(text);
  });
});

// ----------------------------------------------------------------------------
// Reachability: the banner must SURVIVE coord's churning alert window.
//
// Measured 2026-08-14 across 5 samples 25s apart (plan
// `2026-08-05-coord-alerts-surface-and-fleet-style-ui.md`, § MEASURED M2): the
// unfiltered rollup is ordered `last_seen_at DESC` under a hard 500-row cap,
// every watcher re-stamps `last_seen_at` on its own tick, and the single
// `red_main` row appeared in 1 of 5 answers. The banner overwrote its state
// from every successful poll, so the surface that tells the fleet main is red
// was blind ~80% of the time. These are the fix's regression tests.
// ----------------------------------------------------------------------------
describe("<RedMainBanner> reachability", () => {
  const REPO = "jspinak/qontinui-runner";

  function redRow() {
    return {
      id: 7,
      alert_key: `red_main:${REPO}`,
      severity: "critical",
      kind: "red_main",
      summary: `Main CI for ${REPO} is RED`,
      first_seen_at: "2026-08-14T01:00:00Z",
      detail: {
        repo: REPO,
        workflows: ["CI"],
        blocked_pr_count: 3,
        fix_session: "none",
      },
    };
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks coord for the red_main KIND, not the unfiltered rollup", async () => {
    getMock.mockResolvedValue([redRow()]);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    const url = String(getMock.mock.calls[0][0]);
    expect(url).toContain("kind=red_main");
    expect(url).toContain("include_resolved=false");
  });

  it("keeps the banner up across a single empty poll, and clears once emptiness persists", async () => {
    vi.useFakeTimers();
    // One live answer, then nothing — exactly the 1-of-5 eviction pattern.
    getMock.mockResolvedValueOnce([redRow()]).mockResolvedValue([]);
    render(<RedMainBanner />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId("red-main-banner")).toBeInTheDocument();

    // Polls 2 and 3 come back empty. Under the old code the first of these
    // blanked a live red-main banner.
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.queryByTestId("red-main-banner")).toBeInTheDocument();
    }

    // Sustained emptiness IS believed — a fixed main clears the banner.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.queryByTestId("red-main-banner")).not.toBeInTheDocument();
  });

  it("does not count a FAILED poll toward the clear streak", async () => {
    vi.useFakeTimers();
    getMock
      .mockResolvedValueOnce([redRow()])
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValue(new Error("boom"));
    render(<RedMainBanner />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
    }
    // An outage in the READ path is not evidence that main went green.
    expect(screen.queryByTestId("red-main-banner")).toBeInTheDocument();
    // ...and the row says its state is no longer confirmed.
    expect(screen.getByTestId("red-main-stale")).toHaveTextContent(
      /^not confirmed for \d+m$/
    );
  });

  it("says it does not know once coord keeps not answering, and takes it back on an answer", async () => {
    vi.useFakeTimers();
    getMock.mockRejectedValue(new Error("boom"));
    render(<RedMainBanner />);
    const tick = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    await tick(0);
    await tick(10_000);
    // Two failures are jitter.
    expect(screen.queryByTestId("red-main-unknown")).toBeNull();
    await tick(10_000);
    expect(screen.getByTestId("red-main-unknown")).toHaveTextContent(
      "Not known if a main branch is red"
    );

    getMock.mockResolvedValue([]);
    await tick(10_000);
    expect(screen.queryByTestId("red-main-unknown")).toBeNull();
  });
});

describe("<RedMainBanner> in presentation mode (plan 2026-10-23-console-presentation-spaces)", () => {
  const FIRST_PARTY = "qontinui/qontinui-web";
  const FOREIGN = "client-org/portal";

  function row(repo: string, workflows: string[]) {
    return {
      id: 1,
      alert_key: `red_main:${repo}`,
      severity: "critical",
      kind: "red_main",
      summary: `Main CI for ${repo} is RED`,
      first_seen_at: "2026-07-06T01:00:00Z",
      detail: { repo, workflows, blocked_pr_count: 1, fix_session: "none" },
    };
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  it("still says a main is red, but withholds whose while the scope is unknown", async () => {
    getMock.mockResolvedValue([row(FIRST_PARTY, ["CI"])]);
    const { container } = render(
      <FixedPresentationMode presenting>
        <RedMainBanner />
      </FixedPresentationMode>
    );

    const banner = await screen.findByTestId("red-main-banner-row");
    expect(banner).toHaveAttribute("data-redacted", "true");
    expect(banner).toHaveTextContent(
      `${WITHHELD_REPOSITORY}'s main branch is failing its checks`
    );
    expect(screen.queryByTestId("red-main-workflows")).toBeNull();
    expect(container.innerHTML).not.toContain("qontinui-web");
  });

  it("starts several rows as one phone line that names no repository", async () => {
    getMock.mockResolvedValue([row(FIRST_PARTY, ["CI"]), row(FOREIGN, ["CI"])]);
    render(
      <FixedPresentationMode presenting>
        <RedMainBanner />
      </FixedPresentationMode>
    );
    const line = await screen.findByTestId("red-main-phone-summary");
    expect(line).toHaveTextContent(
      "2 main branches failing · not known if any has an agent · longest "
    );
    // Presenting, a control without this mark counts as one that may write.
    expect(line).toHaveAttribute(NAVIGATION_ONLY_ATTRIBUTE);
    expect(line.textContent).not.toMatch(/qontinui|client-org/);
    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
  });

  it("names a first-party repository the scope clears, and still withholds a foreign one", async () => {
    getMock.mockResolvedValue([
      row(FIRST_PARTY, ["CI"]),
      row(FOREIGN, ["deploy"]),
    ]);
    const { container } = render(
      <FixedPresentationMode presenting>
        <PresentationScopeProvider
          state={{
            status: "ready",
            scope: { firstPartyOwners: ["qontinui"], confidentialTerms: [] },
          }}
        >
          <RedMainBanner />
        </PresentationScopeProvider>
      </FixedPresentationMode>
    );

    const rows = await screen.findAllByTestId("red-main-banner-row");
    const shown = rows.find((r) => r.getAttribute("data-redacted") === "false");
    const withheld = rows.find(
      (r) => r.getAttribute("data-redacted") === "true"
    );
    expect(shown).toHaveTextContent(
      `${FIRST_PARTY}'s main branch is failing its checks`
    );
    expect(shown).toHaveTextContent("failing checks: CI");
    expect(withheld).toHaveTextContent(
      `${WITHHELD_REPOSITORY}'s main branch is failing its checks`
    );
    expect(container.innerHTML).not.toContain("client-org");
    expect(container.innerHTML).not.toContain("deploy");
  });

  it("renders every repository for the operator", async () => {
    getMock.mockResolvedValue([row(FOREIGN, ["deploy"])]);
    render(
      <FixedPresentationMode presenting={false}>
        <RedMainBanner />
      </FixedPresentationMode>
    );
    const banner = await screen.findByTestId("red-main-banner-row");
    expect(banner).toHaveTextContent(`${FOREIGN} main is RED`);
    expect(banner).not.toHaveAttribute("data-redacted");
    // The operator's rows carry their own staleness note, not the chip.
    expect(screen.queryByTestId("red-main-provenance")).toBeNull();
  });

  it("says where the row came from and when coord confirmed it, and explains its terms", async () => {
    getMock.mockResolvedValue([row(FIRST_PARTY, ["CI"])]);
    render(
      <FixedPresentationMode presenting>
        <RedMainBanner />
      </FixedPresentationMode>
    );
    const banner = await screen.findByTestId("red-main-banner-row");
    const chip = screen.getByTestId("red-main-provenance");
    expect(banner).toContainElement(chip);
    expect(chip).toHaveTextContent(`source: ${RED_MAIN_PROVENANCE_SOURCE}`);
    expect(chip).toHaveAttribute("data-provenance-known", "true");
    expect(
      banner.querySelector('[data-glossary-term="merge_train"]')
    ).not.toBeNull();
  });
});

describe("plainDuration", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");
  it.each<[string | undefined, string]>([
    ["2026-07-06T11:59:30Z", " for under a minute"],
    ["2026-07-06T11:59:00Z", " for 1 minute"],
    ["2026-07-06T11:15:00Z", " for 45 minutes"],
    ["2026-07-06T11:00:00Z", " for 1 hour"],
    ["2026-07-05T12:00:00Z", " for 24 hours"],
    ["2026-07-03T12:00:00Z", " for 3 days"],
    // No start, or an unreadable one, states no duration at all.
    [undefined, ""],
    ["not a time", ""],
  ])("%s → %j", (iso, words) => {
    expect(plainDuration(iso, now)).toBe(words);
  });
});

describe("presentationHeadline", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");
  it("names a cleared row's recovered checks, and counts a withheld row's", () => {
    const facts = {
      repo: "qontinui/qontinui-web",
      since: "2026-07-06T09:00:00Z",
      blockedPrCount: 3,
      baselineFreshness: "partial" as const,
      staleWorkflows: ["CI", "lint"],
      named: true,
    };
    expect(plain(presentationHeadline(facts, now))).toBe(
      "qontinui/qontinui-web's main branch is failing its checks for 3 hours. " +
        "3 open pull requests are affected; the merge train can still land a " +
        "pull request whose own checks pass. 2 failing checks have since passed " +
        "on a newer run (CI, lint)."
    );
    expect(
      plain(
        presentationHeadline(
          { ...facts, repo: WITHHELD_REPOSITORY, named: false },
          now
        )
      )
    ).not.toContain("lint");
  });
});

// ---------------------------------------------------------------------------
// The presentation row is rebuilt field by field — review round 1 found the
// blanked-fields version printing a withheld row's stale workflow names, the
// claimant's device id and coord's run reference.
// ---------------------------------------------------------------------------

describe("<RedMainBanner> in presentation mode — nothing leaks past the allowlist", () => {
  const READY: PresentationScopeState = {
    status: "ready",
    scope: { firstPartyOwners: ["qontinui"], confidentialTerms: ["acme"] },
  };
  const DEVICE = "0b9d6a54-0000-4000-8000-0000000000aa";
  const SESSION = "5f3c2e1d-1111-4222-8333-444455556666";
  const AGENT = "11111111-2222-3333-4444-555555555555";
  const RUN = "987654321";

  /** A partial red: `stale` contradicted, the rest of `freshnessRows` corroborated. */
  function partialRow(
    repo: string,
    workflows: string[],
    freshnessRows: string[],
    stale: string[],
    extra: Record<string, unknown> = {},
    detail: Record<string, unknown> = {}
  ) {
    return {
      id: 7,
      alert_key: `red_main:${repo}`,
      severity: "critical",
      kind: "red_main",
      first_seen_at: "2026-07-06T01:00:00Z",
      detail: {
        repo,
        workflows,
        blocked_pr_count: 2,
        fix_session: "none",
        baseline_freshness: {
          read: "ok",
          all_contradicted: false,
          workflows: freshnessRows.map((workflow) => ({
            workflow,
            verdict: stale.includes(workflow) ? "contradicted" : "corroborated",
          })),
        },
        ...detail,
      },
      ...extra,
    };
  }

  function renderPresenting(scope?: PresentationScopeState) {
    return render(
      <FixedPresentationMode presenting>
        {scope ? (
          <PresentationScopeProvider state={scope}>
            <RedMainBanner />
          </PresentationScopeProvider>
        ) : (
          <RedMainBanner />
        )}
      </FixedPresentationMode>
    );
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
    sessionMachineAliases.reset();
  });

  it("counts a withheld row's stale baselines instead of naming them while the scope is unknown", async () => {
    getMock.mockResolvedValue([
      partialRow(
        "client-org/portal",
        ["deploy-portal-prod", "lint-portal"],
        ["deploy-portal-prod", "lint-portal"],
        ["deploy-portal-prod"]
      ),
    ]);
    const { container } = renderPresenting();

    const banner = await screen.findByTestId("red-main-banner-row");
    expect(banner).toHaveAttribute("data-redacted", "true");
    expect(banner).toHaveAttribute("data-baseline-freshness", "partial");
    expect(banner).toHaveTextContent(
      "A repository's main branch is failing its checks for"
    );
    expect(banner).toHaveTextContent(
      "1 failing check has since passed on a newer run."
    );
    expect(container.innerHTML).not.toContain("deploy-portal-prod");
    expect(container.innerHTML).not.toContain("lint-portal");
    expect(container.innerHTML).not.toContain("client-org");
  });

  it("withholds a first-party row whose STALE workflow names a confidential term", async () => {
    // `deploy-acme` is in the freshness evidence but not in `workflows`: the
    // verdict must read the stale names too, not lean on coord sending them
    // as a subset.
    getMock.mockResolvedValue([
      partialRow(
        "qontinui/qontinui-web",
        ["CI"],
        ["deploy-acme", "CI"],
        ["deploy-acme"]
      ),
    ]);
    const { container } = renderPresenting(READY);

    const banner = await screen.findByTestId("red-main-banner-row");
    expect(banner).toHaveAttribute("data-redacted", "true");
    expect(container.innerHTML.toLowerCase()).not.toContain("acme");
    expect(container.innerHTML).not.toContain("qontinui-web");
  });

  it("names a cleared row's stale workflows", async () => {
    getMock.mockResolvedValue([
      partialRow(
        "qontinui/qontinui-web",
        ["CI", "release"],
        ["CI", "release"],
        ["CI"]
      ),
    ]);
    renderPresenting(READY);

    const banner = await screen.findByTestId("red-main-banner-row");
    expect(banner).toHaveAttribute("data-redacted", "false");
    expect(banner).toHaveTextContent(
      "1 failing check has since passed on a newer run (CI)."
    );
    expect(screen.getByTestId("red-main-workflows")).toHaveTextContent(
      "failing checks: CI, release"
    );
  });

  it("names a device claimant by its machine alias, with no id in the text or the tooltip", async () => {
    getMock.mockResolvedValue([
      partialRow("qontinui/qontinui-web", ["CI"], ["CI"], [], {
        claimed: true,
        claim: {
          claimed_by: `device:${DEVICE}:session:${SESSION}`,
          claimed_at: "2026-07-06T01:05:00Z",
          claim_expires_at: "2026-07-06T02:05:00Z",
        },
      }),
    ]);
    const { container } = renderPresenting(READY);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip).toHaveAttribute("data-claim-state", "claimed");
    expect(chip.textContent).toBe("claimed by an agent on Machine A");
    expect(chip.getAttribute("title")).toContain(
      "Claimed by an agent on Machine A"
    );
    expect(container.innerHTML).not.toContain(DEVICE.slice(0, 8));
    expect(container.innerHTML).not.toContain(SESSION.slice(0, 8));
    expect(container.innerHTML).not.toContain("device:");
  });

  it("names an agent claimant by kind, even on a row the scope clears", async () => {
    getMock.mockResolvedValue([
      partialRow("qontinui/qontinui-web", ["CI"], ["CI"], [], {
        claimed: true,
        claim: { claimed_by: `agent:${AGENT}` },
      }),
    ]);
    const { container } = renderPresenting(READY);

    const chip = await screen.findByTestId("red-main-claim");
    expect(chip.textContent).toBe("claimed by an agent");
    expect(container.innerHTML).not.toContain(AGENT.slice(0, 8));
  });

  it("drops coord's run reference and the fix session's agent id from the remediation note", async () => {
    getMock.mockResolvedValue([
      partialRow(
        "qontinui/qontinui-web",
        ["CI"],
        ["CI"],
        [],
        {},
        { fix_session: `auto-rerun-failed-jobs:${RUN}` }
      ),
      partialRow(
        "qontinui/qontinui-runner",
        ["CI"],
        ["CI"],
        [],
        {},
        { fix_session: { state: "running", agent_id: AGENT } }
      ),
    ]);
    const { container } = renderPresenting(READY);

    const notes = await screen.findAllByTestId("red-main-remediation");
    expect(notes.map((n) => n.textContent)).toEqual([
      "an agent is fixing it",
      "re-running its failed checks",
    ]);
    for (const note of notes) expect(note).not.toHaveAttribute("title");
    expect(container.innerHTML).not.toContain(RUN);
    expect(container.innerHTML).not.toContain(AGENT.slice(0, 8));
  });

  it("still shows the operator every name, id and reference", async () => {
    getMock.mockResolvedValue([
      partialRow(
        "client-org/portal",
        ["deploy-portal-prod"],
        ["deploy-portal-prod", "lint-portal"],
        ["deploy-portal-prod"],
        {
          claimed: true,
          claim: { claimed_by: `device:${DEVICE}` },
        },
        { fix_session: `auto-rerun-failed-jobs:${RUN}` }
      ),
    ]);
    render(
      <FixedPresentationMode presenting={false}>
        <RedMainBanner />
      </FixedPresentationMode>
    );

    const banner = await screen.findByTestId("red-main-banner-row");
    expect(banner).toHaveTextContent("client-org/portal main is RED");
    const details = openDetails();
    expect(details).toHaveTextContent(
      "has since passed on a newer run (deploy-portal-prod)"
    );
    expect(details).toHaveTextContent(`device:${DEVICE}`);
    expect(details).toHaveTextContent(`auto-rerun-failed-jobs:${RUN}`);
  });
});

describe("presentableClaimant", () => {
  const alias = (id: string) => `Machine<${id.length}>`;

  it.each<[string, string | null]>([
    ["device:abc", "Machine<3>"],
    ["device:abc:session:def", "an agent on Machine<3>"],
    ["DEVICE:abc:SESSION:def", "an agent on Machine<3>"],
    ["device:", "a machine"],
    ["agent:11111111-2222", "an agent"],
    ["session:sess-1", "an agent session"],
    ["operator:op-1", "the operator"],
    ["robot:r-1", null],
    ["someone", null],
    ["", null],
  ])("%s → %s", (label, phrase) => {
    expect(presentableClaimant(label, alias)).toBe(phrase);
  });
});

describe("claimChip", () => {
  const aliasDevice = () => "Machine C";
  const claimed: AlertClaimState = {
    kind: "claimed",
    claimedBy: "device:dev-1",
    claimedAt: "2026-07-06T01:05:00Z",
  };

  it("names the claimant in full for the operator", () => {
    expect(claimChip(claimed, null)).toEqual({
      state: "claimed",
      text: "claimed by device:dev-1",
      title: "Claimed by device:dev-1, since 2026-07-06T01:05:00Z",
    });
  });

  it("names it by alias in presentation mode", () => {
    expect(claimChip(claimed, { aliasDevice })).toEqual({
      state: "claimed",
      text: "claimed by Machine C",
      title: "Claimed by Machine C, since 2026-07-06T01:05:00Z",
    });
  });

  it("withholds a claimant of a kind it does not know, rather than guessing", () => {
    const chip = claimChip(
      { kind: "claimed", claimedBy: "robot:r-1" },
      { aliasDevice }
    );
    expect(chip.text).toBe("claimed (claimant withheld)");
    expect(chip.title).not.toContain("robot");
  });

  it("says when coord named nobody, in either mode", () => {
    expect(claimChip({ kind: "claimed" }, { aliasDevice }).text).toBe(
      "claimed (claimant not named)"
    );
    expect(claimChip({ kind: "claimed" }, null).text).toBe(
      "claimed (claimant not named)"
    );
  });

  it("renders unclaimed and unknown the same in both modes", () => {
    for (const claim of [
      { kind: "unclaimed" },
      { kind: "unknown", cause: "unreadable" },
      { kind: "unknown", cause: "not-reported" },
    ] as AlertClaimState[]) {
      expect(claimChip(claim, { aliasDevice })).toEqual(claimChip(claim, null));
    }
  });
});

describe("remediationText", () => {
  it.each<[FixSessionState, boolean, ReturnType<typeof remediationText>]>([
    [{ kind: "none" }, false, null],
    [{ kind: "none" }, true, null],
    [
      { kind: "self_heal", raw: "auto-rerun-failed-jobs:42" },
      false,
      {
        text: "Coord is re-running the failed checks (auto-rerun-failed-jobs:42).",
      },
    ],
    [
      { kind: "self_heal", raw: "auto-rerun-failed-jobs:42" },
      true,
      { text: "re-running its failed checks" },
    ],
    [
      { kind: "running", agentId: "abcdefgh-1234-5678" },
      false,
      { text: "A fix by agent abcdefgh-1234-5678 is running." },
    ],
    [
      { kind: "running", agentId: "abcdefgh-1234-5678" },
      true,
      { text: "an agent is fixing it" },
    ],
    [
      { kind: "failed", agentId: "abc" },
      false,
      { text: "The last fix attempt by agent abc failed." },
    ],
    [
      { kind: "stalled", agentId: "abc" },
      true,
      { text: "an agent's fix has stalled" },
    ],
    [
      { kind: "failed", agentId: "abc" },
      true,
      { text: "an agent's fix failed" },
    ],
  ])("%j (presenting: %s)", (fixSession, presenting, expected) => {
    expect(remediationText(fixSession, presenting, 0)).toEqual(expected);
  });
});

describe("redMainRowView", () => {
  const now = Date.parse("2026-07-06T12:00:00Z");
  const partial: RedMainAlert = {
    alertKey: "red_main:client-org/portal",
    kind: "red_main",
    repo: "client-org/portal",
    workflows: ["deploy", "lint"],
    blockedPrCount: 1,
    queuedProposalCount: null,
    since: "2026-07-06T11:00:00Z",
    fixSession: { kind: "none" },
    claim: { kind: "unclaimed" },
    baselineFreshness: "partial",
    staleWorkflows: ["deploy", "lint-extra"],
    blocksMerging: null,
    blockingWorkflows: [],
  };
  const lens = (scope: PresentationScopeState) =>
    ({ presenting: true, scope, aliasDevice: () => "Machine A" }) as const;

  it("names everything for the operator, and builds no operator half for an evaluator", () => {
    const view = redMainRowView(partial, now, { presenting: false });
    expect(view.withheld).toBeNull();
    expect(view.headline).toBe("client-org/portal main is RED for 1h 0m");
    expect(view.operator?.repo).toBe("client-org/portal");
    // `deploy` has since passed on a newer run.
    expect(view.workflows).toBe("failing: lint");
    expect(
      redMainRowView(partial, now, lens({ status: "unknown" })).operator
    ).toBeNull();
  });

  it("counts two stale baselines in the plural on a withheld row, in plain words", () => {
    const view = redMainRowView(partial, now, lens({ status: "unknown" }));
    expect(view.withheld).toBe(true);
    expect(view.workflows).toBeNull();
    expect(plain(view.headline)).toBe(
      "A repository's main branch is failing its checks for 1 hour. 1 open " +
        "pull request is affected; the merge train can still land a pull " +
        "request whose own checks pass. 2 failing checks have since passed on a " +
        "newer run."
    );
  });

  it("speaks no merge-train vocabulary to an evaluator, and explains its product terms", () => {
    for (const freshness of [
      "partial",
      "all_contradicted",
      "not_contradicted",
      "unread",
    ] as const) {
      const view = redMainRowView(
        { ...partial, baselineFreshness: freshness },
        now,
        lens({ status: "unknown" })
      );
      const words = plain(view.headline);
      for (const internal of [
        "main-red",
        "candidate",
        "rebased",
        "push baseline",
        "main is RED",
        "proposal",
        "🔴",
        "⚠️",
      ]) {
        expect(words, `${freshness}: "${internal}"`).not.toContain(internal);
      }
      // Never a land promise on checks alone: see the presentation-headline
      // paragraph in RedMainBanner.tsx's module doc.
      expect(words, freshness).toContain("can still land");
      expect(words, freshness).not.toMatch(/still lands/i);
      const terms = captionSegments(view.headline).flatMap((segment) =>
        typeof segment === "string" ? [] : [segment.term]
      );
      expect(terms, freshness).toContain("merge_train");
    }
  });

  it("says a main whose failing checks all passed since is UNKNOWN, through the glossary", () => {
    const view = redMainRowView(
      { ...partial, baselineFreshness: "all_contradicted" },
      now,
      lens({ status: "unknown" })
    );
    expect(plain(view.headline)).toBe(
      "A repository's main branch: status UNKNOWN — the checks that failed " +
        "have since passed on a newer run, and the next push will settle it. " +
        "1 open pull request is affected; the merge train can still land a " +
        "pull request whose own checks pass."
    );
    expect(
      captionSegments(view.headline).some(
        (segment) => typeof segment !== "string" && segment.term === "unknown"
      )
    ).toBe(true);
  });

  it("withholds on every scope state that is not ready", () => {
    for (const scope of [
      { status: "unknown" },
      { status: "loading" },
      { status: "error", reason: "boom" },
    ] as PresentationScopeState[]) {
      expect(redMainRowView(partial, now, lens(scope)).withheld).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Plan 2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it
// Phase 2 (Option A) — coord raises `deploy_red:<repo>` INSTEAD of
// `red_main:<repo>` for a repo whose only red is a push-only deploy workflow.
// Without this, such a repo silently lost its banner.
// ---------------------------------------------------------------------------

describe("deploy_red alerts", () => {
  const REPO = "portofino-pizzeria/backend";
  const NOW = Date.parse("2026-09-12T12:00:00Z");

  function deployRow(extra: Record<string, unknown> = {}) {
    return {
      id: 7,
      alert_key: `deploy_red:${REPO}`,
      severity: "critical",
      kind: "deploy_red",
      summary: `Deploy-side CI for ${REPO} is RED (Deploy backend)`,
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: {
        repo: REPO,
        workflows: ["Deploy backend"],
        blocks_merging: false,
        fix_session: "none",
      },
      ...extra,
    };
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  it("parses a deploy_red row with its own kind", () => {
    const [a] = parseRedMainAlerts([deployRow()]);
    expect(a.kind).toBe("deploy_red");
    expect(a.alertKey).toBe(`deploy_red:${REPO}`);
    expect(a.repo).toBe(REPO);
    expect(a.workflows).toEqual(["Deploy backend"]);
    expect(a.blocksMerging).toBe(false);
  });

  it("falls back to the deploy_red key suffix for the repo", () => {
    const [a] = parseRedMainAlerts([
      { alert_key: "deploy_red:owner/repo", detail: undefined },
    ]);
    expect(a.kind).toBe("deploy_red");
    expect(a.repo).toBe("owner/repo");
    expect(a.blocksMerging).toBeNull();
  });

  it("orders a repo's red main above its red deploy, and keeps both", () => {
    const got = parseRedMainAlerts([
      deployRow(),
      {
        alert_key: `red_main:${REPO}`,
        kind: "red_main",
        detail: { repo: REPO },
      },
    ]);
    expect(got.map((a) => a.kind)).toEqual(["red_main", "deploy_red"]);
  });

  it("reads baseline freshness only off a red_main row", () => {
    // A deploy row's headline does not word freshness, so a stale-baseline
    // note on its `failing:` line would contradict it. Unread by construction.
    const freshness = {
      read: "ok",
      all_contradicted: false,
      workflows: [
        wfRow("Deploy backend", "contradicted"),
        wfRow("Deploy web", "corroborated"),
      ],
    };
    const [deploy] = parseRedMainAlerts([
      deployRow({
        detail: {
          repo: REPO,
          workflows: ["Deploy backend", "Deploy web"],
          blocks_merging: false,
          baseline_freshness: freshness,
        },
      }),
    ]);
    expect(deploy.baselineFreshness).toBe("unread");
    expect(deploy.staleWorkflows).toEqual([]);
    expect(redMainRowView(deploy, NOW, { presenting: false }).workflows).toBe(
      "failing: Deploy backend, Deploy web"
    );
    // The same evidence on a red_main row is still read.
    const [red] = parseRedMainAlerts([
      {
        alert_key: `red_main:${REPO}`,
        detail: {
          repo: REPO,
          workflows: ["Deploy backend", "Deploy web"],
          baseline_freshness: freshness,
        },
      },
    ]);
    expect(red.baselineFreshness).toBe("partial");
    expect(red.staleWorkflows).toEqual(["Deploy backend"]);
  });

  it("words coord's blocking reason, and shows a reason it cannot word raw", () => {
    expect(blockingReasonText("push_only_proof_pending")).toBe(
      "it is not yet confirmed that no pull request can run this workflow"
    );
    expect(blockingReasonText("some_future_reason")).toBe(
      "reason: some_future_reason"
    );
    // An inherited key is not a reason this build can word.
    expect(blockingReasonText("constructor")).toBe("reason: constructor");
  });

  it("never reads blocks_merging off a red_main row", () => {
    const [a] = parseRedMainAlerts([
      {
        alert_key: `red_main:${REPO}`,
        detail: { repo: REPO, blocks_merging: false },
      },
    ]);
    expect(a.blocksMerging).toBeNull();
  });

  it("says the deploy is red AND that this failure does not block merges", () => {
    const [a] = parseRedMainAlerts([deployRow()]);
    const row = operatorRowFacts(a, NOW);
    expect(row.headline).toBe(`Deploy is red on ${REPO} for 7h 29m`);
    expect(row.impact).toBe("does not block merges");
    const words = [row.headline, row.impact, detail(a, "merges", NOW)].join(
      " "
    );
    expect(words).toContain(
      "This failure does not hold up the merge train; the fix may lie outside the repository."
    );
    // Scoped to the alert: never a blanket claim that merges are open.
    expect(words).not.toMatch(/merges are NOT blocked/i);
    expect(words).not.toContain("coord_diagnose");
    // It must not borrow the red-main wording, which describes a hold.
    expect(words).not.toMatch(/main is RED/);
    expect(words).not.toMatch(AGENT_WORDS);
    // The queue belongs to a red main's story.
    expect(detail(a, "queue", NOW)).toBeUndefined();
  });

  it("asks coord for BOTH kinds in one poll", async () => {
    getMock.mockResolvedValue([deployRow()]);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    expect(getMock).toHaveBeenCalledTimes(1);
    const url = String(getMock.mock.calls[0][0]);
    expect(url).toContain("kind=red_main");
    expect(url).toContain("kind=deploy_red");
    expect(url).toContain("include_resolved=false");
  });

  it("renders a deploy_red row in the red family, told apart by its words", async () => {
    getMock.mockResolvedValue([deployRow()]);
    render(<RedMainBanner />);

    const row = await screen.findByTestId("red-main-banner-row");
    expect(row).toHaveAttribute("data-alert-kind", "deploy_red");
    // No dashed edge: dashed is the calm `none` family's (§4.1) and
    // "provisional" (§3.12); a red deploy is neither.
    expect(row.className).not.toContain("border-dashed");
    expect(row.className).toContain("bg-red-900");
    expect(row.textContent).toContain(`Deploy is red on ${REPO}`);
    expect(row.textContent).toContain("does not block merges");
    expect(row.textContent).toContain("failing: Deploy backend");
    expect(row.textContent).not.toContain("main is RED");
  });

  it("keeps a red_main row's look and attributes", async () => {
    getMock.mockResolvedValue([
      {
        alert_key: `red_main:${REPO}`,
        kind: "red_main",
        detail: { repo: REPO },
      },
    ]);
    render(<RedMainBanner />);

    const row = await screen.findByTestId("red-main-banner-row");
    expect(row).toHaveAttribute("data-alert-kind", "red_main");
    expect(row).not.toHaveAttribute("data-blocks-merging");
    expect(row.className).toContain("bg-red-900");
    expect(row.className).not.toContain("border-dashed");
  });
});

describe("deploy_red beside a red_main for the same repo", () => {
  const REPO = "portofino-pizzeria/backend";
  const NOW = Date.parse("2026-09-12T12:00:00Z");

  // A repo can be red on main for `CI` while its deploy is red too, which
  // opens BOTH alerts.
  const both = [
    {
      alert_key: `deploy_red:${REPO}`,
      kind: "deploy_red",
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: {
        repo: REPO,
        workflows: ["Deploy backend"],
        blocks_merging: false,
      },
      claimed: false,
      claim: null,
    },
    {
      alert_key: `red_main:${REPO}`,
      kind: "red_main",
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: { repo: REPO, workflows: ["CI"], blocked_pr_count: 2 },
      claimed: false,
      claim: null,
    },
  ];

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  it("points at the red main above without restating what it does", () => {
    const [, deploy] = parseRedMainAlerts(both);
    expect(deploy.kind).toBe("deploy_red");
    const words = detail(deploy, "merges", NOW, "red")!;
    expect(words).toBe(
      `${REPO}'s deploy workflow is failing for 7 hours. This failure does not ` +
        "hold up the merge train; the failing main branch above is a separate " +
        "problem, and the deploy fix may lie outside the repository."
    );
    expect(words).not.toMatch(/merges are NOT blocked/i);
    // The red main row says a pull request can still land; this row must not
    // say the red main blocks merges.
    expect(words).not.toMatch(/above (does|blocks)/);
  });

  it("renders both rows without contradicting each other", async () => {
    getMock.mockResolvedValue(both);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    const rows = screen.getAllByTestId("red-main-banner-row");
    expect(rows.map((r) => r.getAttribute("data-alert-kind"))).toEqual([
      "red_main",
      "deploy_red",
    ]);
    expect(rows[0].textContent).toContain(`${REPO} main is RED`);
    expect(rows[0].textContent).toContain("2 PRs affected");
    expect(rows[1].textContent).toContain("does not block merges");
    fireEvent.click(screen.getAllByTestId("red-main-details-toggle")[0]!);
    fireEvent.click(screen.getAllByTestId("red-main-details-toggle")[1]!);
    expect(rows[0].textContent).toContain(
      "can still land a pull request whose own checks pass"
    );
    expect(rows[1].textContent).toContain(
      "the failing main branch above is a separate problem"
    );
  });

  it("names the alert kind in the unclaimed tooltip", async () => {
    getMock.mockResolvedValue(both);
    render(<RedMainBanner />);

    await screen.findByTestId("red-main-banner");
    const chips = screen.getAllByTestId("red-main-claim");
    expect(chips[0].getAttribute("title")).toBe(
      "No agent holds a claim on this red main yet."
    );
    expect(chips[1].getAttribute("title")).toBe(
      "No agent holds a claim on this deploy alert yet."
    );
  });
});

// ---------------------------------------------------------------------------
// coord's live `detail.blocks_merging` on a deploy_red row. Right after a land
// or a coord restart, coord cannot yet prove the workflow push-only, keeps
// counting it toward main-red, and leaves the deploy_red alert open — so "does
// not block merges" would be false there. It is the red main's own state, so
// it is worded as one: PRs read main-red, which is NOT a land freeze.
// ---------------------------------------------------------------------------

/** Wording that would state a land freeze a red main is not. */
const LAND_FREEZE =
  /cannot land|nothing lands|until it is fixed|only a fix|blocked behind|while it is red|BLOCKED|merges are (currently )?blocked|holding pull requests back/i;

describe("deploy_red blocks_merging states", () => {
  const REPO = "portofino-pizzeria/backend";
  const NOW = Date.parse("2026-09-12T12:00:00Z");

  function row(detail: Record<string, unknown>) {
    return {
      alert_key: `deploy_red:${REPO}`,
      kind: "deploy_red",
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: { repo: REPO, workflows: ["Deploy backend"], ...detail },
    };
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  it("points at nothing the console cannot reach", () => {
    // coord_diagnose is MCP-only: no console surface shows "the coord
    // diagnosis", so a headline must not send the operator to it.
    for (const blocks_merging of [true, false, undefined]) {
      const [a] = parseRedMainAlerts([row({ blocks_merging })]);
      for (const beside of [false, "red"] as const) {
        for (const line of operatorDetails(a, NOW, beside)) {
          expect(plain(line.text)).not.toMatch(/diagnos/i);
        }
      }
    }
    const [red] = parseRedMainAlerts([
      {
        alert_key: `red_main:${REPO}`,
        kind: "red_main",
        first_seen_at: "2026-09-12T04:31:00Z",
        detail: { repo: REPO, workflows: ["CI"], blocked_pr_count: 2 },
      },
    ]);
    for (const line of operatorDetails(red, NOW)) {
      expect(plain(line.text)).not.toMatch(/diagnos/i);
    }
  });

  it("true: says it still counts against main, styled as a red main", async () => {
    const blocking = row({
      blocks_merging: true,
      blocking_reason: "push_only_proof_pending",
      blocking_since: "2026-09-12T11:58:00Z",
    });
    const [a] = parseRedMainAlerts([blocking]);
    expect(a.blocksMerging).toBe(true);
    expect(operatorRowFacts(a, NOW).impact).toBe("still counted against main");
    const alone = detail(a, "merges", NOW)!;
    expect(alone).toBe(
      `${REPO}'s deploy workflow is failing for 7 hours. The failing workflow ` +
        "counts against the main branch until it is confirmed that no pull " +
        "request can run it; the merge train can still land a pull request " +
        "whose own checks pass."
    );
    expect(alone).not.toMatch(/does not (block|hold)/);
    // A red main's state, so not a land freeze either.
    expect(alone).not.toMatch(LAND_FREEZE);
    // Beside a red main it points at it, without restating what that means.
    const beside = detail(a, "merges", NOW, "red")!;
    expect(beside).toContain(", as do the failing checks above.");
    expect(beside).not.toMatch(/does not (block|hold)/);
    expect(beside).not.toContain("can still land");
    expect(beside).not.toMatch(LAND_FREEZE);
    // Another reason: no "until", still pointing at the red main.
    const [other] = parseRedMainAlerts([
      row({ blocks_merging: true, blocking_reason: "some_future_reason" }),
    ]);
    expect(detail(other, "merges", NOW, "red")).toBe(
      `${REPO}'s deploy workflow is failing for 7 hours. The failing workflow ` +
        "counts against the main branch, as do the failing checks above."
    );

    getMock.mockResolvedValue([blocking]);
    render(<RedMainBanner />);
    const el = await screen.findByTestId("red-main-banner-row");
    expect(el).toHaveAttribute("data-alert-kind", "deploy_red");
    expect(el).toHaveAttribute("data-blocks-merging", "true");
    // The red main's severity treatment, not the dashed not-blocking look.
    expect(el.className).toContain("bg-red-900");
    expect(el.className).not.toContain("border-dashed");
    // Coord's reason is a detail, in words, never the raw token (R8).
    openDetails();
    expect(el.textContent).not.toContain("push_only_proof_pending");
    expect(el.innerHTML).not.toContain("push_only_proof_pending");
    expect(screen.getByTestId("red-main-detail-counted")).toHaveTextContent(
      "it is not yet confirmed that no pull request can run this workflow"
    );
    expect(el.textContent).not.toMatch(LAND_FREEZE);
  });

  it("false: keeps the scoped not-blocking wording, in the red main's look", async () => {
    const open = row({ blocks_merging: false });
    const [a] = parseRedMainAlerts([open]);
    expect(a.blocksMerging).toBe(false);
    expect(operatorRowFacts(a, NOW).impact).toBe("does not block merges");

    getMock.mockResolvedValue([open]);
    render(<RedMainBanner />);
    const el = await screen.findByTestId("red-main-banner-row");
    expect(el).toHaveAttribute("data-blocks-merging", "false");
    expect(el.className).not.toContain("border-dashed");
    expect(el.className).toContain("bg-red-900");
  });

  it("absent or non-boolean: makes NO merge claim either way", async () => {
    for (const fields of [
      {},
      { blocks_merging: "false" },
      { blocks_merging: null },
    ]) {
      const [a] = parseRedMainAlerts([row(fields)]);
      expect(a.blocksMerging).toBeNull();
      expect(operatorRowFacts(a, NOW).impact).toBeNull();
      const words = detail(a, "merges", NOW);
      expect(words).toBe(`${REPO}'s deploy workflow is failing for 7 hours.`);
      // The red-main-beside variant makes no claim either.
      expect(detail(a, "merges", NOW, "red")).toBe(words);
    }

    getMock.mockResolvedValue([row({})]);
    render(<RedMainBanner />);
    const el = await screen.findByTestId("red-main-banner-row");
    expect(el).toHaveAttribute("data-blocks-merging", "unknown");
    // One look for every deploy row; only the words differ.
    expect(el.className).not.toContain("border-dashed");
  });
});

// ---------------------------------------------------------------------------
// `detail.blocking_workflows` and `detail.blocking_since`. What blocks can
// differ from what fires the row.
// ---------------------------------------------------------------------------

describe("deploy_red blocking workflows and blocking_since", () => {
  const REPO = "portofino-pizzeria/backend";
  const NOW = Date.parse("2026-09-12T12:00:00Z");

  // The mixed case: a proven "Deploy backend" fires the row while an
  // unproven "Deploy web" is what blocks merging.
  const mixed = {
    alert_key: `deploy_red:${REPO}`,
    kind: "deploy_red",
    first_seen_at: "2026-09-12T04:31:00Z",
    detail: {
      repo: REPO,
      workflows: ["Deploy backend"],
      blocks_merging: true,
      blocking_reason: "push_only_proof_pending",
      blocking_workflows: ["Deploy web", 7, null],
      blocking_since: "2026-09-12T09:59:59.123456+00:00",
    },
  };

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  it("names the BLOCKING workflow, not the failing one", () => {
    const [a] = parseRedMainAlerts([mixed]);
    // Non-strings are dropped.
    expect(a.blockingWorkflows).toEqual(["Deploy web"]);
    const words = detail(a, "merges", NOW)!;
    expect(words).toContain(
      "Deploy web counts against the main branch until it is confirmed that no " +
        "pull request can run it; the merge train can still land"
    );
    expect(words).not.toContain("Deploy backend");
    expect(words).not.toMatch(LAND_FREEZE);
  });

  it("says until it is confirmed only when that IS the reason", () => {
    const withReason = (
      blocking_reason: unknown,
      blocking_workflows: unknown
    ) =>
      parseRedMainAlerts([
        {
          ...mixed,
          detail: { ...mixed.detail, blocking_reason, blocking_workflows },
        },
      ])[0]!;
    // Another reason: no "until"; its own line says why.
    const other = withReason("some_future_reason", ["Deploy web"]);
    expect(detail(other, "merges", NOW)).toContain(
      "Deploy web counts against the main branch; the merge train can still"
    );
    expect(
      detail(withReason("some_future_reason", []), "merges", NOW)
    ).toContain(
      "The failing workflow counts against the main branch; the merge train"
    );
    expect(detail(other, "merges", NOW)).not.toMatch(LAND_FREEZE);
    expect(detail(other, "counted", NOW)).toBe(
      "reason: some_future_reason, counted against main for 2h 0m"
    );
    // No reason at all (an older coord): the proof is what it waits on.
    expect(
      detail(withReason(undefined, ["Deploy web"]), "merges", NOW)
    ).toContain(
      "Deploy web counts against the main branch until it is confirmed"
    );
  });

  it("uses the plural for several blocking workflows", () => {
    const [a] = parseRedMainAlerts([
      {
        ...mixed,
        detail: {
          ...mixed.detail,
          blocking_workflows: ["Deploy web", "Deploy api"],
        },
      },
    ]);
    expect(detail(a, "merges", NOW)).toContain(
      "Deploy web, Deploy api count against the main branch until it is " +
        "confirmed that no pull request can run them"
    );
  });

  it("keeps the generic wording when the blocking list is empty or absent", () => {
    for (const blocking_workflows of [[], undefined, "Deploy web"]) {
      const [a] = parseRedMainAlerts([
        { ...mixed, detail: { ...mixed.detail, blocking_workflows } },
      ]);
      expect(a.blockingWorkflows).toEqual([]);
      expect(detail(a, "merges", NOW)).toContain(
        "The failing workflow counts against the main branch until it is " +
          "confirmed that no pull request can run it"
      );
    }
  });

  it("names the blocking workflow once, in the details, apart from the failing chip", async () => {
    getMock.mockResolvedValue([mixed]);
    render(<RedMainBanner />);

    const row = await screen.findByTestId("red-main-banner-row");
    expect(row.textContent).toContain("failing: Deploy backend");
    openDetails();
    expect(row.textContent).toContain(
      "Deploy web counts against the main branch until"
    );
    // Exactly once: the sentence, never a second chip beside it.
    expect(row.textContent!.split("Deploy web")).toHaveLength(2);
  });

  it("ages blocking_since alike in coord's chrono and Postgres spellings", () => {
    // The same instant, give or take a second, in both spellings.
    expect(blockingSinceLabel("2026-09-12T10:00:00Z", NOW)).toBe(
      "counted against main for 2h 0m"
    );
    expect(blockingSinceLabel("2026-09-12T09:59:59.123456+00:00", NOW)).toBe(
      "counted against main for 2h 0m"
    );
    // `json!(chrono::Utc::now())`, which is how coord stamps a fresh block.
    expect(blockingSinceLabel("2026-09-12T09:59:59.123456789Z", NOW)).toBe(
      "counted against main for 2h 0m"
    );
  });

  it("shows an unparseable blocking_since verbatim", () => {
    expect(blockingSinceLabel("not-a-time", NOW)).toBe(
      "counted against main since not-a-time"
    );
  });

  it("drops a non-string blocking_since", () => {
    for (const blocking_since of [1726138800, null, {}, ""]) {
      const [a] = parseRedMainAlerts([
        { ...mixed, detail: { ...mixed.detail, blocking_since } },
      ]);
      expect(a.blockingSince).toBeUndefined();
    }
  });

  it("puts the aged blocking_since in the details", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    try {
      getMock.mockResolvedValue([mixed]);
      render(<RedMainBanner />);
      await screen.findByTestId("red-main-banner-row");
      openDetails();
      expect(screen.getByTestId("red-main-detail-counted").textContent).toBe(
        "it is not yet confirmed that no pull request can run this workflow, counted against main for 2h 0m"
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// A deploy row in presentation mode (plan 2026-10-23-console-presentation-
// spaces): its own plain sentence, the same three merge claims, the blocking
// workflows named only on a row the scope clears, and coord's machine reason
// never shown to an evaluator.
// ---------------------------------------------------------------------------

describe("presentationDeployHeadline", () => {
  const now = Date.parse("2026-09-12T12:00:00Z");
  const facts = {
    repo: "qontinui/qontinui-web",
    since: "2026-09-12T09:00:00Z",
    blocksMerging: false as boolean | null,
    blockingWorkflows: [] as string[],
    awaitingPushOnlyProof: true,
    named: true,
    mainAlsoRed: false as RedMainBeside,
    sameCause: false,
  };

  it("says the failure does not hold up the merge train, through the glossary", () => {
    const headline = presentationDeployHeadline(facts, now);
    expect(plain(headline)).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours. This " +
        "failure does not hold up the merge train; the fix may lie outside " +
        "the repository."
    );
    expect(
      captionSegments(headline).some(
        (segment) =>
          typeof segment !== "string" && segment.term === "merge_train"
      )
    ).toBe(true);
  });

  it("points at the failing main branch above as a separate problem", () => {
    const words = plain(
      presentationDeployHeadline({ ...facts, mainAlsoRed: "red" }, now)
    );
    expect(words).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours. This " +
        "failure does not hold up the merge train; the failing main branch " +
        "above is a separate problem, and the deploy fix may lie outside the " +
        "repository."
    );
    expect(words).not.toMatch(/main branch above (does|holds)/);
  });

  it("points at the failing checks above when it counts against main beside them", () => {
    const words = plain(
      presentationDeployHeadline(
        {
          ...facts,
          blocksMerging: true,
          blockingWorkflows: ["Deploy web"],
          mainAlsoRed: "red",
        },
        now
      )
    );
    expect(words).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours. " +
        "Deploy web counts against the main branch until it is confirmed " +
        "that no pull request can run it, as do the failing checks above."
    );
    // The row above already says the merge train can still land one.
    expect(words).not.toContain("can still land");
  });

  it("says until it is confirmed only when that is what it waits on", () => {
    const other = {
      ...facts,
      blocksMerging: true,
      blockingWorkflows: ["Deploy web", "Deploy api"],
      awaitingPushOnlyProof: false,
    };
    expect(plain(presentationDeployHeadline(other, now))).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours. " +
        "Deploy web, Deploy api count against the main branch; the merge " +
        "train can still land a pull request whose own checks pass."
    );
    expect(
      plain(
        presentationDeployHeadline(
          { ...other, repo: WITHHELD_REPOSITORY, named: false },
          now
        )
      )
    ).toBe(
      `${WITHHELD_REPOSITORY}'s deploy workflow is failing for 3 hours. The ` +
        "failing workflow counts against the main branch; the merge train " +
        "can still land a pull request whose own checks pass."
    );
  });

  it("says what counts against the main branch, naming it only when cleared", () => {
    const blocking = {
      ...facts,
      blocksMerging: true,
      blockingWorkflows: ["Deploy web", "Deploy api"],
    };
    expect(plain(presentationDeployHeadline(blocking, now))).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours. " +
        "Deploy web, Deploy api count against the main branch until it is " +
        "confirmed that no pull request can run them; the merge train can " +
        "still land a pull request whose own checks pass."
    );
    // Like the red main's own sentence: not a land freeze.
    expect(plain(presentationDeployHeadline(blocking, now))).not.toMatch(
      LAND_FREEZE
    );
    const withheld = plain(
      presentationDeployHeadline(
        { ...blocking, repo: WITHHELD_REPOSITORY, named: false },
        now
      )
    );
    expect(withheld).toBe(
      `${WITHHELD_REPOSITORY}'s deploy workflow is failing for 3 hours. The ` +
        "failing workflow counts against the main branch until it is " +
        "confirmed that no pull request can run it; the merge train can " +
        "still land a pull request whose own checks pass."
    );
    expect(withheld).not.toContain("Deploy web");
    // No count of what was withheld: singular, whatever the list held.
    expect(withheld).not.toMatch(/\bthem\b|\bcount against/);
    // One withheld workflow or several read the same.
    expect(
      plain(
        presentationDeployHeadline(
          {
            ...blocking,
            blockingWorkflows: ["Deploy web"],
            repo: WITHHELD_REPOSITORY,
            named: false,
          },
          now
        )
      )
    ).toBe(withheld);
  });

  it("says the failing workflow when a cleared row has no blocking list", () => {
    expect(
      plain(
        presentationDeployHeadline(
          { ...facts, blocksMerging: true, blockingWorkflows: [] },
          now
        )
      )
    ).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours. The " +
        "failing workflow counts against the main branch until it is " +
        "confirmed that no pull request can run it; the merge train can " +
        "still land a pull request whose own checks pass."
    );
  });

  it("makes no merge claim when coord did not say", () => {
    const words = plain(
      presentationDeployHeadline({ ...facts, blocksMerging: null }, now)
    );
    expect(words).toBe(
      "qontinui/qontinui-web's deploy workflow is failing for 3 hours."
    );
  });

  it("speaks no internal vocabulary to an evaluator", () => {
    for (const blocksMerging of [true, false, null]) {
      const words = plain(
        presentationDeployHeadline(
          { ...facts, blocksMerging, blockingWorkflows: ["Deploy web"] },
          now
        )
      );
      for (const internal of [
        "BLOCKED",
        "coord",
        "push-only",
        "push_only",
        "deploy_red",
        "main-red",
        "main is RED",
        "main branch is green",
      ]) {
        expect(words, `${blocksMerging}: "${internal}"`).not.toContain(
          internal
        );
      }
    }
  });
});

describe("<RedMainBanner> deploy rows in presentation mode", () => {
  const FIRST_PARTY = "qontinui/qontinui-web";
  const FOREIGN = "client-org/portal";

  function deployRow(repo: string, detail: Record<string, unknown> = {}) {
    return {
      id: 9,
      alert_key: `deploy_red:${repo}`,
      severity: "critical",
      kind: "deploy_red",
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: {
        repo,
        workflows: ["Deploy backend"],
        blocks_merging: true,
        blocking_reason: "push_only_proof_pending",
        blocking_workflows: ["Deploy web"],
        blocking_since: "2026-09-12T09:59:59Z",
        fix_session: "none",
        ...detail,
      },
    };
  }

  beforeEach(() => {
    getMock.mockReset();
    fetchMock.mockReset();
  });

  // One repo, two rows, and a confidential term on only one of them. Judged
  // row by row, one row would stay named while the other was withheld, and
  // the deploy row's "the failing main branch above" would tie the two.
  function redMainRow(repo: string, workflows: string[]) {
    return {
      id: 8,
      alert_key: `red_main:${repo}`,
      severity: "critical",
      kind: "red_main",
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: { repo, workflows, blocked_pr_count: 2 },
    };
  }

  function renderPresenting(rows: unknown[], confidentialTerms: string[]) {
    getMock.mockResolvedValue(rows);
    return render(
      <FixedPresentationMode presenting>
        <PresentationScopeProvider
          state={{
            status: "ready",
            scope: { firstPartyOwners: ["qontinui"], confidentialTerms },
          }}
        >
          <RedMainBanner />
        </PresentationScopeProvider>
      </FixedPresentationMode>
    );
  }

  for (const [where, rows] of [
    [
      "the red main's workflow",
      [
        redMainRow(FIRST_PARTY, ["Atlas CI"]),
        deployRow(FIRST_PARTY, {
          blocks_merging: false,
          blocking_workflows: [],
        }),
      ],
    ],
    [
      "the deploy row's blocking workflow",
      [
        redMainRow(FIRST_PARTY, ["CI"]),
        deployRow(FIRST_PARTY, { blocking_workflows: ["Atlas deploy"] }),
      ],
    ],
  ] as const) {
    it(`withholds BOTH of a repo's rows when ${where} is confidential`, async () => {
      const { container } = renderPresenting([...rows], ["Atlas"]);

      await screen.findByTestId("red-main-banner");
      const rendered = screen.getAllByTestId("red-main-banner-row");
      expect(rendered.map((r) => r.getAttribute("data-alert-kind"))).toEqual([
        "red_main",
        "deploy_red",
      ]);
      for (const row of rendered) {
        expect(row).toHaveAttribute("data-redacted", "true");
        expect(row.textContent).toContain(WITHHELD_REPOSITORY);
      }
      for (const leak of ["qontinui-web", "qontinui/", "Atlas"]) {
        expect(container.innerHTML).not.toContain(leak);
      }
    });
  }

  it("names both of a repo's rows when none of their names is confidential", async () => {
    renderPresenting(
      [
        redMainRow(FIRST_PARTY, ["CI"]),
        deployRow(FIRST_PARTY, {
          blocks_merging: false,
          blocking_workflows: [],
        }),
      ],
      ["Atlas"]
    );

    await screen.findByTestId("red-main-banner");
    for (const row of screen.getAllByTestId("red-main-banner-row")) {
      expect(row).toHaveAttribute("data-redacted", "false");
      expect(row.textContent).toContain(FIRST_PARTY);
    }
  });

  it("withholds a foreign deploy row's names, its reason and its blocking list", async () => {
    getMock.mockResolvedValue([deployRow(FOREIGN)]);
    const { container } = render(
      <FixedPresentationMode presenting>
        <PresentationScopeProvider
          state={{
            status: "ready",
            scope: { firstPartyOwners: ["qontinui"], confidentialTerms: [] },
          }}
        >
          <RedMainBanner />
        </PresentationScopeProvider>
      </FixedPresentationMode>
    );

    const row = await screen.findByTestId("red-main-banner-row");
    expect(row).toHaveAttribute("data-redacted", "true");
    expect(row).toHaveAttribute("data-alert-kind", "deploy_red");
    expect(row).toHaveTextContent(
      `${WITHHELD_REPOSITORY}'s deploy workflow is failing`
    );
    expect(screen.queryByTestId("red-main-workflows")).toBeNull();
    for (const leak of [
      "client-org",
      "Deploy web",
      "Deploy backend",
      "push_only_proof_pending",
    ]) {
      expect(container.innerHTML).not.toContain(leak);
    }
  });

  it("names a cleared row's blocking workflow in the sentence, and says where it came from", async () => {
    getMock.mockResolvedValue([deployRow(FIRST_PARTY)]);
    const { container } = render(
      <FixedPresentationMode presenting>
        <PresentationScopeProvider
          state={{
            status: "ready",
            scope: { firstPartyOwners: ["qontinui"], confidentialTerms: [] },
          }}
        >
          <RedMainBanner />
        </PresentationScopeProvider>
      </FixedPresentationMode>
    );

    const row = await screen.findByTestId("red-main-banner-row");
    expect(row).toHaveAttribute("data-redacted", "false");
    expect(row).toHaveTextContent(
      "Deploy web counts against the main branch until it is confirmed"
    );
    expect(row).toHaveTextContent("failing checks: Deploy backend");
    // Named once: the headline, nothing beside it.
    expect(row.textContent!.split("Deploy web")).toHaveLength(2);
    expect(container.innerHTML).not.toContain("push_only_proof_pending");
    expect(screen.getByTestId("red-main-provenance")).toHaveTextContent(
      `source: ${DEPLOY_RED_PROVENANCE_SOURCE}`
    );
  });

  it("drops the until-confirmed clause for another reason, and never shows the token", async () => {
    getMock.mockResolvedValue([
      deployRow(FIRST_PARTY, { blocking_reason: "some_future_reason" }),
    ]);
    const { container } = render(
      <FixedPresentationMode presenting>
        <PresentationScopeProvider
          state={{
            status: "ready",
            scope: { firstPartyOwners: ["qontinui"], confidentialTerms: [] },
          }}
        >
          <RedMainBanner />
        </PresentationScopeProvider>
      </FixedPresentationMode>
    );

    const row = await screen.findByTestId("red-main-banner-row");
    expect(row).toHaveTextContent(
      "Deploy web counts against the main branch; the merge train can still land"
    );
    expect(row).not.toHaveTextContent("until it is confirmed");
    expect(container.innerHTML).not.toContain("some_future_reason");
  });
});

/** The first line of an operator view's details: what the red means. */
function mergesLine(view: RedMainRowView): string {
  return plain(view.operator!.details[0]!.text);
}

describe("redMainRowViews", () => {
  const now = Date.parse("2026-09-12T12:00:00Z");
  const rows = parseRedMainAlerts([
    {
      alert_key: "red_main:qontinui/qontinui-web",
      detail: { repo: "qontinui/qontinui-web", workflows: ["Atlas CI"] },
    },
    {
      alert_key: "deploy_red:qontinui/qontinui-web",
      detail: {
        repo: "qontinui/qontinui-web",
        workflows: ["Deploy backend"],
        blocks_merging: false,
      },
    },
    {
      alert_key: "deploy_red:qontinui/qontinui-runner",
      detail: {
        repo: "qontinui/qontinui-runner",
        workflows: ["Deploy backend"],
        blocks_merging: false,
      },
    },
  ]);
  const presenting = (confidentialTerms: string[]): RedMainLens => ({
    presenting: true,
    scope: {
      status: "ready",
      scope: { firstPartyOwners: ["qontinui"], confidentialTerms },
    },
    aliasDevice: () => "Machine A",
  });

  it("gives every row of a repo one verdict, and other repos their own", () => {
    const views = redMainRowViews(rows, now, presenting(["Atlas"]));
    // Sorted by repo: qontinui-runner first, then qontinui-web's two rows.
    expect(views.map((v) => [v.alertKey, v.withheld])).toEqual([
      ["deploy_red:qontinui/qontinui-runner", false],
      ["red_main:qontinui/qontinui-web", true],
      ["deploy_red:qontinui/qontinui-web", true],
    ]);
    // Judged alone, the web deploy row would have been named: that is the
    // disagreement the shared verdict removes.
    expect(
      redMainRowView(rows[2]!, now, presenting(["Atlas"]), "red").withheld
    ).toBe(false);
  });

  it('sorts the rows itself, so a deploy row\'s "above" always holds', () => {
    // Fed deploy-first and repo-shuffled: the views still put each repo's red
    // main above its deploy row, which points at it.
    const shuffled = [rows[2]!, rows[1]!, rows[0]!];
    const views = redMainRowViews(shuffled, now, { presenting: false });
    expect(views.map((v) => v.alertKey)).toEqual([
      "deploy_red:qontinui/qontinui-runner",
      "red_main:qontinui/qontinui-web",
      "deploy_red:qontinui/qontinui-web",
    ]);
    expect(mergesLine(views[2]!)).toContain("the failing main branch above");
    expect([...shuffled].sort(compareRedMainRows)).toEqual(rows);
  });

  it("calls a contradicted red main an alert, never a red main, in both lenses", () => {
    // Every red baseline contradicted by a newer passing run: that row says
    // main status UNKNOWN, so the deploy row beside it must not say "the red
    // main above" or "the failing main branch above".
    const contradicted = parseRedMainAlerts([
      {
        alert_key: "red_main:qontinui/qontinui-web",
        detail: {
          repo: "qontinui/qontinui-web",
          workflows: ["CI"],
          baseline_freshness: {
            read: "ok",
            all_contradicted: true,
            workflows: [wfRow("CI", "contradicted")],
          },
        },
      },
      {
        alert_key: "deploy_red:qontinui/qontinui-web",
        detail: {
          repo: "qontinui/qontinui-web",
          workflows: ["Deploy backend"],
          blocks_merging: false,
        },
      },
      {
        alert_key: "deploy_red:qontinui/qontinui-web-blocking",
        detail: {
          repo: "qontinui/qontinui-web",
          workflows: ["Deploy backend"],
          blocks_merging: true,
          blocking_workflows: ["Deploy web"],
        },
      },
    ]);
    expect(contradicted[0]!.baselineFreshness).toBe("all_contradicted");

    const operator = redMainRowViews(contradicted, now, { presenting: false });
    expect(operator[0]!.headline).toContain("main status UNKNOWN");
    const operatorDeploys = operator.slice(1).map(mergesLine);
    expect(operatorDeploys.join(" | ")).not.toMatch(
      /failing (main branch|checks) above/
    );
    expect(operatorDeploys).toContainEqual(
      expect.stringContaining(
        "the main branch alert above is a separate problem"
      )
    );
    expect(operatorDeploys).toContainEqual(
      expect.stringContaining(", as does the main branch alert above.")
    );

    const evaluator = redMainRowViews(contradicted, now, presenting([]));
    const evaluatorDeploys = evaluator.slice(1).map((v) => plain(v.headline));
    expect(evaluatorDeploys.join(" | ")).not.toMatch(
      /failing (main branch|checks) above/
    );
    expect(evaluatorDeploys).toContainEqual(
      expect.stringContaining(
        "the main branch alert above is a separate problem"
      )
    );
    expect(evaluatorDeploys).toContainEqual(
      expect.stringContaining(", as does the main branch alert above.")
    );
  });

  it("reads blocking fields off a deploy row only, so a red main's never reach redaction", () => {
    const [red] = parseRedMainAlerts([
      {
        alert_key: "red_main:qontinui/qontinui-web",
        detail: {
          repo: "qontinui/qontinui-web",
          workflows: ["Atlas CI"],
          blocking_reason: "push_only_proof_pending",
          blocking_since: "2026-09-12T10:00:00Z",
          blocking_workflows: ["Secret deploy"],
        },
      },
    ]);
    expect(red!.blockingWorkflows).toEqual([]);
    expect(red!.blockingReason).toBeUndefined();
    expect(red!.blockingSince).toBeUndefined();
    // A confidential term only the stray field carries withholds nothing.
    const [view] = redMainRowViews([red!], now, presenting(["Secret"]));
    expect(view!.withheld).toBe(false);
  });

  it("still tells a deploy row about its repo's red main", () => {
    const views = redMainRowViews(rows, now, { presenting: false });
    expect(mergesLine(views[2]!)).toContain(
      "the failing main branch above is a separate problem"
    );
    expect(mergesLine(views[0]!)).not.toContain("above");
    expect(views.every((v) => v.withheld === null)).toBe(true);
  });
});

describe("a red main that is red for the deploy row's own workflows", () => {
  // Coord's push-only proof unavailable for a whole proof lifetime: red_main
  // fires naming exactly the unproven deploy workflows, which are also the
  // deploy row's blocking_workflows. One failure, so the deploy row must not
  // count the red main above as a second cause ("as does").
  const now = Date.parse("2026-09-12T12:00:00Z");
  const pair = (
    redMainWorkflows: string[],
    blockingWorkflows: string[],
    freshness?: Record<string, unknown>
  ) =>
    parseRedMainAlerts([
      {
        alert_key: "red_main:qontinui/qontinui-web",
        detail: {
          repo: "qontinui/qontinui-web",
          workflows: redMainWorkflows,
          ...(freshness ? { baseline_freshness: freshness } : {}),
        },
      },
      {
        alert_key: "deploy_red:qontinui/qontinui-web",
        detail: {
          repo: "qontinui/qontinui-web",
          workflows: blockingWorkflows,
          blocks_merging: true,
          blocking_reason: "push_only_proof_pending",
          blocking_workflows: blockingWorkflows,
        },
      },
    ]);
  const evaluator: RedMainLens = {
    presenting: true,
    scope: {
      status: "ready",
      scope: { firstPartyOwners: ["qontinui"], confidentialTerms: [] },
    },
    aliasDevice: () => "Machine A",
  };

  it("holds only while every workflow the red main names is still counted", () => {
    const [red, deploy] = pair(["Deploy backend"], ["Deploy backend"]);
    expect(redMainIsThisDeploy(red!.workflows, deploy!)).toBe(true);
    expect(
      redMainIsThisDeploy(["Deploy backend", "CI"], deploy!),
      "a red main red for CI too is a second cause"
    ).toBe(false);
    expect(redMainIsThisDeploy([], deploy!), "names nothing").toBe(false);
    expect(
      redMainIsThisDeploy(["Deploy backend"], {
        ...deploy!,
        blocksMerging: false,
      }),
      "a deploy row that counts nothing"
    ).toBe(false);
    expect(
      redMainIsThisDeploy(["Deploy backend"], {
        ...deploy!,
        blocksMerging: null,
      })
    ).toBe(false);
  });

  it("says what the red main above is red for, in both lenses", () => {
    const rows = pair(["Deploy backend"], ["Deploy backend"]);
    const operator = redMainRowViews(rows, now, { presenting: false });
    const words = plain(redMainRowViews(rows, now, evaluator)[1]!.headline);
    expect(mergesLine(operator[1]!)).toBe(words);
    expect(words).toBe(
      "qontinui/qontinui-web's deploy workflow is failing. Deploy backend " +
        "counts against the main branch until it is confirmed that no pull " +
        "request can run it; it is what the main branch alert above is about."
    );
    expect(words).not.toMatch(/as do(es)? /);
  });

  it("agrees in number when it counts several", () => {
    const both = ["Deploy backend", "Deploy web"];
    const rows = pair(both, both);
    const words = plain(redMainRowViews(rows, now, evaluator)[1]!.headline);
    expect(
      mergesLine(redMainRowViews(rows, now, { presenting: false })[1]!)
    ).toBe(words);
    expect(words).toBe(
      "qontinui/qontinui-web's deploy workflow is failing. Deploy backend, " +
        "Deploy web count against the main branch until it is confirmed that " +
        "no pull request can run them; they are what the main branch alert " +
        "above is about."
    );
  });

  it("calls a contradicted red main an alert, not a red main", () => {
    const rows = pair(["Deploy backend"], ["Deploy backend"], {
      read: "ok",
      all_contradicted: true,
      workflows: [wfRow("Deploy backend", "contradicted")],
    });
    expect(rows[0]!.baselineFreshness).toBe("all_contradicted");
    const words = mergesLine(
      redMainRowViews(rows, now, { presenting: false })[1]!
    );
    expect(words).toContain(
      "; it is what the main branch alert above is about."
    );
    expect(words).not.toMatch(/failing (main branch|checks) above/);
    expect(plain(redMainRowViews(rows, now, evaluator)[1]!.headline)).toContain(
      "; it is what the main branch alert above is about."
    );
  });

  it('keeps "as do" for a red main that is red for something else too', () => {
    const rows = pair(["Deploy backend", "CI"], ["Deploy backend"]);
    const words = plain(redMainRowViews(rows, now, evaluator)[1]!.headline);
    expect(
      mergesLine(redMainRowViews(rows, now, { presenting: false })[1]!)
    ).toBe(words);
    expect(words).toBe(
      "qontinui/qontinui-web's deploy workflow is failing. Deploy backend " +
        "counts against the main branch until it is confirmed that no pull " +
        "request can run it, as do the failing checks above."
    );
  });
});

describe("redMainRowView — deploy rows", () => {
  const now = Date.parse("2026-09-12T12:00:00Z");
  const [blocking] = parseRedMainAlerts([
    {
      alert_key: "deploy_red:qontinui/qontinui-web",
      first_seen_at: "2026-09-12T04:31:00Z",
      detail: {
        repo: "qontinui/qontinui-web",
        workflows: ["Deploy backend"],
        blocks_merging: true,
        blocking_reason: "push_only_proof_pending",
        blocking_workflows: ["Deploy web"],
        blocking_since: "2026-09-12T10:00:00Z",
      },
    },
  ]);

  it("gives the operator the blocking workflow and coord's reason in the details", () => {
    const view = redMainRowView(blocking, now, { presenting: false });
    expect(view.kind).toBe("deploy_red");
    expect(view.blocksMerging).toBe(true);
    expect(view.headline).toBe(
      "Deploy is red on qontinui/qontinui-web for 7h 29m"
    );
    expect(mergesLine(view)).toContain("Deploy web counts against the main");
    expect(view.workflows).toBe("failing: Deploy backend");
    expect(detail(blocking!, "counted", now)).toBe(
      "it is not yet confirmed that no pull request can run this workflow, counted against main for 2h 0m"
    );
    expect(view.provenanceSource).toBe(DEPLOY_RED_PROVENANCE_SOURCE);
  });

  it("gives an evaluator neither the workflow names nor the reason", () => {
    const view = redMainRowView(blocking, now, {
      presenting: true,
      scope: { status: "unknown" },
      aliasDevice: () => "Machine A",
    });
    expect(view.withheld).toBe(true);
    expect(view.workflows).toBeNull();
    expect(view.operator).toBeNull();
    expect(plain(view.headline)).not.toContain("Deploy web");
  });

  it("carries the red-main provenance on a red-main row", () => {
    const [red] = parseRedMainAlerts([
      { alert_key: "red_main:a/b", detail: { repo: "a/b" } },
    ]);
    const view = redMainRowView(red, now, { presenting: false });
    expect(view.provenanceSource).toBe(RED_MAIN_PROVENANCE_SOURCE);
    expect(view.operator?.details.map((l) => l.key)).not.toContain("counted");
  });
});
