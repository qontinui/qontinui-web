/** Your comment on a decision, ready to be sent, and to be sent again. */

import type { DocumentView } from "../_rules/_hooks/useOverlordDocument";
import type { WriteResult } from "../_rules/_lib/documentWrites";
import { dateOf } from "../_rules/_lib/dates";
import { draftOf, newComment, type NewComment } from "../_rules/_lib/ruleModel";
import type { Line } from "./lists";
import { commentOn } from "./saidWords";

/** The comments as the page knows them at the moment of sending. */
export type Comments = () => Pick<DocumentView, "entries" | "writes">;

const SAID_AGAIN = "answered again on the Activity page";
const TAKEN_BACK = "taken back on the Activity page";

/** Adds the comment, or puts it in the place of the one you wrote before. */
export function savesComment(
  comments: Comments,
  line: Line,
  said: NewComment,
  /** When you said it, also when it is sent again: coord then knows it again. */
  at: Date
): () => Promise<WriteResult> {
  const before = commentOn(line.id, comments().entries);
  return () => {
    const { entries, writes } = comments();
    if (before === null) {
      const taken = new Set(entries.map(({ id }) => id));
      return writes.create(newComment(said, taken, at));
    }
    const now = entries.find(({ id }) => id === before.id) ?? before;
    // Another answer changes neither what happened nor the rules it was about.
    const draft = {
      ...draftOf(now),
      title: said.title,
      then: said.right,
      kind: said.kind,
    };
    const words = { date: dateOf(at), text: said.words };
    return writes.change(now, draft, SAID_AGAIN, words);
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
