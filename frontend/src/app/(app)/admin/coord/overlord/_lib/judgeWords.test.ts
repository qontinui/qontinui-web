import { describe, expect, it } from "vitest";
import {
  activityLine,
  finishCheck,
  mayNeedYouLine,
  minutesAgo,
  needsYouLine,
  question,
  unreadableLine,
} from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import { judgeWords, rowButtons, takeBackHint } from "./judgeWords";
import { whoActs } from "./activityLines";

const verdict = {
  agreed: false,
  right_answer: "A" as const,
  false_finish: true,
  meaning: null,
  comment: null,
  at: minutesAgo(1),
};

describe("judgeWords", () => {
  it("ask whether it was right to ask you, where it asked", () => {
    const words = judgeWords(needsYouLine(1));
    expect([words.right, words.wrong, words.wrongInRow]).toEqual([
      "Right to ask me",
      "Wrong to ask me",
      "Wrong to ask",
    ]);
    expect(words.hint).toContain("To decide, press “Answer”.");
    const old = mayNeedYouLine(2, { questions: [question(2)] });
    expect(judgeWords(old).right).toBe("Right to ask me");
  });

  it("let you settle a line without a question", () => {
    const words = judgeWords(needsYouLine(1, { questions: [] }));
    expect([words.right, words.wrong]).toEqual(["Settled", "Wrong"]);
    expect(words.hint).toBe(
      "“Settled” stores that it no longer waits for you."
    );
  });

  it("say what “Right” does, also against the daily check", () => {
    expect(judgeWords(activityLine(1))).toMatchObject({
      right: "Right",
      wrong: "Wrong",
      hint: "“Right” stores with the decision that you agree.",
    });
    const check = finishCheck({ wrong: true });
    expect(judgeWords(activityLine(1, { check })).hint).toBe(
      "“Right” stores that the finish was right. The next daily check takes your word over."
    );
  });
});

describe("rowButtons", () => {
  const agreed = { ...verdict, agreed: true, false_finish: false };

  it("offers the answer as long as a question waits, whatever you said", () => {
    expect(rowButtons(needsYouLine(1), null, true)).toEqual([
      "answer",
      "wrong",
    ]);
    const judged = needsYouLine(1, { verdict: agreed });
    expect(rowButtons(judged, null, true)).toEqual(["answer"]);
  });

  it("offers to settle a line without a question, until you have said something", () => {
    expect(rowButtons(mayNeedYouLine(1), null, true)).toEqual([
      "settled",
      "wrong",
    ]);
    const judged = mayNeedYouLine(1, { verdict: agreed });
    expect(rowButtons(judged, null, true)).toEqual([]);
    const back = { ...agreed, meaning: "taken_back" as const };
    const again = mayNeedYouLine(1, { verdict: back });
    expect(rowButtons(again, null, true)).toEqual(["settled", "wrong"]);
    expect(whoActs(again, null)).toBe(whoActs(mayNeedYouLine(1), null));
  });

  it("offers only what can be stored", () => {
    expect(rowButtons(activityLine(1), commentEntry(), true)).toEqual([]);
    expect(rowButtons(unreadableLine(1), null, true)).toEqual(["wrong"]);
    expect(rowButtons(unreadableLine(1), null, false)).toEqual([]);
  });
});

describe("takeBackHint", () => {
  it("says what happens to your comment and to your verdict", () => {
    const comment = commentEntry();
    expect(takeBackHint(activityLine(1, { verdict }), comment)).toBe(
      "“Take back” takes your comment out of force, and records that you took it back, because the record only adds."
    );
    expect(takeBackHint(activityLine(1, { verdict }), null)).toBe(
      "“Take back” records that you took it back, because the record only adds."
    );
    expect(takeBackHint(unreadableLine(1), comment)).toBe(
      "“Take back” takes your comment out of force."
    );
  });
});
