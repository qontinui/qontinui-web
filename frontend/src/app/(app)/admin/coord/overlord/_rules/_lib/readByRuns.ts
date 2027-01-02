/**
 * What runs read of the rules and the comments, and which of it no run has read yet.
 * `render_examples` of `scripts/lib/overlord_rules.py` in qontinui-claude-config
 * writes the comments for a run; order, text and size are the same here: change both
 * or neither. Pure.
 */

import type { ActivityRun } from "@/lib/api/operations/overlordActivity";
import { readsTheSame } from "./ruleCompare";
import type { Entry } from "./ruleModel";
import { boundsOf, oneLine } from "./storedText";
import { byLastSaid, lastSaid, timeSaid } from "./yourWords";

export type EntryKind = "rule" | "comment";

/** So many bytes are read in full, the rest by title only: `EXAMPLES_MAX_BYTES`. */
export const READ_IN_FULL = 48 * 1024;

/** The lines above the first comment, for a version of two digits. */
const HEADING_BYTES = 558;
/** Stands above the first comment without your words. */
const ILLUSTRATE = "\n# These only illustrate\n";

/** A comment as a run reads it. */
export function asRead(comment: Entry): string {
  const { id, title, when, then, rules } = comment;
  const time = timeSaid(comment).slice(0, "2026-12-01T17:00".length);
  return [
    `## ${lastSaid(comment)} ${id}${time && `, said ${time}Z`}`,
    title,
    when && `What happened: ${oneLine(when)}`,
    `What is right: ${oneLine(then || title)}`,
    boundsOf(comment),
    rules.length > 0 && `Rules: ${rules.join(", ")}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const illustrates = (comment: Entry) => comment.words.length === 0;

/** The comments in force: newest first, those without your words after the others. */
function inReadingOrder(comments: readonly Entry[]): Entry[] {
  return comments
    .filter((c) => c.state === "in_force")
    .sort(
      (a, b) =>
        Number(illustrates(a)) - Number(illustrates(b)) || byLastSaid(a, b)
    );
}

/** Ids of the comments of which a run reads only the title. */
export function byTitleOnly(
  comments: readonly Entry[],
  most = READ_IN_FULL
): ReadonlySet<string> {
  const order = inReadingOrder(comments);
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const firstWithout = order.findIndex(illustrates);
  let size = HEADING_BYTES;
  const cut = order.findIndex((comment, i) => {
    size += bytes(`\n${asRead(comment)}\n`);
    if (i === firstWithout) size += bytes(ILLUSTRATE);
    return size > most;
  });
  return new Set(cut < 0 ? [] : order.slice(cut).map((c) => c.id));
}

/** The newest version that a run has read; null: none has recorded one. */
export function lastVersionRead(
  runs: readonly ActivityRun[],
  kind: EntryKind
): number | null {
  const versions = runs.flatMap(
    (run) => (kind === "rule" ? run.rules : run.comments) ?? []
  );
  return versions.length > 0 ? Math.max(...versions) : null;
}

/**
 * Ids of the entries that no run knows as they stand now: new or changed, and also
 * those that runs still follow although they are no longer in force.
 */
export function notReadYet(
  entries: readonly Entry[],
  /** The entries of the newest version that a run has read. */
  lastRead: readonly Entry[]
): ReadonlySet<string> {
  const inForce = (all: readonly Entry[]) =>
    new Map(all.filter((e) => e.state === "in_force").map((e) => [e.id, e]));
  const now = inForce(entries);
  const then = inForce(lastRead);
  return new Set(
    [...now.keys(), ...then.keys()].filter((id) => {
      const is = now.get(id);
      const was = then.get(id);
      return !is || !was || !readsTheSame(is, was);
    })
  );
}
