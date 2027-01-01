import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

// `PrHoldControl` gates itself on `useAuth().isCoordAdmin`, and the real
// `useAuth` THROWS outside an AuthProvider. A test may flip the flag.
const authState = { isCoordAdmin: true };
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: authState.isCoordAdmin }),
}));

// The control POSTs through httpClient on click; no test here clicks it, but
// the import must resolve without a real service factory.
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: vi.fn() },
}));

import { PrsTable } from "./PrsTable";
import type { PrListRow } from "../prsView";

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

function pr(overrides: Partial<PrListRow> = {}): PrListRow {
  return {
    repo: "qontinui/qontinui-web",
    pr_number: 761,
    branch: "feat/thing",
    base_branch: "main",
    head_sha: "abc123",
    pr_state: "open",
    mergeable: true,
    merge_state_status: "UNSTABLE",
    review_decision: null,
    required_checks_satisfied: true,
    last_refreshed_at: new Date().toISOString(),
    last_predicate_eval_at: null,
    ci_lifecycle: "pending",
    ci_conclusion: null,
    correlation_id: null,
    merge_status: "ci-pending",
    blocking_summary: "",
    escalation_alert_id: null,
    proposal_status: null,
    proposal_age_secs: null,
    ...overrides,
  };
}

const rowIds = () =>
  screen
    .queryAllByTestId(/^pr-row-qontinui\//)
    .map((el) => el.getAttribute("data-testid")!.split("-").pop());

/** Open the first listed row and return its detail. */
function openDetail(): HTMLElement {
  fireEvent.click(screen.getAllByTestId("pr-row-toggle")[0]!);
  return screen.getByTestId("pr-row-detail");
}

/** Render one row, open it, and return what it says about GitHub. */
function githubSentence(row: PrListRow): string {
  render(<PrsTable prs={[row]} />);
  openDetail();
  return screen.getByTestId("pr-detail-github").textContent ?? "";
}

/**
 * Merge-state honesty (plan 2026-07-15-merge-train-block-reason-ux Phase 3).
 * UNSTABLE has two meanings: a non-required check FAILED, or non-required
 * checks are still running. The opened row says which.
 */
describe("the opened row's GitHub sentence", () => {
  it("UNSTABLE reads 'failed' when coord names a failing check", () => {
    const row = pr({ failing_contexts: ["security"] });
    expect(githubSentence(row)).toContain("non-required check failed");
    expect(screen.getByTestId("pr-row-detail")).toHaveTextContent(
      "Failing checks:security"
    );
  });

  it("UNSTABLE reads 'failed' on aggregate ci failure with arrays absent (old coord)", () => {
    expect(
      githubSentence(pr({ ci_lifecycle: "complete", ci_conclusion: "failure" }))
    ).toContain("non-required check failed");
  });

  it("UNSTABLE reads 'still running' when nothing failed — never claims failure", () => {
    const text = githubSentence(pr({ pending_contexts: ["test (windows)"] }));
    expect(text).toContain("non-required checks still running");
    expect(text).not.toContain("failed");
  });

  it("BLOCKED attributes rulesets and every failing check is named", () => {
    const row = pr({
      merge_state_status: "blocked",
      failing_contexts: ["security", "a", "b", "test (windows)"],
      merge_status: "ci-failed",
      blocking_summary: "required check security failing on head sha",
    });
    expect(githubSentence(row)).toContain("ruleset/branch-protection");
    const detail = screen.getByTestId("pr-row-detail");
    expect(detail).toHaveTextContent("security, a, b, test (windows)");
    expect(detail).toHaveTextContent("mergeable: true");
    // coord's own sentence stands beside GitHub's.
    expect(detail).toHaveTextContent(
      "required check security failing on head sha"
    );
  });

  it("says the age of the reading apart from the age of the PR", () => {
    render(
      <PrsTable
        prs={[
          pr({
            opened_at: daysAgo(12),
            last_activity_secs: 3 * 86_400,
            last_refreshed_at: daysAgo(2),
          }),
        ]}
      />
    );
    expect(screen.getByTestId("pr-row-open-for")).toHaveTextContent("12d");
    expect(screen.getByTestId("pr-row-activity")).toHaveTextContent("3d ago");
    expect(openDetail()).toHaveTextContent("status read 2d ago");
  });

  it("an unserved open time reads –, never a fresh one", () => {
    render(<PrsTable prs={[pr()]} />);
    expect(screen.getByTestId("pr-row-open-for")).toHaveTextContent("–");
    expect(screen.getByTestId("pr-row-activity")).toHaveTextContent("–");
  });
});

describe("opening a row", () => {
  it("is a real button that says whether the row is open", () => {
    render(<PrsTable prs={[pr()]} />);
    const toggle = screen.getByTestId("pr-row-toggle");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("pr-row-detail")).toBeNull();
  });

  it("also answers a click anywhere on the line", () => {
    render(<PrsTable prs={[pr()]} />);
    fireEvent.click(screen.getByTestId("blocking-badge"));
    expect(screen.getByTestId("pr-row-detail")).toBeInTheDocument();
  });
});

describe("which rows are listed", () => {
  const stuckOld = pr({
    pr_number: 1,
    merge_status: "ci-failed",
    opened_at: daysAgo(30),
    last_activity_secs: 60,
  });
  const stuckNew = pr({
    pr_number: 2,
    repo: "qontinui/qontinui-coord",
    merge_status: "conflicts",
    opened_at: daysAgo(1),
    last_activity_secs: 9 * 86_400,
  });
  const moving = pr({ pr_number: 3, branch: "agent/aa-bb/fix-the-clock" });
  const draft = pr({ pr_number: 4, pr_state: "draft", merge_status: "draft" });
  const all = [draft, moving, stuckNew, stuckOld];

  it("opens on the stuck ones, open longest first", () => {
    render(<PrsTable prs={all} />);
    expect(rowIds()).toEqual(["1", "2"]);
    expect(screen.getByTestId("prs-group-stuck")).toHaveTextContent(
      "Needs someone2"
    );
    expect(screen.getByTestId("prs-group-draft")).toHaveTextContent("Drafts1");
    expect(screen.queryByTestId("prs-group-unknown")).toBeNull();
  });

  it("opens on all of them when nothing is stuck", () => {
    render(<PrsTable prs={[moving, draft]} />);
    expect(rowIds()).toHaveLength(2);
  });

  it("a search looks in every group and clearing it restores the tab", () => {
    render(<PrsTable prs={all} />);
    const box = screen.getByTestId("prs-search");
    fireEvent.change(box, { target: { value: "clock" } });
    expect(rowIds()).toEqual(["3"]);
    fireEvent.change(box, { target: { value: "#4" } });
    expect(rowIds()).toEqual(["4"]);
    fireEvent.change(box, { target: { value: "" } });
    expect(rowIds()).toEqual(["1", "2"]);
  });

  it("a tab chosen during a search stays when the search is cleared", () => {
    render(<PrsTable prs={all} />);
    const box = screen.getByTestId("prs-search");
    fireEvent.change(box, { target: { value: "web" } });
    fireEvent.click(screen.getByTestId("prs-group-moving"));
    fireEvent.change(box, { target: { value: "" } });
    expect(rowIds()).toEqual(["3"]);
  });

  it("orders by opening time or by silence", () => {
    render(<PrsTable prs={all} />);
    const order = screen.getByTestId("prs-sort");
    fireEvent.change(order, { target: { value: "newest" } });
    expect(rowIds()).toEqual(["2", "1"]);
    fireEvent.change(order, { target: { value: "oldest" } });
    fireEvent.change(order, { target: { value: "quiet" } });
    expect(rowIds()).toEqual(["2", "1"]);
  });

  it("narrows to one repository, and the tab counts follow", () => {
    render(<PrsTable prs={all} />);
    fireEvent.click(screen.getByTestId("prs-repo-qontinui/qontinui-coord"));
    expect(rowIds()).toEqual(["2"]);
    expect(screen.getByTestId("prs-group-stuck")).toHaveTextContent(
      "Needs someone1"
    );
  });

  it("narrows to one reason", () => {
    render(<PrsTable prs={all} />);
    fireEvent.change(screen.getByTestId("prs-filter-status"), {
      target: { value: "Merge conflict" },
    });
    expect(rowIds()).toEqual(["2"]);
  });

  it("lists 50 and then more on request", () => {
    const many = Array.from({ length: 60 }, (_, i) => pr({ pr_number: i + 1 }));
    render(<PrsTable prs={many} />);
    expect(rowIds()).toHaveLength(50);
    const more = screen.getByTestId("prs-show-more");
    expect(more).toHaveTextContent("Show 10 more");
    fireEvent.click(more);
    expect(rowIds()).toHaveLength(60);
    expect(screen.queryByTestId("prs-show-more")).toBeNull();
  });

  it("names an agent branch by its words and keeps the whole name", () => {
    render(<PrsTable prs={[moving]} />);
    const title = screen.getByTestId("pr-row-title");
    expect(title).toHaveTextContent(/^fix-the-clock$/);
    expect(title.title).toBe("agent/aa-bb/fix-the-clock → main");
  });
});

/**
 * The coord hold control (plan 2026-10-04-coord-pr-hold-without-github-drafts,
 * Phase 4).
 */
describe("the action of a row", () => {
  const held = pr({
    merge_status: "predicate-blocked",
    hold: {
      held_by: "operator:0b6a1c2e-0000-4000-8000-000000000000",
      reason: "waiting on web#1680",
      kind: "manual",
      since: "2026-10-16T12:00:00Z",
    },
  });

  it("offers Hold on a moving, unheld row", () => {
    render(<PrsTable prs={[pr({ hold: null })]} />);
    expect(screen.getByTestId("pr-hold-place")).toBeInTheDocument();
    expect(screen.queryByTestId("pr-hold-unknown")).not.toBeInTheDocument();
  });

  it("marks a held row; opening it shows who holds it and offers Release", () => {
    render(<PrsTable prs={[held]} />);
    expect(screen.getByTestId("pr-row-held")).toBeInTheDocument();
    expect(screen.queryByTestId("pr-hold-release")).toBeNull();
    openDetail();
    expect(screen.getByTestId("pr-hold-summary").textContent).toContain(
      "waiting on web#1680"
    );
    expect(screen.getByTestId("pr-hold-release")).toBeInTheDocument();
  });

  it("renders amber '–' when coord does not report hold state", () => {
    // The fixture row carries no `hold` key: an older coord. UNKNOWN.
    render(<PrsTable prs={[pr()]} />);
    expect(screen.getByTestId("pr-hold-unknown").textContent).toBe("–");
  });

  it("hides the hold actions from a non-admin operator", () => {
    authState.isCoordAdmin = false;
    try {
      render(<PrsTable prs={[pr({ hold: null })]} />);
      expect(screen.queryByTestId("pr-hold-place")).not.toBeInTheDocument();
    } finally {
      authState.isCoordAdmin = true;
    }
  });

  it("a stuck row offers the text for an agent; Hold is in the opened row", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    try {
      render(
        <PrsTable
          prs={[
            pr({
              merge_status: "ci-failed",
              blocking_summary: "CI failed",
              failing_contexts: ["lint"],
              hold: null,
            }),
          ]}
        />
      );
      expect(screen.queryByTestId("pr-hold-place")).toBeNull();
      fireEvent.click(screen.getByTestId("pr-copy-for-agent"));
      const text = writeText.mock.calls[0]![0] as string;
      expect(text).toContain("no other session already works on it");
      expect(text).toContain(
        "- https://github.com/qontinui/qontinui-web/pull/761 (Failed checks: CI failed); failing checks: lint"
      );
      // The action did not open the row under it.
      expect(screen.queryByTestId("pr-row-detail")).toBeNull();
      openDetail();
      expect(screen.getByTestId("pr-hold-place")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the merged tab", () => {
  const landed = (n: number, over: Partial<PrListRow> = {}) =>
    pr({
      pr_number: n,
      pr_state: "merged",
      merge_status: "merged" as PrListRow["merge_status"],
      merged_at: new Date(Date.now() - n * 3_600_000).toISOString(),
      ...over,
    });

  it("shows when it landed and whether it is live, and no action", () => {
    render(
      <PrsTable
        merged
        prs={[
          landed(1, {
            deploy_state: "in-flight",
            deploy_lag_secs: 7200,
            deployed_surface: "web",
            hold: null,
          }),
          landed(2),
        ]}
      />
    );
    const first = screen.getByTestId("pr-row-qontinui/qontinui-web-1");
    expect(within(first).getByTestId("deploy-badge")).toHaveTextContent(
      "Not live yet"
    );
    expect(first).toHaveTextContent("web · 2h behind");
    expect(first).toHaveTextContent("1h ago");
    expect(first).not.toHaveAttribute("data-attention");
    expect(
      screen.getByTestId("pr-row-qontinui/qontinui-web-2")
    ).toHaveTextContent("No deployment reported");
    expect(screen.queryByTestId("prs-group-stuck")).toBeNull();
    openDetail();
    expect(screen.queryByTestId("pr-hold-place")).not.toBeInTheDocument();
  });
});

describe("escalated PRs (the alerts page is gone)", () => {
  it("links GitHub, never /admin/coord/alerts", () => {
    const row = pr({
      merge_status: "awaiting-specialist-review",
      escalation_alert_id: 42,
    });
    const { container } = render(<PrsTable prs={[row]} />);
    openDetail();
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.href);
    expect(hrefs).toHaveLength(2);
    for (const href of hrefs) {
      expect(href).toBe("https://github.com/qontinui/qontinui-web/pull/761");
    }
  });
});
