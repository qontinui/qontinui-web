/**
 * What a capture job's row says — status, tier reading and the strip.
 *
 * Plan `2026-11-13-design-reference-library-stores-described-web-examples-for-any-project-to-query`
 * Phase 1b-i. Pure: no fetching, no clock.
 *
 * ## What this surface will not say
 *
 * - **A tier before the pre-check ran.** `derived_tier` is `null` until the
 *   worker's `precheck` writes it, and that reads "not derived yet" — never
 *   `private` or `public`. The submitter does not pick a tier and the backend
 *   never derives one.
 * - **"No jobs" when the queue could not be read.** A failed first read is an
 *   amber strip saying the state is unknown.
 */

import {
  AUTHOR_RED,
  CI_YELLOW,
  INERT,
  type AttentionMap,
  type HealthBadge,
  type HealthStripLevel,
  type RowStatus,
  type StatusPalette,
} from "@/components/console";
import {
  CAPTURE_JOB_URL_MAX_LENGTH,
  type CaptureJob,
  type CaptureJobState,
} from "@/lib/api/design-refs";

/** The worker writes a tier within seconds of claiming; poll a little faster than the dashboards. */
export const DESIGN_REFS_POLL_MS = 10_000;

export const JOB_STATES = [
  "proposed",
  "queued",
  "running",
  "failed",
  "done",
  "rejected",
  "cancelled",
] as const satisfies readonly CaptureJobState[];

/** Who must act: the operator, on a proposal to approve and a failure to retry. */
export const JOB_ATTENTION_BY_KIND = {
  proposed: "author",
  queued: "none",
  running: "none",
  failed: "author",
  done: "none",
  rejected: "none",
  cancelled: "none",
} satisfies AttentionMap<CaptureJobState>;

const JOB_BADGE_CLASS: Record<CaptureJobState, string> = {
  proposed: AUTHOR_RED,
  queued: INERT,
  running: CI_YELLOW,
  failed: AUTHOR_RED,
  done: INERT,
  rejected: INERT,
  cancelled: INERT,
};

export const JOB_PALETTE: StatusPalette<CaptureJobState> = {
  badgeClass: JOB_BADGE_CLASS,
  authorGlyphKinds: new Set<CaptureJobState>(["proposed", "failed"]),
  doneGlyphKinds: new Set<CaptureJobState>(["done"]),
};

const LABEL: Record<CaptureJobState, string> = {
  proposed: "awaiting approval",
  queued: "queued",
  running: "capturing",
  failed: "failed",
  done: "captured",
  rejected: "rejected",
  cancelled: "cancelled",
};

export function jobStatus(job: CaptureJob): RowStatus<CaptureJobState> {
  let reason: string | undefined;
  if (job.state === "failed") {
    reason = job.error ?? "The worker gave no reason.";
  } else if (job.state === "cancelled" && job.error) {
    // The backend cancels a queued job whose URL joined the do-not-capture
    // list, and says so here.
    reason = job.error;
  } else if (job.state === "proposed") {
    reason =
      "A discovery agent proposed this URL; nothing is captured until you approve it.";
  } else if (job.state === "running" && job.claimed_by) {
    reason = `Claimed by ${job.claimed_by}.`;
  }
  return {
    kind: job.state,
    label: LABEL[job.state],
    reason,
    attention: JOB_ATTENTION_BY_KIND[job.state],
  };
}

export interface TierReading {
  /** `unknown` until the worker's pre-check has run. */
  kind: "private" | "public" | "unknown";
  label: string;
  /** The worker's recorded reason, flattened to one line. */
  reason: string;
}

function reasonText(reason: CaptureJob["tier_reason"]): string | null {
  if (!reason || Object.keys(reason).length === 0) return null;
  return Object.entries(reason)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("; ");
}

/** The tier as the job states it — never inferred from anything else. */
export function tierReading(job: CaptureJob): TierReading {
  const reason = reasonText(job.tier_reason);
  if (job.derived_tier === "public" || job.derived_tier === "private") {
    return {
      kind: job.derived_tier,
      label: job.derived_tier,
      reason: reason ?? "The worker recorded no reason.",
    };
  }
  return {
    kind: "unknown",
    label: "not derived yet",
    reason: reason ?? "The worker's pre-check has not run for this job.",
  };
}

export function countByState(
  jobs: readonly CaptureJob[]
): Record<CaptureJobState, number> {
  const out = Object.fromEntries(JOB_STATES.map((s) => [s, 0])) as Record<
    CaptureJobState,
    number
  >;
  for (const j of jobs) out[j.state] += 1;
  return out;
}

export interface JobsHealth {
  level: HealthStripLevel;
  headline: string;
  detail: string;
  badges: HealthBadge[];
}

/**
 * True when the read returned a full page: older jobs exist that were not
 * read, so every count is a floor, not a total.
 */
export function isTruncatedPage(
  jobs: readonly CaptureJob[] | null,
  limit: number
): boolean {
  return jobs !== null && jobs.length >= limit;
}

/** The note shown beside counts read from a full page. */
export function truncatedNote(limit: number): string {
  return `Showing the newest ${limit} jobs — counts are a floor; older jobs were not read.`;
}

/** The strip. A failed read is amber and says so; it is never "no jobs". */
export function deriveJobsHealth(
  jobs: readonly CaptureJob[] | null,
  readFailed: boolean,
  limit: number = Number.POSITIVE_INFINITY
): JobsHealth {
  if (jobs === null) {
    return {
      level: "amber",
      headline: readFailed
        ? "The capture queue could not be read — its state is unknown."
        : "Reading the capture queue…",
      detail: "",
      badges: [],
    };
  }
  const n = countByState(jobs);
  const badges: HealthBadge[] = [
    { key: "queued", label: `queued ${n.queued}` },
    { key: "running", label: `capturing ${n.running}` },
    {
      key: "failed",
      label: `failed ${n.failed}`,
      tone: n.failed > 0 ? "attention" : "muted",
    },
    {
      key: "proposed",
      label: `to approve ${n.proposed}`,
      tone: n.proposed > 0 ? "attention" : "muted",
    },
  ];
  const stale = readFailed
    ? " The last read failed; these counts are from the previous one."
    : "";
  const truncated = isTruncatedPage(jobs, limit);
  const floor = truncated ? truncatedNote(limit) : "";
  if (n.failed > 0 || n.proposed > 0) {
    return {
      level: "red",
      headline: `${n.failed} failed, ${n.proposed} awaiting approval.${stale}`,
      detail: [
        "Failed jobs can be retried; proposals wait for an operator.",
        floor,
      ]
        .filter(Boolean)
        .join(" "),
      badges,
    };
  }
  if (readFailed) {
    return {
      level: "amber",
      headline: "The last read failed; showing the previous queue.",
      detail: floor,
      badges,
    };
  }
  return {
    level: "green",
    headline:
      n.queued + n.running > 0
        ? `${n.queued} queued, ${n.running} capturing.`
        : truncated
          ? `Nothing is waiting among the newest ${limit} jobs; older jobs were not read.`
          : "Nothing is waiting to be captured.",
    detail: floor,
    badges,
  };
}

/**
 * An `http(s)` URL that names a host and fits the length limit (counted in code
 * points, as the backend counts). The backend decides (it also refuses a
 * do-not-capture domain); this catches a mistyped entry before it is sent.
 * The host is matched as written because `new URL` repairs `https:///x`.
 */
function isCaptureUrl(entry: string): boolean {
  return (
    [...entry].length <= CAPTURE_JOB_URL_MAX_LENGTH &&
    /^https?:\/\/[^/?#\\]/i.test(entry) &&
    URL.canParse(entry)
  );
}

/** A rejected entry as listed: an over-length one is cut to its start. */
export function invalidEntryLabel(entry: string): string {
  const points = [...entry];
  return points.length > CAPTURE_JOB_URL_MAX_LENGTH
    ? `${points.slice(0, 80).join("")}… (${points.length} characters)`
    : entry;
}

export interface ParsedUrlList {
  urls: string[];
  /** Entries `isCaptureUrl` rejects, as typed. */
  invalid: string[];
}

/**
 * One URL per line or whitespace-separated; blanks and repeats collapse. A
 * comma is NOT a separator: it is legal inside a URL (a query value).
 */
export function parseUrlList(text: string): ParsedUrlList {
  const entries = [...new Set(text.split(/\s+/).filter(Boolean))];
  return {
    urls: entries.filter(isCaptureUrl),
    invalid: entries.filter((e) => !isCaptureUrl(e)),
  };
}
