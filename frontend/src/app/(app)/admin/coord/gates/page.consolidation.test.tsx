/**
 * `/admin/coord/gates` is the ONE gates surface — Verification 9 of plan
 * `2026-08-25-coord-console-intent-and-devops-sections` Phase 4.
 *
 * Three separate claims, each of which fails differently:
 *
 *  1. **Pre-condition, not a new capability.** Every action the deleted
 *     `components/operations/GatesPanel` offered was already reachable here,
 *     and this page holds a strict superset. Asserted at the source, against
 *     `GateActions.tsx`, so a regression that quietly drops one of those verbs
 *     is caught — that is the whole reason the panel could be deleted without
 *     porting anything.
 *  2. **The loss is stated where the toggle was.** `exclude_orphans` is
 *     unportable (coord's `/coord/dev-overview` has no such param, and the
 *     filter needs repo state `GateOverviewRow` does not carry), so the page
 *     says orphaned residue is visible rather than dropping the filter in
 *     silence.
 *  3. **One list read survives.** No non-test module imports `useGatesStream`
 *     or `gatesListUrl`, and the operations barrel no longer exports
 *     `GatesPanel`. Grep-level, because that is the level the duplication
 *     lived at.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const getOverview = vi.fn();

vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: {
    getOverview: (...args: unknown[]) => getOverview(...args),
  },
}));
vi.mock("./_components/SummaryCards", () => ({ SummaryCards: () => null }));
vi.mock("./_components/GatesTable", () => ({ GatesTable: () => null }));
vi.mock("./_components/RolloutPanel", () => ({ RolloutPanel: () => null }));
vi.mock("./_components/ShadowReap", () => ({ ShadowReapGroups: () => null }));

// The All view: the gates themselves, not only the operator's approvals.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams("view=all"),
}));

import CoordGatesPage from "./page";
import { stripComments } from "@/test/stripComments";

const SRC_DIR = join(__dirname, "..", "..", "..", "..", "..");
const GATE_ACTIONS = readFileSync(
  join(__dirname, "_components", "GateActions.tsx"),
  "utf8"
);

function emptyOverview() {
  return {
    generated_at: "2026-08-25T12:00:00+00:00",
    gates: [],
    counts: {
      total: 0,
      open: 0,
      cleared: 0,
      cleared_today: 0,
      failed: 0,
      stale: 0,
      muted: 0,
      snoozed: 0,
      archived: 0,
      would_reap: 0,
    },
    rollouts: {
      auto_merge: { enabled: [], disabled: [] },
      auto_merge_enabled: true,
      features: [],
    },
  };
}

describe("the surviving gates surface", () => {
  beforeEach(() => {
    getOverview.mockReset();
    getOverview.mockResolvedValue(emptyOverview());
  });

  it("still offers every verb the deleted panel had, plus the four it never had", () => {
    // The panel's set. If one of these disappears from GateActions, the
    // consolidation stopped being lossless and this catches it.
    for (const url of [
      "approveGate",
      "reopenGate",
      "muteGate",
      "unmuteGate",
      "snoozeGate",
    ]) {
      expect(GATE_ACTIONS).toContain(url);
    }
    // The page-only superset — the reason this side won.
    for (const url of [
      "rejectGate",
      "forceClearGate",
      "cancelGateContinuation",
      "setGateAudience",
    ]) {
      expect(GATE_ACTIONS).toContain(url);
    }
  });

  it("says gates on closed pull requests are listed, where the filter's toggle used to be", async () => {
    render(<CoordGatesPage />);

    const note = await screen.findByTestId("gates-orphans-note");
    // Said in the operator's words, without the API parameter's name.
    expect(note.textContent).toMatch(/including gates on closed pull requests/);
    // In the filter-control row, beside Archived / Would-reap — not in a
    // footnote at the bottom of the page.
    const archived = screen.getByTestId("gates-archived-toggle");
    expect(note.parentElement).toBe(archived.parentElement);
  });

  it("carries the content anchors the deleted panel owned", async () => {
    // A coord with the paged read, answering an empty open set: the empty
    // state says so (plan 2026-12-02-coord-gates-page-cannot-reach-gates-
    // older-than-its-newest-200 Phase 2 item 7).
    getOverview.mockResolvedValue({
      ...emptyOverview(),
      matching_total: 0,
      cursor_applied: false,
      filters_applied: { verdict: "open", archived_excluded: true },
    });
    render(<CoordGatesPage />);

    await waitFor(() =>
      expect(screen.getByTestId("gates-empty")).toBeInTheDocument()
    );
    expect(screen.getByTestId("gates-empty").textContent).toBe(
      "No open gates in this tenant"
    );
    expect(
      document.querySelector('[data-content-id="heading-gates"]')
    ).not.toBeNull();
    expect(
      document.querySelector('[data-content-id="gates-empty-state"]')
    ).not.toBeNull();
  });

  it("says an older coord's empty answer is unfiltered, beside the same anchor", async () => {
    // The page-less envelope (a coord without the paged read).
    render(<CoordGatesPage />);
    await waitFor(() =>
      expect(screen.getByTestId("gates-empty")).toBeInTheDocument()
    );
    // (The skew notice itself renders beside the table, which this file
    // stubs; page.reach.test.tsx test 29 asserts the two together.)
    expect(screen.getByTestId("gates-empty").textContent).toBe(
      "No gates returned"
    );
  });
});

describe("exactly one gates LIST read remains", () => {
  /** Every `.ts`/`.tsx` under `src/`, tests excluded. */
  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        sourceFiles(full, out);
      } else if (
        (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
        !entry.includes(".test.")
      ) {
        out.push(full);
      }
    }
    return out;
  }

  const files = sourceFiles(SRC_DIR);

  /**
   * Source with comments removed.
   *
   * A docblock may NAME the deleted symbols to explain why they are gone and
   * to forbid a second list read (`operations/utils.ts` carried such a note
   * until its gate builders moved to `lib/api/operations/coordGates.ts`).
   * That kind of note is the point of the delete, not a violation of it — a
   * grep that failed on it would push the next author to remove the
   * explanation.
   */
  function code(path: string): string {
    return stripComments(path, readFileSync(path, "utf8"));
  }

  it("finds the src tree it is asserting over", () => {
    // Without this the two greps below would pass vacuously on an empty list.
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain(
      join(SRC_DIR, "components", "operations", "utils.ts")
    );
  });

  it("has no module left that reads /operations/gates/list", () => {
    const offenders = files.filter((f) => {
      // Parse only the files whose raw text names one of the symbols.
      const raw = readFileSync(f, "utf8");
      if (!/useGatesStream|gatesListUrl|GATES_LIST_API/.test(raw)) return false;
      const src = stripComments(f, raw);
      return (
        /\bfrom\s+["'][^"']*useGatesStream["']/.test(src) ||
        /\bgatesListUrl\b/.test(src) ||
        /\bGATES_LIST_API\b/.test(src)
      );
    });
    expect(offenders).toEqual([]);
  });

  // Plan 2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200
  // Phase 3 (fix in passing, test 3): the agent-claims dashboard stopped
  // deciding — the one decision surface with full reach is this page.
  it("leaves the agent-claims dashboard no approve or reject verb", () => {
    const dashboard = join(
      SRC_DIR,
      "components",
      "admin",
      "agent-claims",
      "AgentClaimsDashboard.tsx"
    );
    expect(files).toContain(dashboard);
    const src = code(dashboard);
    expect(src).not.toMatch(/\bapproveGate\b/);
    expect(src).not.toMatch(/\brejectGate\b/);
  });

  it("deleted the panel, its test, and its stream hook outright", () => {
    for (const gone of [
      join(SRC_DIR, "components", "operations", "GatesPanel.tsx"),
      join(SRC_DIR, "components", "operations", "GatesPanel.test.tsx"),
      join(SRC_DIR, "components", "operations", "useGatesStream.ts"),
    ]) {
      expect(existsSync(gone)).toBe(false);
    }
  });

  it("no longer exports GatesPanel from the operations barrel", () => {
    const barrel = readFileSync(
      join(SRC_DIR, "components", "operations", "index.ts"),
      "utf8"
    );
    expect(barrel).not.toContain("GatesPanel");
  });
});
