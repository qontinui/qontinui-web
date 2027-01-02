import { describe, expect, it } from "vitest";
import type { CitationRow } from "@/lib/api/operations/coordPlans";
import { changesLine, pullRequestsLine, sessionsLine } from "./closedLines";
import { readPlanProgress } from "./readPlanProgress";
import { answer, daysAgo, gate, gatesOf, input, NOW, STARTS } from "./testData";
import {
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
      sessionsLine(
        progressOf({ answer: withSessions(...items) }).sessions,
        false
      );
    expect(line(session())).toBe("1 session. All have ended.");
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
    expect(sessionsLine(known, false)).toBe(
      "Up to 141 sessions. One of the newest 2 has not ended yet."
    );
    const lostAmongMany = known && {
      ...known,
      lines: known.lines.map((l) => ({ ...l, over: null })),
    };
    expect(sessionsLine(lostAmongMany, false)).toBe(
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
    const { sessions } = progressOf({ gates: read(gatesOf([started])) });
    expect(sessionsLine(sessions, false)).toBe(
      "Its gates started 1 session. Others are not known."
    );
    expect(sessionsLine(sessions, true)).toBe(
      "Its gates started 1 session. Others are still being read."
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
      ]),
    });
    expect(pullRequestsLine(pullRequests, false)).toBe(
      "3 pull requests: 1 landed, 2 open"
    );
  });

  it("does not say that there is none", () => {
    expect(pullRequestsLine([], false)).toBe(
      "None names this plan. One may exist that does not."
    );
  });
});

describe("the closed line of what happened", () => {
  it("names the newest change", () => {
    expect(
      changesLine(
        [
          {
            key: "b",
            at: NOW - 2 * 86_400_000,
            what: "Put back",
            reason: null,
          },
          { key: "a", at: NOW - 9 * 86_400_000, what: "Started", reason: null },
        ],
        NOW,
        false
      )
    ).toBe("Last 2 days ago: Put back");
    expect(changesLine([], NOW, false)).toBe("No change is recorded.");
  });
});

it("keeps what is still being read apart from what could not be read", () => {
  for (const [part, reading, words] of [
    [READING, true, "Reading…"],
    [NOT_READ, false, "Not known"],
  ] as const) {
    const p = progressOf({
      record: part,
      proof: part,
      citations: part,
      gates: part,
      answer: part,
    });
    expect(sessionsLine(p.sessions, reading)).toBe(words);
    expect(pullRequestsLine(p.pullRequests, reading)).toBe(words);
    expect(changesLine(p.changes, NOW, reading)).toBe(words);
  }
});
