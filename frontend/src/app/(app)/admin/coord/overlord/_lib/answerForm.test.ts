import { describe, expect, it } from "vitest";
import {
  activityLine,
  messageLine,
  minutesAgo,
  needsYouLine,
  workLeftLine,
} from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import {
  formHint,
  problemOf,
  saidBefore,
  waitsFor,
  type FormText,
} from "./answerForm";
import { commentFor } from "./commentText";
import {
  agreement,
  answersFor,
  storedVerdict,
  verdictFor,
  type AnswerId,
} from "./correction";

const finished = activityLine(1);
const NOTHING: FormText = { answer: null, comment: "" };

describe("formHint", () => {
  const hint = (line: typeof finished, answer: AnswerId | null, takes = true) =>
    formHint(line, { answer, comment: "" }, takes);

  it("says what an answer changes, and what it does not", () => {
    expect(hint(workLeftLine(1, null), "finished")).toBe(
      "From the next run on, every run is told to decide such cases the way you say here. The session itself is not changed."
    );
    expect(hint(finished, "needs_you")).toContain(
      "The session itself is not changed. After sending you can have it looked at again."
    );
    expect(hint(finished, "next_step_wrong")).not.toContain("looked at again");
  });

  it("promises nothing where the project keeps no comments", () => {
    expect(hint(finished, "work_left", false)).toContain(
      "This project keeps no comments. Your answer is stored with the decision, and the next runs do not read it."
    );
  });
});

describe("problemOf", () => {
  const problem = (answer: AnswerId | null, comment: string) =>
    problemOf({ answer, comment });

  it("needs an answer, and words only for something else", () => {
    expect(problem(null, "It was wrong.")).toBe("Choose what was wrong.");
    expect(problem("work_left", "")).toBeNull();
    expect(problem("something_else", "  ")).toBe("Write what was wrong.");
    expect(problem("something_else", "Two releases.")).toBeNull();
  });

  it("does not cut a comment that is too long, but says so", () => {
    expect(problem("work_left", "a".repeat(2000))).toBeNull();
    expect(problem("work_left", "a".repeat(2120))).toBe(
      "Shorten your comment: it has 2,120 characters, 2,000 are possible."
    );
  });
});

describe("waitsFor", () => {
  it("waits for the record, except where the line says that it was finished", () => {
    const line = workLeftLine(1, null);
    expect(waitsFor(line, "loading", "ready")).toBe(
      "Reading the full record first…"
    );
    expect(waitsFor(line, "failed", "ready")).toBe(
      "You can answer once the full record was read."
    );
    expect(waitsFor(finished, "failed", "ready")).toBeNull();
    expect(waitsFor(line, "ready", "ready")).toBeNull();
    expect(waitsFor(line, "none", "ready")).toBeNull();
  });

  it("waits for your comments, and does without when the project has none", () => {
    expect(waitsFor(finished, "ready", "loading")).not.toBeNull();
    expect(waitsFor(finished, "ready", "failed")).toBe(
      "You can answer once your comments could be read."
    );
    expect(waitsFor(finished, "ready", "absent")).toBeNull();
  });
});

describe("saidBefore", () => {
  it("finds the answer and the words of a stored comment again", () => {
    for (const line of [finished, messageLine(1), needsYouLine(1)]) {
      for (const answer of answersFor(line, true)) {
        const entry = commentEntry(commentFor(line, answer, "Words.", []));
        expect(saidBefore(line, entry)).toEqual({ answer, comment: "Words." });
      }
    }
  });

  it("leaves the text empty when you had written none", () => {
    const entry = commentEntry(commentFor(finished, "work_left", "", []));
    expect(saidBefore(finished, entry)).toEqual({
      answer: "work_left",
      comment: "",
    });
  });

  it("falls back to the kind when somebody reworded the lesson", () => {
    const reworded = commentEntry({ kind: "behaviour", right: "Reworded." });
    expect(saidBefore(messageLine(1), reworded).answer).toBe("message_wrong");
  });

  it("starts from the verdict when there is no comment", () => {
    const stored = (answer: AnswerId, words: string) => {
      const body = verdictFor(finished, answer, words, true);
      const verdict =
        body && storedVerdict(finished, body, minutesAgo(1), true);
      return saidBefore({ ...finished, verdict }, null);
    };
    expect(stored("needs_you", "Ask me.")).toEqual({
      answer: "needs_you",
      comment: "Ask me.",
    });
    expect(stored("next_step_wrong", "Too late.")).toEqual({
      answer: "next_step_wrong",
      comment: "Too late.",
    });
  });

  it("starts empty when you have said nothing, or agreed", () => {
    expect(saidBefore(finished, null)).toEqual(NOTHING);
    const body = agreement(finished, true);
    const verdict = body && storedVerdict(finished, body, minutesAgo(1), true);
    expect(saidBefore({ ...finished, verdict }, null)).toEqual(NOTHING);
  });
});
