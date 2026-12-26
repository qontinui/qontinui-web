/**
 * trainAttempt — what a merge attempt the train passes over means.
 *
 * Coord keeps such an attempt at status `queued` and names the reason in
 * `park_reason` (qontinui-coord `merge_scheduler/`). Read by status alone it
 * looks like an ordinary attempt in line, and hides GitHub's own answer.
 */

import type { ProposalDetail } from "./mergeTypes";
import { STACKED_WORDS } from "./prMergeStatus";

type ParkedFields = Pick<ProposalDetail, "status" | "park_reason">;

/** The change itself is not ready; the train moves on without it. */
const SKIP_REASONS: ReadonlySet<string> = new Set([
  "conflicting-head",
  "draft",
]);

const STACK_WORDS: Readonly<Record<string, string>> = {
  "stack-member": STACKED_WORDS,
  "stack-blocked": "Waits for a stacked change in its bundle",
};

/**
 * True when the train skips this attempt for a conflict or a draft. Such an
 * attempt does not hide GitHub's answer, is not in line, is not in flight, and
 * does not make its repository busy.
 */
export function isSkippedAttempt(p: ParkedFields): boolean {
  return p.status === "queued" && SKIP_REASONS.has(p.park_reason ?? "");
}

/** The words for an attempt that waits for a stacked change, else `null`. */
export function stackWaitWords(p: ParkedFields): string | null {
  if (p.status !== "queued") return null;
  return STACK_WORDS[p.park_reason ?? ""] ?? null;
}

/** True when the attempt has a place in the line for the merge train. */
export function isInLine(p: ParkedFields): boolean {
  return p.status === "queued" && !p.park_reason;
}
