import { describe, expect, it } from "vitest";
import type { ActivityVerdict } from "@/lib/api/operations/overlordActivity";
import {
  activityLine,
  decisionId,
  finishCheck,
  minutesAgo,
  needsYouLine,
  workLeftLine,
} from "../__fixtures__/activity";
import { commentEntry, commentOnTwo } from "../__fixtures__/comment";
import { alsoAbout, commentOn, verdictWords } from "./saidWords";

const verdict = (over: Partial<ActivityVerdict>): ActivityVerdict => ({
  agreed: false,
  right_answer: null,
  false_finish: false,
  meaning: null,
  comment: null,
  at: minutesAgo(1),
  ...over,
});

describe("verdictWords", () => {
  it("is silent until somebody says something", () => {
    expect(verdictWords(activityLine(1), null)).toBeNull();
  });

  it("repeats the answer you said was right", () => {
    const wrong = verdict({ right_answer: "A" });
    const finish = verdict({ right_answer: "A", false_finish: true });
    const said = (line: ReturnType<typeof activityLine>) =>
      verdictWords(line, null);
    expect(said(activityLine(1, { verdict: finish }))).toBe(
      "You said: it still had work to do"
    );
    expect(said(needsYouLine(1, { verdict: wrong }))).toBe(
      "You said: it could have decided this itself"
    );
    const left = (right_answer: "B" | "E") =>
      said(workLeftLine(1, null, { verdict: verdict({ right_answer }) }));
    expect(left("E")).toBe("You said: it was finished");
    expect(left("B")).toBe("You said: it needed a decision from you");
    const only = verdict({ false_finish: true });
    expect(said(activityLine(1, { verdict: only }))).toBe(
      "You said: it was not finished"
    );
  });

  it("tells agreeing from agreeing with the answer alone", () => {
    const agreed = activityLine(1, { verdict: verdict({ agreed: true }) });
    expect(verdictWords(agreed, null)).toBe("You agreed");
    const comment = "It should not write here.";
    const noted = verdict({ agreed: true, comment });
    expect(verdictWords(activityLine(1, { verdict: noted }), null)).toBe(
      "You said: “It should not write here.”"
    );
    expect(verdictWords(agreed, commentEntry({ kind: "behaviour" }))).toBe(
      "You said: what it did next was wrong"
    );
  });

  it("says that you settled what nobody had asked you", () => {
    const settled = verdict({ agreed: true, right_answer: "B" });
    const unasked = needsYouLine(1, { questions: [], verdict: settled });
    expect(verdictWords(unasked, null)).toBe("You settled it");
    const asked = needsYouLine(1, { verdict: settled });
    expect(verdictWords(asked, null)).toBe("You agreed");
  });

  it("reads agreeing with a decision that took its own finish back", () => {
    const tookBack = workLeftLine(1, "gate", {
      verdict: verdict({ right_answer: "A", false_finish: true }),
    });
    expect(verdictWords(tookBack, null)).toBe("You agreed");
  });

  it("quotes a comment that names no answer", () => {
    const comment = commentEntry({
      kind: "general",
      words: "Look at the release first. It was never signed, by anybody.",
    });
    expect(verdictWords(activityLine(1), comment)).toBe(
      "You said: “Look at the release first. It was never signed, by anybody.”"
    );
  });

  it("names the daily check only while you have said nothing", () => {
    const check = finishCheck({ wrong: true, missed: "The release" });
    expect(verdictWords(activityLine(1, { check }), null)).toBe(
      "Found wrong by the daily check"
    );
    const agreed = verdict({ agreed: true });
    expect(
      verdictWords(activityLine(1, { check, verdict: agreed }), null)
    ).toBe("You agreed");
    const back = verdict({ agreed: true, meaning: "taken_back" });
    expect(verdictWords(activityLine(1, { verdict: back }), null)).toBe(
      "You took back what you had said"
    );
    const right = { ...check, wrong: false };
    expect(verdictWords(activityLine(1, { check: right }), null)).toBeNull();
  });
});

describe("commentOn", () => {
  it("finds the newest comment in force on this decision", () => {
    const older = commentEntry({ words: "older" });
    const newer = commentEntry({ words: "newer" });
    const other = commentEntry({ decision: decisionId(2) });
    const found = commentOn(decisionId(1), [older, newer, other]);
    expect(found?.words[0]?.text).toBe("newer");
  });

  it("finds a comment on several decisions at each of them", () => {
    const both = commentOnTwo();
    expect(commentOn(decisionId(1), [both])).toBe(both);
    expect(commentOn(decisionId(2), [both])).toBe(both);
    expect(alsoAbout(both)).toBe(
      "Your comment is also about 1 other decision: what you change here counts there, too."
    );
    expect(alsoAbout(commentEntry())).toBeNull();
  });

  it("does not show a comment you took back", () => {
    const back = { ...commentEntry(), state: "deleted" as const };
    expect(commentOn(decisionId(1), [back])).toBeNull();
  });
});
