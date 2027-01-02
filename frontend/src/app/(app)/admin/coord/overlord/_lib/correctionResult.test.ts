import { describe, expect, it } from "vitest";
import { commentEntry } from "../__fixtures__/comment";
import type { WriteResult } from "../_rules/_lib/documentWrites";
import {
  doneWords,
  troublesOf,
  type Act,
  type Halves,
} from "./correctionResult";
import type { VerdictResult } from "./verdictWrite";

const STORED: VerdictResult = { state: "stored", at: null, wordsKept: true };
const WITHOUT_WORDS: VerdictResult = { ...STORED, wordsKept: false };
const REFUSED: VerdictResult = {
  state: "refused",
  why: "coord could not be reached.",
};
const SAVED: WriteResult = {
  ok: true,
  entry: commentEntry(),
  message: "Saved.",
};
const NOT_SAVED: WriteResult = {
  ok: false,
  why: "refused",
  message: "Nothing was saved: another change is still being saved.",
  now: null,
};
const LOST: WriteResult = { ...NOT_SAVED, why: "unknown" };

const halves = (
  verdict: VerdictResult | null,
  comment: WriteResult | null
): Halves => ({ verdict, comment });
const messages = (act: Act, sent: Halves) =>
  troublesOf(act, sent).map(({ message }) => message);

describe("after a correction", () => {
  it("promises the next run only when the comment is there", () => {
    const promise =
      "Stored. From the next run on, every run is told to decide such cases the way you say here.";
    expect(doneWords("correct", halves(STORED, SAVED))).toBe(promise);
    expect(doneWords("correct", halves(null, SAVED))).toBe(promise);
    expect(doneWords("correct", halves(STORED, NOT_SAVED))).toBe(
      "Your answer is stored with the decision."
    );
  });

  it("names the half that did not arrive, and what sending it again does", () => {
    expect(troublesOf("correct", halves(STORED, NOT_SAVED))).toEqual([
      {
        half: "comment",
        message:
          "The next run does not know your comment. Nothing was saved: another change is still being saved.",
        again: "Sends your comment once more.",
      },
    ]);
    expect(doneWords("correct", halves(REFUSED, SAVED))).toBe(
      "Your comment is stored. The next run reads it."
    );
    expect(troublesOf("correct", halves(REFUSED, SAVED))).toEqual([
      {
        half: "verdict",
        message: "Your answer was not stored: coord could not be reached.",
        again: "Sends your answer once more.",
      },
    ]);
  });

  it("offers no second try for words that coord refuses every time", () => {
    expect(troublesOf("correct", halves(WITHOUT_WORDS, SAVED))).toEqual([
      {
        half: "verdict",
        message:
          "Coord did not keep your words with the decision. They are in your comment.",
        again: null,
      },
    ]);
    expect(messages("correct", halves(WITHOUT_WORDS, null))).toEqual([
      "Coord did not keep your words with the decision.",
    ]);
  });

  it("does not call a lost answer a failure", () => {
    expect(messages("correct", halves(STORED, LOST))).toEqual([
      "No clear answer came back for your comment. Sending it again makes no second one.",
    ]);
    expect(messages("correct", halves({ state: "unknown" }, SAVED))).toEqual([
      "No clear answer came back. Your answer may have been stored.",
    ]);
  });

  it("claims nothing when neither arrived", () => {
    expect(doneWords("correct", halves(REFUSED, NOT_SAVED))).toBeNull();
    expect(troublesOf("correct", halves(REFUSED, NOT_SAVED))).toHaveLength(2);
  });
});

describe("after agreeing, settling or taking back", () => {
  it("says what the record says now", () => {
    expect(doneWords("agree", halves(STORED, null))).toBe(
      "Stored: you agreed."
    );
    expect(doneWords("settle", halves(STORED, null))).toBe(
      "Stored: it no longer waits for you."
    );
    expect(doneWords("take_back", halves(STORED, SAVED))).toBe(
      "Taken back. No run reads your comment any more. The record only adds, so it now says that you took it back."
    );
    expect(doneWords("take_back", halves(null, SAVED))).toBe(
      "Taken back. No run reads your comment any more."
    );
    expect(doneWords("take_back", halves(STORED, null))).toBe(
      "Taken back. The record only adds, so it now says that you took it back."
    );
    expect(troublesOf("take_back", halves(STORED, SAVED))).toEqual([]);
  });

  it("says what coord could not note, and claims nothing else", () => {
    const AGREED =
      "so the record says that you agreed. Words of an earlier answer, if there were any, are still with the decision.";
    for (const [act, message] of [
      [
        "agree",
        "Coord kept the words of the earlier answer with the decision.",
      ],
      ["settle", `Coord could not note that you settled it, ${AGREED}`],
      ["take_back", `Coord could not note that you took it back, ${AGREED}`],
    ] as const) {
      expect(troublesOf(act, halves(WITHOUT_WORDS, null))).toEqual([
        { half: "verdict", message, again: null },
      ]);
    }
    expect(doneWords("take_back", halves(WITHOUT_WORDS, null))).toBe(
      "Taken back."
    );
  });

  it("does not offer to send an answer again that another one overtook", () => {
    const overtaken: VerdictResult = {
      state: "refused",
      why: "another answer was given.",
      overtaken: { verdict: null, at: null },
    };
    expect(troublesOf("agree", halves(overtaken, null))).toEqual([
      {
        half: "verdict",
        message: "Nothing was stored: another answer was given.",
        again: null,
      },
    ]);
    // Sent again by itself, after the comment had arrived.
    expect(messages("correct", halves(overtaken, SAVED))).toEqual([
      "Your answer was not stored: another answer was given.",
    ]);
  });

  it("says what still stands when taking back did not work", () => {
    expect(troublesOf("take_back", halves(STORED, NOT_SAVED))).toEqual([
      {
        half: "comment",
        message:
          "Your comment is still in force. Nothing was saved: another change is still being saved.",
        again: "Takes your comment out of force.",
      },
    ]);
    expect(messages("take_back", halves(STORED, LOST))).toEqual([
      "No clear answer came back. Your comment may still be in force.",
    ]);
    expect(troublesOf("take_back", halves(REFUSED, SAVED))).toEqual([
      {
        half: "verdict",
        message:
          "What you said was not taken back: coord could not be reached.",
        again: "Records once more that you took it back.",
      },
    ]);
    expect(messages("take_back", halves({ state: "unknown" }, SAVED))).toEqual([
      "No clear answer came back. What you said may still stand in the record.",
    ]);
  });
});
