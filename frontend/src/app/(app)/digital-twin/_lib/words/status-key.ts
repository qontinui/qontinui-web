/**
 * The "Status key" (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D4): its
 * headings, which statuses stand under each, and how many parts read each
 * status now. The words of a status are `presented.ts`'s; the key is offered
 * only while presenting.
 */

import type { ProbeRead } from "../probe-read";
import type { CellStatus } from "../types";

export const STATUS_KEY = {
  open: "Status key",
  title: "What the status words mean",
  subtitle:
    "The word says whether the twin can read a part, not whether the part is healthy or how old the reading is. The dot's colour repeats the word.",
  footer:
    "The coordination service is the system that keeps track of the agents' work and supplies these readings. A trust rating is how far the coordination service says a reading can be relied on; this page does not check it. 'Not scored' means the part answered with a report that carries no rating.",
  unread: "the counts of parts read live are UNKNOWN below",
  held: "the counts of parts read live are from the last answer, not a current reading",
  undeclared: "the list of live readings has not been read",
  reading: "reading…",
  count: (count: number) => `${count} ${count === 1 ? "part" : "parts"}`,
} as const;

export interface StatusKeyGroup {
  readonly heading: string;
  readonly statuses: readonly CellStatus[];
}

/** Every status, under the one heading it belongs to. */
export const STATUS_KEY_GROUPS: readonly StatusKeyGroup[] = [
  { heading: "Gave a reading", statuses: ["implemented", "partial", "served"] },
  {
    heading: "Should answer, but gives no clear reading",
    statuses: ["blind", "error", "not-served"],
  },
  {
    heading: "Not known here",
    statuses: ["interactive", "unprobed", "restricted", "probing", "unknown"],
  },
  { heading: "Cannot be read yet", statuses: ["planned", "not-built"] },
];

/** The statuses only a live answer can give a part. */
const LIVE_ANSWERS: ReadonlySet<CellStatus> = new Set<CellStatus>([
  "implemented",
  "partial",
  "served",
  "blind",
  "error",
  "restricted",
]);

/** How many parts read a status now, or why that is not known. */
export type StatusCount =
  | { readonly kind: "count"; readonly value: number }
  | { readonly kind: "reading" }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * The parts reading `status` now. `unread` is why the probe holds no reading
 * of any part, or `null`: then nothing says how many parts would answer, so a
 * status only an answer can give has no count, and a zero would be invented.
 * Which parts lack a live reading is the catalogue's to say, so without it
 * that count is unknown too.
 */
export function statusCount(
  status: CellStatus,
  probe: Pick<ProbeRead, "rows" | "declared">,
  unread: string | null
): StatusCount {
  const pending = probe.rows.some((row) => row.cellStatus === "probing");
  if (LIVE_ANSWERS.has(status)) {
    if (unread !== null) return { kind: "unknown", reason: unread };
    if (pending) return { kind: "reading" };
  }
  if (status === "not-served" && !probe.declared) {
    return pending
      ? { kind: "reading" }
      : { kind: "unknown", reason: STATUS_KEY.undeclared };
  }
  return {
    kind: "count",
    value: probe.rows.filter((row) => row.cellStatus === status).length,
  };
}
