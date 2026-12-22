/**
 * PlanOfAttackPanel — coord's ranked work list at the top of the pipeline page
 * (plan `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`,
 * D2/D3). The contract pinned hardest is the one the plan names: a coord that
 * does not serve the route is UNAVAILABLE, said in words, and never rendered
 * as an empty plan; a failed read is UNREADABLE, never empty either.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));

import { PlanOfAttackPanel } from "./PlanOfAttackPanel";

function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const PLAN = {
  generated_at: "2026-12-21T15:00:00Z",
  fleet_blockers: [
    {
      kind: "repair_dispatch_halted",
      reason: "pass_key_halted",
      affected_prs: 112,
      remedy: "Clear the halted pass key.",
    },
    { kind: "verdicts_stale", affected_prs: 367, remedy: "Re-evaluate." },
  ],
  work_items: [
    {
      rank: 2,
      kind: "pr",
      pr: "qontinui/qontinui-web#1823",
      why: "unblocks 3",
      next_step: {
        action: "resolve_conflict",
        actor: "agent_session",
        session_kind: "resolve-conflict",
        skill: "/resolve-conflicting-pr",
        evidence: "fresh",
        owner_session: null,
      },
    },
    {
      rank: 1,
      kind: "check_cluster",
      repo: "qontinui/qontinui-claude-config",
      signature: {
        key: "abc",
        checks: ["frontmatter (7)"],
        cluster_size: 2,
        red_on_default_branch: false,
      },
      prs: [
        "qontinui/qontinui-claude-config#10",
        "qontinui/qontinui-claude-config#11",
      ],
      session_kind: "fix-red",
      why: "one fix clears 2 PRs",
    },
  ],
  claimed: [
    {
      rank: 3,
      kind: "pr",
      pr: "qontinui/qontinui-runner#2192",
      next_step: {
        action: "fix_red",
        actor: "agent_session",
        evidence: "fresh",
        owner_session: { session_id: "feedfacecafebeef", via: "pr_fix_claim" },
      },
    },
  ],
  no_action: { land_in_train: 22, wait_ci: 71, park_superseded: 80 },
};

describe("PlanOfAttackPanel", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    window.localStorage.clear();
  });

  it("UNAVAILABLE (coord 404 marker): one line saying so, no empty plan", async () => {
    fetchMock.mockResolvedValue(
      answer({ plan_of_attack_unavailable: true, reason: "coord_route_absent" })
    );
    render(<PlanOfAttackPanel />);

    const note = await screen.findByTestId("plan-of-attack-unavailable");
    expect(note).toHaveTextContent("coord does not serve a plan of attack yet");
    expect(note.dataset.reason).toBe("coord_route_absent");
    expect(screen.queryByTestId("plan-of-attack-body")).not.toBeInTheDocument();
    expect(screen.queryByText(/ranked no work items/)).not.toBeInTheDocument();
  });

  it("UNAVAILABLE (web 404): the same line", async () => {
    fetchMock.mockResolvedValue(new Response("Not Found", { status: 404 }));
    render(<PlanOfAttackPanel />);
    const note = await screen.findByTestId("plan-of-attack-unavailable");
    expect(note.dataset.reason).toBe("web_route_absent");
  });

  it("UNREADABLE: a failed read says so and never reads as an empty plan", async () => {
    fetchMock.mockResolvedValue(new Response("gateway", { status: 502 }));
    render(<PlanOfAttackPanel />);
    expect(await screen.findByTestId("plan-of-attack-error")).toHaveTextContent(
      "could not be read"
    );
    expect(screen.getByText("unreadable")).toBeInTheDocument();
    expect(screen.queryByText(/ranked no work items/)).not.toBeInTheDocument();
  });

  it("AVAILABLE: blockers, ranked items, claimed sub-list and no-action tallies", async () => {
    fetchMock.mockResolvedValue(answer(PLAN));
    render(<PlanOfAttackPanel />);

    await screen.findByTestId("plan-of-attack-body");
    // Collapsed-panel signal (R7): the counts ride in the header.
    expect(screen.getByText(/2 fleet blockers/)).toBeInTheDocument();
    expect(screen.getByText(/2 work items/)).toBeInTheDocument();

    const blockers = screen.getAllByTestId("plan-of-attack-blocker");
    expect(blockers).toHaveLength(2);
    expect(blockers[0]).toHaveTextContent("Repair dispatch is halted");
    expect(blockers[0]).toHaveTextContent("112 PRs");
    expect(blockers[1]).toHaveTextContent("Merge verdicts are stale");

    // Ranked by coord's rank, not by served order.
    const items = screen.getAllByTestId("plan-of-attack-item");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("#1");
    expect(items[0]).toHaveTextContent(
      "frontmatter (7) in qontinui-claude-config · 2 PRs"
    );
    expect(items[1]).toHaveTextContent("qontinui-web#1823 · Resolve conflict");
    expect(within(items[1]!).getByTestId("next-step-cell")).toBeInTheDocument();

    const claimed = screen.getAllByTestId("plan-of-attack-claimed-item");
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toHaveTextContent("claimed by feedface");

    const tallies = screen.getByTestId("plan-of-attack-no-action");
    expect(tallies).toHaveTextContent("80 superseded");
    expect(tallies).toHaveTextContent("71 waiting on CI");
    expect(tallies).toHaveTextContent("22 landing in train");
  });

  it("a check cluster expands to its PRs, each a GitHub link", async () => {
    fetchMock.mockResolvedValue(answer(PLAN));
    render(<PlanOfAttackPanel />);
    const items = await screen.findAllByTestId("plan-of-attack-item");
    fireEvent.click(items[0]!.querySelector("[data-console-row]")!);

    const prs = screen.getByTestId("plan-of-attack-cluster-prs");
    const links = within(prs).getAllByTestId("plan-of-attack-pr-link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://github.com/qontinui/qontinui-claude-config/pull/10",
      "https://github.com/qontinui/qontinui-claude-config/pull/11",
    ]);
  });

  it("an empty served plan IS a reading, and says nothing is ranked", async () => {
    fetchMock.mockResolvedValue(
      answer({ fleet_blockers: [], work_items: [], no_action: {} })
    );
    render(<PlanOfAttackPanel />);
    await screen.findByTestId("plan-of-attack-body");
    expect(
      screen.getByText("Nothing blocks the whole fleet.")
    ).toBeInTheDocument();
    expect(screen.getByText("coord ranked no work items.")).toBeInTheDocument();
  });

  it("an unserved no_action reads as '–', not as zero", async () => {
    fetchMock.mockResolvedValue(answer({ fleet_blockers: [], work_items: [] }));
    render(<PlanOfAttackPanel />);
    await screen.findByTestId("plan-of-attack-body");
    expect(screen.getByTestId("plan-of-attack-no-action")).toHaveTextContent(
      "–"
    );
  });
});
