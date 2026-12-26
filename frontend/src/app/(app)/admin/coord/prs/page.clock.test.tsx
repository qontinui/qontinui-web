/**
 * /admin/coord/prs — only the time stamps tick once a second.
 *
 * Plan 2026-12-23-the-gates-page-redraws-every-row-each-second-and-hangs-its-own-tests-on-a-busy-host.
 * The page held a 1 s clock in its own state, so every tick redrew every pull
 * request row. The real table is rendered here and its draws are counted
 * through a per-row child, so the result does not depend on host speed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { PrRow } from "@/services/admin-dev-service";

const getPrs = vi.fn();
const rowDrawn = vi.fn();

vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: {
    getPrs: (...args: unknown[]) => getPrs(...args),
  },
}));
vi.mock("@/components/operations/PrHoldControl", () => ({
  PrHoldControl: ({ prNumber }: { prNumber: number }) => {
    rowDrawn(prNumber);
    return null;
  },
}));
vi.mock("./_components/DeployStatusStrip", () => ({
  DeployStatusStrip: () => null,
}));

import CoordPrsPage from "./page";

// CLEAN, so no row is "Recalibrating" and the 8 s forced re-read never starts.
function openRow(n: number): PrRow {
  return {
    repo: "acme/widgets",
    pr_number: n,
    branch: `feat/${n}`,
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
    merge_status: "ready",
    blocking_summary: "",
    escalation_alert_id: null,
    proposal_status: null,
    proposal_age_secs: null,
  };
}

describe("/admin/coord/prs clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("the 1 s label clock never redraws the rows; the 30 s one does", async () => {
    // Break: hold a 1 s clock in the page. Every tick then redraws every row.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    getPrs.mockResolvedValue({ prs: [openRow(1), openRow(2)], total: 2 });
    render(<CoordPrsPage />);
    await waitFor(() => expect(rowDrawn).toHaveBeenCalledWith(2));
    const label = () => screen.getByTestId("prs-updated-ago").textContent;

    // Pause the 45 s poll: only the page's own 30 s tick may redraw below.
    fireEvent.click(screen.getByTestId("prs-autorefresh-toggle"));
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    rowDrawn.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(9_000);
    });
    expect(label()).toMatch(/^updated 1\ds ago$/);
    expect(rowDrawn).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(21_000);
    });
    expect(rowDrawn).toHaveBeenCalled();
    expect(getPrs).toHaveBeenCalledTimes(1);
  });
});
