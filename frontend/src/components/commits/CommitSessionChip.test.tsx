/**
 * A session's name wraps inside its chip, however long it is and wherever it
 * can break, and the button's title gives the whole of it. The dialog behind
 * the chip fits its five columns.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const SESSION = "11111111-2222-4333-8444-555555555555";
/** 168 characters, the longest of 100 read on 2026-12-23, with no break. */
const LONG_NAME = "gate-continuation:claim:pr:".padEnd(168, "x");

vi.mock("@/lib/api/operations/lineage", () => ({
  getSessionCommits: async () => [
    {
      commit_sha: "a".repeat(40),
      repo: "qontinui/qontinui-coord",
      branch: "main",
      pr_number: 5309,
      agent_session_id: SESSION,
      session_name: null,
      source: "push_report",
      recorded_at: "2026-12-23T10:00:00Z",
    },
  ],
}));

import { CommitSessionChip } from "./CommitSessionChip";

describe("CommitSessionChip", () => {
  it("wraps a long name inside its chip and titles the button with the whole name first", () => {
    render(<CommitSessionChip sessionId={SESSION} sessionName={LONG_NAME} />);
    const button = screen.getByRole("button");
    expect(button).toHaveClass("max-w-full");
    expect(button.getAttribute("title")).toMatch(new RegExp(`^${LONG_NAME} `));
    expect(button.getAttribute("title")).toContain(SESSION);
    const name = within(button).getByText(LONG_NAME);
    expect(name).toHaveClass("line-clamp-6");
    const chip = name.parentElement!;
    expect(chip).toHaveClass("whitespace-normal", "wrap-anywhere");
    expect(chip).not.toHaveClass("whitespace-nowrap");
  });

  it("titles an unnamed session by its id", () => {
    render(<CommitSessionChip sessionId={SESSION} sessionName={null} />);
    expect(screen.getByRole("button")).toHaveAttribute(
      "title",
      `View commits for session ${SESSION}`
    );
  });

  it("opens a dialog wide enough for its five columns, whose cells may wrap", async () => {
    const user = userEvent.setup();
    render(<CommitSessionChip sessionId={SESSION} sessionName={LONG_NAME} />);
    await user.click(screen.getByRole("button"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("sm:max-w-2xl");
    const table = await within(dialog).findByRole("table");
    const cells = table.querySelectorAll("th, td");
    expect(cells).toHaveLength(10);
    for (const cell of cells) {
      expect(cell).toHaveClass("px-2");
      expect(cell).not.toHaveClass("whitespace-nowrap");
    }
  });
});
