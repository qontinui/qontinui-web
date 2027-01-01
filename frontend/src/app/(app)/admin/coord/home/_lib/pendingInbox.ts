/**
 * One read of the operator's pending questions, divided the way
 * `/admin/coord/questions` divides it (`splitInbox`), for the pages that only
 * name how many wait: Home and Action items. They link there, so their number
 * has to be the one that page opens with.
 */

import {
  splitInbox,
  type SplitInbox,
} from "@/components/admin/coord/questionInbox";
import type { AgentQuestionRow } from "@/components/admin/coord/questionStatus";

/** Coord's largest page: the division is only right over the whole queue. */
export const PENDING_INBOX_LIMIT = 500;

export interface PendingInbox extends SplitInbox {
  /** Rows served, and how many coord says wait in all (null: not said). */
  read: number;
  total: number | null;
  /** False: more may wait than was read, so every part is a minimum. */
  whole: boolean;
}

/** Null for a body with no question list: not a reading. */
export function readPendingInbox(body: unknown): PendingInbox | null {
  const env =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const served = Array.isArray(body) ? body : env.questions;
  if (!Array.isArray(served)) return null;
  // A row without a readable context carries no mark: it is a question.
  const rows = served.map((raw: unknown) => {
    const r = (
      raw !== null && typeof raw === "object" ? raw : {}
    ) as AgentQuestionRow;
    return typeof r.context === "string" ? r : { ...r, context: null };
  });
  const total =
    typeof env.total === "number" && Number.isFinite(env.total)
      ? env.total
      : null;
  return {
    ...splitInbox(rows),
    read: rows.length,
    total,
    // At offset 0 an empty page without a total is an empty queue.
    whole:
      total !== null
        ? total <= rows.length && env.truncated !== true
        : rows.length === 0 || env.truncated === false,
  };
}
