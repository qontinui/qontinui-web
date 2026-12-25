/**
 * "Recent commits" fits its seven columns into the page at 1280 px: narrow
 * padding, a date that may wrap, and a floor for the Session column, whose
 * names may break anywhere and would otherwise shrink it to a few characters.
 */

import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/api/operations/lineage", () => ({
  getLineageStats: async () => ({
    totals: { commits: 1, attributed: 1, sessions: 1, repos: 1 },
    by_source: [{ source: "push_report", commits: 1 }],
    top_sessions: [],
    by_repo_day: [],
  }),
  isSchemaMigrationPending: () => false,
  getRecentCommits: async () => [
    {
      commit_sha: "b".repeat(40),
      repo: "qontinui/qontinui-web",
      branch: "main",
      pr_number: 1,
      agent_session_id: "11111111-2222-4333-8444-555555555555",
      session_name: "a session",
      source: "push_report",
      recorded_at: "2026-12-23T10:00:00Z",
    },
  ],
}));

import { CommitLineage } from "./CommitLineage";

it("gives Recent commits columns that fit, and its Session column a floor", async () => {
  render(<CommitLineage />);
  const session = await screen.findByRole("columnheader", { name: "Session" });
  const cells = session.closest("table")!.querySelectorAll("th, td");
  expect(cells).toHaveLength(14);
  for (const cell of cells) {
    expect(cell, cell.textContent ?? "").toHaveClass("px-2");
    expect(cell, cell.textContent ?? "").not.toHaveClass("whitespace-nowrap");
  }
  expect(session).toHaveClass("min-w-50");
});
