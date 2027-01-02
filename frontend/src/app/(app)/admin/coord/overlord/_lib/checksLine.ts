/** How often a finish was wrong, and who checks that: the texts of the closed line. */

import type {
  ActivityChecks,
  OverlordActivity,
  WrongFinish,
} from "@/lib/api/operations/overlordActivity";
import { NOT_KNOWN, counted, day } from "./words";

/** The line itself. `null`: there is no answer yet, or none could be read. */
export function checksSentence(
  activity: OverlordActivity | null,
  now: number
): string {
  const checks = activity?.checks ?? null;
  if (checks === null) {
    return `How many finishes were checked, and how many were wrong, is ${NOT_KNOWN}.`;
  }
  const { checked, wrong, unchecked, due_after_hours, last_at } = checks;
  const last = last_at
    ? ` Last daily check ${day(last_at, now)}.`
    : " There was no daily check yet.";
  return `${counted(checked, "finish", "finishes")} checked afterwards, ${wrong.toLocaleString("en-GB")} wrong; ${unchecked.toLocaleString("en-GB")} older than ${due_after_hours} hours not checked yet.${last}`;
}

/** What the daily check does, for whoever opens the line. */
export function checksExplained({ due_after_hours }: ActivityChecks): string {
  return `Once a day a run takes some of the finishes that are older than ${due_after_hours} hours and looks for work they missed. A finish that got a verdict counts as checked, too. Nothing checks the other decisions of the overlord.`;
}

/** Why the list of wrong finishes is shorter than their number; null when it is not. */
export function wrongListGap(checks: ActivityChecks): string | null {
  const { wrong, wrong_ones } = checks;
  if (wrong_ones === null) return "Which ones were wrong could not be read.";
  if (wrong_ones.length >= wrong) return null;
  return wrong_ones.length === 0
    ? `Which ones were wrong is ${NOT_KNOWN}.`
    : `The newest ${wrong_ones.length} of ${wrong.toLocaleString("en-GB")}.`;
}

const YOU_SAID = {
  A: "You said that it still had work to do.",
  B: "You said that it needed a decision from you.",
};

/** Who found out what about the finish, when, and what has followed since. */
export function wrongFinishWords(finish: WrongFinish, now: number): string {
  const { finished_at, found_by, right_answer, said_right, looked_again_at } =
    finish;
  const found = day(finish.found_at, now);
  return [
    finished_at
      ? `Finished ${day(finished_at, now)}.`
      : `When it was finished is ${NOT_KNOWN}.`,
    found_by === "check"
      ? `Found wrong by the daily check: ${found}.`
      : `You found it wrong: ${found}.`,
    right_answer && YOU_SAID[right_answer],
    said_right && "You said that it was right.",
    looked_again_at
      ? `Looked at again: ${day(looked_again_at, now)}.`
      : !said_right && "Nobody has looked at it again.",
  ]
    .filter(Boolean)
    .join(" ");
}
