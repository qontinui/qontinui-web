/** Made-up comments of yours on the decisions of the Activity page. */

import {
  entryOf,
  newComment,
  type Entry,
  type NewComment,
} from "../_rules/_lib/ruleModel";
import { decisionId, sessionId } from "./activity";

/** Your comment on a decision, as the comments document holds it. */
export function commentEntry(over: Partial<NewComment> = {}): Entry {
  const comment: NewComment = {
    kind: "work-left",
    words: "The release was never signed.",
    title: "“Made-up work 1” was marked finished, but it still had work to do.",
    happened: "It marked the session finished.",
    right: "The answer is “work left”.",
    rules: [],
    session: sessionId(1),
    decision: decisionId(1),
    ...over,
  };
  const clause = newComment(
    comment,
    new Set(),
    new Date("2027-01-04T12:00:00Z")
  );
  return entryOf({ ...clause, position: 0, source: null });
}

/** Your comment on the decisions 2 and 1, in this order. */
export function commentOnTwo(): Entry {
  const { clause } = commentEntry({ decision: decisionId(2) });
  const links = [...clause.links, `decision ${decisionId(1)}`];
  return entryOf({ ...clause, links });
}
