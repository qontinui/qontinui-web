/**
 * MergeTrainActivity — the pipeline's "Train" tab.
 *
 * The derivation is covered in `trainActivity.test.ts`; this file covers the
 * rendering contracts an operator depends on: the pause clock is visible
 * without expanding anything, a fleet-wide cause is stated ABOVE the per-repo
 * rows (so it is not mistaken for a per-repo problem), the per-repo phase and
 * its dwell are on the collapsed row, and credentials never reach the DOM.
 *
 * Plus the emergency stop this tab now owns (plan
 * `2026-07-29-retire-merge-rollout-tristate-and-fix-the-dead-kill-switch`,
 * Phase 4): it moved off the calibration page, it defaults to the ONE repo
 * whose row is open, and tenant-wide is an explicit opt-in.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

// The tab mounts the per-repo CI strip (moved here from the page by the
// 2026-09-19 redesign). It owns its own REST+WS transport — which is the whole
// point of putting it here — so leaving it real would make every assertion in
// this file about the emergency stop's request also see the CI seed, and
// `getWebSocketToken` is not on the mock above. `CiRepoStrip.test.tsx` covers
// it; here it is stubbed so `fetchMock` measures the train's requests only.
vi.mock("./CiRepoStrip", () => ({
  CiRepoStrip: () => <div data-testid="stub-ci-repo-strip" />,
}));

// The emergency stop is CoordAdminOnly-gated. Mutable rather than a constant
// `true`, so one test can prove the gate is actually wired — a hard-coded
// admin mock would let an accidental unwrap ship undetected.
const authState = vi.hoisted(() => ({ isCoordAdmin: true }));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: authState.isCoordAdmin }),
}));

import { FixedPresentationMode } from "@/components/presentation";
import { MergeTrainActivity } from "./MergeTrainActivity";
import { VIEWPORT_VARIANT, expectRowKeyedReveal } from "@/test/recordRowSlot";
import {
  buildRepoTrainRows,
  buildTrainSummary,
  type MergeFiguresRead,
  type RepoTrainRow,
  type TrainSummary,
} from "./trainActivity";
import type {
  MergeEconomics,
  PrRow,
  ProposalDetail,
  TrainHealth,
} from "./mergeTypes";

const NOW = Date.parse("2026-07-25T12:00:00.000Z");
const ago = (secs: number) => new Date(NOW - secs * 1000).toISOString();

function proposal(overrides: Partial<ProposalDetail> = {}): ProposalDetail {
  return {
    proposal_id: "p1",
    agent_id: "a1",
    status: "landing",
    requires_clean_ci: true,
    created_at: ago(600),
    updated_at: ago(240),
    repos: [
      { repo: "qontinui/qontinui-web", branch: "feat/x", head_sha: "abc" },
    ],
    ...overrides,
  };
}

function pr(overrides: Partial<PrRow> = {}): PrRow {
  return {
    repo: "qontinui/qontinui-web",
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

function renderTab(opts: {
  proposals?: ProposalDetail[];
  prs?: PrRow[];
  health?: TrainHealth | null;
  economics?: Record<string, MergeEconomics>;
  loaded?: boolean;
  query?: string;
  onActed?: () => void;
  figures?: MergeFiguresRead;
  presenting?: boolean;
}) {
  const figures = opts.figures ?? {
    readAt: opts.economics ? NOW : null,
    missed: 0,
  };
  const rows: RepoTrainRow[] = buildRepoTrainRows(
    opts.proposals ?? [],
    opts.prs ?? [],
    opts.health ?? null,
    NOW,
    opts.economics,
    figures
  );
  const summary: TrainSummary = buildTrainSummary(
    opts.health ?? null,
    rows,
    NOW,
    opts.economics
  );
  return render(
    <FixedPresentationMode presenting={opts.presenting ?? false}>
      <MergeTrainActivity
        summary={summary}
        rows={rows}
        loaded={opts.loaded ?? true}
        query={opts.query ?? ""}
        onActed={opts.onActed}
        figures={figures}
      />
    </FixedPresentationMode>
  );
}

/** Expand the (only) repo row and return its detail element. */
function expandRow(repo = "qontinui/qontinui-web"): HTMLElement {
  fireEvent.click(
    within(screen.getByTestId(`train-row-${repo}`)).getByRole("button")
  );
  return screen.getByTestId(`train-detail-${repo}`);
}

describe("MergeTrainActivity", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("shows the pause clock without any interaction", () => {
    renderTab({ health: { last_merged_at: ago(2 * 3600 + 600) } });
    expect(screen.getByTestId("train-pause-clock")).toHaveTextContent("2h");
  });

  it("renders a skeleton until the queue and PR reads land", () => {
    renderTab({ loaded: false });
    expect(screen.getByTestId("train-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("train-header")).not.toBeInTheDocument();
  });

  it("states a fleet-wide cause above the per-repo rows", () => {
    renderTab({
      proposals: [proposal()],
      health: { leader: { lease_fresh: false, heartbeat_age_seconds: 900 } },
    });
    const banner = screen.getByTestId("train-banner-leader-lease-stale");
    expect(banner).toHaveAttribute("data-severity", "blocking");
    expect(banner).toHaveTextContent(
      /every per-repo reason below is a consequence/i
    );
  });

  it("says so plainly when coord's health read is unavailable", () => {
    // The proxy degrades a 404/outage to `{}` — the tab must admit the
    // fleet signals are missing rather than render "0s since last land".
    renderTab({ proposals: [proposal()], health: {} });
    expect(screen.getByTestId("train-health-missing")).toBeInTheDocument();
    expect(screen.getByTestId("train-pause-clock")).toHaveTextContent("—");
  });

  it("puts the phase and its dwell on the collapsed row", () => {
    renderTab({
      proposals: [proposal({ status: "landing", updated_at: ago(240) })],
    });
    const row = screen.getByTestId("train-row-qontinui/qontinui-web");
    expect(row).toHaveAttribute("data-activity", "landing");
    expect(within(row).getByText(/Landing/)).toBeInTheDocument();
    expect(within(row).getByText("4m")).toBeInTheDocument();
  });

  it("marks an idle repo with a blocking reason chip", () => {
    renderTab({
      prs: [
        pr({
          pr_number: 12,
          ci_conclusion: "failure",
          failing_contexts: ["build"],
        }),
      ],
    });
    const row = screen.getByTestId("train-row-qontinui/qontinui-web");
    expect(row).toHaveAttribute("data-activity", "idle");
    expect(row).toHaveAttribute("data-severity", "blocking");
    expect(
      within(row).getByTestId("reason-chip-ci-failed")
    ).toBeInTheDocument();
  });

  it("expands to the full why, including the overlapping files", () => {
    renderTab({
      proposals: [
        proposal({
          status: "blocked-by-overlap",
          repos: [
            {
              repo: "qontinui/qontinui-web",
              branch: "feat/x",
              head_sha: "abc",
              overlap_paths: ["src/app/page.tsx", "src/lib/util.ts"],
            },
          ],
        }),
      ],
    });
    const row = screen.getByTestId("train-row-qontinui/qontinui-web");
    expect(
      screen.queryByTestId("train-detail-qontinui/qontinui-web")
    ).not.toBeInTheDocument();

    fireEvent.click(within(row).getByRole("button"));

    const detail = screen.getByTestId("train-detail-qontinui/qontinui-web");
    expect(detail).toHaveTextContent("src/app/page.tsx");
    expect(detail).toHaveTextContent("src/lib/util.ts");
  });

  it("never renders a credential from coord's error text", () => {
    // coord stores the failing clone command verbatim; the tab must redact.
    const token = "gho_0000EXAMPLEONLYNOTAREALTOKEN0000";
    renderTab({
      proposals: [
        proposal({
          status: "conflict",
          error: `git clone https://x-access-token:${token}@github.com/o/r.git failed`,
        }),
      ],
    });
    fireEvent.click(
      within(screen.getByTestId("train-row-qontinui/qontinui-web")).getByRole(
        "button"
      )
    );
    const detail = screen.getByTestId("train-detail-qontinui/qontinui-web");
    expect(detail).toHaveTextContent("***:***@github.com");
    expect(document.body.innerHTML).not.toContain(token);
  });

  it("filters rows by the shared search query", () => {
    renderTab({
      proposals: [
        proposal({
          repos: [
            { repo: "qontinui/qontinui-web", branch: "a", head_sha: "s" },
          ],
        }),
        proposal({
          proposal_id: "p2",
          repos: [
            { repo: "qontinui/qontinui-runner", branch: "b", head_sha: "t" },
          ],
        }),
      ],
      query: "runner",
    });
    expect(
      screen.getByTestId("train-row-qontinui/qontinui-runner")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("train-row-qontinui/qontinui-web")
    ).not.toBeInTheDocument();
  });

  it("explains an empty board rather than showing a blank panel", () => {
    renderTab({});
    expect(screen.getByTestId("train-empty")).toHaveTextContent(
      /no repo has any merge-train activity/i
    );
  });
});

// ---------------------------------------------------------------------------
// Emergency stop
// ---------------------------------------------------------------------------

describe("MergeTrainActivity emergency stop", () => {
  const REPO = "qontinui/qontinui-web";
  let confirmSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchMock.mockReset();
    confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          scope: `repo:${REPO}`,
          previous_merge_enabled: true,
          merge_enabled: false,
          affected_repos: [REPO],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
  });

  afterEach(() => {
    confirmSpy.mockRestore();
    authState.isCoordAdmin = true;
  });

  // The brake is a mutation control: a Developer-tier member may read this
  // incident view but must not be handed the fleet's stop button.
  it("is hidden entirely from a non-admin", () => {
    authState.isCoordAdmin = false;
    renderTab({ proposals: [proposal()] });
    expandRow();
    expect(screen.queryByTestId(`emergency-stop-${REPO}`)).toBeNull();
    expect(screen.queryByTestId(`emergency-stop-fire-${REPO}`)).toBeNull();
    // ...while the diagnosis it sits under still renders.
    expect(screen.getByTestId(`train-detail-${REPO}`)).toBeInTheDocument();
  });

  it("restates the blast radius when the tenant-wide box is ticked", () => {
    renderTab({ proposals: [proposal()] });
    expandRow();
    const blurb = screen.getByTestId(`emergency-stop-blurb-${REPO}`);
    expect(blurb).toHaveTextContent(new RegExp(`${REPO} only`));

    fireEvent.click(screen.getByTestId(`emergency-stop-tenant-wide-${REPO}`));
    expect(blurb).toHaveTextContent(/every repo this tenant owns/i);
    expect(blurb).not.toHaveTextContent(/only/i);
  });

  it("is not on the collapsed row — only inside the opened one", () => {
    renderTab({ proposals: [proposal()] });
    expect(screen.queryByTestId(`emergency-stop-${REPO}`)).toBeNull();
    expandRow();
    expect(screen.getByTestId(`emergency-stop-${REPO}`)).toBeInTheDocument();
  });

  it("refuses to fire without a reason, and makes no request", async () => {
    renderTab({ proposals: [proposal()] });
    expandRow();

    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    await waitFor(() =>
      expect(screen.getByTestId(`emergency-stop-${REPO}`)).toHaveTextContent(
        /reason is required/i
      )
    );
    expect(fetchMock).not.toHaveBeenCalled();
    // A blank reason must not even reach the confirm dialog.
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("defaults to THIS repo, not the whole tenant", async () => {
    renderTab({ proposals: [proposal()] });
    expandRow();

    fireEvent.change(screen.getByTestId(`emergency-stop-reason-${REPO}`), {
      target: { value: "bad rebase landing on main" },
    });
    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/pr-merge/kill-switch");
    const body = JSON.parse(init.body as string);
    expect(body.scope).toBe(`repo:${REPO}`);
    expect(body.reason).toBe("bad rebase landing on main");
    // The confirm names the repo, not the fleet.
    expect(confirmSpy.mock.calls[0]?.[0]).toContain(REPO);
  });

  it("only goes tenant-wide when the operator opts in", async () => {
    renderTab({ proposals: [proposal()] });
    expandRow();

    fireEvent.change(screen.getByTestId(`emergency-stop-reason-${REPO}`), {
      target: { value: "calibration regression firing fleet-wide" },
    });
    fireEvent.click(screen.getByTestId(`emergency-stop-tenant-wide-${REPO}`));
    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).scope).toBe("tenant");
    // ...and the confirm states the widened blast radius.
    expect(confirmSpy.mock.calls[0]?.[0]).toMatch(
      /every repo this tenant owns/i
    );
  });

  it("cancelling the confirm sends nothing", async () => {
    confirmSpy.mockReturnValue(false);
    renderTab({ proposals: [proposal()] });
    expandRow();

    fireEvent.change(screen.getByTestId(`emergency-stop-reason-${REPO}`), {
      target: { value: "changed my mind" },
    });
    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the boolean coord actually wrote", async () => {
    const onActed = vi.fn();
    renderTab({ proposals: [proposal()], onActed });
    expandRow();

    fireEvent.change(screen.getByTestId(`emergency-stop-reason-${REPO}`), {
      target: { value: "stop it" },
    });
    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    const result = await screen.findByTestId(`emergency-stop-result-${REPO}`);
    expect(result).toHaveTextContent("true");
    expect(result).toHaveTextContent("false");
    expect(result).toHaveTextContent("1 repo(s) affected");
    expect(onActed).toHaveBeenCalled();
  });

  it("confirms a stop whose 2xx carries no readable echo, and still resets", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    const onActed = vi.fn();
    renderTab({ proposals: [proposal()], onActed });
    expandRow();

    const reasonInput = screen.getByTestId(`emergency-stop-reason-${REPO}`);
    fireEvent.change(reasonInput, { target: { value: "stop it" } });
    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    const note = await screen.findByTestId(`emergency-stop-no-echo-${REPO}`);
    expect(note).toHaveTextContent("Stopped (no echo returned).");
    expect(screen.queryByTestId(`emergency-stop-result-${REPO}`)).toBeNull();
    expect(reasonInput).toHaveValue("");
    expect(onActed).toHaveBeenCalled();
  });

  it("words a refusal whose body cannot be read as HTTP <status>: Unknown error", async () => {
    const unreadable = new Response("x", { status: 503 });
    vi.spyOn(unreadable, "text").mockRejectedValue(new Error("stream broke"));
    fetchMock.mockResolvedValue(unreadable);
    renderTab({ proposals: [proposal()] });
    expandRow();

    fireEvent.change(screen.getByTestId(`emergency-stop-reason-${REPO}`), {
      target: { value: "stop it" },
    });
    fireEvent.click(screen.getByTestId(`emergency-stop-fire-${REPO}`));

    await waitFor(() =>
      expect(screen.getByTestId(`emergency-stop-${REPO}`)).toHaveTextContent(
        "HTTP 503: Unknown error"
      )
    );
  });
});

// ---------------------------------------------------------------------------
// Candidate-CI churn (plan
// 2026-07-27-coord-green-candidates-discarded-always-zero, F3): three per-repo
// readings on the collapsed row, two fleet totals in the header. `—` is
// UNKNOWN and carries coord's basis / coverage note as its title; it is never
// a 0.
// ---------------------------------------------------------------------------
describe("MergeTrainActivity candidate-CI churn", () => {
  const WEB = "qontinui/qontinui-web";
  const CORE = "qontinui/qontinui-core";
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
  const CI_MINUTES =
    "61.9 CI minutes per landed change in the merge train: 47.4 for test runs right before landing and 14.5 for test runs started early, while the changes ahead were still waiting. The early part is somewhat too high, because it counts every workflow from start to end. Tests on the pull request's own branch are not counted.";
  const unknown: MergeEconomics = {
    green_candidates_discarded: null,
    base_mismatch_discards: null,
    candidate_ci_minutes_per_land: null,
    lands_in_window: 0,
    proposal_age_at_land_p90_secs: null,
    proposal_age_at_land_sample_size: 0,
    proposal_age_at_land_basis: "nothing landed",
    coverage_note: "no candidate CI observed in window",
  };

  it("measured: the three values sit on the collapsed row with coord's basis on hover", () => {
    renderTab({ prs: [pr()], economics: { [WEB]: measured } });
    const cluster = screen.getByTestId(`train-churn-${WEB}`);
    const green = within(cluster).getByTestId("churn-green-discarded");
    expect(green).toHaveTextContent(/^green discarded 15$/);
    expect(green).toHaveAttribute("title", "green candidates discarded in 24h");
    expect(green).not.toHaveAttribute("data-unknown");
    const base = within(cluster).getByTestId("churn-base-move-discards");
    expect(base).toHaveTextContent(/^base-move discards 13$/);
    expect(base).toHaveAttribute("title", "base moved under the candidate");
    const rate = within(cluster).getByTestId("churn-ci-minutes-per-land");
    expect(rate).toHaveTextContent(/^train CI min \/ land 61\.9$/);
    expect(rate).toHaveAttribute("title", CI_MINUTES);
    // A duration renders as one — 29 880 s is 8h — never as a raw second count.
    const age = within(cluster).getByTestId("churn-proposal-age-at-land-p90");
    expect(age).toHaveTextContent(/^proposal→land p90 8h$/);
    expect(age).toHaveAttribute(
      "title",
      "6 lands — first proposal on the branch to land"
    );
    // No raw field names reach the surface (R8).
    expect(cluster).not.toHaveTextContent("green_candidates_discarded");

    expect(screen.getByTestId("train-green-discarded")).toHaveTextContent("15");
    expect(screen.getByTestId("train-green-discarded")).toHaveAttribute(
      "title",
      "green candidates discarded in 24h"
    );
    expect(screen.getByTestId("train-base-move-discards")).toHaveTextContent(
      "13"
    );
  });

  it("drops the line's churn group by the ROW's width, and the detail repeats it", () => {
    renderTab({ prs: [pr()], economics: { [WEB]: measured } });
    const cluster = screen.getByTestId(`train-churn-${WEB}`);
    // Keyed to the row line's own container, never the viewport: a narrowed
    // column drops it too.
    expectRowKeyedReveal(cluster, "@min-[128rem]/train-row:flex");
    const line = within(screen.getByTestId(`train-row-${WEB}`)).getByRole(
      "button"
    );
    expect(line.className.split(/\s+/)).toContain("@container/train-row");

    // ...and the detail reads the same four values at every width, under its
    // own testids, so a query for a line cell never matches two elements.
    const detail = within(expandRow(WEB)).getByTestId(
      `train-churn-detail-${WEB}`
    );
    for (const [id, text] of [
      ["green-discarded", /^green discarded 15$/],
      ["base-move-discards", /^base-move discards 13$/],
      ["ci-minutes-per-land", /^train CI min \/ land 61\.9$/],
      ["proposal-age-at-land-p90", /^proposal→land p90 8h$/],
    ] as const) {
      expect(
        within(detail).getByTestId(`churn-detail-${id}`)
      ).toHaveTextContent(text);
      expect(screen.getAllByTestId(`churn-${id}`)).toHaveLength(1);
    }
    // The sentence behind the minutes is readable without a hover.
    expect(screen.getByTestId(`train-ci-minutes-${WEB}`)).toHaveTextContent(
      CI_MINUTES
    );
  });

  it("partially unknown: the null repo reads — with its coverage note; the total names it", () => {
    renderTab({
      prs: [pr(), pr({ repo: CORE, pr_number: 2 })],
      economics: { [WEB]: measured, [CORE]: unknown },
    });
    const core = screen.getByTestId(`train-churn-${CORE}`);
    for (const id of ["churn-green-discarded", "churn-base-move-discards"]) {
      const cell = within(core).getByTestId(id);
      expect(cell).toHaveTextContent(/—$/);
      expect(cell).not.toHaveTextContent("0");
      expect(cell).toHaveAttribute("data-unknown", "true");
      expect(cell).toHaveAttribute(
        "title",
        "no candidate CI observed in window"
      );
    }
    const rate = within(core).getByTestId("churn-ci-minutes-per-land");
    expect(rate).toHaveTextContent(/—$/);
    expect(rate).toHaveAttribute("data-unknown", "true");
    expect(rate).toHaveAttribute(
      "title",
      "Unknown: nothing landed in the time coord looked at."
    );
    // The age is about LANDS, not candidate CI: a null p90 carries coord's
    // own basis, never the CI coverage note.
    const age = within(core).getByTestId("churn-proposal-age-at-land-p90");
    expect(age).toHaveTextContent(/^proposal→land p90 —$/);
    expect(age).toHaveAttribute("data-unknown", "true");
    expect(age).toHaveAttribute("title", "0 lands — nothing landed");
    expect(
      within(screen.getByTestId(`train-churn-${WEB}`)).getByTestId(
        "churn-green-discarded"
      )
    ).toHaveTextContent(/^green discarded 15$/);

    expect(screen.getByTestId("train-green-discarded")).toHaveTextContent(
      "15 (1 repo unknown)"
    );
    expect(screen.getByTestId("train-base-move-discards")).toHaveTextContent(
      "13 (1 repo unknown)"
    );
  });

  it("before coord's first answer a dash says it is still being read", () => {
    renderTab({ prs: [pr()] });
    const cell = within(screen.getByTestId(`train-churn-${WEB}`)).getByTestId(
      "churn-green-discarded"
    );
    expect(cell).toHaveTextContent(/—$/);
    expect(cell).toHaveAttribute(
      "title",
      expect.stringContaining("Coord has not answered yet")
    );
  });

  it("the two totals say 'did not measure' only once coord has answered", () => {
    const totals = ["train-green-discarded", "train-base-move-discards"];
    for (const [figures, value, why] of [
      [
        { readAt: null, missed: 0 },
        "still reading",
        "Coord has not answered yet",
      ],
      [{ readAt: null, missed: 1 }, "could not be read", "did not answer"],
    ] as const) {
      const { unmount } = renderTab({ prs: [pr()], figures });
      for (const id of totals) {
        const total = screen.getByTestId(id);
        expect(total).toHaveTextContent(value);
        expect(total.title).toContain(why);
        expect(total.title).not.toContain("did not measure");
      }
      unmount();
    }
    renderTab({ prs: [pr()], economics: {} });
    for (const id of totals) {
      const total = screen.getByTestId(id);
      expect(total).toHaveTextContent("—");
      expect(total.title).toContain("did not measure");
    }
  });

  it("all unknown / no row: every reading and both totals read —, never 0", () => {
    renderTab({ prs: [pr()], economics: {} });
    const cluster = screen.getByTestId(`train-churn-${WEB}`);
    for (const id of [
      "churn-green-discarded",
      "churn-base-move-discards",
      "churn-ci-minutes-per-land",
      "churn-proposal-age-at-land-p90",
    ]) {
      const cell = within(cluster).getByTestId(id);
      expect(cell).toHaveTextContent(/—$/);
      expect(cell).toHaveAttribute(
        "title",
        "coord served no merge economics for this repo"
      );
    }
    expect(screen.getByTestId("train-green-discarded")).toHaveTextContent(
      /^Green CI discarded—$/
    );
    expect(screen.getByTestId("train-green-discarded")).toHaveAttribute(
      "title",
      expect.stringContaining("Unknown: coord did not measure it")
    );
    expect(screen.getByTestId("train-base-move-discards")).toHaveTextContent(
      /^Base-move discards—$/
    );
  });
});

describe("MergeTrainActivity backlog and merge pace", () => {
  const WEB = "qontinui/qontinui-web";
  const TEXT = "train merges every 1 h 51 min, most tests take under 57 min";
  const DETAIL =
    "13 changes merged by the train in the last 24 hours. 9 of 10 merge test runs finished within 57 min (40 runs).";

  it("merge pace: whole on the row and in the opened row", () => {
    renderTab({
      prs: [pr()],
      economics: {
        [WEB]: {
          lands_in_window: 13,
          window_hours: 24,
          candidate_ci_p90_secs: 3_400,
          sample_size: 40,
        },
      },
    });
    const pace = screen.getByTestId(`train-pace-${WEB}`);
    expect(pace).toHaveTextContent(TEXT);
    expect(pace).toHaveAttribute("title", `${TEXT}. ${DETAIL}`);
    expect(pace.className).not.toMatch(/truncate|hidden/);
    expandRow(WEB);
    expect(screen.getByTestId(`train-pace-detail-${WEB}`)).toHaveTextContent(
      `${TEXT}. ${DETAIL}`
    );
  });

  it("backlog: amber over the limit, on the row and in the opened row", () => {
    const text = "backlog takes 47 days, limit 3 days";
    const economics = (verdict: string) => ({
      [WEB]: {
        repo_intake: {
          verdict,
          backlog_days: 47.17,
          open_nondraft_prs: 155,
          lands_per_day: 3.29,
          window_days: 7,
          max_days: 3,
          basis: "pr_backlog",
        },
      },
    });
    const { unmount } = renderTab({
      prs: [pr()],
      economics: economics("HOLD"),
    });
    const backlog = screen.getByTestId(`train-backlog-${WEB}`);
    expect(backlog).toHaveTextContent(text);
    expect(backlog.className).toContain("text-amber-200");
    expect(backlog).toHaveAttribute(
      "title",
      expect.stringContaining("155 open pull requests")
    );
    expect(backlog.className).not.toMatch(/truncate|hidden/);
    expandRow(WEB);
    expect(screen.getByTestId(`train-backlog-detail-${WEB}`)).toHaveTextContent(
      `${text}. 155 open pull requests`
    );
    unmount();

    renderTab({ prs: [pr()], economics: economics("LAUNCH") });
    expect(screen.getByTestId(`train-backlog-${WEB}`).className).not.toContain(
      "text-amber-200"
    );
  });

  it("the row's sentence keeps its width; the figures move to a second line", () => {
    renderTab({ prs: [pr()], economics: {} });
    const sentence = screen.getByTestId(`train-sentence-${WEB}`);
    expect(sentence.className.split(/\s+/)).toContain("min-w-[12.5rem]");
    expect(sentence).toHaveAttribute("title", sentence.textContent);

    const figures = screen.getByTestId(`train-figures-${WEB}`);
    expect(figures.parentElement?.className.split(/\s+/)).toContain(
      "flex-wrap"
    );
    expect(figures.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "order-last",
        "basis-full",
        "@min-[128rem]/train-row:order-none",
        "@min-[128rem]/train-row:basis-auto",
      ])
    );
    expect(figures.className).not.toMatch(VIEWPORT_VARIANT);
  });

  it("after a failed first reading the rows say so, not that they still read", () => {
    renderTab({ prs: [pr()], figures: { readAt: null, missed: 1 } });
    const row = screen.getByTestId(`train-row-${WEB}`);
    expect(row).toHaveTextContent("backlog could not be read");
    expect(row).toHaveTextContent("merge pace could not be read");
    const detail = expandRow(WEB);
    expect(detail).toHaveTextContent(
      "backlog could not be read. Coord did not answer."
    );
    expect(detail).not.toHaveTextContent(/still reading|not answered yet/i);
  });

  it("an opened row dates its numbers once two readings were missed", () => {
    const readAt = new Date(2026, 6, 25, 14, 5).getTime();
    const open = (missed: number) => {
      const { unmount } = renderTab({
        prs: [pr()],
        economics: {},
        figures: { readAt, missed },
      });
      const text = expandRow(WEB).textContent;
      unmount();
      return text;
    };
    expect(open(1)).not.toContain("not read since");
    expect(open(2)).toContain("merge figures not read since 14:05");
  });

  it("says still reading before the first answer, and unknown only after one", () => {
    const { unmount } = renderTab({ prs: [pr()] });
    expect(screen.getByTestId(`train-pace-${WEB}`)).toHaveTextContent(
      "merge pace: still reading"
    );
    expect(screen.getByTestId(`train-backlog-${WEB}`)).toHaveTextContent(
      "backlog: still reading"
    );
    expandRow(WEB);
    expect(screen.getByTestId(`train-backlog-detail-${WEB}`).textContent).toBe(
      "backlog: still reading. Coord has not answered yet. The page asks again every minute."
    );
    unmount();
    renderTab({ prs: [pr()], economics: {} });
    expect(screen.getByTestId(`train-pace-${WEB}`)).toHaveTextContent(
      "merge pace unknown"
    );
    expect(screen.getByTestId(`train-backlog-${WEB}`)).toHaveTextContent(
      "backlog unknown"
    );
  });

  it("dates the merge figures in the head of the tab", () => {
    const readAt = new Date(2026, 6, 25, 14, 5).getTime();
    for (const [figures, text, amber] of [
      [{ readAt: null, missed: 0 }, "merge figures: still reading", false],
      [{ readAt: null, missed: 1 }, "merge figures could not be read", true],
      [{ readAt, missed: 1 }, "merge figures read 14:05", false],
      [{ readAt, missed: 2 }, "merge figures not read since 14:05", true],
    ] as const) {
      const { unmount } = renderTab({ prs: [pr()], figures });
      const line = screen.getByTestId("train-figures-read");
      expect(line.textContent).toBe(text);
      expect(line.className.includes("text-amber-200")).toBe(amber);
      unmount();
    }
  });
});

describe("MergeTrainActivity slots figure", () => {
  it("explains a full train without naming a setting or a cause", () => {
    renderTab({
      prs: [pr()],
      health: {
        slots: {
          configured_cap: 3,
          effective_cap: 3,
          dynamic: true,
          online_ci_runners: 3,
          occupied: 3,
          available: 0,
          saturated: true,
          queued_depth: 4,
          oldest_queued_wait_seconds: 2400,
          per_repo_cap: 2,
        },
      },
    });
    const title = screen
      .getByText("Slots", { selector: "p" })
      .closest("[title]")!
      .getAttribute("title");
    expect(title).toContain(
      "3 of 3 merge slots are taken. This is a capacity limit, not a fault: a slot frees up when the proposal in it lands or drops out."
    );
    expect(title).toContain("per-repo cap 2");
    expect(title).not.toMatch(/COORD_|clamped/);
  });

  describe("busy slots while coord sees no CI runner", () => {
    const REASON = "coord counts 0 online CI runners. Bring a runner online.";
    const health: TrainHealth = {
      slots: {
        configured_cap: 3,
        effective_cap: 3,
        dynamic: true,
        cap_basis: "fleet_offline_fallback",
        cap_basis_reason: REASON,
        online_ci_runners: 0,
        occupied: 3,
        available: 0,
        saturated: true,
        queued_depth: 4,
        oldest_queued_wait_seconds: 2400,
        per_repo_cap: 2,
      },
    };

    it("shows coord's reason, and never calls it no fault", () => {
      const { container } = renderTab({ prs: [pr()], health });
      expect(
        screen.getByText(`Reason from coord: ${REASON}`)
      ).toBeInTheDocument();
      expect(container.innerHTML).toContain("no CI runner online");
      expect(container.innerHTML).not.toContain("not a fault");
    });

    it("presenting: keeps the finding and hides coord's words", () => {
      renderTab({ prs: [pr()], health, presenting: true });
      expect(
        screen.getByText("All merge slots busy, no CI runner online")
      ).toBeInTheDocument();
      expect(screen.queryByText(/Reason from coord/)).toBeNull();
    });
  });
});
