import { describe, expect, it } from "vitest";
import type {
  ActivityChecks,
  WrongFinish,
} from "@/lib/api/operations/overlordActivity";
import { NOW, activityOf, wrongFinish } from "../__fixtures__/activity";
import {
  checksExplained,
  checksSentence,
  wrongFinishWords,
  wrongListGap,
} from "./checksLine";

const on = (month: number, dayOfMonth: number, year = 2026) =>
  new Date(year, month - 1, dayOfMonth, 10).toISOString();

const CHECKS: ActivityChecks = {
  checked: 1256,
  wrong: 7,
  unchecked: 1650,
  due_after_hours: 72,
  last_at: on(12, 25),
  wrong_ones: [],
};

describe("checksSentence", () => {
  const sentence = (checks: ActivityChecks | null) =>
    checksSentence(activityOf([], { checks }), NOW);

  it("says how many were wrong, and that only old finishes count as missed", () => {
    expect(sentence(CHECKS)).toBe(
      "1,256 finishes checked afterwards, 7 wrong; 1,650 older than 72 hours not checked yet. Last daily check 25 December."
    );
    expect(sentence({ ...CHECKS, checked: 0, wrong: 0, last_at: null })).toBe(
      "0 finishes checked afterwards, 0 wrong; 1,650 older than 72 hours not checked yet. There was no daily check yet."
    );
  });

  it("does not turn an unknown number into a good one", () => {
    const unknown =
      "How many finishes were checked, and how many were wrong, is not known.";
    expect(sentence(null)).toBe(unknown);
    expect(checksSentence(null, NOW)).toBe(unknown);
  });
});

describe("checksExplained", () => {
  it("names the age at which a finish is checked, and what nobody checks", () => {
    expect(checksExplained(CHECKS)).toBe(
      "Once a day a run takes some of the finishes that are older than 72 hours and looks for work they missed. A finish that got a verdict counts as checked, too. Nothing checks the other decisions of the overlord."
    );
  });
});

describe("wrongListGap", () => {
  it("says when the list holds fewer than were wrong", () => {
    expect(wrongListGap({ ...CHECKS, wrong_ones: null })).toBe(
      "Which ones were wrong could not be read."
    );
    expect(wrongListGap({ ...CHECKS, wrong_ones: [wrongFinish(1)] })).toBe(
      "The newest 1 of 7."
    );
    expect(wrongListGap(CHECKS)).toBe("Which ones were wrong is not known.");
  });

  it("is silent when the list is whole", () => {
    const whole = { ...CHECKS, wrong: 1, wrong_ones: [wrongFinish(1)] };
    expect(wrongListGap(whole)).toBeNull();
    expect(wrongListGap({ ...CHECKS, wrong: 0 })).toBeNull();
  });
});

describe("wrongFinishWords", () => {
  const words = (over: Partial<WrongFinish> = {}) =>
    wrongFinishWords(
      wrongFinish(1, {
        finished_at: on(12, 14),
        found_at: on(12, 17),
        ...over,
      }),
      NOW
    );

  it("says when it was finished, who found it, and whether anybody looked since", () => {
    expect(words()).toBe(
      "Finished 14 December. Found wrong by the daily check: 17 December. Nobody has looked at it again."
    );
    expect(words({ finished_at: null, looked_again_at: on(1, 4, 2027) })).toBe(
      "When it was finished is not known. Found wrong by the daily check: 17 December. Looked at again: today."
    );
  });

  it("says what you named instead", () => {
    expect(words({ found_by: "operator", right_answer: "B" })).toBe(
      "Finished 14 December. You found it wrong: 17 December. You said that it needed a decision from you. Nobody has looked at it again."
    );
    expect(words({ right_answer: "A" })).toContain(
      "You said that it still had work to do."
    );
  });

  it("takes your word when you said that it was right", () => {
    expect(words({ said_right: true })).toBe(
      "Finished 14 December. Found wrong by the daily check: 17 December. You said that it was right."
    );
  });
});
