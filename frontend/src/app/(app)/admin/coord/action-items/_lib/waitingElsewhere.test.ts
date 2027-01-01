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
  gaps: 0,
  gapsExact: true,
  reports: 0,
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

/** Approvals say nothing about gaps and reports. */
const APPROVALS = { gaps: null, gapsExact: false, reports: null };
const NO_GAPS = { questions: [], total: 0 };

describe("readApprovals", () => {
  it("counts, splits out branch clean-up and dates the oldest", () => {
    expect(readApprovals(overview(ROWS))).toEqual(
      read({
        ...APPROVALS,
        count: 3,
        cleanup: 1,
        oldest: "2026-06-05T00:00:00Z",
      })
    );
  });

  it("states no split and no oldest when the page is not the whole set", () => {
    const cut = readApprovals(overview(ROWS, { matching_total: 700 }));
    expect(cut).toEqual(read({ ...APPROVALS, count: 700 }));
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
  it("counts the questions apart from gaps and reports", () => {
    const report = { context: '{"source":"coord.alerts"}' };
    const gap = { question_id: "g", context: "POLICY_GAP {}" };
    const q = readQuestions(
      { questions: [{}, gap, report, report], total: 4 },
      { questions: [gap], total: 1 }
    );
    expect(q).toEqual(read({ count: 1, gaps: 1, reports: 2 }));
    expect(q && questionsLine(q)).toBe(
      "From agents, addressed to you. Not counted: 1 policy gap and 2 automatic reports."
    );
  });

  it("is a minimum when more wait than were read; a body without a list is not a reading", () => {
    const cut = readQuestions({ questions: [{}], total: 276 }, NO_GAPS);
    expect(cut).toEqual(read({ count: 1, exact: false, gapsExact: false }));
    expect(readQuestions({ error: "x" }, NO_GAPS)).toBeNull();
  });

  it("counts a gap put to an agent once, and an unread gap list is not none", () => {
    const empty = { questions: [], total: 0 };
    const other = { question_id: "x", context: "POLICY_GAP {}" };
    const q = readQuestions(empty, { questions: [other], total: 1 });
    expect(q?.gaps).toBe(1);
    expect(q && nothingElsewhere(read(), q)).toBe(false);
    // A cut gap list leaves the questions' own count exact.
    const cut = readQuestions(empty, { questions: [other], total: 201 });
    expect(cut && waitingFigure(cut)).toBe("0");
    expect(cut && questionsLine(cut)).toContain("at least 1 policy gap");
    const none = readQuestions(empty, { questions: [], total: 201 });
    expect(none && nothingElsewhere(read(), none)).toBe(false);
    const unread = readQuestions(empty, null);
    expect(unread?.gaps).toBeNull();
    expect(unread && questionsLine(unread)).toContain(
      "Policy gaps could not be read."
    );
    expect(unread && nothingElsewhere(read(), unread)).toBe(false);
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
    // A zero is a claim about now.
    expect(waitingFigure(afterFailure(read()))).toBe("–");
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
    expect(nothingElsewhere(read(), read({ reports: 1 }))).toBe(false);
    expect(nothingElsewhere(read(), read({ gaps: 1 }))).toBe(false);
    expect(nothingElsewhere(read(), WAITING_NOT_READ)).toBe(false);
    expect(nothingElsewhere(read({ stale: true }), read())).toBe(false);
    expect(nothingElsewhere(read({ exact: false }), read())).toBe(false);
  });
});
