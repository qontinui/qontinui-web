/**
 * The sub-space drawer's Status field: what the page's live probe holds for
 * the row, said so that it stays true beside whatever else the drawer shows
 * (plan `2026-10-23-console-presentation-spaces` Phase 5;
 * `ux-priorities` `a-status-signal-must-observe-the-state-it-names`).
 *
 * The drawer can show two readings of one observer: the probe's answer for the
 * row (its Status), and the drawer's own raw read of it (its Summary, for a
 * row on coord's twin door). They are made at different times and can
 * disagree, so every sentence here names the probe as its source, and the
 * drawer dates it by when the probe read it ({@link drawerStatusAsOf}; for an
 * envelope door, whose Summary is that same answer, the Summary's chip does).
 * Three states need more than that:
 *
 * - The probe holds NO reading (`unknown`): its meaning says there is no
 *   current reading of the observer — unless the drawer's own LATEST read
 *   answered, when the Summary shows one; then it says only that the page has
 *   no status for the observer, and points at the Summary.
 * - The probe's answer for the row is not a reading of the observer — it
 *   could not read it (`error`) or coord refused it (`restricted`) — and the
 *   drawer's own latest read answered: the meaning says what the probe got,
 *   and points at the Summary, so "could not read" never stands unexplained
 *   beside a reading.
 * - The probe's last refresh FAILED over an earlier answer (`refreshFailed`):
 *   the row still shows that answer, which is not current. The label names it
 *   as the last answer ("Last answer: Live"), its dot is the ignorance floor
 *   — the dot says what is true now, and the last answer is not now (style
 *   guide R6) — and its meaning leads with the failure. Its as-of is that
 *   answer's.
 *
 * "Answered" means the drawer's LATEST read answered with a reading
 * (`drawer-reading.ts` `ownReadAnswered`), never that react-query still holds
 * an earlier one: a failed refetch keeps its data, and that is not an answer.
 *
 * Pure functions (unit-tested in `drawer-status.test.ts`; the whole drawer
 * over every state in the `SubspaceDetail.matrix` slices
 * (`src/test/subspaceDetailMatrixCases.tsx`)).
 */

import { statusSuffix } from "./failure-text";
import { probeUnread, type ProbeAttempt } from "./probe-read";
import { probeAnswered } from "./resolve";
import {
  errorFinding,
  partialFinding,
  presentStatus,
  upperFirst,
  type StatusStyle,
} from "./status-presentation";
import type { CellStatus, ResolvedSubspace } from "./types";
import { operatorWords } from "./words/operator";
import type { TwinWords } from "./words/types";

/** The fields of a row the drawer's Status reads. */
export type DrawerStatusRow = Pick<
  ResolvedSubspace,
  | "cellStatus"
  | "ask_via"
  | "ask_scope"
  | "unknownReason"
  | "liveProbed"
  | "error"
> &
  Partial<Pick<ResolvedSubspace, "metrics">>;

/**
 * What the probe found for a row it answered ({@link probeAnswered}), in a
 * form that reads the same for a current answer and for a last one kept after
 * a failed refresh; `null` for a status listed as an answer later, before it
 * has one here.
 */
function probeFinding(row: DrawerStatusRow, words: TwinWords): string | null {
  switch (row.cellStatus) {
    case "error":
      return errorFinding(row.error, words);
    case "partial":
      return partialFinding(row, words);
    case "implemented":
    case "blind":
    case "served":
    case "restricted":
      return words.status.findings[row.cellStatus];
    default:
      return null;
  }
}

/**
 * The answers that are not a reading of the observer: beside a Summary that
 * is one, their finding is followed by a pointer to it.
 */
const NOT_A_READING: ReadonlySet<CellStatus> = new Set<CellStatus>([
  "error",
  "restricted",
]);

/** The pointer from the Status to the drawer's own reading above it. */
export const OWN_READ_POINTER = operatorWords.status.ownReadPointer;

/** What the Status field reads beside the drawer's own read. */
export interface DrawerStatusContext {
  /** The probe the row was resolved from: whether its last refresh failed. */
  readonly probe: Pick<ProbeAttempt, "refreshFailed" | "error">;
  /**
   * The drawer's own LATEST read answered with a reading of the observer (a
   * verdict, or a report door's report), shown in the Summary
   * (`drawer-reading.ts` `ownReadAnswered`).
   */
  readonly ownReadAnswered: boolean;
}

/**
 * The status as the sub-space drawer presents it — the cell's label and dot,
 * with a meaning that names the probe as its source and stays true beside the
 * drawer's own read (see the module docblock for the three states that need
 * it). A row the page does not probe, and a probe still in flight, read as
 * their cells do.
 */
export function presentDrawerStatus(
  row: DrawerStatusRow,
  { probe, ownReadAnswered }: DrawerStatusContext,
  words: TwinWords = operatorWords
): StatusStyle {
  const style = presentStatus(row, words);
  // Only a live-probed row is ever `unknown`.
  if (row.cellStatus === "unknown") {
    if (!ownReadAnswered) return style;
    const why = upperFirst(row.unknownReason ?? words.status.noReadingHeld);
    return {
      ...style,
      meaning: words.status.unknownBesideOwnRead(why),
    };
  }
  // A row the page does not probe, or a probe in flight: nothing answered.
  if (!probeAnswered(row)) return style;

  const pointer =
    ownReadAnswered && NOT_A_READING.has(row.cellStatus)
      ? ` ${upperFirst(words.status.ownReadPointer)}`
      : "";
  const finding = probeFinding(row, words);
  // A status listed as an answer before it has a finding: what the cell says
  // of it.
  if (finding === null) return style;
  if (!probe.refreshFailed) {
    return {
      ...style,
      meaning: `${words.status.current(finding)}${pointer}`,
    };
  }
  // What is true now is not known: the ignorance floor, never the last
  // answer's own hue.
  const { dot, border } = presentStatus({ cellStatus: "unknown" }, words);
  return {
    label: `Last answer: ${style.label}`,
    dot,
    border,
    meaning: `${words.status.lastAnswer(statusSuffix(probe.error), finding)}${pointer}`,
  };
}

/**
 * When the probe read what the drawer's Status says (epoch ms; `null` when
 * that time is unknown), or `undefined` when there is nothing to date: a row
 * the page does not probe states a manifest claim, and a probe in flight has
 * not answered. An answer — current, or the last one kept after a failed
 * refresh — is dated by when it was read; an UNKNOWN row by the attempt that
 * left it so (`probeUnread`), as the page's own UNKNOWN figures are.
 */
export function drawerStatusAsOf(
  row: Pick<ResolvedSubspace, "cellStatus" | "liveProbed">,
  probe: ProbeAttempt
): number | null | undefined {
  if (row.cellStatus === "unknown") return probeUnread(probe)?.asOf ?? null;
  return probeAnswered(row) ? probe.asOf : undefined;
}
