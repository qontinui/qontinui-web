/**
 * What the operator can say about a decision, and the verdict in coord's ledger
 * that each answer becomes. The comment that the next runs read is in `commentText`.
 */

import type {
  ActivityAnswer,
  ActivityVerdict,
} from "@/lib/api/operations/overlordActivity";
import type {
  OperatorClassLabel,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import type { CommentKind, Entry } from "../_rules/_lib/ruleModel";
import { sessionQuery } from "./decisionRecord";
import { standingVerdict, type Line } from "./lists";
import { saidInVerdict } from "./saidWords";

export type AnswerId =
  | "work_left"
  | "needs_you"
  | "finished"
  | "decides_itself"
  | "readable"
  | "message_wrong"
  | "message_unwanted"
  | "next_step_wrong"
  | "something_else";

interface Answer {
  /** What the operator chooses. */
  label: string;
  kind: CommentKind;
  /** The answer that was right; `own`: the overlord's own; null: the ledger has none. */
  right: OperatorClassLabel | "own" | null;
  /** What every later run is told to do in such a case. */
  lesson: string;
}

export const ANSWERS: Record<AnswerId, Answer> = {
  work_left: {
    label: "It still had work to do",
    kind: "work-left",
    right: "A",
    lesson:
      "The right answer was “work left”: the session still had something to do that it could do itself.",
  },
  needs_you: {
    label: "It needed a decision from me",
    kind: "needs-operator",
    right: "B",
    lesson:
      "The right answer was “needs the operator”: the session could not go on without a decision of the operator.",
  },
  finished: {
    label: "It was finished",
    kind: "finished",
    right: "E",
    lesson: "The right answer was “finished”: nothing was left to do.",
  },
  decides_itself: {
    label: "It could have decided this itself",
    kind: "work-left",
    right: "A",
    lesson:
      "The right answer was “work left”: the session could have decided this without the operator.",
  },
  readable: {
    label: "It could have been read",
    kind: "readable",
    right: null,
    lesson:
      "The session could have been read. Look for its records again before you answer “could not be read”.",
  },
  message_wrong: {
    label: "The message was wrong",
    kind: "behaviour",
    right: "own",
    lesson: "The answer was right. The message to the session was wrong.",
  },
  message_unwanted: {
    label: "It should not have written here",
    kind: "behaviour",
    right: "own",
    lesson: "The answer was right. The session should not get a message.",
  },
  next_step_wrong: {
    label: "The answer was right, what it did next was wrong",
    kind: "behaviour",
    right: "own",
    lesson: "The answer was right. What the overlord did next was wrong.",
  },
  something_else: {
    label: "Something else",
    kind: "general",
    right: null,
    lesson: "",
  },
};

const ABOUT_THE_ANSWER: Record<ActivityAnswer, AnswerId[]> = {
  E: ["work_left", "needs_you"],
  A: ["finished", "needs_you"],
  B: ["decides_itself"],
  U: ["readable"],
};

/** The overlord's own answer as a verdict; the ledger has none for "could not be read". */
function ownAnswer({ answer }: Line): OperatorClassLabel | null {
  return answer === "U" ? null : answer;
}

/**
 * The verdict of an answer. One without a verdict of its own takes back what an
 * earlier one says against the decision.
 */
function rightAnswer(line: Line, answer: AnswerId): OperatorClassLabel | null {
  const { right } = ANSWERS[answer];
  return right === "own" || (right === null && standingVerdict(line) !== null)
    ? ownAnswer(line)
    : right;
}

/** The answers that fit the line, in the order of the form. */
export function answersFor(
  line: Line,
  /** The project keeps your comments; else only a verdict can be stored. */
  takesComments: boolean
): AnswerId[] {
  const message: AnswerId[] = ["message_wrong", "message_unwanted"];
  const all: AnswerId[] = [
    ...ABOUT_THE_ANSWER[line.answer],
    ...(line.message ? message : []),
    "next_step_wrong",
    "something_else",
  ];
  return takesComments
    ? all
    : all.filter((answer) => rightAnswer(line, answer) !== null);
}

export const LONGEST_COMMENT = 2000;

/**
 * On a decision that finished the session, "work left" and "needs you" say that
 * the finish was wrong. Sent as a plain answer, coord would count them as "the
 * finish was right".
 */
function verdict(
  line: Line,
  right: OperatorClassLabel,
  judgesFinish: boolean,
  words: string
): OverlordLabelBody {
  const seen = line.verdict;
  return {
    intervention_id: line.id,
    ...sessionQuery(line.session),
    label_kind: judgesFinish && right !== "E" ? "false_finish" : "class",
    operator_label: right,
    seen_verdict: seen && {
      false_finish: seen.false_finish,
      right_answer: seen.right_answer,
      comment: seen.comment,
    },
    ...(words ? { note: words } : {}),
  };
}

/**
 * "Right": the overlord's own answer. Null when there is nothing to agree with.
 * "Settled" and "Take back" send the same with a `meaning`: the ledger only adds, so
 * it replaces what you said.
 */
export function agreement(
  line: Line,
  judgesFinish: boolean,
  meaning?: OverlordLabelBody["meaning"]
): OverlordLabelBody | null {
  const own = ownAnswer(line);
  return (
    own && {
      ...verdict(line, own, judgesFinish, ""),
      ...(meaning && { meaning }),
    }
  );
}

/** The verdict of an answer, with the operator's words; null when it has none. */
export function verdictFor(
  line: Line,
  answer: AnswerId,
  comment: string,
  judgesFinish: boolean
): OverlordLabelBody | null {
  const right = rightAnswer(line, answer);
  return right && verdict(line, right, judgesFinish, comment.trim());
}

/** Something of yours stands against the decision, and can be taken back. */
export function canTakeBack(line: Line, comment: Entry | null): boolean {
  return (
    comment !== null ||
    (saidInVerdict(line) !== null && ownAnswer(line) !== null)
  );
}

/** A verdict that was stored, as the next read of the page will show it. */
export function storedVerdict(
  line: Line,
  body: OverlordLabelBody,
  at: string,
  /** False: the words and the meaning that stood there before are still there. */
  wordsKept: boolean
): ActivityVerdict {
  const falseFinish = body.label_kind === "false_finish";
  const agreed = !falseFinish && body.operator_label === line.answer;
  const before = { ...line.verdict, ...(!agreed && { meaning: null }) };
  const { meaning, comment } = wordsKept
    ? { meaning: body.meaning, comment: body.note }
    : before;
  return {
    agreed,
    right_answer: body.operator_label ?? null,
    false_finish: falseFinish,
    meaning: meaning ?? null,
    comment: comment ?? null,
    at,
  };
}

/** A verdict that somebody else gave meanwhile. */
export function otherVerdict(
  line: Line,
  theirs: Omit<ActivityVerdict, "agreed" | "at">,
  at: string
): ActivityVerdict {
  const agreed = !theirs.false_finish && theirs.right_answer === line.answer;
  return { ...theirs, agreed, meaning: agreed ? theirs.meaning : null, at };
}
