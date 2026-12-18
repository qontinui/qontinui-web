/**
 * The Train tab with a repo whose main CI verdict is coord's `deploy_red`
 * (plan `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`
 * Phase 2.4). Entered where the population enters: the REAL
 * `MergeTrainActivity` mounts the REAL `CiRepoStrip` (its only caller), and
 * only the CI transport, the network and auth are faked. Its own file because
 * `MergeTrainActivity.test.tsx` stubs the strip out.
 */

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async () => new Response("null", { status: 404 }),
  },
}));
const ciStream = vi.hoisted(() => ({
  row: {
    repo: "qontinui/qontinui-web",
    main_verdict: "deploy_red",
    open_pr_checks: { success: 0, failure: 0, pending: 0 },
    latest_details_url: null,
    main_head_sha: "abc123",
  },
}));
vi.mock("./useCiStatusStream", () => ({
  useCiStatusStream: () => ({
    byRepo: new Map([[ciStream.row.repo, ciStream.row]]),
    connected: true,
    seeded: true,
    error: null,
  }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

import { MergeTrainActivity } from "./MergeTrainActivity";
import { buildRepoTrainRows, buildTrainSummary } from "./trainActivity";
import {
  ATTENTION_DOT_CLASS,
  AUTHOR_DOT_RING,
} from "@/components/console/statusRow";
import { TooltipProvider } from "@/components/ui/tooltip";

describe("MergeTrainActivity — a repo whose deploy is red", () => {
  it("shows the strip's deploy: red badge on a hollow red dot, with Notify when green disabled", () => {
    const now = Date.parse("2026-09-12T12:00:00Z");
    const rows = buildRepoTrainRows([], [], null, now);
    const summary = buildTrainSummary(null, rows, now);
    // The app mounts a TooltipProvider above every page.
    render(
      <TooltipProvider>
        <MergeTrainActivity summary={summary} rows={rows} loaded query="" />
      </TooltipProvider>
    );

    const strip = screen.getByTestId("ci-repo-strip");
    const row = strip.querySelector<HTMLElement>(
      '[data-ci-repo="qontinui/qontinui-web"]'
    );
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute("data-ci-tone", "deploy_red");

    const badge = row!.querySelector("[data-status-kind]");
    expect(badge?.getAttribute("data-status-kind")).toBe("deploy_red");
    expect(badge?.textContent).toBe("✕ deploy: red");

    // A hollow ring, never the filled dot of a red main.
    const dot = row!.querySelector("[aria-label^='Deploy red']");
    expect(dot).not.toBeNull();
    expect(dot!.className).toContain(AUTHOR_DOT_RING);
    expect(dot!.className).not.toContain(ATTENTION_DOT_CLASS.author);

    // A CiGreen gate cannot answer for the deploy, so it is not offered.
    expect(
      within(row!).getByRole("button", { name: /Notify when green/ })
    ).toBeDisabled();
  });
});
