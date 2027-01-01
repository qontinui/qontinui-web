/**
 * The console layout with a repo whose main is red AND whose push-only deploy
 * workflow still counts toward main-red (plan
 * `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`
 * Phase 2.4). Entered where the population enters: the REAL `CoordLayout`
 * mounts the REAL `RedMainBanner`, and only the network, the router and the
 * nav are faked. So the deploy row's headline, and its tooltip's worded
 * blocking reason and aged `blocking_since`, are read off the page an
 * operator actually loads.
 */

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
vi.mock("@/components/admin/coord/CoordNav", () => ({
  default: () => <nav data-testid="coord-nav" />,
}));

const wire = vi.hoisted(() => ({
  REPO: "qontinui/qontinui-web",
  NOW: Date.parse("2026-09-12T12:00:00Z"),
  respond(url: string): Response {
    if (url.includes("/alerts")) {
      return new Response(
        JSON.stringify([
          {
            id: 1,
            alert_key: `red_main:${wire.REPO}`,
            severity: "critical",
            kind: "red_main",
            first_seen_at: "2026-09-12T09:00:00Z",
            detail: { repo: wire.REPO, workflows: ["CI"], blocked_pr_count: 1 },
          },
          {
            id: 2,
            alert_key: `deploy_red:${wire.REPO}`,
            severity: "critical",
            kind: "deploy_red",
            first_seen_at: "2026-09-12T09:30:00Z",
            detail: {
              repo: wire.REPO,
              workflows: ["Deploy backend"],
              blocks_merging: true,
              blocking_reason: "push_only_proof_pending",
              // Two hours before NOW: aged, never shown raw.
              blocking_since: "2026-09-12T10:00:00Z",
              blocking_workflows: ["Deploy backend"],
            },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("null", { status: 404 });
  },
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (url: string) => wire.respond(url),
  },
}));

import CoordLayout from "./layout";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(wire.NOW);
});

afterEach(() => {
  vi.useRealTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("CoordLayout — a deploy still counted toward main-red", () => {
  it("words the deploy row beside the red main, with coord's blocking reason and its age in its details", async () => {
    window.history.replaceState(null, "", "/admin/coord/spawns");
    const { container } = render(
      <CoordLayout>
        <p>Console page</p>
      </CoordLayout>
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("red-main-banner-row")).toHaveLength(2)
    );
    const rows = screen.getAllByTestId("red-main-banner-row");
    expect(rows.map((r) => r.getAttribute("data-alert-kind"))).toEqual([
      "red_main",
      "deploy_red",
    ]);
    const deploy = rows[1]!;
    expect(deploy).toHaveAttribute("data-blocks-merging", "true");

    expect(deploy).toHaveTextContent(
      `Deploy is red on ${wire.REPO} for 2h 30m`
    );
    expect(deploy).toHaveTextContent("still counted against main");
    fireEvent.click(within(deploy).getByTestId("red-main-details-toggle"));
    expect(deploy).toHaveTextContent(
      "Deploy backend counts against the main branch until it is confirmed " +
        "that no pull request can run it, as do the failing checks above."
    );
    // blockingReasonText + blockingSinceLabel, through the layout.
    expect(
      within(deploy).getByTestId("red-main-detail-counted").textContent
    ).toBe(
      "it is not yet confirmed that no pull request can run this workflow, " +
        "counted against main for 2h 0m"
    );
    // Machine vocabulary and the raw timestamp stay off the page (R8).
    expect(container.innerHTML).not.toContain("push_only_proof_pending");
    expect(container.innerHTML).not.toContain("2026-09-12T10:00:00Z");
  });
});
