import { describe, expect, it } from "vitest";
import {
  groupReports,
  inboxHeadline,
  oldestAskedAt,
  questionSubject,
  questionText,
  readAutomaticReport,
  reportLine,
  sortByAge,
  splitInbox,
} from "./questionInbox";
import type { AgentQuestionRow } from "./questionStatus";

const row = (
  id: string,
  extra: Partial<AgentQuestionRow> = {}
): AgentQuestionRow => ({ question_id: id, question: id, ...extra });
const alert = (kind: string) =>
  JSON.stringify({ source: "coord.alerts", kind });

describe("splitInbox", () => {
  it("puts every row in exactly one part", () => {
    const rows = [
      row("a"),
      row("b", { context: alert("x") }),
      row("c", { context: 'POLICY_GAP {"policy_gap":{}}' }),
    ];
    const s = splitInbox(rows);
    expect(s.questions.map((q) => q.question_id)).toEqual(["a"]);
    expect(s.reports.map((q) => q.question_id)).toEqual(["b"]);
    expect(s.gaps.map((q) => q.question_id)).toEqual(["c"]);
  });

  it.each([
    ["broken JSON", '{"source":"coord.alerts"'],
    ["someone else's JSON", '{"source":"agent"}'],
    ["a gap mark over a broken record", "POLICY_GAP no clause covers this"],
    ["text that names the mark", 'see {"source":"coord.alerts"}'],
  ])("keeps %s with the questions", (_l, context) => {
    expect(splitInbox([row("a", { context })]).questions).toHaveLength(1);
  });

  it("names a report whose kind coord left out", () => {
    expect(
      readAutomaticReport(row("a", { context: '{"source":"coord.alerts"}' }))
    ).toEqual({ kind: "other", recommendation: null });
  });
});

describe("sortByAge", () => {
  const rows = [
    row("mid", { created_at: "2026-12-01T00:00:00Z" }),
    row("none"),
    row("new", { created_at: "2026-12-31T00:00:00Z" }),
    row("old", { created_at: "2026-11-01T00:00:00Z" }),
  ];
  const ids = (oldest: boolean) =>
    sortByAge(rows, oldest).map((q) => q.question_id);

  it("keeps a row without a date last in both orders", () => {
    expect(ids(false)).toEqual(["new", "mid", "old", "none"]);
    expect(ids(true)).toEqual(["old", "mid", "new", "none"]);
  });

  it("finds the oldest date, or none", () => {
    expect(oldestAskedAt(rows)).toBe("2026-11-01T00:00:00Z");
    expect(oldestAskedAt([row("none")])).toBeNull();
  });
});

describe("questionSubject", () => {
  it("prefers the pull request and links it", () => {
    expect(
      questionSubject(
        row("a", {
          asked_about: {
            pr: { repo: "acme/web", number: 7 },
            work_unit_slug: "2026-12-01-some-work",
          },
        })
      )
    ).toMatchObject({
      label: "web#7",
      href: "https://github.com/acme/web/pull/7",
    });
  });

  it("names a work unit without its date", () => {
    expect(
      questionSubject(
        row("a", { asked_about: { work_unit_slug: "2026-12-01-some-work" } })
      )
    ).toMatchObject({
      label: "some work",
      title: "2026-12-01-some-work",
      href: "/admin/coord/work-units/2026-12-01-some-work",
    });
  });

  it.each([
    [undefined],
    [{}],
    [{ pr: { repo: "javascript:x", number: 1 } }],
    [{ pr: { repo: "a/b", number: "1" } }],
  ])("says nothing for %j", (asked_about) => {
    expect(questionSubject(row("a", { asked_about }))).toBeNull();
  });
});

describe("reportLine", () => {
  const left = (anchor: string, reason: string) =>
    reportLine({
      question: `finished session 01-a still owes gate g-9 (${anchor}): its watcher died (${reason}) and 3 regrades did not help.`,
    });

  it("names the step that was left and how it ended", () => {
    expect(
      left(
        "unit:01a2c0a6-0000-7000-8000-000000000001:phase 1 (verify)",
        "never_dispatched, and nothing holds it (dispatch_held_by is empty)"
      )
    ).toEqual({
      label: "phase 1 (verify)",
      why: "never started",
      gateId: "g-9",
    });
    expect(left("claim:pr:acme/web#7:followup", "odd words")).toEqual({
      label: "acme/web#7:followup",
      why: null,
      gateId: "g-9",
    });
  });

  it("shows a sentence it does not recognise as it is", () => {
    expect(reportLine({ question: "Something else" }).label).toBe(
      "Something else"
    );
  });
});

describe("groupReports", () => {
  it("puts small groups first and names an unlisted kind", () => {
    const groups = groupReports([
      row("1", { context: alert("session_obligation_unresolved") }),
      row("2", { context: alert("session_obligation_unresolved") }),
      row("3", { context: alert("brand_new") }),
    ]);
    expect(groups.map((g) => [g.title, g.rows.length])).toEqual([
      ["brand new", 1],
      ["Work that finished sessions left behind", 2],
    ]);
  });
});

describe("inboxHeadline", () => {
  const c = (questions: number, gaps = 0, partial = false) => ({
    questions,
    gaps,
    ownHand: 0,
    questionsPartial: partial,
    gapsPartial: false,
  });

  it.each([
    [c(1), "operator", "1 question waits for your decision"],
    [
      c(83, 5),
      "operator",
      "83 questions and 5 policy gaps wait for your decision",
    ],
    [c(0, 1), "operator", "1 policy gap waits for your decision"],
    [c(2, 0, true), "operator", "At least 2 questions wait for your decision"],
    [c(2), "agent", "2 questions wait for an answer"],
  ] as const)("%j for %s", (counts, who, text) => {
    expect(inboxHeadline(counts, who)).toBe(text);
  });

  it("names the reports only he can clear when nothing else waits", () => {
    expect(inboxHeadline({ ...c(0, 0, true), ownHand: 1 }, "operator")).toBe(
      "At least 1 report only you can clear"
    );
    expect(inboxHeadline({ ...c(1), ownHand: 4 }, "operator")).toBe(
      "1 question waits for your decision"
    );
  });

  it("is null when nothing read waits", () => {
    expect(inboxHeadline(c(0), "operator")).toBeNull();
  });
});

describe("questionText", () => {
  it("drops the gap tag and nothing else", () => {
    expect(questionText({ question: "POLICY_GAP: who decides?" })).toBe(
      "who decides?"
    );
    expect(questionText({ question: "Policy gap: " })).toBe("Policy gap: ");
    expect(questionText({ question: "Is a policy gap: ok?" })).toBe(
      "Is a policy gap: ok?"
    );
  });
});
