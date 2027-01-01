import { describe, expect, it } from "vitest";
import type { DevOverview } from "@/services/admin-dev-service";
import {
  WAITING_NOT_READ,
  afterFailure,
  approvalsLine,
  nothingElsewhere,
  questionsLine,
  readApprovals,
  readQuestions,
  waitingFigure,
  type WaitingCount,
} from "./waitingElsewhere";

const read = (over: Partial<WaitingCount> = {}): WaitingCount => ({
  state: "read",
  count: 0,
  exact: true,
  stale: false,
  cleanup: null,
  oldest: null,
  ...over,
});

function overview(
  rows: { prompt: string; created_at: string }[],
  over: Record<string, unknown> = {}
): DevOverview {
  return {
    generated_at: "2027-01-01T00:00:00Z",
    gates: rows.map((r, i) => ({
      gate_id: `g${i}`,
      verdict: "open",
      clearance_audience: "operator",
      muted: false,
      predicate: { kind: "operator_approval", prompt: r.prompt },
      created_at: r.created_at,
    })),
    counts: { open: 9000 },
    matching_total: rows.length,
    filters_applied: {
      verdict: "open",
      audience: "operator",
      predicate_kind: "operator_approval",
      muted: false,
    },
    ...over,
  } as unknown as DevOverview;
}

const ROWS = [
  {
    prompt: "Reap branch qontinui/web:agent/x?",
    created_at: "2026-12-01T00:00:00Z",
  },
  {
    prompt: "Reap branch protection rules by hand",
    created_at: "2026-06-05T00:00:00Z",
  },
  { prompt: "Run it with sudo", created_at: "not a time" },
];

describe("readApprovals", () => {
  it("counts, splits out branch clean-up and dates the oldest", () => {
    expect(readApprovals(overview(ROWS))).toEqual(
      read({ count: 3, cleanup: 1, oldest: "2026-06-05T00:00:00Z" })
    );
  });

  it("states no split and no oldest when the page is not the whole set", () => {
    const cut = readApprovals(overview(ROWS, { matching_total: 700 }));
    expect(cut).toEqual(read({ count: 700 }));
  });

  it("a cold-start answer is not a reading; a kept one is stale", () => {
    expect(readApprovals(overview([], { coord_error: "down" }))).toBeNull();
    expect(readApprovals(null)).toBeNull();
    expect(
      readApprovals(
        overview(ROWS, { coord_error: "down", coord_reconnecting: true })
      )?.stale
    ).toBe(true);
  });
});

describe("readQuestions", () => {
  it("reads the server total; a body without a list is not a reading", () => {
    expect(readQuestions({ questions: [{}], total: 276 })?.count).toBe(276);
    expect(readQuestions({ error: "x" })).toBeNull();
  });
});

describe("words", () => {
  it("never shows a zero that was not read", () => {
    expect(waitingFigure(WAITING_NOT_READ)).toBe("–");
    expect(waitingFigure(afterFailure(WAITING_NOT_READ))).toBe("–");
    expect(approvalsLine(WAITING_NOT_READ)).toBe("Counting…");
    expect(questionsLine(afterFailure(WAITING_NOT_READ))).toBe(
      "The count could not be read."
    );
  });

  it("keeps and marks the last count after a failure", () => {
    const kept = afterFailure(read({ count: 5 }));
    expect(waitingFigure(kept)).toBe("5");
    expect(questionsLine(kept)).toContain("Last known count");
  });

  it("names the split", () => {
    expect(approvalsLine(read({ count: 429, cleanup: 363 }))).toBe(
      "363 are about deleting old branches, 66 are not."
    );
    expect(approvalsLine(read({ count: 2, cleanup: 2 }))).toBe(
      "All are about deleting old branches."
    );
    expect(approvalsLine(read({ count: 2, cleanup: 0 }))).toBe("");
    expect(waitingFigure(read({ count: 50, exact: false }))).toBe(
      "at least 50"
    );
  });

  it("none seen with more unread is neither a zero nor 'at least 0'", () => {
    const floor = read({ count: 0, exact: false });
    expect(waitingFigure(floor)).toBe("–");
    expect(approvalsLine(floor)).toContain("there may be more");
    expect(questionsLine(floor)).toContain("there may be more");
    expect(waitingFigure(read())).toBe("0");
  });
});

describe("nothingElsewhere", () => {
  it("holds only for two current, exact zeros", () => {
    expect(nothingElsewhere(read(), read())).toBe(true);
    expect(nothingElsewhere(read({ count: 1 }), read())).toBe(false);
    expect(nothingElsewhere(read(), WAITING_NOT_READ)).toBe(false);
    expect(nothingElsewhere(read({ stale: true }), read())).toBe(false);
    expect(nothingElsewhere(read({ exact: false }), read())).toBe(false);
  });
});
