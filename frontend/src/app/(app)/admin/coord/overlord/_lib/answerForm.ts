/** The form in which you say what was wrong: its texts, and when it can be sent. */

import type { Entry } from "../_rules/_lib/ruleModel";
import {
  ANSWERS,
  LONGEST_COMMENT,
  answersFor,
  type AnswerId,
} from "./correction";
import { PROMISE } from "./correctionResult";
import type { Line } from "./lists";

/** What the form holds while you write. */
export interface FormText {
  answer: AnswerId | null;
  comment: string;
}

/** What to know before you send it. */
export function formHint(
  { finish }: Line,
  { answer }: FormText,
  /** The project keeps your comments. */
  takesComments: boolean
): string {
  const blamesIt =
    answer === null || answer === "work_left" || answer === "needs_you";
  return [
    takesComments
      ? PROMISE
      : "This project keeps no comments. Your answer is stored with the decision, and the next runs do not read it.",
    "The session itself is not changed.",
    finish === "done" &&
      blamesIt &&
      "After sending you can have it looked at again.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Why the form cannot be sent yet; null when it can. */
export function problemOf({ answer, comment }: FormText): string | null {
  const length = comment.trim().length;
  if (length > LONGEST_COMMENT) {
    const most = LONGEST_COMMENT.toLocaleString("en-GB");
    return `Shorten your comment: it has ${length.toLocaleString("en-GB")} characters, ${most} are possible.`;
  }
  if (answer === null) return "Choose what was wrong.";
  return answer === "something_else" && length === 0
    ? "Write what was wrong."
    : null;
}

/**
 * Why your answer cannot be sent yet; null when it can. What is sent depends on
 * the full record (had it finished the session?) and on what you said before.
 */
export function waitsFor(
  line: Line,
  record: "loading" | "failed" | "none" | "ready",
  comments: "loading" | "failed" | "absent" | "ready"
): string | null {
  if (record === "loading" || comments === "loading") {
    return "Reading the full record first…";
  }
  if (record === "failed" && line.finish !== "done") {
    return "You can answer once the full record was read.";
  }
  return comments === "failed"
    ? "You can answer once your comments could be read."
    : null;
}

/** The answer a stored comment stands for. */
function answerIn(line: Line, { kind, then }: Entry): AnswerId | null {
  const offered = answersFor(line, true).filter(
    (a) => ANSWERS[a].kind === kind
  );
  return offered.find((a) => ANSWERS[a].lesson === then) ?? offered[0] ?? null;
}

/** The answer a stored verdict stands for; null when you only agreed. */
function answerOfVerdict(line: Line): AnswerId | null {
  const { verdict } = line;
  if (!verdict?.right_answer) return null;
  if (verdict.agreed) return verdict.comment ? "next_step_wrong" : null;
  const offered = answersFor(line, true);
  return offered.find((a) => ANSWERS[a].right === verdict.right_answer) ?? null;
}

/** What you said before, to fill the form on "Change". */
export function saidBefore(line: Line, comment: Entry | null): FormText {
  return comment
    ? { answer: answerIn(line, comment), comment: comment.words[0]?.text ?? "" }
    : { answer: answerOfVerdict(line), comment: line.verdict?.comment ?? "" };
}
