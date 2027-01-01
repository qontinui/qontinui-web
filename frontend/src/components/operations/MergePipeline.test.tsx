/**
 * MergePipeline — the unified PR pipeline hero.
 *
 * Verifies the redesign's core contracts at the component level (the
 * derivation itself is covered in prPipeline.test.ts): one row per PR with
 * a plain-language status, the traffic-light health strip, the
 * needs-attention filter, and the expandable detail with the
 * merge-candidate CI link.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MergePipelineData } from "./useMergePipelineData";
import type {
  BlastRadiusBlock,
  MergeEconomics,
  NextStep,
  PrRow,
  ProposalDetail,
} from "./mergeTypes";

const hookData: { current: MergePipelineData } = {
  current: {
    proposals: [],
    prs: [],
    mergedPrs: null,
    mergedError: null,
    prsError: null,
    prsLoaded: true,
    mergedCount: null,
    economicsByRepo: {},
    suggestions: [],
    gateBlocks: [],
    gateTotalBlocks: 0,
    gateTotalEvals: null,
    error: null,
    suggestionBusy: null,
    onSuggestionAction: () => {},
    refetch: () => {},
  },
};

// The hook is stubbed, but the module also exports the merged-tab lookback
// constant the component renders — keep the real value so the empty-state
// copy under test is the one operators see. (Literal, not a reference:
// `vi.mock` factories are hoisted above const declarations.)
// Records the options the component passes, so a test can assert that the
// expensive merged-rows read is requested ONLY while its tab is open.
const hookCalls: Array<{ includeMerged?: boolean }> = [];
vi.mock("./useMergePipelineData", () => ({
  useMergePipelineData: (opts: { includeMerged?: boolean } = {}) => {
    hookCalls.push(opts);
    return hookData.current;
  },
  MERGED_LOOKBACK_HOURS: 48,
}));
const MERGED_LOOKBACK_HOURS = 48;

// usePrCheckDetails (the on-expand per-check fetch) goes through httpClient.
const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

// The per-repo CI strip the Train tab mounts (moved off the PAGE by the
// 2026-09-19 redesign). It owns a REST seed, a WebSocket and a polling
// fallback — which is the point of putting it behind a tab — so it is stubbed
// here for the same reason `useMergePipelineData` is: this file measures the
// hero's composition, not its children's transports. `CiRepoStrip.test.tsx`
// covers the component. The stub is also what lets the laziness itself be
// asserted: "not mounted on the other tabs" is only a meaningful claim if a
// mounted one would show up.
vi.mock("./CiRepoStrip", () => ({
  CiRepoStrip: () => <div data-testid="stub-ci-repo-strip" />,
}));

// The hold control surfaces success/error via sonner; stub it so the
// gating tests never render real toasts and can assert what was signalled.
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
  }),
}));

// The hold control lives in the shared `PrHoldControl`, whose actions
// wrap themselves in `CoordAdminOnly` — a Developer-tier member must not see a
// control that 403s. These tests exercise the control, so they authenticate as
// a coord admin (same shape as MergeTrainActivity.test.tsx / the settings test).
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

// Most of this file is about the full list, so it opens All PRs by its link.
// What the page shows without one is "MergePipeline as it opens".
beforeEach(() => {
  window.history.replaceState(null, "", "/?tab=all");
});

import {
  AUTHOR_GLYPH_KINDS,
  MergePipeline,
  STATUS_BADGE_CLASS,
} from "./MergePipeline";
import {
  ATTENTION_BY_KIND,
  UNKNOWN_DWELL_NOTE,
  type UnifiedStatusKind,
} from "./prPipeline";

function pr(overrides: Partial<PrRow> = {}): PrRow {
  return {
    repo: "qontinui/qontinui-web",
    pr_number: 761,
    branch: "feat/thing",
    base_branch: "main",
    head_sha: "abc123",
    pr_state: "open",
    mergeable: true,
    merge_state_status: "CLEAN",
    review_decision: null,
    required_checks_satisfied: true,
    last_refreshed_at: new Date().toISOString(),
    last_predicate_eval_at: null,
    ci_lifecycle: "complete",
    ci_conclusion: "success",
    correlation_id: null,
    ...overrides,
  };
}

function proposal(overrides: Partial<ProposalDetail> = {}): ProposalDetail {
  return {
    proposal_id: "p-1",
    agent_id: "agent-0123456789",
    status: "awaiting-ci",
    requires_clean_ci: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    repos: [
      {
        repo: "qontinui/qontinui-web",
        branch: "feat/thing",
        head_sha: "abc123",
        ci_run_url: "https://github.com/qontinui/qontinui-web/actions/runs/9",
      },
    ],
    ...overrides,
  };
}

describe("MergePipeline", () => {
  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      mergedError: null,
      prsError: null,
      prsLoaded: true,
      mergedCount: null,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 0,
      gateTotalEvals: null,
      error: null,
    };
  });

  it("renders one unified row per PR — proposal state wins, no jargon", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "dry-rebasing" })];

    render(<MergePipeline />);

    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(1);
    // The unified label, not the scheduler enum.
    expect(screen.getByText("Testing merge")).toBeInTheDocument();
    expect(screen.queryByText("dry-rebasing")).not.toBeInTheDocument();
    expect(screen.getByText("qontinui-web#761")).toBeInTheDocument();
  });

  it("green when merging normally; conflicts alone never turn the strip red", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal()];
    const { unmount } = render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-health").dataset.healthLevel).toBe(
      "green"
    );
    unmount();

    hookData.current.prs = [
      pr({ branch: "b1", pr_number: 1 }),
      pr({ branch: "b2", pr_number: 2 }),
    ];
    hookData.current.proposals = [
      proposal({
        proposal_id: "c1",
        status: "conflict",
        repos: [{ repo: "qontinui/qontinui-web", branch: "b1", head_sha: "a" }],
      }),
      proposal({
        proposal_id: "c2",
        status: "conflict",
        repos: [{ repo: "qontinui/qontinui-web", branch: "b2", head_sha: "b" }],
      }),
    ];
    render(<MergePipeline />);
    // CONTRACT (2026-07-20): conflicted PRs are author backlog. They never
    // enter the train, so they cannot make it stuck — they are reported, not
    // escalated. There IS one amber reason here (both PRs conflicted means
    // nothing is in the train), but the strip must never read "Pipeline stuck".
    expect(screen.getByTestId("pipeline-health").dataset.healthLevel).toBe(
      "amber"
    );
    expect(screen.queryByText("Pipeline stuck")).not.toBeInTheDocument();
    expect(screen.getByTestId("pipeline-health")).toHaveTextContent(
      "needs someone 2"
    );
  });

  it("filters to needs-attention rows", () => {
    hookData.current.prs = [
      pr({ branch: "b-ok", pr_number: 1 }),
      pr({ branch: "b-bad", pr_number: 2 }),
    ];
    hookData.current.proposals = [
      proposal({
        proposal_id: "c",
        status: "conflict",
        error: "merge conflict in src/a.rs",
        repos: [
          { repo: "qontinui/qontinui-web", branch: "b-bad", head_sha: "x" },
        ],
      }),
    ];

    render(<MergePipeline />);
    expect(screen.getAllByTestId("pipeline-row")).toHaveLength(2);

    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("qontinui-web#2");
  });

  it("expands a row into detail with the merge-candidate CI link", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];

    render(<MergePipeline />);
    fireEvent.click(screen.getByText("Awaiting CI"));

    const ciLink = screen.getByText("Candidate CI run").closest("a");
    expect(ciLink).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-web/actions/runs/9"
    );
    // The recurring confusion gets addressed in-place.
    expect(screen.getByText(/not on your branch/i)).toBeInTheDocument();
    // Raw ids stay available for support, in the debug footer only.
    expect(screen.getByText(/proposal p-1/)).toBeInTheDocument();
  });

  // --------------------------------------------------------------------------
  // The cross-repo dependency DAG, and the migration-queue cross-link.
  //
  // Phase 4 of `2026-08-25-coord-console-intent-and-devops-sections`. The DAG
  // used to be a standalone panel behind a `#merge-dep-graph` anchor that then
  // asked the operator to type in the repo and PR number the row it was linked
  // from already knew. It is keyed on the row now.
  // --------------------------------------------------------------------------

  it("offers the dependency DAG inside the row, keyed on that row, with no input form", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];

    render(<MergePipeline />);
    // Not present until the row is expanded — one row expands at a time, so
    // at most one graph is ever mounted.
    expect(screen.queryByTestId("merge-dep-graph")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Awaiting CI"));
    expect(screen.getByTestId("merge-dep-graph")).toBeInTheDocument();

    // The form is gone: no repo field, no PR field, nothing to re-type.
    expect(document.getElementById("dep-graph-repo")).toBeNull();
    expect(document.getElementById("dep-graph-pr")).toBeNull();
    expect(screen.queryByText("Load graph")).not.toBeInTheDocument();
    // And so is the anchor the old link jumped to.
    expect(document.getElementById("merge-dep-graph")).toBeNull();
    expect(document.querySelector('a[href="#merge-dep-graph"]')).toBeNull();
  });

  it("fetches the graph for the row's own repo and PR once opened", async () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        nodes: [],
        edges: [],
        topo_order: [],
        cycle_detected: false,
        cycle_members: [],
      }),
    });

    render(<MergePipeline />);
    fireEvent.click(screen.getByText("Awaiting CI"));
    // Collapsed by default — `CollapsiblePanel` unmounts its children, so the
    // 420px canvas and its read cost nothing until asked for.
    expect(
      fetchMock.mock.calls.filter((c) =>
        String(c[0]).includes("pr-merge/graph")
      )
    ).toHaveLength(0);

    fireEvent.click(screen.getByText("Cross-repo PR dependency graph"));

    await waitFor(() => {
      const graphCalls = fetchMock.mock.calls
        .map((c) => String(c[0]))
        .filter((u) => u.includes("pr-merge/graph"));
      expect(graphCalls).toHaveLength(1);
      // Both identifiers come from the row, never from an operator's typing.
      expect(graphCalls[0]).toContain("repo=qontinui%2Fqontinui-web");
      expect(graphCalls[0]).toContain("pr=761");
    });
  });

  it("cross-links a waiting row to the migration queue without claiming it is blocked on one", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "queued" })];

    render(<MergePipeline />);
    fireEvent.click(screen.getByText("Queued"));

    const note = screen.getByTestId("pipeline-migration-queue-link");
    expect(note.querySelector("a")).toHaveAttribute(
      "href",
      "/admin/coord/migrations"
    );
    // coord's queue read carries no PR number, so the copy must stay
    // conditional rather than assert a join this surface cannot make.
    expect(note.textContent).toMatch(/^If this change carries a database/);
    expect(note.textContent).not.toMatch(/this PR is waiting on/i);
  });

  it("shows no migration cross-link on a row that is not waiting", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];

    render(<MergePipeline />);
    fireEvent.click(screen.getByText("Awaiting CI"));

    expect(
      screen.queryByTestId("pipeline-migration-queue-link")
    ).not.toBeInTheDocument();
  });

  it("renders the empty state once loaded with nothing to show", () => {
    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-empty")).toHaveTextContent(
      "No open PRs or merge activity."
    );
  });

  // --------------------------------------------------------------------------
  // Failing-check details (plan 2026-07-16-pr-failing-check-details-expandable)
  // --------------------------------------------------------------------------

  const failingPr = () =>
    pr({
      merge_state_status: "UNSTABLE",
      ci_conclusion: "failure",
      failing_contexts: ["security", "docs"],
    });

  it("expanded failing row fetches and shows named checks with run links", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        lifecycle: "complete",
        conclusion: "failure",
        checks: [
          {
            name: "security",
            status: "completed",
            conclusion: "failure",
            completed_at: new Date(Date.now() - 5 * 60_000).toISOString(),
            details_url:
              "https://github.com/qontinui/qontinui-web/actions/runs/42",
          },
          {
            name: "lint",
            status: "completed",
            conclusion: "success",
            completed_at: new Date().toISOString(),
            details_url:
              "https://github.com/qontinui/qontinui-web/actions/runs/43",
          },
          {
            name: "docs",
            status: "completed",
            conclusion: "cancelled",
            completed_at: null,
            details_url: null,
          },
        ],
      }),
    });
    hookData.current.prs = [failingPr()];

    render(<MergePipeline />);
    // The badge now prefixes the ✕ glyph (checks-failing is an author kind),
    // so match on the label substring rather than the exact text node.
    fireEvent.click(screen.getByText(/Checks failing/));

    await waitFor(() =>
      expect(screen.getAllByTestId("failing-check-row")).toHaveLength(2)
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/pr-merge/prs/qontinui%2Fqontinui-web/761/checks"
    );

    const rows = screen.getAllByTestId("failing-check-row");
    const securityRow = rows.find((r) => r.textContent?.includes("security"));
    const docsRow = rows.find((r) => r.textContent?.includes("docs"));
    expect(securityRow).toBeDefined();
    expect(docsRow).toBeDefined();
    // Failed check links to its run and shows when it completed.
    expect(
      within(securityRow!).getByText("View run").closest("a")
    ).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-web/actions/runs/42"
    );
    expect(securityRow!).toHaveTextContent("5m ago");
    // Passing checks never render in the failing list.
    expect(screen.queryByText("lint")).not.toBeInTheDocument();
    // No details_url + no completed_at -> name-only row, never a dead button.
    expect(docsRow!.querySelector("a")).toBeNull();
  });

  it("falls back to failing_contexts chips when the fetch fails", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    hookData.current.prs = [failingPr()];

    render(<MergePipeline />);
    // The badge now prefixes the ✕ glyph (checks-failing is an author kind),
    // so match on the label substring rather than the exact text node.
    fireEvent.click(screen.getByText(/Checks failing/));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // The block still names the checks from the row's own data...
    const block = await screen.findByTestId("failing-checks");
    expect(within(block).getByText("security")).toBeInTheDocument();
    expect(within(block).getByText("docs")).toBeInTheDocument();
    // ...but never renders detail rows or dead links it doesn't have.
    await waitFor(() => {
      expect(screen.queryAllByTestId("failing-check-row")).toHaveLength(0);
      expect(within(block).queryByText("View run")).not.toBeInTheDocument();
    });
  });

  it("does not fetch check details for a non-failing expanded row", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];

    render(<MergePipeline />);
    fireEvent.click(screen.getByText("Awaiting CI"));

    // Detail is open (the candidate CI link renders) yet no checks fetch.
    expect(screen.getByText("Candidate CI run")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("failing-checks")).not.toBeInTheDocument();
  });

  // --------------------------------------------------------------------------
  // Color encodes WHO MUST ACT, and every badge explains itself
  // --------------------------------------------------------------------------

  it("keys the badge palette off attention — red only for author-action", () => {
    // The contract in one assertion: red iff someone must act, amber iff the
    // row waits on something else, neither otherwise. A future badge that
    // paints "CI still running" red (the original bug) fails here.
    for (const [kind, attention] of Object.entries(ATTENTION_BY_KIND)) {
      const cls = STATUS_BADGE_CLASS[kind as UnifiedStatusKind];
      expect(cls, `${kind} has no badge class`).toBeTruthy();
      expect(/\bbg-red-/.test(cls), `${kind} red?`).toBe(
        attention === "author"
      );
      expect(/\bbg-amber-/.test(cls), `${kind} amber?`).toBe(
        attention === "waiting"
      );
    }
  });

  it("every author-attention kind carries the colourblind-safe ✕ glyph — and only those", () => {
    // The glyph list is a hand-maintained string set TypeScript cannot check
    // (web#813 missed it on the first pass). The invariant: red ⇔ ✕, exactly —
    // every `author` kind is marked, and no non-author kind is.
    const authorKinds = (
      Object.keys(ATTENTION_BY_KIND) as UnifiedStatusKind[]
    ).filter((k) => ATTENTION_BY_KIND[k] === "author");
    for (const kind of authorKinds) {
      expect(AUTHOR_GLYPH_KINDS.has(kind), `${kind} is red but has no ✕`).toBe(
        true
      );
    }
    for (const kind of AUTHOR_GLYPH_KINDS) {
      expect(
        ATTENTION_BY_KIND[kind],
        `${kind} carries ✕ but is not an author-action kind`
      ).toBe("author");
    }
    expect(AUTHOR_GLYPH_KINDS.size).toBe(authorKinds.length);
  });

  it("in-progress checks are yellow and NOT counted as needing attention", () => {
    hookData.current.prs = [
      pr({
        merge_state_status: "BLOCKED",
        required_checks_satisfied: false,
        ci_lifecycle: "pending",
        ci_conclusion: null,
        pending_contexts: ["test (windows)"],
      }),
    ];

    render(<MergePipeline />);

    const badge = screen.getByText("Checks in progress");
    expect(badge.className).toContain("bg-yellow-");
    expect(badge.className).not.toContain("bg-red-");
    // The health strip's attention counter must ignore it entirely.
    expect(screen.queryByText(/needs attention/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    expect(screen.queryAllByTestId("pipeline-row")).toHaveLength(0);
  });

  it("every badge carries its reason as a hover title, plus inline text", () => {
    hookData.current.prs = [pr({ mergeable: false })];

    render(<MergePipeline />);

    // The badge prefixes an "✕ " glyph, so query it by its status kind.
    const badge = document.querySelector('[data-status-kind="not-mergeable"]');
    expect(badge?.getAttribute("title")).toContain("Not mergeable — conflict");
    expect(screen.getByTestId("row-reason")).toHaveTextContent(/conflict/);
  });

  // --------------------------------------------------------------------------
  // "No evidence" is drawn differently from "measured and fine" (plan
  // 2026-07-27-coord-conflict-bookkeeping-is-proposal-scoped-four-blind-spots,
  // F3). Nine runner PRs sat conflicted for up to a month rendering as an
  // ordinary amber "resolve at merge" row, because coord never reported an age
  // for them and the page drew the absence exactly like a young PR.
  // --------------------------------------------------------------------------

  /** A DIRTY long-CI PR (amber `conflict-deferred`) with/without a clock. */
  const deferredPr = (conflictAgeSecs: number | null) =>
    pr({
      repo: "qontinui/qontinui-runner",
      merge_state_status: "DIRTY",
      mergeable: null,
      conflict_age_secs: conflictAgeSecs,
    });

  it("marks an unmeasurable amber row with the ? glyph and explains it on hover", () => {
    hookData.current.prs = [deferredPr(null)];

    render(<MergePipeline />);

    const badge = document.querySelector(
      '[data-status-kind="conflict-deferred"]'
    );
    expect(badge).toBeInTheDocument();
    expect(badge?.getAttribute("data-dwell-evidence")).toBe("unknown");
    // Visible at SCAN distance — a hover-only signal is what failed before.
    expect(badge?.textContent).toContain("?");
    expect(badge?.getAttribute("title")).toContain(UNKNOWN_DWELL_NOTE);
    // Same amber, same kind: absence is not evidence of a problem either.
    expect(badge?.className).toContain("bg-amber-");
    expect(badge?.className).not.toContain("bg-red-");
    expect(badge?.className).toContain("border-dashed");
  });

  it("leaves a MEASURED amber row exactly as it renders today", () => {
    // 1h old, cap is 6h → coord looked and this PR really is young. Every
    // rendered surface must be what shipped before F3 — badge text, badge
    // title, inline reason — so only the unknown case moved.
    hookData.current.prs = [deferredPr(60 * 60)];

    render(<MergePipeline />);

    const badge = document.querySelector(
      '[data-status-kind="conflict-deferred"]'
    );
    expect(badge?.getAttribute("data-dwell-evidence")).toBe("measured");
    expect(badge?.textContent).toBe("Conflict (resolve at merge)");
    expect(badge?.className).not.toContain("border-dashed");
    expect(badge?.getAttribute("title")).toBe(
      "Conflict (resolve at merge) — conflict — resolve at merge " +
        "(repo CI ~2h, deep in queue)"
    );
    // Expand it — `RowDetail` renders only when open, so asserting the note's
    // absence on a collapsed row would pass even if it were unconditional.
    fireEvent.click(screen.getByText(/Conflict \(resolve at merge\)/));
    expect(screen.queryByTestId("unknown-dwell-note")).not.toBeInTheDocument();
  });

  it("the two rows differ ONLY by the marker — same label, same inline reason", () => {
    hookData.current.prs = [
      deferredPr(null),
      pr({
        pr_number: 762,
        branch: "feat/other",
        repo: "qontinui/qontinui-runner",
        merge_state_status: "DIRTY",
        mergeable: null,
        conflict_age_secs: 60 * 60,
      }),
    ];

    render(<MergePipeline />);

    const reasons = screen
      .getAllByTestId("row-reason")
      .map((n) => n.textContent);
    expect(new Set(reasons).size).toBe(1); // identical copy...
    const evidence = Array.from(
      document.querySelectorAll("[data-dwell-evidence]")
    ).map((n) => n.getAttribute("data-dwell-evidence"));
    expect(evidence.sort()).toEqual(["measured", "unknown"]); // ...one bit apart
  });

  it("spells the marker out in the expanded detail, muted rather than alarming", () => {
    hookData.current.prs = [deferredPr(null)];

    render(<MergePipeline />);
    fireEvent.click(screen.getByText(/Conflict \(resolve at merge\)/));

    const note = screen.getByTestId("unknown-dwell-note");
    expect(note).toHaveTextContent(UNKNOWN_DWELL_NOTE);
    expect(note.className).toContain("text-muted-foreground");
    expect(note.className).not.toContain("text-red-");
  });

  it("does not promote an unmeasurable row into the needs-attention tab", () => {
    hookData.current.prs = [deferredPr(null)];

    render(<MergePipeline />);

    // The health strip's author counter ignores it entirely...
    expect(screen.queryByText(/needs attention/)).not.toBeInTheDocument();
    // ...but the operator IS told how much of the amber is unmeasured.
    expect(screen.getByTestId("pipeline-health")).toHaveTextContent(
      "1 waiting PR of unknown age"
    );
    expect(screen.getByTestId("pipeline-health")).toHaveAttribute(
      "data-health-level",
      "green"
    );
  });

  // --------------------------------------------------------------------------
  // Merged tab
  // --------------------------------------------------------------------------

  const mergedPr = (n: number, minutesAgo: number, sha: string) =>
    pr({
      pr_number: n,
      branch: `b-${n}`,
      pr_state: "closed", // coord ff-land shape
      merge_commit_sha: sha,
      merged_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });

  it("lists merged PRs newest-first with their merge time", () => {
    hookData.current.prs = [
      mergedPr(1, 600, "aaaaaaa1111"),
      mergedPr(2, 5, "bbbbbbb2222"),
      pr({ pr_number: 3, branch: "b-open" }),
    ];

    render(<MergePipeline />);

    // All PRs carries the landed rows too (see the ordering test below).
    expect(screen.getAllByTestId("pipeline-row")).toHaveLength(3);

    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(2);
    // Most recent merge on top.
    expect(rows[0]).toHaveTextContent("qontinui-web#2");
    expect(rows[1]).toHaveTextContent("qontinui-web#1");
    // Merge time, relative in the row and absolute on hover.
    expect(within(rows[0]).getByTestId("row-time")).toHaveTextContent(
      "merged 5m ago"
    );
    expect(
      within(rows[1]).getByTestId("row-time").getAttribute("title")
    ).toMatch(/^Merged /);
  });

  it("says so instead of inventing a time when coord reports no merged_at", () => {
    hookData.current.prs = [pr({ pr_state: "merged" })];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));

    const time = screen.getByTestId("row-time");
    expect(time).toHaveTextContent("merged");
    expect(time).not.toHaveTextContent(/ago/);
    expect(time.getAttribute("title")).toContain("did not report a merge time");
  });

  it("has its own empty state naming the lookback window", () => {
    hookData.current.prs = [pr()];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));

    expect(screen.getByTestId("pipeline-empty")).toHaveTextContent(
      `Nothing merged in the last ${MERGED_LOOKBACK_HOURS} hours.`
    );
  });

  // --------------------------------------------------------------------------
  // "How it landed" — the ff-land explainer in the expanded detail
  // --------------------------------------------------------------------------

  it("explains the closed-not-merged mechanic for a coord ff-land", () => {
    hookData.current.prs = [
      pr({
        pr_number: 7,
        branch: "b-7",
        pr_state: "closed", // coord ff-land closes with merged=false
        merge_commit_sha: "deadbeef1234",
        merged_at: new Date(Date.now() - 60_000).toISOString(),
        close_cause: "commits_landed_via_other_pr",
      }),
    ];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    fireEvent.click(screen.getByText("qontinui-web#7"));

    const detail = screen.getByTestId("landed-detail");
    expect(detail).toHaveTextContent("How it landed");
    expect(detail).toHaveTextContent(/Landed on main by coord/);
    const link = screen.getByTestId("landed-commit-link");
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-web/commit/deadbeef1234"
    );
    expect(link).toHaveTextContent("deadbee");
    expect(screen.getByTestId("ff-land-note")).toHaveTextContent(
      /GitHub shows this PR/
    );
  });

  it("omits the closed-not-merged caveat for a normal GitHub merge", () => {
    hookData.current.prs = [
      pr({
        pr_number: 8,
        branch: "b-8",
        pr_state: "merged",
        merge_commit_sha: "cafe00011122",
        merged_at: new Date(Date.now() - 60_000).toISOString(),
        close_cause: "merged",
      }),
    ];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    fireEvent.click(screen.getByText("qontinui-web#8"));

    expect(screen.getByTestId("landed-detail")).toHaveTextContent(
      /Merged into main/
    );
    expect(screen.queryByTestId("ff-land-note")).toBeNull();
  });

  it("shows the landed commit without a caveat when coord omits close_cause", () => {
    hookData.current.prs = [
      pr({
        pr_number: 9,
        branch: "b-9",
        pr_state: "closed",
        merge_commit_sha: "0ff1ce123456",
        merged_at: new Date(Date.now() - 60_000).toISOString(),
        // close_cause absent — a coord deploy predating the projection
      }),
    ];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    fireEvent.click(screen.getByText("qontinui-web#9"));

    expect(screen.getByTestId("landed-commit-link")).toHaveTextContent(
      "0ff1ce1"
    );
    expect(screen.queryByTestId("ff-land-note")).toBeNull();
  });

  // --------------------------------------------------------------------------
  // The merged read is expensive — it must stay off the 2s hot poll
  // --------------------------------------------------------------------------

  it("asks for merged rows ONLY on the tabs that show lands", () => {
    hookData.current.prs = [pr()];
    hookCalls.length = 0;

    render(<MergePipeline />);
    // All PRs lists landed rows alongside open ones.
    expect(hookCalls.length).toBeGreaterThan(0);
    expect(hookCalls.every((c) => c.includeMerged === true)).toBe(true);

    // The opening tab shows when each repository last landed something.
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    expect(hookCalls.at(-1)?.includeMerged).toBe(true);

    // A tab that shows no lands must switch the costly read back off —
    // otherwise it keeps running for the rest of the session.
    fireEvent.click(screen.getByTestId("pipeline-filter-train"));
    expect(hookCalls.at(-1)?.includeMerged).toBe(false);
    fireEvent.click(screen.getByTestId("pipeline-filter-in-flight"));
    expect(hookCalls.at(-1)?.includeMerged).toBe(true);

    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    expect(hookCalls.at(-1)?.includeMerged).toBe(true);

    fireEvent.click(screen.getByTestId("pipeline-filter-all"));
    expect(hookCalls.at(-1)?.includeMerged).toBe(true);
  });

  it("says the merge history is incomplete when the merged read failed", () => {
    // The 2026-09-19 shape: the merged read timed out at the proxy, so the only
    // landed rows held are the open list's `landed-open` ones — no merged_at.
    hookData.current.prs = [
      pr({
        pr_number: 55,
        branch: "b-phantom",
        merge_status: "landed-open",
      }),
    ];
    hookData.current.mergedPrs = null;
    hookData.current.mergedError = "HTTP 504";

    render(<MergePipeline />);

    // All PRs and Merged both list landed rows, so both must say so.
    const allNotice = screen.getByTestId("merged-read-failed");
    expect(allNotice).toHaveTextContent("could not be loaded (HTTP 504)");
    expect(allNotice).toHaveTextContent(/merge times are unknown/);

    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    expect(screen.getByTestId("merged-read-failed")).toBeInTheDocument();
    // The dateless row is still shown — it IS landed — just not as the whole.
    expect(screen.getAllByTestId("pipeline-row")).toHaveLength(1);

    // Tabs that list no landed PRs are not the place to say it.
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    expect(screen.queryByTestId("merged-read-failed")).toBeNull();
    fireEvent.click(screen.getByTestId("pipeline-filter-in-flight"));
    expect(screen.queryByTestId("merged-read-failed")).toBeNull();
  });

  it("says the history is stale, not incomplete, when last-good rows are kept", () => {
    // A later read failed but the last good one is held: those rows HAVE merge
    // times and include PRs that already closed, so the notice must not claim
    // the times are unknown. It is stale, and that is all it can truthfully say.
    hookData.current.prs = [pr()];
    hookData.current.mergedPrs = [
      pr({
        pr_number: 9,
        branch: "b-9",
        pr_state: "closed",
        merge_commit_sha: "abc1234",
        merged_at: new Date(Date.now() - 600_000).toISOString(),
      }),
    ];
    hookData.current.mergedError = "HTTP 504";

    render(<MergePipeline />);

    const notice = screen.getByTestId("merged-read-failed");
    expect(notice).toHaveTextContent("could not be refreshed (HTTP 504)");
    expect(notice).toHaveTextContent(/may be out of date/);
    expect(notice).not.toHaveTextContent(/unknown/);
    expect(notice).not.toHaveTextContent(/missing/);
  });

  it("says the merge history is loading until the first merged read lands", () => {
    // Until then the only landed rows held are the dateless `landed-open` ones.
    hookData.current.prs = [pr()];
    hookData.current.mergedPrs = null;
    hookData.current.mergedError = null;

    render(<MergePipeline />);

    expect(screen.getByTestId("merged-read-loading")).toHaveTextContent(
      "Loading merge history"
    );
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    expect(screen.getByTestId("merged-read-loading")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    expect(screen.queryByTestId("merged-read-loading")).toBeNull();
  });

  it("drops the loading line once merged rows exist, or the read failed", () => {
    hookData.current.prs = [pr()];
    hookData.current.mergedPrs = [];
    render(<MergePipeline />);
    expect(screen.queryByTestId("merged-read-loading")).toBeNull();
  });

  it("shows no incompleteness notice when the merged read is healthy", () => {
    hookData.current.prs = [pr()];
    hookData.current.mergedError = null;

    render(<MergePipeline />);

    expect(screen.queryByTestId("merged-read-failed")).toBeNull();
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    expect(screen.queryByTestId("merged-read-failed")).toBeNull();
  });

  it("says the PR list is stale when a refresh fails after a good read", () => {
    // A failed hot read keeps the last good rows. Without the notice the page
    // passes for current; it must say the rows may be out of date, on every
    // tab, because every tab (Train included) is built from this list.
    hookData.current.prs = [pr()];
    hookData.current.prsLoaded = true;
    hookData.current.prsError = "HTTP 504";

    render(<MergePipeline />);

    const notice = screen.getByTestId("prs-read-failed");
    expect(notice).toHaveTextContent("could not be refreshed (HTTP 504)");
    expect(notice).toHaveTextContent(/may be out of date/);
    for (const tab of ["attention", "in-flight", "merged", "train"]) {
      fireEvent.click(screen.getByTestId(`pipeline-filter-${tab}`));
      expect(screen.getByTestId("prs-read-failed")).toBeInTheDocument();
    }
  });

  it("says the pipeline is unknown, not empty, when no PR read has succeeded", () => {
    hookData.current.prs = [];
    hookData.current.prsLoaded = false;
    hookData.current.prsError = "HTTP 504";

    render(<MergePipeline />);

    const notice = screen.getByTestId("prs-read-failed");
    expect(notice).toHaveTextContent("could not be loaded (HTTP 504)");
    expect(notice).toHaveTextContent(/unknown, not empty/);
    expect(notice).not.toHaveTextContent(/may be out of date/);
    // The rest of the page must not contradict it with an empty, healthy
    // pipeline: it stays on its connecting state until a read succeeds.
    expect(screen.queryByTestId("pipeline-empty")).toBeNull();
    expect(screen.getByText("Connecting…")).toBeInTheDocument();
    // ...nor with counts of rows nobody fetched.
    expect(screen.getByTestId("pipeline-filter-in-flight")).toHaveTextContent(
      "–"
    );
    expect(
      screen.getByTestId("pipeline-filter-in-flight")
    ).not.toHaveTextContent("0");
    expect(screen.getByTestId("pipeline-filter-attention")).toHaveTextContent(
      "–"
    );
    expect(screen.queryByTestId("merge-by-repo")).toBeNull();
  });

  it("shows no PR-read notice when the last read succeeded", () => {
    hookData.current.prs = [pr()];

    render(<MergePipeline />);

    expect(screen.queryByTestId("prs-read-failed")).toBeNull();
  });

  it("renders an unparseable opened_at as unknown, never as 'opened never'", () => {
    hookData.current.prs = [
      pr({ pr_number: 5, branch: "b-bad", opened_at: "not-a-date" }),
    ];

    render(<MergePipeline />);

    const time = screen.getByTestId("row-time");
    expect(time).toHaveTextContent("opened ?");
    expect(time).not.toHaveTextContent(/never/);
  });

  it("orders All PRs by time OPENED across status bands, merged rows included", () => {
    const at = (minutesAgo: number) =>
      new Date(Date.now() - minutesAgo * 60_000).toISOString();
    hookData.current.prs = [
      // Opened OLDEST but re-hydrated most recently, and the triage sort would
      // rank it FIRST (conflict band): a list ordered by refresh stamp puts
      // it on top, one ordered by open time puts it last.
      pr({
        pr_number: 1,
        branch: "b-conflict",
        opened_at: at(5000),
        last_refreshed_at: at(1),
      }),
      pr({
        pr_number: 2,
        branch: "b-ready",
        opened_at: at(30),
        last_refreshed_at: at(900),
      }),
      // Landed most recently but opened in the middle; triage ranks it LAST.
      {
        ...mergedPr(3, 1, "aaaaaaa1111"),
        opened_at: at(300),
      },
      // Opened by coord's projection on no PR at all: unknown, sinks last.
      pr({ pr_number: 4, branch: "b-unknown", last_refreshed_at: at(0) }),
    ];
    hookData.current.proposals = [
      proposal({
        proposal_id: "pc",
        status: "conflict",
        updated_at: at(300),
        repos: [
          {
            repo: "qontinui/qontinui-web",
            branch: "b-conflict",
            head_sha: "abc123",
            ci_run_url: null,
          },
        ],
      }),
    ];

    render(<MergePipeline />);

    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent("qontinui-web#2");
    expect(rows[1]).toHaveTextContent("qontinui-web#3");
    expect(rows[2]).toHaveTextContent("qontinui-web#1");
    expect(rows[3]).toHaveTextContent("qontinui-web#4");

    // The time cell reports the clock the list is ordered by, or the list
    // would read as unsorted.
    expect(within(rows[0]).getByTestId("row-time")).toHaveTextContent(
      "opened 30m ago"
    );
    expect(within(rows[3]).getByTestId("row-time")).toHaveTextContent(
      "opened ?"
    );
    expect(
      within(rows[3]).getByTestId("row-time").getAttribute("title")
    ).toContain("did not report when this PR was opened");

    // What needs someone is read by how long it has been open.
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    const attention = screen.getAllByTestId("pipeline-row");
    expect(attention[0]).toHaveTextContent("qontinui-web#1");
    expect(within(attention[0]).getByTestId("row-time")).toHaveTextContent(
      /opened/
    );
  });

  it("labels the Merged tab from coord's cheap count before the tab is opened", () => {
    hookData.current.prs = [pr()];
    // The expensive rows read has not run — but the hot poll's cheap count has.
    hookData.current.mergedPrs = null;
    hookData.current.mergedCount = 7;

    render(<MergePipeline />);

    expect(screen.getByTestId("pipeline-filter-merged")).toHaveTextContent(
      /Merged\s*7/
    );
    expect(screen.getByTestId("pipeline-filter-merged")).not.toHaveTextContent(
      "–"
    );
  });

  it("shows a dash, not '0', when coord cannot answer the merged count", () => {
    hookData.current.prs = [pr()];
    hookData.current.mergedPrs = null;
    hookData.current.mergedCount = null;

    render(<MergePipeline />);

    // "0" here would assert an unknown as a fact — nothing has been counted.
    expect(screen.getByTestId("pipeline-filter-merged")).toHaveTextContent("–");
    expect(screen.getByTestId("pipeline-filter-merged")).not.toHaveTextContent(
      /Merged\s*0/
    );
  });

  it("prefers the fetched rows over the count once the tab is open", () => {
    hookData.current.prs = [pr()];
    hookData.current.mergedPrs = [mergedPr(1, 5, "aaaaaaa1111")];
    // A stale count from an earlier poll must not outrank what we now hold.
    hookData.current.mergedCount = 7;

    render(<MergePipeline />);

    expect(screen.getByTestId("pipeline-filter-merged")).toHaveTextContent(
      /Merged\s*1/
    );
  });

  // --------------------------------------------------------------------------
  // Phantom-open ff-lands: in BOTH lists at once
  // --------------------------------------------------------------------------

  it("renders a landed PR once, as merged, when the open poll still has it", () => {
    // coord's ff-land pushes a rebased sha, so GitHub never auto-closes the
    // PR: the open poll still reports it `open` while the merged read reports
    // it landed. The merged row is the truthful one.
    const phantom = {
      pr_number: 55,
      branch: "feat/phantom",
      repo: "qontinui/qontinui-web",
    };
    hookData.current.prs = [pr({ ...phantom, pr_state: "open" })];
    hookData.current.mergedPrs = [
      pr({
        ...phantom,
        pr_state: "open",
        merge_commit_sha: "ccccccc3333",
        merged_at: new Date(Date.now() - 60_000).toISOString(),
        opened_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      }),
    ];

    render(<MergePipeline />);

    // Listed exactly once on All PRs — as the landed row, not also as live
    // work — and counted exactly once in the merged tab.
    const allRows = screen.getAllByTestId("pipeline-row");
    expect(allRows).toHaveLength(1);
    expect(allRows[0]).toHaveTextContent(/merged/i);
    // The time cell is the clock the tab is ordered by, and a landed row's is
    // still its OPEN time, not its merge time.
    expect(within(allRows[0]).getByTestId("row-time")).toHaveTextContent(
      "opened 3h ago"
    );
    expect(
      within(allRows[0]).getByTestId("row-time").getAttribute("title")
    ).toMatch(/^Opened /);
    expect(screen.getByTestId("pipeline-filter-merged")).toHaveTextContent(
      /Merged\s*1/
    );

    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("qontinui-web#55");
  });

  it("REGRESSION: renders it once when the MERGED read itself carries both copies", () => {
    // Operator-reported 2026-09-20: `qontinui-runner#1538` and
    // `qontinui-coord#2258` each rendered TWICE in the Merged tab — once as
    // "landed on main by coord — GitHub has not closed the PR yet" and once as
    // "landed on main as <sha>".
    //
    // The test above models the duplicate as one row in `prs` and one in
    // `mergedPrs`, which the open-vs-merged filter catches. That is NOT the
    // shape coord actually serves. `?include_merged=` returns the open/draft
    // list WITH the recently-landed rows appended, and `useMergePipelineData`
    // keeps everything `isMergedPr` accepts from that ONE response — which is
    // both copies of an ff-landed PR: the phantom-open row (merge_status
    // `landed-open`, no sha) and its landed twin (sha + merged_at).
    //
    // So both duplicates arrive inside `mergedPrs`, where the filter never
    // looked: it only ever subtracts `merged` from `open`. Two PrRows sharing
    // one `singleKey` then become two rows sharing one React key.
    const phantom = {
      pr_number: 1538,
      branch: "agent/eb2155ed4152-01a0a0a33785/stale-mirror-sha",
      repo: "qontinui/qontinui-runner",
    };
    hookData.current.prs = [pr({ ...phantom, pr_state: "open" })];
    hookData.current.mergedPrs = [
      // The phantom-open half of coord's response.
      pr({ ...phantom, pr_state: "open", merge_status: "landed-open" }),
      // The landed half of the SAME response, for the SAME PR.
      pr({
        ...phantom,
        pr_state: "open",
        merge_commit_sha: "d73f3c4aaaa",
        merged_at: new Date(Date.now() - 3_600_000).toISOString(),
      }),
    ];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));

    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(1);

    // And the SURVIVOR must be the truthful one. Keeping the phantom-open copy
    // would render a row that knows neither the land sha nor the land time —
    // strictly less than coord reported, on a tab whose whole purpose is the
    // landing record.
    expect(rows[0]).toHaveTextContent("d73f3c4");
    expect(rows[0]).not.toHaveTextContent(/GitHub has not closed/);
  });

  it("keeps the landed-open row when that is the ONLY copy coord served", () => {
    // The dedup must PREFER the sha-bearing row, not REQUIRE one. Before
    // coord's straggler sweep catches up, `landed-open` may be all there is,
    // and dropping it would hide a real landing from the tab that records
    // landings.
    hookData.current.prs = [];
    hookData.current.mergedPrs = [
      pr({
        pr_number: 77,
        branch: "feat/only-phantom",
        repo: "qontinui/qontinui-web",
        pr_state: "open",
        merge_status: "landed-open",
      }),
    ];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));

    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent(/GitHub has not closed/);
  });

  // --------------------------------------------------------------------------
  // The Train tab. Unlike every other tab it is NOT a filter over the PR rows
  // — it swaps in a row-per-REPO view of the merge train itself. These cover
  // the integration seam (tab order, the swap, the health read's gating);
  // the derivation is covered in trainActivity.test.ts and the presentation in
  // MergeTrainActivity.test.tsx.
  // --------------------------------------------------------------------------

  it("offers the Train tab immediately after Merged", () => {
    render(<MergePipeline />);
    const tabs = screen
      .getAllByTestId(/^pipeline-filter-/)
      .map((el) => el.dataset.testid ?? el.getAttribute("data-testid"));
    expect(tabs).toEqual([
      "pipeline-filter-attention",
      "pipeline-filter-all",
      "pipeline-filter-in-flight",
      "pipeline-filter-merged",
      "pipeline-filter-train",
    ]);
  });

  it("swaps the PR list for the per-repo train view", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "landing" })];

    render(<MergePipeline />);
    expect(screen.getAllByTestId("pipeline-row").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId("pipeline-filter-train"));

    expect(screen.getByTestId("merge-train-activity")).toBeInTheDocument();
    // The per-PR rows are gone — this tab is a different question.
    expect(screen.queryByTestId("pipeline-row")).not.toBeInTheDocument();
    const row = screen.getByTestId("train-row-qontinui/qontinui-web");
    expect(row).toHaveAttribute("data-activity", "landing");
  });

  it("counts repos the train is working, not PRs", () => {
    // Two PRs, one repo, one in-flight proposal ⇒ the Train tab reads 1.
    hookData.current.prs = [pr({ pr_number: 1 }), pr({ pr_number: 2 })];
    hookData.current.proposals = [proposal({ status: "landing" })];

    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-filter-train")).toHaveTextContent(
      /Train\s*1/
    );
  });

  it("only reads coord health while the Train tab is open", () => {
    // The health read scales with the ready-unmerged backlog, and every
    // dashboard request is coord work, so it must not ride along on the other
    // tabs.
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ last_merged_at: new Date().toISOString() }),
    });

    render(<MergePipeline />);
    const healthCalls = () =>
      fetchMock.mock.calls.filter((c) =>
        String(c[0]).includes("/pr-merge/health")
      ).length;
    expect(healthCalls()).toBe(0);

    fireEvent.click(screen.getByTestId("pipeline-filter-train"));
    expect(healthCalls()).toBeGreaterThan(0);
  });

  it("honours the ?tab=train&repo=… deep link from /admin/coord/ci", async () => {
    // Plan `2026-10-04-ci-dashboard-in-the-dev-ops-console` D2: the CI
    // page's repo rows link here for train blockers rather than rebuild them.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];
    const before = window.location.href;
    window.history.pushState(
      {},
      "",
      "/admin/coord/pipeline?tab=train&repo=qontinui%2Fqontinui-web"
    );
    try {
      render(<MergePipeline />);
      // The Train view replaces the PR list — its row is the active-tab proof.
      await waitFor(() =>
        expect(
          screen.getByTestId("train-row-qontinui/qontinui-web")
        ).toBeInTheDocument()
      );
      expect(screen.getByTestId("pipeline-search")).toHaveValue(
        "qontinui/qontinui-web"
      );
    } finally {
      window.history.pushState({}, "", before);
    }
  });

  it("still renders the train view when the health read is unavailable", async () => {
    // coord deploy predating /pr-merge/health, or a transient outage.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];

    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-train"));

    await waitFor(() =>
      expect(screen.getByTestId("train-health-missing")).toBeInTheDocument()
    );
    // Per-repo activity is still derived from the queue.
    expect(
      screen.getByTestId("train-row-qontinui/qontinui-web")
    ).toHaveAttribute("data-activity", "awaiting-ci");
  });

  // Hold control (plan 2026-10-04-coord-pr-hold-without-github-drafts,
  // Phase 4). It replaced the draft toggle and lives in the expanded detail.
  describe("hold control", () => {
    it("offers Hold on an open, unheld PR", () => {
      hookData.current.prs = [pr({ pr_number: 901, hold: null })];

      render(<MergePipeline />);
      fireEvent.click(screen.getByText("qontinui-web#901"));

      expect(screen.getByTestId("pr-hold-place")).toBeInTheDocument();
      expect(screen.queryByTestId("pr-hold-release")).not.toBeInTheDocument();
    });

    it("confirms the release-to-train consequence before releasing", async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
      hookData.current.prs = [
        pr({
          pr_number: 900,
          hold: {
            held_by: "operator:0b6a1c2e-0000-4000-8000-000000000000",
            reason: "waiting on a migration",
            kind: "manual",
            since: "2026-10-16T12:00:00Z",
          },
        }),
      ];

      render(<MergePipeline />);
      fireEvent.click(screen.getByText("qontinui-web#900"));

      // Clicking the button must NOT fire the mutation directly — it opens a
      // confirm whose copy names the auto-land consequence.
      fireEvent.click(screen.getByTestId("pr-hold-release"));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(
        screen.getByText(/Release the hold on #900\?/)
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /coord\s+lands it automatically once nothing else blocks it/i
        )
      ).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("pr-hold-release-confirm"));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const [url, init] = fetchMock.mock.calls[0] as [
        string,
        { method: string; body: string },
      ];
      expect(url).toContain("/prs/qontinui/qontinui-web/900/hold");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({ held: false });
    });
  });
});

/**
 * Gate decisions header — decisions vs evaluations (plan
 * 2026-08-20-predicate-eval-surface-counts-evals-not-decisions Phase 2).
 *
 * Coord's engine appends one `predicate_eval` audit row per scheduler tick, so
 * the raw row count is an EVALUATION count. The badge used to render it as the
 * decision count (measured 2026-08-20: it read 1899 where the true answer was
 * 8). `total_blocks` is now distinct PRs; `total_evals` carries the raw volume
 * and must stay VISIBLE rather than being silently dropped.
 *
 * **Where this lives after the 2026-09-19 redesign.** `gate-decisions` is no
 * longer a page-level section below the live PR list — it is inside the
 * `Coord internals` disclosure, and holds only the decisions whose PR is NOT
 * in the list (a decision about a listed PR renders inside that PR's row
 * instead). The COUNTS did not move with the rows: they are tenant-wide, and
 * they stay here with the paragraph that qualifies them, because the health
 * strip's `gate holds N` badge has room for a number and a tooltip but not for
 * the sentence saying what the number is not.
 *
 * Every assertion below is unchanged. What changed is that the panel has to be
 * opened first — `CollapsiblePanel` unmounts its children, which is the whole
 * reason a closed disclosure costs nothing — so `beforeEach` sets the panel's
 * persisted preference to open rather than each test clicking it.
 */
function gateBlock(
  overrides: Partial<BlastRadiusBlock> = {}
): BlastRadiusBlock {
  return {
    repo: "qontinui/qontinui-coord",
    pr_number: 1516,
    tenant_id: "t-1",
    removed_export_name: "SUBCLASS_ORPHAN",
    file: "crates/coord/src/worktree_observer.rs",
    referenced_by: [{ file: "crates/coord/src/worktree_metrics.rs", line: 68 }],
    evaluation_latency_secs: 0.2,
    at: new Date().toISOString(),
    block_reason_code: "removes-referenced-export",
    ...overrides,
  };
}

describe("MergePipeline gate-decisions counting", () => {
  beforeEach(() => {
    window.localStorage.clear();
    // `Coord internals` is collapsed by default and unmounts its children, so
    // these assertions need it open. Done through the panel's own persisted
    // preference (`storageKey`) rather than a click, so what is under test
    // stays the counting contract rather than the disclosure's mechanics.
    window.localStorage.setItem("fleet:coord-internals", "1");
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      mergedCount: null,
      gateBlocks: [gateBlock()],
      gateTotalBlocks: 8,
      gateTotalEvals: 1899,
      error: null,
    };
  });

  it("labels the total as DECISIONS and shows the eval count alongside it", () => {
    render(<MergePipeline />);
    const section = screen.getByTestId("gate-decisions");
    const decisions = section.querySelector("[data-gate-total-blocks]");
    expect(decisions).not.toBeNull();
    expect(decisions?.getAttribute("data-gate-total-blocks")).toBe("8");
    expect(decisions?.textContent).toContain("8");
    expect(decisions?.textContent).toContain("decisions");

    // The raw audit volume is NOT dropped — it rides as its own chip.
    const evals = section.querySelector("[data-gate-total-evals]");
    expect(evals).not.toBeNull();
    expect(evals?.getAttribute("data-gate-total-evals")).toBe("1899");
    expect(evals?.textContent).toContain("1899 evals");
    // …and it is never mistaken for the decision count.
    expect(evals).not.toBe(decisions);
  });

  it("singularises a lone decision", () => {
    hookData.current.gateTotalBlocks = 1;
    hookData.current.gateTotalEvals = 547;
    render(<MergePipeline />);
    const decisions = screen
      .getByTestId("gate-decisions")
      .querySelector("[data-gate-total-blocks]");
    expect(decisions?.textContent).toContain("1 decision");
    expect(decisions?.textContent).not.toContain("decisions");
  });

  it("claims NOTHING about provenance when coord did not report total_evals", () => {
    // The degraded arm the optional-tolerant types exist to survive: coord's
    // pre-Phase-2 handler computes `total_blocks` as a raw COUNT(*) over
    // `coord.pr_events`, so the number IS the 1899 audit-row count. Calling it
    // "1899 decisions" would be an asserted falsehood — strictly worse than
    // the bare, ambiguous number this replaced.
    hookData.current.gateTotalEvals = null;
    render(<MergePipeline />);
    const section = screen.getByTestId("gate-decisions");
    expect(section.querySelector("[data-gate-total-evals]")).toBeNull();

    // The count still renders — silence about provenance is not silence about
    // the number.
    const decisions = section.querySelector("[data-gate-total-blocks]");
    expect(decisions).not.toBeNull();
    expect(decisions?.textContent?.trim()).toBe("8");
    // …but WITHOUT the noun that would assert what it counts.
    expect(decisions?.textContent).not.toContain("decision");
    // …and the tooltip says the provenance is unknown rather than asserting it.
    expect(decisions?.getAttribute("data-gate-count-provenance")).toBe(
      "unknown"
    );
    const title = decisions?.getAttribute("title") ?? "";
    expect(title).toContain("has not reported whether");
    expect(title).not.toContain("Distinct PRs");
  });

  it("asserts the decisions provenance ONLY once coord reports total_evals", () => {
    render(<MergePipeline />);
    const decisions = screen
      .getByTestId("gate-decisions")
      .querySelector("[data-gate-total-blocks]");
    expect(decisions?.getAttribute("data-gate-count-provenance")).toBe(
      "decisions"
    );
    expect(decisions?.getAttribute("title")).toContain("Distinct PRs");
  });

  it("never derives the total from the (limit-capped) blocks array", () => {
    // A distinct-PR count taken from `blocks` would present a lower bound as a
    // total — the same defect class, inverted. The badge must show coord's
    // number, not the page's row count.
    hookData.current.gateBlocks = [gateBlock()];
    hookData.current.gateTotalBlocks = 8;
    hookData.current.gateTotalEvals = 1899;
    render(<MergePipeline />);
    const decisions = screen
      .getByTestId("gate-decisions")
      .querySelector("[data-gate-total-blocks]");
    expect(decisions?.getAttribute("data-gate-total-blocks")).toBe("8");
    expect(decisions?.textContent).not.toContain("1 decision");
  });

  it("omits the evals chip when it adds nothing (evals === decisions)", () => {
    hookData.current.gateTotalBlocks = 8;
    hookData.current.gateTotalEvals = 8;
    render(<MergePipeline />);
    expect(
      screen
        .getByTestId("gate-decisions")
        .querySelector("[data-gate-total-evals]")
    ).toBeNull();
  });

  /**
   * What the list IS. Coord's Phase 2 returns the newest row per PR, so the
   * population became "PRs the gate has held inside the retention window" —
   * a PR unblocked weeks ago still appears, carrying its own timestamp. That
   * a row is an audit record and not a live "still held" claim was already
   * true of the pre-Phase-2 raw-row list, so the note must NOT be gated on
   * `total_evals` the way the decision/eval nouns are: an operator reading
   * against an older coord needs it just as much.
   */
  it("says a listed PR is not necessarily still held", () => {
    render(<MergePipeline />);
    const section = screen.getByTestId("gate-decisions");
    expect(section.textContent).toContain("not necessarily");
    expect(section.textContent).toContain("still held");
  });

  it("says so against a pre-Phase-2 coord too", () => {
    hookData.current.gateTotalBlocks = 1899;
    hookData.current.gateTotalEvals = null;
    render(<MergePipeline />);
    const section = screen.getByTestId("gate-decisions");
    // Provenance is unknown here — the noun is withheld…
    expect(
      section
        .querySelector("[data-gate-count-provenance]")
        ?.getAttribute("data-gate-count-provenance")
    ).toBe("unknown");
    // …but what the rows ARE does not depend on which coord answered.
    expect(section.textContent).toContain("not necessarily");
    expect(section.textContent).toContain("still held");
  });
});

// ---------------------------------------------------------------------------
// Candidate-CI churn on the health strip (plan
// 2026-07-27-coord-green-candidates-discarded-always-zero, F3). The badge is
// ALWAYS on the strip: measured, measured-with-unknowns, or "unknown". It is
// never omitted, because on a page about waste an absent number reads as "no
// waste". Text is asserted exactly.
// ---------------------------------------------------------------------------
describe("MergePipeline green-CI-discarded badge", () => {
  const COORD = "qontinui/qontinui-coord";
  const RUNNER = "qontinui/qontinui-runner";
  const measured: MergeEconomics = {
    green_candidates_discarded: 15,
    base_mismatch_discards: 13,
    candidate_ci_minutes_per_land: 47.4,
    green_candidates_discarded_basis: "green candidates discarded in 24h",
  };
  const unknown: MergeEconomics = {
    green_candidates_discarded: null,
    coverage_note: "no candidate CI observed in window",
  };

  beforeEach(() => {
    window.localStorage.setItem("fleet:coord-internals", "1");
    hookData.current = { ...hookData.current, economicsByRepo: {} };
  });

  it("measured: the summed count, red-toned because there IS waste", () => {
    hookData.current.economicsByRepo = {
      [COORD]: measured,
      "qontinui/qontinui-web": { green_candidates_discarded: 3 },
    };
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-green-discarded");
    expect(badge).toHaveTextContent(/^green CI discarded 18$/);
    expect(badge).toHaveAttribute("title", "green candidates discarded in 24h");
    expect(badge.className).toContain("text-red-200");
    expect(
      within(screen.getByTestId("pipeline-system-counts")).getByTestId(
        "pipeline-green-discarded"
      )
    ).toBeInTheDocument();
  });

  it("partially unknown: sums the measured repos and names the unknown count", () => {
    hookData.current.economicsByRepo = { [COORD]: measured, [RUNNER]: unknown };
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-green-discarded");
    // 15 — the null repo contributes nothing, not a zero.
    expect(badge).toHaveTextContent(
      /^green CI discarded 15 \(1 repo unknown\)$/
    );
    expect(badge).toHaveAttribute(
      "title",
      "green candidates discarded in 24h; no candidate CI observed in window"
    );
  });

  it("all unknown: reads 'unknown', muted, and is still shown", () => {
    hookData.current.economicsByRepo = { [RUNNER]: unknown };
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-green-discarded");
    expect(badge).toHaveTextContent(/^green CI discarded unknown$/);
    expect(badge).not.toHaveTextContent("0");
    expect(badge.className).not.toContain("text-red-200");
    expect(badge).toHaveAttribute(
      "title",
      "no candidate CI observed in window"
    );
  });

  it("economics read failed entirely (empty map): the unknown form, not 0", () => {
    hookData.current.economicsByRepo = {};
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-green-discarded");
    expect(badge).toHaveTextContent(/^green CI discarded unknown$/);
    expect(badge).toHaveAttribute(
      "title",
      expect.stringContaining("Unknown, not zero")
    );
  });

  it("a measured zero prints 0, without the attention tone", () => {
    hookData.current.economicsByRepo = {
      [COORD]: { green_candidates_discarded: 0 },
    };
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-green-discarded");
    expect(badge).toHaveTextContent(/^green CI discarded 0$/);
    expect(badge.className).not.toContain("text-red-200");
  });

  it("the Train tab carries the SAME fleet reading and the per-repo values", () => {
    hookData.current.prs = [
      pr({ repo: COORD }),
      pr({ repo: RUNNER, pr_number: 2 }),
    ];
    hookData.current.economicsByRepo = { [COORD]: measured, [RUNNER]: unknown };
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-train"));

    expect(screen.getByTestId("train-green-discarded")).toHaveTextContent(
      "15 (1 repo unknown)"
    );
    const coordRow = screen.getByTestId(`train-churn-${COORD}`);
    expect(
      within(coordRow).getByTestId("churn-green-discarded")
    ).toHaveTextContent(/^green discarded 15$/);
    expect(
      within(coordRow).getByTestId("churn-base-move-discards")
    ).toHaveTextContent(/^base-move discards 13$/);
    expect(
      within(coordRow).getByTestId("churn-ci-minutes-per-land")
    ).toHaveTextContent(/^CI min \/ land 47\.4$/);

    const runnerRow = screen.getByTestId(`train-churn-${RUNNER}`);
    const dash = within(runnerRow).getByTestId("churn-green-discarded");
    expect(dash).toHaveTextContent(/^green discarded —$/);
    expect(dash).toHaveAttribute("title", "no candidate CI observed in window");
  });
});

/**
 * Open the single rendered row. `RecordRow` puts its testid on the wrapper and
 * the click target on the `<button>` inside it (R5: the whole line is one
 * button, so expansion is keyboard-reachable) — clicking the wrapper does
 * nothing at all, silently.
 */
function expandRow() {
  const row = screen.getByTestId("pipeline-row");
  fireEvent.click(row.querySelector("button")!);
}

// ---------------------------------------------------------------------------
// The 2026-09-19 redesign: one list, one axis.
//
// The page had grown four per-PR lists in four vocabularies over overlapping
// populations. These assertions pin the rule that collapsed them: a fact about
// a PR is in that PR's row; a fact about all of them is on the health strip;
// what is left over is audit residue behind ONE disclosure.
// ---------------------------------------------------------------------------

describe("MergePipeline gate decisions as row evidence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      mergedCount: null,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 0,
      gateTotalEvals: null,
      error: null,
    };
  });

  /** A gate decision on the PR `pr()` builds, so the two actually join. */
  function blockForDefaultPr(
    overrides: Partial<BlastRadiusBlock> = {}
  ): BlastRadiusBlock {
    return gateBlock({
      repo: "qontinui/qontinui-web",
      pr_number: 761,
      ...overrides,
    });
  }

  it("puts the decision inside the held PR's own row, not in a second list", () => {
    // The join the operator used to do by eye, reading `repo#number` off an
    // audit section below the live list and matching it against the rows.
    hookData.current.prs = [pr()];
    hookData.current.gateBlocks = [blockForDefaultPr()];
    hookData.current.gateTotalBlocks = 1;

    render(<MergePipeline />);
    // Collapsed: the evidence costs nothing until the row is opened.
    expect(screen.queryByTestId("row-gate-decision")).not.toBeInTheDocument();

    expandRow();
    const detail = screen.getByTestId("row-gate-decision");
    expect(detail).toHaveTextContent("removes-referenced-export");
    // The gate's actual evidence, which is what makes the decision actionable.
    expect(detail).toHaveTextContent("SUBCLASS_ORPHAN");
    // The caveat that used to be a footnote under a whole section is now
    // attached to the one decision it is true of.
    expect(detail).toHaveTextContent(/not proof the PR is still held/i);
  });

  it("does not re-state the PR's identity inside its own row", () => {
    // The standalone form must name the PR; the in-row form must not. Saying
    // `qontinui-web#761` inside the row for qontinui-web#761 is exactly the
    // duplication this redesign removes.
    hookData.current.prs = [pr()];
    hookData.current.gateBlocks = [blockForDefaultPr()];

    render(<MergePipeline />);
    expandRow();
    const detail = screen.getByTestId("row-gate-decision");
    expect(detail).not.toHaveTextContent("#761");
  });

  it("attaches nothing to a PR the gate has not decided on", () => {
    hookData.current.prs = [pr()];
    hookData.current.gateBlocks = [
      gateBlock({ repo: "qontinui/qontinui-web", pr_number: 999 }),
    ];

    render(<MergePipeline />);
    expandRow();
    expect(screen.queryByTestId("row-gate-decision")).not.toBeInTheDocument();
  });

  it("keeps a decision whose PR is NOT on the page, as residue", () => {
    // Coord returns the newest decision per PR within its retention window, so
    // rows exist for PRs that are closed or outside the window this page
    // reads. They are not droppable — but they are not live work either, so
    // they go behind the disclosure rather than under the live list.
    hookData.current.prs = [pr()];
    hookData.current.gateBlocks = [
      blockForDefaultPr(),
      gateBlock({ repo: "qontinui/qontinui-coord", pr_number: 4242 }),
    ];
    window.localStorage.setItem("fleet:coord-internals", "1");

    render(<MergePipeline />);
    const section = screen.getByTestId("gate-decisions");
    // The unlisted one is here…
    expect(section).toHaveTextContent("qontinui-coord#4242");
    // …and the one with a row of its own is NOT duplicated into it.
    expect(section).not.toHaveTextContent("#761");
  });

  it("says so when every decision found a row", () => {
    hookData.current.prs = [pr()];
    hookData.current.gateBlocks = [blockForDefaultPr()];
    window.localStorage.setItem("fleet:coord-internals", "1");

    render(<MergePipeline />);
    expect(screen.getByTestId("gate-decisions")).toHaveTextContent(
      /belongs to a PR this page holds/i
    );
  });
});

describe("MergePipeline gate-holds health badge", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("fleet:coord-internals", "1");
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      mergedCount: null,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 3,
      gateTotalEvals: 1899,
      error: null,
    };
  });

  it("shows the gate's count among the merge system's own counts", () => {
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-gate-holds");
    expect(badge).toHaveTextContent("gate holds 3");
    expect(badge.getAttribute("title")).toContain("decisions, not audit rows");
  });

  it("admits unknown provenance rather than asserting 'decisions'", () => {
    hookData.current.gateTotalEvals = null;
    render(<MergePipeline />);
    expect(
      screen.getByTestId("pipeline-gate-holds").getAttribute("title")
    ).toContain("has not reported");
  });

  it("is ABSENT when coord did not answer — never a green '0'", () => {
    // `null` is "not fetched, or the read failed". A badge reading
    // `gate holds 0` on that basis is a false all-clear, which is the whole
    // failure mode the console's absence-is-not-zero rule exists for.
    hookData.current.gateTotalBlocks = null;
    render(<MergePipeline />);
    expect(screen.queryByTestId("pipeline-gate-holds")).not.toBeInTheDocument();
  });

  it("renders a MEASURED zero, because that is a fact", () => {
    hookData.current.gateTotalBlocks = 0;
    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-gate-holds")).toHaveTextContent(
      "gate holds 0"
    );
  });
});

describe("MergePipeline attempt history replaces the raw stream", () => {
  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      mergedCount: null,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 0,
      gateTotalEvals: null,
      error: null,
    };
  });

  it("gives each attempt its own status, age, requeue count and error", () => {
    // What the flat "Merge internals" stream uniquely showed, and what the old
    // history line ("queued, conflict" — no when, no why) did not. A reader
    // chasing "why did this requeue?" had to leave the row for a cross-PR
    // list and find this PR's proposals by eye.
    hookData.current.prs = [pr()];
    hookData.current.proposals = [
      proposal({
        proposal_id: "p-old",
        status: "conflict",
        // A credential-SHAPED fixture, in the shape coord actually emits:
        // `redactSecrets`' own comment names this case — "coord's git-door push
        // path carries an agent JWT via `git -c http.extraHeader='Authorization:
        // Bearer …'`, and that whole command lands in the error text verbatim".
        //
        // It is redacted by the BARE-GITHUB-TOKEN rule (`\bgh[pousr]_[A-Za-z0-9]{16,}`),
        // which runs before the header rules and is keyword-independent — not by
        // the `token=` assignment rule, which an earlier version of this comment
        // credited.
        //
        // NO `token=` PREFIX, and that is load-bearing rather than stylistic.
        // The first spelling of this fixture was `token=ghp_…`, which tripped
        // gitleaks' `generic-api-key` rule in CI (run 35472287799, `leaks found:
        // 1`) — that rule keys on a `token`/`key`/`secret` keyword next to a
        // high-entropy value, and does NOT fire on a bare `ghp_` literal (the
        // dedicated `github-pat` rule wants 36 chars after the prefix; this has
        // 20). Verified against gitleaks 8.30.1 with this repo's own
        // `.gitleaks.toml`: `token=ghp_…` → 1 finding, this string → 0.
        //
        // Deliberately NOT fixed by allowlisting the literal in `.gitleaks.toml`,
        // which is the repo's convention for planted fixtures. An allowlist entry
        // permanently exempts a pattern to keep one test's wording; re-wording the
        // fixture costs nothing and leaves the scanner at full strength.
        error:
          "rebase failed: remote rejected, Authorization: Bearer ghp_0123456789abcdefghij",
        updated_at: new Date(Date.now() - 3_600_000).toISOString(),
      }),
      proposal({
        proposal_id: "p-new",
        status: "awaiting-ci",
        requeue_count: 4,
      }),
    ];

    render(<MergePipeline />);
    expandRow();

    const history = screen.getByTestId("attempt-history");
    expect(history).toHaveTextContent("2 merge attempts");
    const rows = within(history).getAllByTestId("attempt-row");
    expect(rows).toHaveLength(2);
    // BOTH timestamps, per attempt. `created_at` was rendered by the deleted
    // slot ("Attempt started …") and by nothing else on the page — dropping it
    // would make a proposal that has sat queued for six hours while coord
    // re-ticks it indistinguishable from one started a minute ago, because the
    // row's dwell escalation clocks the PrRow rather than the proposal.
    expect(within(history).getAllByTestId("attempt-started")).toHaveLength(2);
    expect(history).toHaveTextContent(/started/);
    expect(history).toHaveTextContent(/updated/);
    expect(history).toHaveTextContent("conflict");
    expect(history).toHaveTextContent("awaiting-ci");
    expect(history).toHaveTextContent("×4");
    // Redacted at the boundary, like every other path a coord error takes to
    // the DOM — an earlier attempt's error is no less of a credential risk,
    // and the flat stream that used to show it is gone.
    expect(history).not.toHaveTextContent("ghp_0123456789abcdefghij");
    expect(history).toHaveTextContent("rebase failed");
  });

  it("keeps the raw cross-PR stream, one disclosure deeper", () => {
    // Deleting a maintainer's escape hatch to tidy a page is not a trade the
    // page gets to make on their behalf. What changed is its RANK: it is no
    // longer a top-level section competing with the live list.
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal()];
    window.localStorage.setItem("fleet:coord-internals", "1");
    window.localStorage.setItem("fleet:raw-proposals", "1");

    render(<MergePipeline />);
    const raw = screen.getByTestId("raw-proposals");
    expect(raw.querySelector("[data-proposal-id='p-1']")).not.toBeNull();
  });

  it("mounts neither residue list while the disclosure is shut", () => {
    // R7's actual mechanism, and the reason the consolidation is free: a
    // closed `CollapsiblePanel` unmounts its children.
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal()];
    hookData.current.gateBlocks = [
      gateBlock({ repo: "qontinui/qontinui-coord", pr_number: 4242 }),
    ];

    render(<MergePipeline />);
    expect(screen.queryByTestId("gate-decisions")).not.toBeInTheDocument();
    expect(screen.queryByTestId("raw-proposals")).not.toBeInTheDocument();
    // …but the signal survives the collapse, on the panel header.
    expect(
      screen.getByTestId("coord-internals-orphan-gates")
    ).toHaveTextContent("1 unlisted");
  });
});

describe("MergePipeline per-repo CI lives on the Train tab", () => {
  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [pr()],
      mergedPrs: null,
      mergedCount: null,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 0,
      gateTotalEvals: null,
      error: null,
    };
  });

  it("is not mounted on the PR tabs — which is the whole R7 fix", () => {
    // As `CiStatusPanel` this sat on the page and owned its stream ABOVE its
    // own `<CollapsiblePanel>`, so every visitor to /admin/coord/pipeline paid
    // a REST seed, a WebSocket and a poll whether or not they opened it. The
    // fix is not a `defaultOpen={false}` — it is that the component is not
    // constructed at all unless the repo view is the one being read.
    render(<MergePipeline />);
    expect(screen.queryByTestId("stub-ci-repo-strip")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("pipeline-filter-in-flight"));
    expect(screen.queryByTestId("stub-ci-repo-strip")).not.toBeInTheDocument();
  });

  it("mounts on the Train tab, above the per-repo rows", () => {
    // Same axis as the rows it sits with — one row per repo — and above them,
    // because "can this repo land anything at all?" precedes "what is its
    // train doing".
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-train"));
    expect(screen.getByTestId("stub-ci-repo-strip")).toBeInTheDocument();
  });

  it("unmounts again when the operator leaves the tab", () => {
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-train"));
    expect(screen.getByTestId("stub-ci-repo-strip")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("pipeline-filter-all"));
    expect(screen.queryByTestId("stub-ci-repo-strip")).not.toBeInTheDocument();
  });
});

describe("MergePipeline gate join across row shapes", () => {
  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      mergedCount: null,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 0,
      gateTotalEvals: null,
      error: null,
    };
  });

  /**
   * A multi-repo change: two PRs on the same branch in two repos, plus the
   * cross-repo proposal that groups them. `buildPipelineRows` emits THREE
   * rows here — one per PR, plus the group summary — so this also pins the
   * row model the `members` branch of `presentPrKeys` is insurance against.
   */
  function multiRepoFixture() {
    hookData.current.prs = [
      pr({ repo: "qontinui/qontinui-web", pr_number: 761, branch: "feat/x" }),
      pr({ repo: "qontinui/qontinui-coord", pr_number: 762, branch: "feat/x" }),
    ];
    hookData.current.proposals = [
      proposal({
        proposal_id: "p-group",
        status: "awaiting-ci",
        repos: [
          {
            repo: "qontinui/qontinui-web",
            branch: "feat/x",
            head_sha: "abc123",
            ci_run_url: null,
          },
          {
            repo: "qontinui/qontinui-coord",
            branch: "feat/x",
            head_sha: "def456",
            ci_run_url: null,
          },
        ],
      }),
    ];
  }

  it("attaches a decision on a MEMBER of a multi-repo change, not to residue", () => {
    // The property, asserted independently of which mechanism delivers it.
    // Today the member PR has a row of its own, so `presentPrKeys` covers it
    // via `prNumber` and the `members` loop is a no-op — but a future row
    // model that folds members INTO the group row would strand their gate
    // decisions as "unlisted", and this is what would notice.
    multiRepoFixture();
    hookData.current.gateBlocks = [
      gateBlock({ repo: "qontinui/qontinui-coord", pr_number: 762 }),
    ];
    hookData.current.gateTotalBlocks = 1;
    window.localStorage.setItem("fleet:coord-internals", "1");

    render(<MergePipeline />);
    // Not residue…
    expect(screen.getByTestId("gate-decisions")).toHaveTextContent(
      /belongs to a PR this page holds/i
    );
    expect(
      screen.queryByTestId("coord-internals-orphan-gates")
    ).not.toBeInTheDocument();

    // …and it is on the member's OWN row, not on the web row beside it.
    const rows = screen.getAllByTestId("pipeline-row");
    const coordRow = rows.find((r) =>
      r.textContent?.includes("qontinui-coord#762")
    );
    expect(coordRow).toBeDefined();
    fireEvent.click(coordRow!.querySelector("button")!);
    expect(screen.getByTestId("row-gate-decision")).toBeInTheDocument();
  });

  it("attaches nothing to a proposal-only row, which has no PR number", () => {
    // The gate decides on PRs; a scheduler proposal is not one. A row with a
    // null `prNumber` must join to nothing rather than to whatever decision
    // happens to share its repo.
    hookData.current.prs = [];
    hookData.current.proposals = [proposal({ status: "awaiting-ci" })];
    hookData.current.gateBlocks = [
      gateBlock({ repo: "qontinui/qontinui-web", pr_number: 761 }),
    ];
    window.localStorage.setItem("fleet:coord-internals", "1");

    render(<MergePipeline />);
    fireEvent.click(
      screen.getByTestId("pipeline-row").querySelector("button")!
    );
    expect(screen.queryByTestId("row-gate-decision")).not.toBeInTheDocument();
    // It is residue instead — visible, not dropped.
    expect(screen.getByTestId("gate-decisions")).toHaveTextContent(
      "qontinui-web#761"
    );
  });
});

// ---------------------------------------------------------------------------
// D4 on the health strip (plan
// 2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act).
// ---------------------------------------------------------------------------
describe("MergePipeline BEHIND count badge", () => {
  const behindPr = (n: number, overrides: Partial<PrRow> = {}) =>
    pr({
      pr_number: n,
      branch: `b${n}`,
      merge_state_status: "BEHIND",
      merge_status: "behind-base",
      ...overrides,
    });

  it("renders the per-state count, red when coord refused one", () => {
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [
        behindPr(1, {
          freshen: {
            state: "in_progress",
            attempts: 1,
            max_attempts: 6,
            last_attempt_at: null,
            skip: null,
            reason: "x",
          },
        }),
        behindPr(2, {
          freshen: {
            state: "exhausted",
            attempts: 6,
            max_attempts: 6,
            last_attempt_at: null,
            skip: null,
            reason: "x",
          },
        }),
        behindPr(3),
        behindPr(4, { merge_status: "predicate-blocked" }),
      ],
    };
    render(<MergePipeline />);
    const badge = within(
      screen.getByTestId("pipeline-system-counts")
    ).getByTestId("pipeline-behind");
    expect(badge).toHaveTextContent(
      /^behind 4 · in progress 1 · exhausted 1 · held 1 · unknown 1$/
    );
    expect(badge.className).toContain("text-red-200");
    expect(badge.getAttribute("title")).toContain("disabled 0");
  });

  it("a measured zero prints, and stays calm", () => {
    hookData.current = { ...hookData.current, proposals: [], prs: [pr()] };
    render(<MergePipeline />);
    const badge = screen.getByTestId("pipeline-behind");
    expect(badge).toHaveTextContent(/^behind 0$/);
    expect(badge.className).not.toContain("text-red-200");
    expect(badge.className).not.toContain("text-amber-200");
  });
});

// ----------------------------------------------------------------------------
// coord's per-PR next step (plan
// `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`, D1/D3).
// ----------------------------------------------------------------------------

describe("MergePipeline next-step column", () => {
  const nextStep = (overrides: Partial<NextStep> = {}): NextStep => ({
    action: "fix_red",
    actor: "agent_session",
    session_kind: "fix-red",
    skill: "/babysit-prs",
    reason_code: "intrinsic_red:frontmatter (7)",
    summary: "Fix the failing frontmatter check.",
    evidence: "fresh",
    owner_session: null,
    ...overrides,
  });

  beforeEach(() => {
    window.localStorage.clear();
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [],
      mergedPrs: null,
      prsLoaded: true,
      gateBlocks: [],
    };
  });

  it("FALLBACK: a row with no next_step shows the page's own derived status, unchanged", () => {
    hookData.current.prs = [pr()];
    hookData.current.proposals = [proposal({ status: "dry-rebasing" })];
    render(<MergePipeline />);

    expect(screen.queryByTestId("next-step-cell")).not.toBeInTheDocument();
    expect(screen.getByText("Testing merge")).toBeInTheDocument();
  });

  it("FALLBACK: a malformed next_step is treated as absent, not as 'no action'", () => {
    hookData.current.prs = [
      pr({ next_step: { summary: "no action/actor" } as unknown as NextStep }),
    ];
    hookData.current.proposals = [proposal({ status: "dry-rebasing" })];
    render(<MergePipeline />);

    expect(screen.queryByTestId("next-step-cell")).not.toBeInTheDocument();
    expect(screen.getByText("Testing merge")).toBeInTheDocument();
  });

  it.each([
    ["author", "author", "author"],
    ["agent_session", "author", "agent session"],
    ["operator", "author", "operator"],
    ["coord", "waiting", "coord"],
    ["coord_train", undefined, "merge train"],
    ["ci", undefined, "CI"],
    ["nobody", undefined, "nobody"],
  ] as const)(
    "actor %s → row attention %s, chip '%s'",
    (actor, attention, chip) => {
      hookData.current.prs = [pr({ next_step: nextStep({ actor }) })];
      render(<MergePipeline />);

      const cell = screen.getByTestId("next-step-cell");
      expect(cell.dataset.nextStepActor).toBe(actor);
      const badge = within(cell).getByText(/Fix failing checks/);
      expect(
        badge.closest("[data-status-kind]")?.getAttribute("data-status-kind")
      ).toBe(actor);
      const red = attention === "author";
      expect(badge.closest("[data-status-kind]")?.className ?? "").toMatch(
        red ? /\bbg-red-/ : /^(?!.*\bbg-red-)/
      );
      expect(within(cell).getByTestId("next-step-actor")).toHaveTextContent(
        chip
      );
      const line = screen
        .getByTestId("pipeline-row")
        .querySelector("[data-console-row]");
      expect(line?.getAttribute("data-attention") ?? undefined).toBe(
        attention ?? "none"
      );
    }
  );

  it("shows session kind + skill, owner, attempts and non-fresh evidence on the row", () => {
    hookData.current.prs = [
      pr({
        next_step: nextStep({
          owner_session: {
            session_id: "0123456789abcdef",
            via: "pr_fix_claim",
          },
          attempts: { count: 3, scope: "head" },
          evidence: "last_known_same_head",
          evidence_age_secs: 1200,
        }),
      }),
    ];
    render(<MergePipeline />);

    const cell = screen.getByTestId("next-step-cell");
    expect(
      within(cell).getByTestId("next-step-session-kind")
    ).toHaveTextContent("fix-red · /babysit-prs");
    expect(within(cell).getByTestId("next-step-owner")).toHaveTextContent(
      "held by 01234567"
    );
    expect(within(cell).getByTestId("next-step-attempts")).toHaveTextContent(
      "3× tried"
    );
    expect(within(cell).getByTestId("next-step-evidence")).toHaveTextContent(
      "last known verdict (same head, 20m old)"
    );
  });

  it("an unknown owner is said on the row; a known nobody shows no chip", () => {
    const unknown = nextStep();
    delete unknown.owner_session;
    hookData.current.prs = [
      pr({ branch: "b1", pr_number: 1, next_step: unknown }),
      pr({
        branch: "b2",
        pr_number: 2,
        next_step: nextStep({ owner_session: null }),
      }),
    ];
    render(<MergePipeline />);
    expect(screen.getAllByTestId("next-step-owner-unknown-chip")).toHaveLength(
      1
    );
  });

  it("coord's attention drives the Needs-attention tab, not the derived status", () => {
    // Derived: the conflict proposal makes b-conflict an author row and b-ok a
    // calm one. coord disagrees on both, and coord wins wherever it answered.
    hookData.current.prs = [
      pr({
        branch: "b-conflict",
        pr_number: 1,
        next_step: nextStep({ action: "park_superseded", actor: "nobody" }),
      }),
      pr({
        branch: "b-ok",
        pr_number: 2,
        next_step: nextStep({ action: "fix_red", actor: "agent_session" }),
      }),
    ];
    hookData.current.proposals = [
      proposal({
        proposal_id: "c",
        status: "conflict",
        repos: [
          {
            repo: "qontinui/qontinui-web",
            branch: "b-conflict",
            head_sha: "x",
          },
        ],
      }),
    ];
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    const rows = screen.getAllByTestId("pipeline-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("qontinui-web#2");
  });

  it("a landed row keeps its Merged status even if coord attached a next step", () => {
    hookData.current.prs = [];
    hookData.current.mergedPrs = [
      pr({
        pr_state: "merged",
        merged_at: new Date().toISOString(),
        next_step: nextStep({ action: "close_superseded", actor: "coord" }),
      }),
    ];
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    expect(screen.queryByTestId("next-step-cell")).not.toBeInTheDocument();
    expect(
      document.querySelector('[data-status-kind="merged"]')
    ).toBeInTheDocument();
  });

  it("a fresh verdict carries no evidence chip", () => {
    hookData.current.prs = [pr({ next_step: nextStep() })];
    render(<MergePipeline />);
    expect(screen.queryByTestId("next-step-evidence")).not.toBeInTheDocument();
  });

  it("land_in_train shows the queue position", () => {
    hookData.current.prs = [
      pr({
        next_step: nextStep({
          action: "land_in_train",
          actor: "coord_train",
          session_kind: null,
          skill: null,
          eta: {
            queue_position: 4,
            queue_depth: 15,
            basis: "p90_candidate_ci",
          },
        }),
      }),
    ];
    render(<MergePipeline />);
    expect(screen.getByTestId("next-step-queue")).toHaveTextContent(
      "#4 of 15 in queue"
    );
    expect(screen.getByText("Landing in train")).toBeInTheDocument();
  });

  it("the expanded detail spells out coord's step and keeps the page's own read beside it", () => {
    hookData.current.prs = [
      pr({
        next_step: nextStep({
          owner_session: { unknown: true },
          unblocks: ["qontinui/qontinui-coord#5250"],
          failure_signature: {
            key: "k",
            checks: ["frontmatter (7)"],
            cluster_size: 32,
            red_on_default_branch: false,
          },
        }),
      }),
    ];
    render(<MergePipeline />);
    fireEvent.click(
      screen.getByTestId("pipeline-row").querySelector("[data-console-row]")!
    );

    const detail = screen.getByTestId("next-step-detail");
    expect(detail).toHaveTextContent("Fix the failing frontmatter check.");
    // owner unknown is said, never collapsed to "nobody".
    expect(
      within(detail).getByTestId("next-step-owner-unknown")
    ).toHaveTextContent("unknown");
    expect(detail).toHaveTextContent("shared by 32 open PRs");
    expect(detail).toHaveTextContent("green on the default branch");
    expect(within(detail).getByText("qontinui-coord#5250")).toHaveAttribute(
      "href",
      "https://github.com/qontinui/qontinui-coord/pull/5250"
    );
    expect(detail).toHaveTextContent("Page's own read");
  });
});

// ----------------------------------------------------------------------------
// The page as it opens: what is not in main, per repository, and what needs
// somebody, oldest first.
// ----------------------------------------------------------------------------

describe("MergePipeline as it opens", () => {
  const WEB = "qontinui/qontinui-web";
  const CORE = "qontinui/qontinui";
  const daysAgo = (d: number) =>
    new Date(Date.now() - d * 86_400_000).toISOString();
  const conflicted = (n: number, repo: string, days: number) =>
    pr({
      repo,
      pr_number: n,
      branch: `agent/bcf4751acd29-01a2d0684f46/change-${n}`,
      mergeable: false,
      merge_state_status: "DIRTY",
      opened_at: daysAgo(days),
    });
  const failing = (n: number, repo: string, days: number) =>
    pr({
      repo,
      pr_number: n,
      branch: `b-${n}`,
      merge_state_status: "UNSTABLE",
      ci_conclusion: "failure",
      failing_contexts: ["lint"],
      opened_at: daysAgo(days),
    });
  const writeText = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
    writeText.mockReset().mockResolvedValue(undefined);
    toastSuccess.mockReset();
    toastError.mockReset();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    hookData.current = {
      ...hookData.current,
      proposals: [],
      prs: [
        conflicted(1, WEB, 3),
        conflicted(2, WEB, 9),
        failing(3, WEB, 5),
        pr({ repo: WEB, pr_number: 4, branch: "b-4", opened_at: daysAgo(1) }),
        pr({ repo: CORE, pr_number: 5, branch: "b-5", opened_at: daysAgo(2) }),
      ],
      mergedPrs: [
        pr({
          repo: WEB,
          pr_number: 9,
          branch: "b-9",
          pr_state: "merged",
          merged_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        }),
      ],
      mergedError: null,
      prsError: null,
      prsLoaded: true,
      mergedCount: 1,
      economicsByRepo: {},
      gateBlocks: [],
      gateTotalBlocks: 0,
      error: null,
      suggestions: [],
    };
  });

  const rowNames = () =>
    screen
      .queryAllByTestId("pipeline-row")
      .map((r) => /#\d+/.exec(r.textContent ?? "")?.[0]);
  const repoRow = (repo: string) =>
    screen
      .getAllByTestId("merge-by-repo-row")
      .find((r) => r.dataset.repo === repo)!;
  const cells = (repo: string) =>
    within(repoRow(repo))
      .getAllByRole("cell")
      .map((c) => c.textContent);

  it("lists only what needs someone, oldest first, and counts it once", () => {
    render(<MergePipeline />);
    expect(rowNames()).toEqual(["#2", "#3", "#1"]);
    expect(screen.getByTestId("pipeline-filter-attention")).toHaveTextContent(
      "3"
    );
    expect(screen.getByTestId("pipeline-health")).toHaveTextContent(
      "needs someone 3"
    );
    expect(cells(WEB)).toEqual(["qontinui-web", "4", "3", "0", "9d", "3h"]);
    expect(cells(CORE)).toEqual(["qontinui", "1", "0", "0", "2d", ">48h"]);
    expect(screen.getByTestId("merge-by-repo-oldest")).toHaveTextContent(
      "oldest opened 9d ago in qontinui-web"
    );
  });

  it("says what the hidden repositories hold", () => {
    hookData.current.prs = Array.from({ length: 6 }, (_, i) =>
      conflicted(i + 1, `o/r${i}`, i + 1)
    );
    render(<MergePipeline />);
    expect(screen.getAllByTestId("merge-by-repo-row")).toHaveLength(5);
    const more = screen.getByTestId("merge-by-repo-more");
    expect(more).toHaveTextContent("1 more repository, 1 change needs someone");
    fireEvent.click(more);
    expect(screen.getAllByTestId("merge-by-repo-row")).toHaveLength(6);
  });

  it("names the change, not the ids of the agent's branch", () => {
    render(<MergePipeline />);
    const row = screen.getAllByTestId("pipeline-row")[0]!;
    expect(row).toHaveTextContent("change-2");
    expect(row).not.toHaveTextContent("bcf4751acd29");
    fireEvent.click(within(row).getByRole("button"));
    expect(screen.getByTestId("row-branch")).toHaveTextContent(
      "agent/bcf4751acd29-01a2d0684f46/change-2 → main"
    );
  });

  it("never says 'not landed' before the lands were read", () => {
    hookData.current.mergedPrs = null;
    const { unmount } = render(<MergePipeline />);
    expect(cells(WEB).at(-1)).toBe("–");
    expect(screen.getByTestId("pipeline-health")).toHaveTextContent(
      "last landed –"
    );
    unmount();
    hookData.current.mergedError = "HTTP 504";
    render(<MergePipeline />);
    expect(cells(WEB).at(-1)).toBe("not read");
  });

  it("says how far back it looked when nothing landed, never 'never'", () => {
    hookData.current.mergedPrs = [];
    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-health")).toHaveTextContent(
      "last landed >48h ago"
    );
  });

  it("does not date a land coord gave no time for", () => {
    hookData.current.mergedPrs = [
      pr({ repo: WEB, pr_number: 9, branch: "b-9", pr_state: "merged" }),
    ];
    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-health")).toHaveTextContent(
      "last landed at an unknown time"
    );
    expect(cells(WEB).at(-1)).toBe("?");
  });

  it("has no oldest where only a multi-repo attempt is open", () => {
    hookData.current.prs = [];
    hookData.current.proposals = [
      proposal({
        status: "conflict",
        repos: [
          { ...proposal().repos[0]!, repo: WEB, branch: "x" },
          { ...proposal().repos[0]!, repo: CORE, branch: "x" },
        ],
      }),
    ];
    render(<MergePipeline />);
    expect(cells(CORE).slice(1, 5)).toEqual(["0", "1", "0", "–"]);
  });

  it("says that an old reading of the lands is old", () => {
    hookData.current.mergedError = "HTTP 504";
    render(<MergePipeline />);
    expect(screen.getByTestId("merged-read-failed")).toHaveTextContent(
      /may be out of date/
    );
  });

  it("keeps red counts on the closed panel's header", () => {
    hookData.current.gateTotalBlocks = 3;
    render(<MergePipeline />);
    expect(screen.queryByTestId("pipeline-system-counts")).toBeNull();
    expect(screen.getByTestId("coord-internals")).toHaveTextContent(
      "gate holds 3"
    );
  });

  it("the strip's count opens all it counts, whatever was filtered", () => {
    render(<MergePipeline />);
    fireEvent.click(within(repoRow(CORE)).getByRole("button"));
    fireEvent.click(screen.getByTestId("pipeline-filter-attention"));
    expect(screen.getByTestId("pipeline-empty")).toHaveTextContent(
      "Nothing needs someone in qontinui."
    );
    fireEvent.click(screen.getByText("needs someone 3"));
    expect(rowNames()).toEqual(["#2", "#3", "#1"]);
  });

  it("Train shows every repository, so it drops the chosen one", () => {
    render(<MergePipeline />);
    fireEvent.click(within(repoRow(CORE)).getByRole("button"));
    fireEvent.click(screen.getByTestId("pipeline-filter-merged"));
    expect(screen.getByTestId("pipeline-empty")).toHaveTextContent(
      "Nothing merged in qontinui in the last 48 hours."
    );
    fireEvent.click(screen.getByTestId("pipeline-filter-train"));
    expect(screen.getByTestId("pipeline-filter-attention")).toHaveTextContent(
      "3"
    );
  });

  it("keeps a chosen reason's chip when its last row goes", () => {
    const { rerender } = render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("stuck-reason-checks"));
    hookData.current = {
      ...hookData.current,
      prs: [conflicted(1, WEB, 3)],
    };
    rerender(<MergePipeline />);
    expect(rowNames()).toEqual([]);
    fireEvent.click(screen.getByTestId("stuck-reason-checks"));
    expect(rowNames()).toEqual(["#1"]);
  });

  it("does not call the pipeline stuck while the lands are unread", () => {
    hookData.current.proposals = [
      proposal({ updated_at: daysAgo(1), created_at: daysAgo(1) }),
    ];
    hookData.current.mergedPrs = null;
    const { unmount } = render(<MergePipeline />);
    expect(screen.queryByText("Pipeline stuck")).toBeNull();
    unmount();
    hookData.current.mergedPrs = [];
    render(<MergePipeline />);
    expect(screen.getByText("Pipeline stuck")).toBeInTheDocument();
  });

  it("narrows to one repository, exactly, and back", () => {
    render(<MergePipeline />);
    // `qontinui/qontinui` is a prefix of the other name: no substring match.
    fireEvent.click(within(repoRow(CORE)).getByRole("button"));
    // Nothing needs someone there, so its whole list opens instead.
    expect(rowNames()).toEqual(["#5"]);
    expect(screen.getByTestId("pipeline-filter-all")).toHaveTextContent("1");
    fireEvent.click(within(repoRow(WEB)).getByRole("button"));
    expect(rowNames()).toEqual(["#2", "#3", "#1"]);
    fireEvent.click(screen.getByTestId("merge-by-repo-clear"));
    fireEvent.click(screen.getByTestId("pipeline-filter-all"));
    expect(rowNames()).toHaveLength(6);
  });

  it("filters by reason and copies what is listed for an agent", async () => {
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("stuck-reason-conflict"));
    expect(rowNames()).toEqual(["#2", "#1"]);
    fireEvent.click(screen.getByTestId("stuck-copy"));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    const text = String(writeText.mock.calls[0]?.[0]);
    expect(text).toContain("https://github.com/qontinui/qontinui-web/pull/2");
    expect(text).toContain("no other session already works on it");
    expect(text).not.toContain("/pull/3");
  });

  it("says so when the browser refuses to copy", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    render(<MergePipeline />);
    fireEvent.click(screen.getByTestId("stuck-copy"));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("a search that misses on this tab points to where it hits", () => {
    render(<MergePipeline />);
    fireEvent.change(screen.getByTestId("pipeline-search"), {
      target: { value: "#4" },
    });
    expect(rowNames()).toEqual([]);
    fireEvent.click(screen.getByTestId("pipeline-search-all"));
    expect(rowNames()).toEqual(["#4"]);
    expect(screen.getByTestId("pipeline-filter-all")).toHaveFocus();
  });

  it("draws 50 rows, then all of them on request", () => {
    hookData.current.prs = Array.from({ length: 60 }, (_, i) =>
      conflicted(i + 1, WEB, i + 1)
    );
    render(<MergePipeline />);
    expect(rowNames()).toHaveLength(50);
    expect(screen.getByTestId("stuck-copy")).toHaveTextContent("Copy 60");
    fireEvent.click(screen.getByTestId("pipeline-show-all"));
    expect(rowNames()).toHaveLength(60);
  });

  it("says that nothing needs someone, when nothing does", () => {
    hookData.current.prs = [pr()];
    render(<MergePipeline />);
    expect(screen.getByTestId("pipeline-empty")).toHaveTextContent(
      "Nothing needs someone"
    );
  });
});
