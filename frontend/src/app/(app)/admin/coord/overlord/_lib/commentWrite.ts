/** Your comment on a decision, ready to be sent, and to be sent again. */

import type { DocumentView } from "../_rules/_hooks/useOverlordDocument";
import type { WriteResult } from "../_rules/_lib/documentWrites";
import type { Failure } from "../_rules/_lib/entryWrite";
import { dateOf } from "../_rules/_lib/dates";
import {
  draftOf,
  newComment,
  type Entry,
  type NewComment,
} from "../_rules/_lib/ruleModel";
import { saidBefore } from "./answerForm";
import { quotesWords } from "./commentText";
import type { Line } from "./lists";
import type { AnswerId } from "./correction";
import { commentOn } from "./saidWords";

/** The comments as the page knows them at the moment of sending. */
export type Comments = () => Pick<DocumentView, "entries" | "writes">;

const SAID_AGAIN = "answered again on the Activity page";
const TAKEN_BACK = "taken back on the Activity page";

/** What a comment tells the runs, as one quotation. */
export function sentencesOf({ title, then }: Entry): string {
  return `“${[title, then].filter(Boolean).join(" ")}”`;
}

/** What another answer does with the sentences of your comment; null: nothing. */
export function rewritesSentences(
  line: Line,
  comment: Entry,
  answer: AnswerId
): string | null {
  return answer === saidBefore(line, comment).answer
    ? null
    : `With this answer your comment gets new sentences. Until now it says: ${sentencesOf(comment)}`;
}

/** Somebody else's comment stands there now, and this is what it says. */
function withTheirs(result: Failure): WriteResult {
  if (result.now === null) return result;
  const theirs = `It now says: ${sentencesOf(result.now)}`;
  return { ...result, message: `${result.message} ${theirs}` };
}

/** Adds the comment, or puts it in the place of the one you wrote before. */
export function savesComment(
  comments: Comments,
  line: Line,
  answer: AnswerId,
  said: NewComment,
  /** When you said it, also when it is sent again: coord then knows it again. */
  at: Date
): () => Promise<WriteResult> {
  let before = commentOn(line.id, comments().entries);
  return async () => {
    const { entries, writes } = comments();
    if (before === null) {
      const taken = new Set(entries.map(({ id }) => id));
      const result = await writes.create(newComment(said, taken, at), (all) =>
        commentOn(line.id, all)
      );
      if (result.ok || result.why !== "changed_meanwhile") return result;
      // Sent again, yours takes the place of the one you have read by then.
      before = result.now;
      return withTheirs(result);
    }
    const { id } = before;
    const now = entries.find((entry) => entry.id === id) ?? before;
    // Another answer changes neither what happened nor the rules it was about.
    const draft = draftOf(now);
    if (answer !== saidBefore(line, now).answer) {
      draft.title = said.title;
      draft.then = said.right;
      draft.kind = said.kind;
    } else if (quotesWords(now)) {
      draft.title = said.title;
    }
    const words = { date: dateOf(at), text: said.words };
    const result = await writes.change(now, draft, SAID_AGAIN, words);
    return result.ok || result.why !== "changed_meanwhile"
      ? result
      : withTheirs(result);
  };
}

/** Takes your comment out of force; null when there is none. */
export function retiresComment(
  comments: Comments,
  line: Line
): (() => Promise<WriteResult>) | null {
  const shown = commentOn(line.id, comments().entries);
  if (shown === null) return null;
  let comment = shown;
  return async () => {
    const { writes } = comments();
    const result = await writes.setState(comment, "retired", TAKEN_BACK);
    if (result.ok || result.why !== "changed_meanwhile") return result;
    const { now } = result;
    // Somebody took it out of force already.
    if (now === null || now.state !== "in_force") {
      return { ok: true, entry: now, message: TAKEN_BACK };
    }
    // Pressed again, it takes back the one that you have read by then.
    comment = now;
    return withTheirs(result);
  };
}
