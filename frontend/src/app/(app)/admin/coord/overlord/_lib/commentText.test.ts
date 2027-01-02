import { describe, expect, it } from "vitest";
import type { FollowUpResult } from "@/lib/api/operations/overlordActivity";
import {
  activityLine,
  decisionId,
  followUpLine,
  messageLine,
  needsYouLine,
  question,
  sessionId,
  unreadableLine,
} from "../__fixtures__/activity";
import { commentFor } from "./commentText";
import { ANSWERS, answersFor } from "./correction";

const finished = activityLine(1);

describe("commentFor", () => {
  it("says what it did and what is right, and keeps the words as written", () => {
    const words = "The release was never signed.";
    const rules = ["one-item-without-proof"];
    expect(commentFor(finished, "work_left", words, rules)).toEqual({
      kind: "work-left",
      words,
      title:
        "“Made-up work 1” was marked finished, but it still had work to do.",
      happened:
        "The overlord looked at the session “Made-up work 1”. It was marked finished: Done: the price list, the order form (and 2 more)",
      right: ANSWERS.work_left.lesson,
      rules,
      session: sessionId(1),
      decision: decisionId(1),
    });
  });

  it("does not put words into your mouth when you wrote none", () => {
    const comment = commentFor(needsYouLine(1), "decides_itself", "", []);
    expect(comment.words).toBe("");
  });

  it("speaks of the operator, because every run reads it", () => {
    const line = needsYouLine(1, {
      sentence: "Waiting for you: your yes to the new server",
      questions: [],
    });
    for (const answer of answersFor(line, true)) {
      const { title, happened, right } = commentFor(line, answer, "", []);
      expect(`${title} ${happened} ${right}`).not.toMatch(/\byours?\b/i);
      expect(`${title} ${happened}`).not.toMatch(/\byou\b/i);
    }
    expect(commentFor(line, "decides_itself", "", []).happened).toBe(
      "The overlord looked at the session “Made-up work 1”. It was left to the operator: Waiting for the operator: the operator's yes to the new server"
    );
  });

  it("holds what was asked, in the words in which the operator read it", () => {
    const asked = needsYouLine(1, {
      questions: [question(1), question(2, { text: "Do you agree?" })],
    });
    expect(commentFor(asked, "decides_itself", "", []).happened).toBe(
      "The overlord looked at the session “Made-up work 1”. It was left to the operator: “Which account pays for the new server?” “Do you agree?”"
    );
  });

  it('leaves the "you" of a message alone: there it is the session', () => {
    const text = "Your last turn ended before the push.";
    const line = messageLine(1, { message: { text, came_of_it: "went_on" } });
    expect(commentFor(line, "message_wrong", "", []).happened).toContain(
      `\nIt wrote to the session, in short: ${text}`
    );
  });

  it("does not present the short form of a message as its text", () => {
    expect(commentFor(messageLine(1), "message_wrong", "", []).happened).toBe(
      "The overlord looked at the session “Made-up work 1”. It was judged to have work left: Still to do: push the branch\n" +
        "It wrote to the session, in short: The branch is not pushed yet."
    );
    const message = { text: null, came_of_it: "waiting" } as const;
    const unwritten = messageLine(1, { message });
    expect(
      commentFor(unwritten, "message_wrong", "", []).happened
    ).not.toContain("It wrote");
  });

  it("says what became of a follow-up, whatever it was", () => {
    const title = (result: FollowUpResult) =>
      commentFor(followUpLine(1, result), "next_step_wrong", "", []).title;
    expect(title("done")).toBe(
      "“Made-up work 1” had a follow-up, which the overlord did. That was right, but what the overlord did next was wrong."
    );
    expect(title("already_done")).toContain("which was done already");
    expect(title("unreadable")).toContain("which could not be read");
  });

  it("has a title of its own for every answer, short enough to store", () => {
    const title = "A very long title of a session ".repeat(8).trim();
    const session = { id: sessionId(1), coord_id: null, title };
    const lines = [
      activityLine(1, { session }),
      activityLine(1, { session, finish: null }),
      messageLine(1, { session }),
      needsYouLine(1, { session, questions: [question(1)] }),
      unreadableLine(1, { session }),
      followUpLine(1, "not_recorded", { session }),
    ];
    for (const line of lines) {
      const titles = answersFor(line, true).map(
        (answer) => commentFor(line, answer, "Too long. ".repeat(90), []).title
      );
      expect(new Set(titles).size).toBe(titles.length);
      expect(Math.max(...titles.map((t) => t.length))).toBeLessThanOrEqual(200);
    }
  });

  it("names a session without a title by its id", () => {
    const session = { id: sessionId(1), coord_id: null, title: null };
    const unreadable = unreadableLine(1, { session });
    expect(commentFor(unreadable, "readable", "", []).title).toBe(
      "Session 0190aaaa was called unreadable, but it could have been read."
    );
  });
});
