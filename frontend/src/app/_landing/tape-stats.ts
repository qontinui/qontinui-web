import tapeData from "./tape-data.json";

/**
 * The figures printed beside the production tape, computed from `tape-data.json` rather than typed
 * into the copy, so a refreshed snapshot cannot leave stale numbers on the page. A plain module (not
 * "use client"), so the Server Component that renders the page reads the values themselves.
 */

export interface TapeFigures {
  commits: number;
  mergedPullRequests: number;
  acceptanceSpecs: number;
  testFiles: number;
  /** Whole percent of commits written 22:00–06:00 in the data's timezone. */
  nightPercent: number;
  activeDays: number;
  days: number;
  maxPerHour: number;
  asOf: string;
  /** ISO dates of the first and last commit the tape counts. */
  firstCommit: string;
  lastCommit: string;
  /** Calendar days from the first commit to the last, both included. */
  codeDays: number;
}

interface TapeSource {
  counts: number[];
  as_of: string;
  facts: {
    merged_pull_requests: number;
    acceptance_specs: number;
    test_files: number;
    first_commit: string;
    last_commit: string;
  };
}

export function tapeFigures(data: TapeSource = tapeData): TapeFigures {
  const commits = data.counts.reduce((a, b) => a + b, 0);
  let night = 0;
  const active = new Set<number>();
  data.counts.forEach((count, hour) => {
    const h = hour % 24;
    if (h >= 22 || h < 6) night += count;
    if (count > 0) active.add(Math.floor(hour / 24));
  });
  return {
    commits,
    mergedPullRequests: data.facts.merged_pull_requests,
    acceptanceSpecs: data.facts.acceptance_specs,
    testFiles: data.facts.test_files,
    nightPercent: commits ? Math.round((100 * night) / commits) : 0,
    activeDays: active.size,
    days: Math.ceil(data.counts.length / 24),
    maxPerHour: Math.max(0, ...data.counts),
    asOf: data.as_of,
    firstCommit: data.facts.first_commit,
    lastCommit: data.facts.last_commit,
    codeDays:
      Math.round((Date.parse(data.facts.last_commit) - Date.parse(data.facts.first_commit)) / 86_400_000) + 1,
  };
}

export const TAPE_FIGURES = tapeFigures();

/**
 * When the two products were made, beside the days on which the portal's code was written
 * (`TAPE_FIGURES`). `/`, `/work` and the game at `/play` read the dates here, so they cannot differ; what
 * they rest on stands under "Sources" on `/work`.
 */
export const BUILT = {
  portofino: {
    /** A first version, in whole months. */
    first: { from: "2026-06", to: "2026-08" },
    /** The main work, in whole weeks. */
    main: { from: "2026-09-10", to: "2026-09-30", weeks: 3, weeksInWords: "three" },
  },
  portal: { planningFrom: "2026-10-16" },
} as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-08" as "8 Dec 2026". */
export function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "2026-11-07" as "7 November 2026", or "7 November" without the year. */
export function longDate(iso: string, withYear = true): string {
  const [y, m, d] = iso.split("-").map(Number);
  const day = `${d} ${MONTHS_LONG[(m ?? 1) - 1]}`;
  return withYear ? `${day} ${y}` : day;
}

/** "2026-09-10" as "September 2026", or "September" without the year. */
export function longMonth(iso: string, withYear = true): string {
  const [y, m] = iso.split("-").map(Number);
  const month = MONTHS_LONG[(m ?? 1) - 1] ?? "";
  return withYear ? `${month} ${y}` : month;
}

/** Thousands with a comma, independent of the server's locale. */
export function count(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
