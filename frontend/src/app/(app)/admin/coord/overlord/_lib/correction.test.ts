import { describe, expect, it } from "vitest";
import {
  activityLine,
  decisionId,
  messageLine,
  minutesAgo,
  needsYouLine,
  sessionId,
  unreadableLine,
  wentOnLine,
  workLeftLine,
} from "../__fixtures__/activity";
import { commentEntry } from "../__fixtures__/comment";
import {
  agreement,
  answersFor,
  canTakeBack,
  storedVerdict,
  verdictFor,
  type AnswerId,
} from "./correction";
import type { Line } from "./lists";
import { verdictWords } from "./saidWords";

const finished = activityLine(1);
const nothingLeft = activityLine(1, { finish: null });
const ANY: AnswerId[] = ["next_step_wrong", "something_else"];

/** `line` after you gave this answer to it. */
function after(line: Line, answer: AnswerId, words = "", finish = false): Line {
  const body = verdictFor(line, answer, words, finish);
  const verdict = body && storedVerdict(line, body, minutesAgo(1), true);
  return { ...line, verdict };
}

describe("answersFor", () => {
  const offered = (line: Line) => answersFor(line, true);

  it("offers what fits the line", () => {
    const aboutAFinish = ["work_left", "needs_you", ...ANY];
    expect(offered(finished)).toEqual(aboutAFinish);
    expect(offered(nothingLeft)).toEqual(aboutAFinish);
    expect(offered(workLeftLine(1, "nobody"))).toEqual([
      "finished",
      "needs_you",
      ...ANY,
    ]);
    expect(offered(needsYouLine(1))).toEqual(["decides_itself", ...ANY]);
    expect(offered(unreadableLine(1))).toEqual(["readable", ...ANY]);
  });

  it("asks about the message wherever one was sent", () => {
    const aboutAMessage = ["message_wrong", "message_unwanted"];
    expect(offered(messageLine(1))).toEqual([
      "finished",
      "needs_you",
      ...aboutAMessage,
      ...ANY,
    ]);
    const { message } = messageLine(1);
    expect(offered(needsYouLine(1, { message }))).toEqual([
      "decides_itself",
      ...aboutAMessage,
      ...ANY,
    ]);
    expect(offered(wentOnLine(1))).toEqual(["finished", "needs_you", ...ANY]);
  });

  it("offers only what can be stored where the project keeps no comments", () => {
    expect(answersFor(finished, false)).toEqual([
      "work_left",
      "needs_you",
      "next_step_wrong",
    ]);
    expect(answersFor(unreadableLine(1), false)).toEqual([]);
  });
});

describe("verdictFor", () => {
  const session = { claude_code_session_id: sessionId(1) };
  const decision = { intervention_id: decisionId(1), ...session };

  it("blames the finish when the decision had finished the session", () => {
    expect(verdictFor(finished, "needs_you", " Ask me. ", true)).toEqual({
      ...decision,
      label_kind: "false_finish",
      operator_label: "B",
      note: "Ask me.",
      seen_verdict: null,
    });
  });

  it("stores no words that you did not write", () => {
    expect(verdictFor(finished, "work_left", "", true)).toEqual({
      ...decision,
      label_kind: "false_finish",
      operator_label: "A",
      seen_verdict: null,
    });
  });

  const sent = (line: Line, answer: AnswerId, finish = false) => {
    const body = verdictFor(line, answer, "", finish);
    return [body?.label_kind, body?.operator_label];
  };

  it("is a plain answer when nothing was finished", () => {
    expect(sent(nothingLeft, "work_left")).toEqual(["class", "A"]);
    expect(sent(nothingLeft, "needs_you")).toEqual(["class", "B"]);
    expect(sent(workLeftLine(1, null), "finished")).toEqual(["class", "E"]);
    expect(sent(workLeftLine(1, null), "needs_you")).toEqual(["class", "B"]);
    expect(sent(needsYouLine(1), "decides_itself")).toEqual(["class", "A"]);
  });

  it("keeps the overlord's answer when only its next step was wrong", () => {
    expect(sent(messageLine(1), "message_wrong")).toEqual(["class", "A"]);
    expect(sent(messageLine(1), "message_unwanted")).toEqual(["class", "A"]);
    expect(sent(needsYouLine(1), "next_step_wrong")).toEqual(["class", "B"]);
    expect(sent(finished, "next_step_wrong", true)).toEqual(["class", "E"]);
  });

  it("has none where the ledger knows no such answer", () => {
    const unreadable = unreadableLine(1);
    expect(verdictFor(unreadable, "readable", "", false)).toBeNull();
    expect(verdictFor(unreadable, "next_step_wrong", "", false)).toBeNull();
    expect(verdictFor(finished, "something_else", "Hm.", true)).toBeNull();
  });

  it("takes an earlier answer back when you change to something else", () => {
    const wrong = after(finished, "work_left", "", true);
    const body = verdictFor(wrong, "something_else", "Two releases.", true);
    expect(body).toMatchObject({
      label_kind: "class",
      operator_label: "E",
      note: "Two releases.",
    });
  });

  it("names the session by coord's id only when it has no other", () => {
    const byCoord = { id: null, coord_id: "c-1", title: null };
    expect(agreement(activityLine(1, { session: byCoord }), true)).toEqual({
      intervention_id: decisionId(1),
      session_id: "c-1",
      label_kind: "class",
      operator_label: "E",
      seen_verdict: null,
    });
    const unnamed = { id: null, coord_id: null, title: null };
    expect(
      agreement(activityLine(1, { session: unnamed }), true)
    ).not.toHaveProperty("session_id");
  });
});

describe("agreement", () => {
  it("repeats the overlord's answer without words", () => {
    expect(agreement(workLeftLine(1, "gate"), false)).toEqual({
      intervention_id: decisionId(1),
      claude_code_session_id: sessionId(1),
      label_kind: "class",
      operator_label: "A",
      seen_verdict: null,
    });
    expect(agreement(unreadableLine(1), false)).toBeNull();
  });

  it("says when it stands for a button that does not agree", () => {
    const settled = agreement(workLeftLine(1, "gate"), false, "settled");
    expect(settled?.meaning).toBe("settled");
  });

  it("names the verdict that you saw, so that no newer one is replaced", () => {
    const wrong = after(finished, "work_left", "The release.", true);
    expect(agreement(wrong, true)?.seen_verdict).toEqual({
      false_finish: true,
      right_answer: "A",
      comment: "The release.",
    });
  });

  it("never calls a finish right that the overlord took back itself", () => {
    const body = agreement(workLeftLine(1, "gate"), true);
    expect(body?.label_kind).toBe("false_finish");
  });
});

describe("taking back", () => {
  it("replaces what you said by the overlord's own answer", () => {
    const wrong = after(finished, "work_left", "The release.", true);
    expect(canTakeBack(wrong, null)).toBe(true);
    const body = agreement(wrong, true, "taken_back");
    expect(body).toMatchObject({ label_kind: "class", operator_label: "E" });
    const verdict = body && storedVerdict(wrong, body, minutesAgo(0), true);
    const back = { ...wrong, verdict };
    expect(verdictWords(back, null)).toBe("You took back what you had said");
    expect(canTakeBack(back, null)).toBe(false);
  });

  it("is offered as long as something of yours stands", () => {
    const noted = after(finished, "next_step_wrong", "Too late.", true);
    expect(canTakeBack(noted, null)).toBe(true);
    expect(canTakeBack(unreadableLine(1), commentEntry())).toBe(true);
    expect(canTakeBack(unreadableLine(1), null)).toBe(false);
  });
});

describe("storedVerdict", () => {
  it("keeps the words that coord did not let go", () => {
    const noted = after(finished, "work_left", "The release.", true);
    const body = agreement(noted, true, "taken_back");
    expect(
      body && storedVerdict(noted, body, minutesAgo(0), false)
    ).toMatchObject({ agreed: true, meaning: null, comment: "The release." });
  });

  it("reads as the next answer of the page will", () => {
    expect(after(finished, "next_step_wrong", "", true).verdict).toEqual({
      agreed: true,
      right_answer: "E",
      false_finish: false,
      meaning: null,
      comment: null,
      at: minutesAgo(1),
    });
    expect(after(finished, "work_left", "The release.", true).verdict).toEqual({
      agreed: false,
      right_answer: "A",
      false_finish: true,
      meaning: null,
      comment: "The release.",
      at: minutesAgo(1),
    });
  });
});
