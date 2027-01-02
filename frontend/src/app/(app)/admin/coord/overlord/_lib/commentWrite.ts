/** Your comment on a decision, ready to be sent, and to be sent again. */

import type { DocumentView } from "../_rules/_hooks/useOverlordDocument";
import type { WriteResult } from "../_rules/_lib/documentWrites";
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

/** Adds the comment, or puts it in the place of the one you wrote before. */
export function savesComment(
  comments: Comments,
  line: Line,
  answer: AnswerId,
  said: NewComment,
  /** When you said it, also when it is sent again: coord then knows it again. */
  at: Date
): () => Promise<WriteResult> {
  const before = commentOn(line.id, comments().entries);
  return async () => {
    const { entries, writes } = comments();
    if (before === null) {
      const taken = new Set(entries.map(({ id }) => id));
      return writes.create(newComment(said, taken, at));
    }
    const now = entries.find(({ id }) => id === before.id) ?? before;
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
    if (result.ok || result.why !== "changed_meanwhile" || !result.now) {
      return result;
    }
    const theirs = `It now says: ${sentencesOf(result.now)}`;
    return { ...result, message: `${result.message} ${theirs}` };
  };
}

/** Takes your comment out of force; null when there is none. */
export function retiresComment(
  comments: Comments,
  line: Line
): (() => Promise<WriteResult>) | null {
  const comment = commentOn(line.id, comments().entries);
  return (
    comment &&
    (() => comments().writes.setState(comment, "retired", TAKEN_BACK))
  );
}
