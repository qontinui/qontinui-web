/** The buttons that judge a decision, and what each of them does. */

import type { Entry } from "../_rules/_lib/ruleModel";
import { agreement, answersFor } from "./correction";
import { forYou, isUnasked, standingVerdict, type Line } from "./lists";

interface JudgeWords {
  /** You agree. */
  right: string;
  wrong: string;
  /** In the row, where there is less room. */
  wrongInRow: string;
  /** What to know before you press one of them. */
  hint: string;
}

export function judgeWords(line: Line): JudgeWords {
  if (isUnasked(line)) {
    return {
      right: "Settled",
      wrong: "Wrong",
      wrongInRow: "Wrong",
      hint: "“Settled” stores that it no longer waits for you.",
    };
  }
  if (forYou(line)) {
    return {
      right: "Right to ask me",
      wrong: "Wrong to ask me",
      wrongInRow: "Wrong to ask",
      hint: "These two only judge that it asked. To decide, press “Answer”.",
    };
  }
  return {
    right: "Right",
    wrong: "Wrong",
    wrongInRow: "Wrong",
    hint: line.check?.wrong
      ? "“Right” stores that the finish was right. The next daily check takes your word over."
      : "“Right” stores with the decision that you agree.",
  };
}

export type RowButton = "answer" | "settled" | "wrong";

/** What you can press in the row, without opening the line. */
export function rowButtons(
  line: Line,
  /** Your comment on the decision. */
  comment: Entry | null,
  /** The project keeps your comments. */
  takesComments: boolean
): RowButton[] {
  const asked = forYou(line) && !isUnasked(line);
  const judged = comment !== null || standingVerdict(line) !== null;
  const buttons: [RowButton, boolean][] = [
    ["answer", asked],
    ["settled", !judged && isUnasked(line)],
    ["wrong", !judged && answersFor(line, takesComments).length > 0],
  ];
  return buttons.flatMap(([button, offered]) => (offered ? button : []));
}

/** What "Take back" does with what you have said about the decision. */
export function takeBackHint(line: Line, comment: Entry | null): string {
  const records =
    standingVerdict(line) !== null && agreement(line, false) !== null;
  const retires = comment && "takes your comment out of force";
  const agrees =
    records && "records that you took it back, because the record only adds";
  return `“Take back” ${[retires, agrees].filter(Boolean).join(", and ")}.`;
}
