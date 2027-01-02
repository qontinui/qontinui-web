import { describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  decisionId,
  finishCheck,
  followUpLine,
  mayNeedYouLine,
  messageLine,
  minutesAgo,
  needsYouLine,
  question,
  questionId,
  sessionId,
  unreadableLine,
  wentOnLine,
  workLeftLine,
} from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import { groupsOf, stillListed, whoActs, withHeld } from "./activityLines";
import { linesIn, type Line } from "./lists";

const ALL = { query: "", since: null };
const ids = (lines: readonly { id: string }[]) => lines.map(({ id }) => id);

const verdict = {
  agreed: true,
  right_answer: "B" as const,
  false_finish: false,
  meaning: null,
  comment: null,
  at: minutesAgo(1),
};
/** The line as the page lists it. */
const mayNeed = (...args: Parameters<typeof mayNeedYouLine>): Line => ({
  ...mayNeedYouLine(...args),
  group: "may_need_you",
});

describe("groupsOf", () => {
  it("keeps the order of the page and leaves out a list without lines", () => {
    const lines = linesIn(
      activityOf(
        [
          followUpLine(1, "done"),
          activityLine(2),
          unreadableLine(3),
          workLeftLine(4, "gate"),
          wentOnLine(5),
          messageLine(6),
          needsYouLine(7),
        ],
        { may_need_you: [mayNeedYouLine(8)] }
      )
    );
    expect(groupsOf(lines, ALL).map(({ list }) => list)).toEqual([
      "needs_you",
      "may_need_you",
      "messages",
      "went_on",
      "work_left",
      "unreadable",
      "finished",
      "follow_ups",
    ]);
    expect(groupsOf([], ALL)).toEqual([]);
  });

  it("puts work that nobody moves first, and keeps the newest first within", () => {
    const [left] = groupsOf(
      [
        workLeftLine(1, "answer"),
        workLeftLine(2, "gate"),
        workLeftLine(3, "note"),
        workLeftLine(4, "nobody"),
        workLeftLine(5, null),
        workLeftLine(6, "nobody"),
      ],
      ALL
    );
    expect(ids(left?.lines ?? [])).toEqual([4, 6, 3, 5, 2, 1].map(decisionId));
  });

  it("does not count what you have settled, and still shows it", () => {
    const settled = needsYouLine(1, { questions: [], verdict });
    const asked = needsYouLine(2, { verdict });
    const [needsYou] = groupsOf([settled, asked], ALL);
    expect(needsYou?.lines).toHaveLength(2);
    expect(needsYou?.count).toBe(1);
  });
});

describe("the search", () => {
  const lines = [
    activityLine(1, {
      session: { id: sessionId(1), coord_id: null, title: "Export of files" },
    }),
    workLeftLine(2, "gate", { sentence: "Still to do: sign the release" }),
    needsYouLine(3, {
      questions: [
        question(3),
        question(33, {
          text: "May the old server go?",
          recommendation: "Yes.",
        }),
      ],
    }),
    mayNeed(4, { sentence: "Waiting for you: the licence" }),
    followUpLine(5, "open"),
    messageLine(6),
    activityLine(7, {
      session: { id: sessionId(7), coord_id: null, title: null },
    }),
  ];
  const found = (query: string) =>
    groupsOf(lines, { query, since: null }).flatMap((g) => ids(g.lines));

  it("finds a session by what it is called, what its line says, and its ids", () => {
    expect(found("EXPORT")).toEqual([decisionId(1)]);
    expect(found("files export")).toEqual([decisionId(1)]);
    expect(found("session 0190aaaa")).toEqual([decisionId(7)]);
    expect(found("sign the release")).toEqual([decisionId(2)]);
    expect(found("branch is not pushed")).toEqual([decisionId(6)]);
    expect(found(sessionId(2))).toEqual([decisionId(2)]);
    expect(found(decisionId(3))).toEqual([decisionId(3)]);
    expect(found("nothing like it")).toEqual([]);
  });

  it("covers every question, its recommendation and the closed lists", () => {
    expect(found("shared one")).toEqual([decisionId(3)]);
    expect(found("old server go")).toEqual([decisionId(3)]);
    expect(found(questionId(33))).toEqual([decisionId(3)]);
    expect(found("licence")).toEqual([decisionId(4)]);
    expect(found("newsletter")).toEqual([decisionId(5)]);
  });
});

describe("what is new since your last visit", () => {
  it("leaves out older looks, but never what needs you or may", () => {
    const lines = [
      needsYouLine(500),
      mayNeed(3),
      activityLine(10),
      activityLine(300),
      unreadableLine(400),
    ];
    const groups = groupsOf(lines, { query: "", since: minutesAgo(120) });
    expect(groups.map(({ list, lines }) => [list, ids(lines)])).toEqual([
      ["needs_you", [decisionId(500)]],
      ["may_need_you", [decisionId(3)]],
      ["finished", [decisionId(10)]],
    ]);
  });
});

describe("whoActs", () => {
  it("is red only for what waits for you", () => {
    expect(whoActs(needsYouLine(1), null)).toBe("author");
    expect(whoActs(mayNeed(1), null)).toBe("waiting");
    expect(whoActs(unreadableLine(1), null)).toBe("waiting");
    expect(whoActs(messageLine(1), null)).toBe("none");
    expect(whoActs(activityLine(1), null)).toBe("none");
  });

  it("marks work that only a note holds like work that nobody moves", () => {
    const acts = (...args: Parameters<typeof workLeftLine>) =>
      whoActs(workLeftLine(...args), null);
    expect(acts(1, "nobody")).toBe("waiting");
    expect(acts(1, "note")).toBe("waiting");
    expect(acts(1, null)).toBe("waiting");
    expect(acts(1, "gate")).toBe("none");
    expect(acts(1, "answer")).toBe("none");
  });

  it("marks a follow-up that stays open or could not be read", () => {
    expect(whoActs(followUpLine(1, "open"), null)).toBe("waiting");
    expect(whoActs(followUpLine(1, "unreadable"), null)).toBe("waiting");
    expect(whoActs(followUpLine(1, "done"), null)).toBe("none");
    expect(whoActs(followUpLine(1, "handed_on"), null)).toBe("none");
  });

  it("is calm once you have said something about the decision", () => {
    const check = finishCheck({ wrong: true });
    expect(whoActs(activityLine(1, { check }), null)).toBe("waiting");
    expect(whoActs(activityLine(1, { check, verdict }), null)).toBe("none");
    expect(whoActs(activityLine(1, { check }), commentEntry())).toBe("none");
    expect(whoActs(unreadableLine(1), commentEntry())).toBe("none");
    const unasked = needsYouLine(1, { questions: [], verdict });
    expect(whoActs(unasked, null)).toBe("none");
    expect(whoActs(mayNeed(1, { verdict }), null)).toBe("none");
  });

  it("stays red while a question waits for its answer, whatever you said about it", () => {
    expect(whoActs(needsYouLine(1, { verdict }), null)).toBe("author");
  });
});

describe("a follow-up with a question for you", () => {
  const asks = followUpLine(9, "done", { questions: [question(9)] });

  it("waits for you, and stands before the newer ones", () => {
    const lines = linesIn(activityOf([followUpLine(1, "open"), asks]));
    const [group] = groupsOf(lines, { query: "", since: null });
    expect(group?.lines.map(({ id }) => id)).toEqual([
      asks.id,
      followUpLine(1, "open").id,
    ]);
    expect(group?.lines.map((line) => whoActs(line, null))).toEqual([
      "author",
      "waiting",
    ]);
  });
});

describe("withHeld", () => {
  it("shows a line you hold as it was, also when it is listed no more", () => {
    const before = needsYouLine(1);
    const now = workLeftLine(1, "answer");
    const other = activityLine(2);
    expect(withHeld([now, other], [before])).toEqual([other, before]);
    expect(withHeld([other], [before])).toEqual([other, before]);
    expect(withHeld([other], [])).toEqual([other]);
  });
});

describe("stillListed", () => {
  const before = activityLine(1);
  const newer = { ...activityLine(2), session: before.session };

  it("follows the session to its newer look", () => {
    expect(stillListed([newer, before], before)).toBe(before);
    expect(stillListed([newer], before)).toBe(newer);
    expect(stillListed([activityLine(3)], before)).toBeUndefined();
  });

  it("does not take a follow-up for the session's own look", () => {
    const followUp = { ...followUpLine(2, "open"), session: before.session };
    const needsYou = { ...followUp, group: "needs_you" as const };
    expect(stillListed([followUp], before)).toBeUndefined();
    expect(stillListed([needsYou], before)).toBeUndefined();
    expect(stillListed([before], needsYou)).toBeUndefined();
  });

  it("does not take two sessions without an id for one", () => {
    const session = { id: null, coord_id: null, title: null };
    expect(
      stillListed([activityLine(2, { session })], activityLine(1, { session }))
    ).toBeUndefined();
  });
});
