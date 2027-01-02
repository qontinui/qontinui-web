import { describe, expect, it } from "vitest";
import type { CitationRow } from "@/lib/api/operations/coordPlans";
import {
  changesLine,
  changesMissing,
  pullRequestsLine,
  sessionsLine,
} from "./closedLines";
import { readPlanProgress } from "./readPlanProgress";
import { answer, daysAgo, gate, gatesOf, input, NOW, STARTS } from "./testData";
import {
  mapPart,
  NOT_READ,
  read,
  READING,
  type PlanProgressInput,
  type ServedSession,
} from "./types";

const progressOf = (more: Partial<PlanProgressInput> = {}) =>
  readPlanProgress(input(more));

const session = (more: Partial<ServedSession> = {}): ServedSession => ({
  session_id: "00000000-0000-4000-8000-000000000001",
  name: "web-frames",
  computer: "node3",
  via: "gate",
  gate_id: null,
  phase_name: "Phase 2",
  started_at: daysAgo(3),
  last_report_at: daysAgo(2),
  ended_at: daysAgo(2),
  end: "finished",
  closing_line: null,
  ...more,
});

const withSessions = (...items: ServedSession[]) =>
  read(
    answer({
      sessions: { state: "read", total: items.length, unresolved: 0, items },
    })
  );

describe("the closed line of the sessions", () => {
  it("says how many there are and whether one still runs", () => {
    const line = (...items: ServedSession[]) =>
      sessionsLine(progressOf({ answer: withSessions(...items) }).sessions);
    expect(line(session())).toBe("1 session. It has ended.");
    expect(line(session({ ended_at: null, end: "open" }))).toBe(
      "1 session. It has not ended yet."
    );
    expect(line(session({ ended_at: null, end: null }))).toBe(
      "1 session. Whether it has ended is not known."
    );
    expect(
      line(session(), session({ session_id: "b", ended_at: null, end: "open" }))
    ).toBe("2 sessions. One has not ended yet.");
    expect(line(session(), session({ session_id: null, name: null }))).toBe(
      "Up to 2 sessions. All have ended."
    );
    const lost = session({ session_id: "c", ended_at: null, end: null });
    const open = session({ session_id: "b", ended_at: null, end: "open" });
    expect(line(session(), lost)).toBe(
      "2 sessions. For one it is not known whether it has ended."
    );
    expect(line(lost, { ...lost, session_id: "d" })).toBe(
      "2 sessions. For 2 it is not known whether they have ended."
    );
    expect(line(session(), open, lost)).toBe(
      "3 sessions. One has not ended yet, and for one more it is not known."
    );
    expect(line()).toBe("None is known to have worked on it.");
    const known = progressOf({
      answer: read(
        answer({
          sessions: {
            state: "read",
            total: 141,
            unresolved: 0,
            items: [session(), session({ session_id: "s-2", end: "open" })],
          },
        })
      ),
    }).sessions;
    expect(sessionsLine(known)).toBe(
      "Up to 141 sessions. One of the newest 2 has not ended yet."
    );
    const lostAmongMany = mapPart(known, (r) => ({
      ...r,
      lines: r.lines.map((l) => ({ ...l, over: null })),
    }));
    expect(sessionsLine(lostAmongMany)).toBe(
      "Up to 141 sessions. For 2 of the newest 2 it is not known whether they have ended."
    );
  });

  it("claims only what the gates know without coord's answer", () => {
    const started = gate({
      ...STARTS,
      verdict: "cleared",
      continuation_state: "work_completed",
      continuation_consumed_at: daysAgo(4),
    });
    const line = (answer: PlanProgressInput["answer"]) =>
      sessionsLine(
        progressOf({ gates: read(gatesOf([started])), answer }).sessions
      );
    expect(line(NOT_READ)).toBe(
      "Its gates started 1 session. Others are not known."
    );
    expect(line(READING)).toBe(
      "Its gates started 1 session. Others are still being read."
    );
    const cut = (...rows: ReturnType<typeof gate>[]) =>
      sessionsLine(
        progressOf({ gates: read({ rows, complete: false }) }).sessions
      );
    expect(cut(started)).toBe(
      "Its gates started at least 1 session. Others are not known."
    );
    expect(cut()).toBe(
      "How many its gates started is not known. Others are not known."
    );
  });
});

const cited = (more: Partial<CitationRow>): CitationRow => ({
  repo: "qontinui/qontinui-web",
  pr_number: 1,
  merged: false,
  observed: true,
  ...more,
});

describe("the closed line of the pull requests", () => {
  it("counts each state, and leaves out those with none", () => {
    const { pullRequests } = progressOf({
      citations: read([
        cited({ pr_number: 1, merged: true }),
        cited({ pr_number: 2 }),
        cited({ pr_number: 3 }),
        cited({ pr_number: 4, merged: null }),
      ]),
    });
    expect(pullRequestsLine(pullRequests)).toBe(
      "4 pull requests: 1 landed, 2 open, 1 not known"
    );
  });

  it("does not say that there is none", () => {
    expect(pullRequestsLine(read([]))).toBe(
      "None names this plan. One may exist that does not."
    );
  });

  it("does not call a commit a pull request", () => {
    const line = (...citations: CitationRow[]) =>
      pullRequestsLine(progressOf({ citations: read(citations) }).pullRequests);
    const commit = cited({ pr_number: null, commit_sha: "a1b2", merged: true });
    expect(line(commit)).toBe("1 commit landed without a pull request");
    expect(line(commit, cited({}))).toBe(
      "1 pull request: 1 open. 1 commit landed without a pull request"
    );
  });
});

describe("the closed line of what happened", () => {
  it("names the newest change", () => {
    const all = { onTheWay: [], unread: [], cut: false };
    const items = [
      { key: "b", at: NOW - 2 * 86_400_000, what: "Put back", reason: null },
      { key: "a", at: NOW - 9 * 86_400_000, what: "Started", reason: null },
    ];
    expect(changesLine({ ...all, items }, NOW)).toBe(
      "Last 2 days ago: Put back"
    );
    const now = { key: "c", at: NOW, what: "Shipped", reason: null };
    expect(changesLine({ ...all, items: [now] }, NOW)).toBe(
      "Just now: Shipped"
    );
    expect(changesLine({ ...all, items: [] }, NOW)).toBe(
      "No change is recorded."
    );
  });
});

it("keeps what is still being read apart from what could not be read", () => {
  for (const [part, words] of [
    [READING, "Reading…"],
    [NOT_READ, "Not known"],
  ] as const) {
    const p = progressOf({
      record: part,
      proof: part,
      citations: part,
      gates: part,
      answer: part,
    });
    expect(sessionsLine(p.sessions)).toBe(words);
    expect(pullRequestsLine(p.pullRequests)).toBe(words);
    expect(changesLine(p.changes, NOW)).toBe(words);
    expect(changesMissing(p.changes)).toMatch(
      words === "Reading…" ? /^Still being read: / : /^Not known here: /
    );
  }
});

describe("work that landed without a pull request", () => {
  it("is not said to be absent while nobody knows", () => {
    expect(pullRequestsLine(read([]), "read")).toBe(
      "None names this plan. One may exist that does not."
    );
    expect(pullRequestsLine(read([]), "not_read")).toBe(
      "None names this plan. Whether work landed without one could not be read."
    );
    expect(pullRequestsLine(read([]), "reading")).toBe(
      "None names this plan. Whether work landed without one is still being read."
    );
  });
});
