/** What one row of the library says, in the reader's words. */

import {
  WORK_ARTIFACT_KINDS,
  isSpecKind,
  type WorkArtifactKind,
  type WorkArtifactSummary,
} from "../types";

/** The reader's own calendar day, `YYYY-MM-DD`; null without a usable time. */
export function localDay(iso: string | null | undefined): string | null {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** `in_progress` is how a program writes it. */
export function statusWords(status: string): string {
  return status.trim().replace(/_/g, " ").toLowerCase();
}

const DAY_MS = 86_400_000;

/** Changed well after it was added, so its added date understates its age. */
export function rewrittenAt(item: WorkArtifactSummary): string | null {
  const gap =
    new Date(item.updated_at).getTime() - new Date(item.created_at).getTime();
  return gap > DAY_MS ? item.updated_at : null;
}

/** What people read first, what feeds sessions next, specifications last. */
const FIRST: readonly WorkArtifactKind[] = [
  "investigation_report",
  "diagnostic",
  "handoff",
];
export const KINDS_BY_USE: readonly WorkArtifactKind[] = [
  ...FIRST,
  ...WORK_ARTIFACT_KINDS.filter((k) => !FIRST.includes(k) && !isSpecKind(k)),
  ...WORK_ARTIFACT_KINDS.filter((k) => isSpecKind(k)),
];
