/**
 * The two reports the fleet writes for the operator on a schedule, and what a
 * row can say about one before it is opened.
 *
 * Each has a fixed name that its writer replaces on every run, so the name
 * always holds the newest one. The library list cannot show that: it is
 * ordered by when a document was FIRST added, so a replaced one sinks.
 */

const HOUR_MS = 3_600_000;

export interface RegularReport {
  /** The fixed name, rewritten on every run. */
  slug: string;
  /** The names of the dated copies. */
  dated: RegExp;
  name: string;
  /** What it answers, for a reader who has not opened one yet. */
  answers: string;
  rhythm: string;
  /** Older than this, a run was missed. */
  lateAfterMs: number;
  /** What its text says about itself, or null when it does not say. */
  headline: (body: string) => string | null;
  noHeadline: string;
}

/** Markdown marks off, links down to their words. */
function plain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function firstHeading(body: string): string | null {
  const match = /^# +(.+)$/m.exec(body);
  return match?.[1] ? plain(match[1]) : null;
}

/** The writer's own warning that a source it counts was not read. */
function incomplete(body: string): string | null {
  const first = body.trimStart().split("\n", 1)[0] ?? "";
  return /^[#*\s]*INCOMPLETE\b/.test(first) ? plain(first) : null;
}

export const REGULAR_REPORTS: readonly RegularReport[] = [
  {
    slug: "operator-return-digest-latest",
    dated: /^operator-return-digest-\d{4}-\d{2}-\d{2}$/,
    name: "Weekly return digest",
    answers: "What needs you after time away.",
    rhythm: "every week",
    lateAfterMs: 8 * 24 * HOUR_MS,
    headline: (body) => {
      const warning = incomplete(body);
      if (warning !== null) return warning;
      const line = /^[-*\s]*\*\*Waiting on you:?\*\*:?\s*(.+)$/m.exec(body);
      return line?.[1] ? `Waiting on you: ${plain(line[1])}` : null;
    },
    noHeadline: "It does not say what waits on you.",
  },
  {
    slug: "outcome-review-today",
    dated: /^outcome-review-day-\d{4}-\d{2}-\d{2}$/,
    name: "Daily outcomes",
    answers: "What the fleet finished, and whether it works.",
    rhythm: "every day",
    lateAfterMs: 36 * HOUR_MS,
    headline: (body) => {
      const warning = incomplete(body);
      if (warning !== null) return warning;
      const line = /^Outcomes [\d-]+:\s*(.+)$/.exec(firstHeading(body) ?? "");
      return line?.[1] ?? null;
    },
    noHeadline: "It has no summary line.",
  },
];

/** The day a report is about: the date in its heading. */
export function reportDay(body: string): string | null {
  return /\b\d{4}-\d{2}-\d{2}\b/.exec(firstHeading(body) ?? "")?.[0] ?? null;
}

export function isLate(
  report: RegularReport,
  writtenAt: string,
  now: number
): boolean {
  const written = new Date(writtenAt).getTime();
  return !Number.isNaN(written) && now - written > report.lateAfterMs;
}
