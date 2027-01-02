/** What you said about a decision, in the words of the page. */

import type { CommentKind, Entry } from "../_rules/_lib/ruleModel";
import { isUnasked, type Line } from "./lists";
import { counted, shortened } from "./words";

const SAID: Record<Exclude<CommentKind, "general">, string> = {
  "work-left": "it still had work to do",
  finished: "it was finished",
  "needs-operator": "it needed a decision from you",
  readable: "it could have been read",
  behaviour: "what it did next was wrong",
};
const DECIDES_ITSELF = "it could have decided this itself";

const LONGEST_QUOTE = 60;

function quoted(text: string): string {
  return `“${shortened(text, LONGEST_QUOTE)}”`;
}

function saidInComment(line: Line, comment: Entry): string {
  if (comment.kind === null || comment.kind === "general") {
    return quoted(comment.words[0]?.text || comment.title);
  }
  return comment.kind === "work-left" && line.answer === "B"
    ? DECIDES_ITSELF
    : SAID[comment.kind];
}

/** Also for a decision that took a finish back: agreeing with it blames the finish. */
function agrees({ verdict, answer }: Line): boolean {
  return (
    verdict !== null && (verdict.agreed || verdict.right_answer === answer)
  );
}

/** What your verdict says against the decision; null when it says nothing. */
export function saidInVerdict(line: Line): string | null {
  const verdict = line.verdict;
  if (verdict === null) return null;
  if (agrees(line)) return verdict.comment ? quoted(verdict.comment) : null;
  switch (verdict.right_answer) {
    case "A":
      return line.answer === "B" ? DECIDES_ITSELF : SAID["work-left"];
    case "B":
      return SAID["needs-operator"];
    case "E":
      return SAID.finished;
    case null:
      return "it was not finished";
  }
}

/**
 * What you said about the decision, or what the daily check found. Null: nobody
 * has said anything.
 *
 * `comment` is your comment on this decision. It counts more than the verdict: a
 * verdict cannot say that only the next step was wrong.
 */
export function verdictWords(line: Line, comment: Entry | null): string | null {
  const said = comment ? saidInComment(line, comment) : saidInVerdict(line);
  if (said !== null) return `You said: ${said}`;
  if (line.verdict?.meaning === "taken_back") {
    return "You took back what you had said";
  }
  if (agrees(line)) {
    return line.verdict?.meaning === "settled" || isUnasked(line)
      ? "You settled it"
      : "You agreed";
  }
  return line.check?.wrong ? "Found wrong by the daily check" : null;
}

/** Your comment on this decision: the newest one in force. */
export function commentOn(
  decision: string,
  comments: readonly Entry[]
): Entry | null {
  return (
    comments.findLast(
      (c) => c.decisions.includes(decision) && c.state === "in_force"
    ) ?? null
  );
}

/** That your comment counts for other decisions, too; null when it does not. */
export function alsoAbout({ decisions }: Entry): string | null {
  const others = decisions.length - 1;
  return others > 0
    ? `Your comment is also about ${counted(others, "other decision", "other decisions")}: what you change here counts there, too.`
    : null;
}
