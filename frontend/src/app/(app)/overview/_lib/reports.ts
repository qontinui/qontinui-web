/**
 * The Reports section's records, in the server's own shapes
 * (`generated-types.ts`), and the two small judgements the list page makes:
 * which stop is a report's latest, and how many it has.
 */

import type { components } from "@/lib/api-client/generated-types";
import type { PageVersionList } from "./pages";

type Schemas = components["schemas"];

export type ReportRecord = Schemas["StakeholderReportRead"];
export type SnapshotRecord = Schemas["ReportSnapshotRead"];
export type ReportVersionList = PageVersionList;

export function reportHref(report: Pick<ReportRecord, "slug">): string {
  return `/overview/reports/${encodeURIComponent(report.slug)}`;
}

const NARRATIVE_WORDS: Record<string, string> = {
  title: "the title",
  summary: "the summary",
  body_md: "the text",
};

/** The parts of a report's narrative withheld from this reader: each one's
 *  words and the server's reason code. */
export function withheldNarrative(
  report: Pick<ReportRecord, "withheld">
): { slot: string; words: string; reason: string }[] {
  return report.withheld.flatMap(({ slot, reason }) => {
    const words = NARRATIVE_WORDS[slot];
    return words ? [{ slot, words, reason }] : [];
  });
}

/** A stop's date as a reader says it, the same on every machine. */
export function stopDate(asOf: string): string {
  return new Date(asOf).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** The server serves at most this many stops in one list; a list that long may
 *  have been cut short, so counting from it would be a guess. */
export const STOP_LIST_LIMIT = 500;

/** The longest reason a withdrawal takes: the server refuses more
 *  (`MAX_WITHDRAWN_REASON` in `backend/app/overview/reports.py`). */
export const MAX_WITHDRAWN_REASON = 300;

/** One report's stops, as the list page summarises them. */
export interface StopSummary {
  /** Stops a reader sees (withdrawn ones are kept as history, not shown). */
  count: number;
  /** The newest of them, by `(as_of, seq)` — the order the view serves. */
  latest: SnapshotRecord | null;
}

function newer(a: SnapshotRecord, b: SnapshotRecord): boolean {
  const byDate = Date.parse(a.as_of) - Date.parse(b.as_of);
  return byDate === 0 ? a.seq > b.seq : byDate > 0;
}

/** Every report's stop summary, from one list of the project's stops. */
export function summariseStops(
  snapshots: readonly SnapshotRecord[]
): Map<string, StopSummary> {
  const byReport = new Map<string, StopSummary>();
  for (const stop of snapshots) {
    if (stop.withdrawn) continue;
    const held = byReport.get(stop.report_id) ?? { count: 0, latest: null };
    held.count += 1;
    if (!held.latest || newer(stop, held.latest)) held.latest = stop;
    byReport.set(stop.report_id, held);
  }
  return byReport;
}
