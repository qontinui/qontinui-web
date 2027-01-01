/**
 * What waits for the operator on the two neighbouring pages, for
 * `/admin/coord/action-items` ("Also waiting for you").
 *
 * An empty or unavailable action-item list says nothing about approvals
 * (Gates) or agents' questions (Questions). This page names both counts so it
 * never reads as an all-clear. The counting rules are Home's
 * (`home/_lib/homeSupplements.ts`), so the pages cannot disagree; the one rule
 * added here splits coord's branch clean-up out of the approvals.
 */

import type { DevOverview } from "@/services/admin-dev-service";
import {
  countOpenOperatorGates,
  countPendingOperatorQuestions,
} from "../../home/_lib/homeSupplements";

/** One neighbouring queue as this page shows it. */
export interface WaitingCount {
  /** `loading`: no answer yet; `failed`: the latest read failed and none landed. */
  state: "loading" | "failed" | "read";
  /** Present only when `state` is `read`. */
  count: number | null;
  /** False: at least `count`; more may exist. */
  exact: boolean;
  /** A later read failed or the server sent a kept copy: the last known count. */
  stale: boolean;
  /** Approvals only: how many are branch clean-up; null when not known. */
  cleanup: number | null;
  /** Approvals only: when the oldest was raised; null when not known. */
  oldest: string | null;
}

export const WAITING_NOT_READ: WaitingCount = {
  state: "loading",
  count: null,
  exact: false,
  stale: false,
  cleanup: null,
  oldest: null,
};

/** The fixed question of coord's branch clean-up: `Reap branch <repo>:<branch>?` */
const BRANCH_CLEANUP = /^\s*Reap branch \S+:\S+\?/;

/** The earliest of these times; null when there is none that can be read. */
function oldestOf(times: readonly string[]): string | null {
  let oldest: string | null = null;
  for (const t of times) {
    const at = Date.parse(t);
    if (Number.isNaN(at)) continue;
    if (oldest === null || at < Date.parse(oldest)) oldest = t;
  }
  return oldest;
}

/** Approvals waiting for the operator; null when the answer is not a reading. */
export function readApprovals(
  overview: DevOverview | null | undefined
): WaitingCount | null {
  const counted = countOpenOperatorGates(overview);
  if (!overview || counted === null) return null;
  // The split is stated only over the whole set: on a cut or unfiltered page
  // the rows are not the approvals that were counted.
  const whole = counted.exact && overview.gates.length === counted.count;
  return {
    state: "read",
    count: counted.count,
    exact: counted.exact,
    stale: counted.kept,
    cleanup: whole
      ? overview.gates.filter((g) => {
          const prompt = (g.predicate as { prompt?: unknown } | null)?.prompt;
          return typeof prompt === "string" && BRANCH_CLEANUP.test(prompt);
        }).length
      : null,
    oldest: whole ? oldestOf(overview.gates.map((g) => g.created_at)) : null,
  };
}

/** Questions waiting for the operator; null when the answer is not a reading. */
export function readQuestions(body: unknown): WaitingCount | null {
  const counted = countPendingOperatorQuestions(body);
  if (counted === null) return null;
  return {
    state: "read",
    ...counted,
    stale: false,
    cleanup: null,
    oldest: null,
  };
}

/** A failed read keeps the last count, marked; with none, it is unknown. */
export function afterFailure(prev: WaitingCount): WaitingCount {
  return prev.state === "read"
    ? { ...prev, stale: true }
    : { ...WAITING_NOT_READ, state: "failed" };
}

/** None seen, with more unread: neither a zero nor a useful "at least". */
function isEmptyFloor(w: WaitingCount): boolean {
  return w.count === 0 && !w.exact;
}

const NONE_YET = "None among those read; there may be more.";

/** The figure: "429", "at least 50", or a dash — never a zero that was not read. */
export function waitingFigure(w: WaitingCount): string {
  if (w.state !== "read" || w.count === null || isEmptyFloor(w)) return "–";
  return w.exact ? w.count.toLocaleString("en-US") : `at least ${w.count}`;
}

const READ_NOTE: Record<WaitingCount["state"], string> = {
  loading: "Counting…",
  failed: "The count could not be read.",
  read: "",
};

const LAST_KNOWN = " Last known count; the latest read failed.";

/**
 * The line under "Approvals". `holdsJobs`: this page has no list of its own, so
 * sessions file the jobs the operator must do by hand as approvals.
 */
export function approvalsLine(w: WaitingCount, holdsJobs = false): string {
  const jobs = holdsJobs ? "Jobs to do by hand are in here too. " : "";
  if (w.state !== "read" || w.count === null)
    return `${jobs}${READ_NOTE[w.state]}`;
  let split = isEmptyFloor(w) ? NONE_YET : "";
  if (w.cleanup !== null && w.cleanup > 0) {
    const rest = w.count - w.cleanup;
    split =
      rest > 0
        ? `${w.cleanup} ${w.cleanup === 1 ? "is" : "are"} about deleting old branches, ${rest} ${rest === 1 ? "is" : "are"} not.`
        : "All are about deleting old branches.";
  }
  return `${jobs}${split}${w.stale ? LAST_KNOWN : ""}`.trim();
}

/** The line under "Questions". */
export function questionsLine(w: WaitingCount): string {
  if (w.state !== "read" || w.count === null) return READ_NOTE[w.state];
  return `${isEmptyFloor(w) ? NONE_YET : "From agents, addressed to you."}${w.stale ? LAST_KNOWN : ""}`;
}

/** Whether both queues were read, are current, and are empty. */
export function nothingElsewhere(a: WaitingCount, q: WaitingCount): boolean {
  return [a, q].every(
    (w) => w.state === "read" && w.exact && !w.stale && w.count === 0
  );
}
