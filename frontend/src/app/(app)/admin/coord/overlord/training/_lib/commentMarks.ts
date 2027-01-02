/** What is special about a comment: one short mark in its row, a sentence when it is open. Pure. */

import type { Attention } from "@/components/console";
import type {
  OverlordActivity,
  OverruledRule,
} from "@/lib/api/operations/overlordActivity";
import { dateInWords } from "../../_rules/_lib/dates";
import { usedMark } from "../../_rules/_lib/entryUse";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { lastSaid } from "../../_rules/_lib/yourWords";

/** What the page knows about the comments beside their text. */
export interface Known {
  /** You wrote something for them that is not saved. */
  unsaved: Pick<ReadonlySet<string>, "has">;
  /** In force, and no run has read them as they stand. */
  notRead: ReadonlySet<string>;
  /** A run reads only their title. */
  titleOnly: ReadonlySet<string>;
  /** Where a comment counted more than a rule, newest first. */
  overruled: readonly OverruledRule[];
  /** What the runs did; null until it is read. */
  activity: OverlordActivity | null;
}

export interface Mark {
  text: string;
  /** What it means, where no other part of the opened comment says so. */
  means?: string;
}

/** All that is special about `comment`, the most important first. */
export function marksOf(comment: Entry, known: Known, now: number): Mark[] {
  const { id, state, changed, words } = comment;
  const day = (date: string) => dateInWords(date, new Date(now));
  const marks: Mark[] = known.unsaved.has(id)
    ? [{ text: "not saved yet" }]
    : [];
  if (state === "suggested") return [...marks, { text: "is this right?" }];
  if (state === "deleted") {
    const on = changed && ` on ${day(changed.date)}`;
    return [...marks, { text: `deleted${on ?? ""}` }];
  }
  const titleOnly = known.titleOnly.has(id);
  if (known.notRead.has(id)) {
    const since = changed ? "since it was changed" : "yet";
    const next = titleOnly ? "" : " The next one does.";
    marks.push({
      text: "not read yet",
      means: `No run has read it ${since}.${next}`,
    });
  }
  if (known.overruled.some((o) => o.comment === id)) {
    marks.push({ text: "disagrees with a rule" });
  }
  const used = usedMark("comment", id, known.activity);
  if (used) marks.push({ text: used });
  if (titleOnly) {
    const before =
      words.length > 0
        ? "your newer comments"
        : "comments with words of yours come first, and";
    marks.push({
      text: "read only as a title",
      means: `Runs read only its title: ${before} fill the space they have.`,
    });
  }
  const last = lastSaid(comment);
  if (last > comment.date) {
    marks.push({ text: `you added on ${day(last)}` });
  }
  return marks;
}

/** A question to you waits; nothing here is ever a failure. */
export function whoActs({ state }: Entry): Attention {
  return state === "suggested" ? "waiting" : "none";
}
