/** Which comments are listed, in which order, and what the page says of them. Pure. */

import { counted } from "../../_lib/words";
import { matches } from "../../_rules/_lib/entrySearch";
import {
  COMMENT_KINDS,
  COMMENTS_DOCUMENT,
  type CommentKind,
  type Entry,
} from "../../_rules/_lib/ruleModel";
import { byLastSaid } from "../../_rules/_lib/yourWords";

/** The kinds as the filter names them: what you said, in a few words. */
export const KIND_NAMES: Record<CommentKind, string> = {
  "work-left": "Still had work",
  finished: "Was finished",
  "needs-operator": "Needed you",
  readable: "Could have been read",
  behaviour: "Next step was wrong",
  general: "Not about one decision",
};

export interface ListFilter {
  /** Null: every kind. */
  kind: CommentKind | null;
  query: string;
}

export const ALL_COMMENTS: ListFilter = { kind: null, query: "" };

export function isFiltered({ kind, query }: ListFilter): boolean {
  return kind !== null || query.trim() !== "";
}

export interface Listed {
  /** What waits for you, then the others; each the newest first. */
  comments: Entry[];
  /** The last one deleted first. */
  deleted: Entry[];
  /** How many the search finds, without the deleted ones. */
  found: number;
  /** The same for each kind that occurs, in the order of the form. */
  kinds: { kind: CommentKind; found: number }[];
}

export function listed(
  comments: readonly Entry[],
  { kind, query }: ListFilter,
  /** The comments that you changed, as they read before: they keep that place. */
  before: ReadonlyMap<string, Entry>,
  /** You wrote something for them that is not saved: they stay in sight. */
  unsaved: Pick<ReadonlySet<string>, "has">,
  now: number
): Listed {
  const placed = comments.map((present) => ({
    present,
    as: before.get(present.id) ?? present,
  }));
  const found = placed.filter(({ as }) =>
    matches(COMMENTS_DOCUMENT, as, query, new Date(now))
  );
  const standing = found.filter(({ as }) => as.state !== "deleted");
  const shown = placed.filter(
    (one) =>
      unsaved.has(one.present.id) ||
      (found.includes(one) && (kind === null || one.as.kind === kind))
  );
  const inState = (
    state: Entry["state"],
    order: (a: Entry, b: Entry) => number = byLastSaid
  ) =>
    shown
      .filter(({ as }) => as.state === state)
      .sort((a, b) => order(a.as, b.as))
      .map(({ present }) => present);
  const deletedOn = ({ changed }: Entry) => changed?.date ?? "";
  return {
    comments: [...inState("suggested"), ...inState("in_force")],
    deleted: inState(
      "deleted",
      (a, b) =>
        deletedOn(b).localeCompare(deletedOn(a)) || b.position - a.position
    ),
    found: standing.length,
    kinds: (Object.keys(COMMENT_KINDS) as CommentKind[])
      .filter((one) => comments.some((comment) => comment.kind === one))
      .map((one) => ({
        kind: one,
        found: standing.filter(({ as }) => as.kind === one).length,
      })),
  };
}

/** What the list holds, in one sentence. */
export function listSentence(
  /** Every comment there is. */
  all: readonly Entry[],
  { comments, deleted }: Listed,
  filter: ListFilter
): string {
  const inForce = all.filter(({ state }) => state === "in_force");
  const total = inForce.length;
  if (isFiltered(filter)) {
    if (comments.length > 0) {
      const shown = inForce.filter((one) => comments.includes(one)).length;
      const are = shown === 1 ? "is" : "are";
      return `${shown} of ${counted(total, "comment", "comments")} in force ${are} listed.`;
    }
    return deleted.length > 0
      ? "Only a deleted comment fits."
      : "No comment fits.";
  }
  if (total === 0) return "No comment is in force.";
  const order = total > 1 ? ", the newest first" : "";
  return `${counted(total, "comment is", "comments are")} in force${order}.`;
}
