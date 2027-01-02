/**
 * correctnessReading — the reading coord embeds in project state's
 * `correctness.inputs`, parsed and worded for the Correct? row of
 * `/admin/coord/home`.
 *
 * Plan
 * `2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers`
 * Phase 2. Coord copies its verification-metrics door's own objects verbatim,
 * once per window (28 and 84 days), so they are typed here with the types the
 * trust tiles already use (`verificationMetrics.ts`), and the coverage and
 * calibration counts are the ones the drill-down page shows for the same
 * window. That page does not state the count of requested or rechecked checks
 * that did not hold, nor the newest independent verdict's time.
 *
 * A block that says `read` but whose inputs are absent or malformed parses to
 * `null`: the caller renders it as not read, never as a zero.
 */

import {
  interval,
  pct,
  ratePct,
  type MetricsWindow,
  type TrustCalibration,
  type VerificationCoverage,
} from "./verificationMetrics";

/** The page whose figures this row summarises. */
export const CORRECTNESS_DRILL_HREF = "/admin/coord/verification";

/**
 * Below this many final verdicts the 28-day line is counts only: a rate over
 * a handful of verdicts reads as a measurement it is not.
 */
export const MIN_VERDICTS_FOR_A_RATE = 30;

/** One window of the door's answer, verbatim. */
export interface CorrectnessWindow {
  window: MetricsWindow;
  population: number;
  calibration: TrustCalibration;
  /** Requested or rechecked checks that ended refuted; outside `calibration`. */
  otherRefuted: number;
  coverage: VerificationCoverage;
}

export interface CorrectnessInputs {
  days28: CorrectnessWindow;
  days84: CorrectnessWindow;
  /** The newest independent verdict's time; null when there is none. */
  newestVerdictAt: string | null;
}

type Json = Record<string, unknown>;

function isObject(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function isRate(v: unknown): v is number {
  return typeof v === "number" && v >= 0 && v <= 1;
}

function isTime(v: unknown): v is string {
  return typeof v === "string" && Number.isFinite(Date.parse(v));
}

function isReason(v: unknown): v is string | null | undefined {
  return v === null || v === undefined || typeof v === "string";
}

/** How far a served rate may sit from its own counts, so rounding passes. */
const RATE_TOLERANCE = 0.01;

/** Counts and a rate that agree, and a rate exactly when there is one. */
function isCalibration(v: unknown): v is TrustCalibration {
  if (
    !isObject(v) ||
    !isCount(v.survived) ||
    !isCount(v.refuted) ||
    !isCount(v.n) ||
    v.n !== v.survived + v.refuted ||
    !isReason(v.reason)
  ) {
    return false;
  }
  return v.n === 0
    ? v.value === null
    : isRate(v.value) &&
        Math.abs(v.value - v.survived / v.n) <= RATE_TOLERANCE &&
        isRate(v.ci95_low) &&
        isRate(v.ci95_high);
}

function isCoverage(v: unknown): v is VerificationCoverage {
  return (
    isObject(v) &&
    isCount(v.verified_disjoint) &&
    isCount(v.population) &&
    v.verified_disjoint <= v.population &&
    isReason(v.reason) &&
    (v.population === 0
      ? v.value === null
      : isRate(v.value) &&
        Math.abs(v.value - v.verified_disjoint / v.population) <=
          RATE_TOLERANCE)
  );
}

function parseWindow(raw: unknown, days: number): CorrectnessWindow | null {
  if (
    !isObject(raw) ||
    !isObject(raw.window) ||
    raw.window.days !== days ||
    !isTime(raw.generated_at) ||
    !isCount(raw.population) ||
    !isCalibration(raw.trust_calibration) ||
    !isObject(raw.trust_calibration.non_random) ||
    !isCount(raw.trust_calibration.non_random.refuted) ||
    !isCoverage(raw.independent_verification_coverage) ||
    raw.independent_verification_coverage.population !== raw.population
  ) {
    return null;
  }
  return {
    window: raw.window as unknown as MetricsWindow,
    population: raw.population,
    calibration: raw.trust_calibration,
    otherRefuted: raw.trust_calibration.non_random.refuted,
    coverage: raw.independent_verification_coverage,
  };
}

/** Coord's `correctness.inputs`; null when absent, or when any part is unusable. */
export function parseCorrectnessInputs(raw: unknown): CorrectnessInputs | null {
  if (!isObject(raw) || !isObject(raw.windows)) return null;
  const days28 = parseWindow(raw.windows["28d"], 28);
  const days84 = parseWindow(raw.windows["84d"], 84);
  // Null says no independent verdict stands; an absent key says nothing.
  const newest = raw.newest_verdict_at;
  if (days28 === null || days84 === null) return null;
  if (newest !== null && !isTime(newest)) return null;
  return { days28, days84, newestVerdictAt: newest };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** What the reading leaves unchecked — the row's lead, over 84 days. */
export function uncheckedText(w: CorrectnessWindow): string {
  const days = w.window.days;
  if (w.population === 0) return `Nothing shipped in ${days} days to check`;
  const unchecked = w.population - w.coverage.verified_disjoint;
  return `Not independently checked: ${unchecked} of ${w.population} shipped in ${days} days`;
}

/** Coverage as a share that never rounds to an end it did not reach. */
function coverageShare(c: VerificationCoverage): string {
  // With nothing checked the count says it; "0%" would read as a result.
  if (c.value === null || c.verified_disjoint === 0) return "";
  const share =
    c.verified_disjoint === c.population
      ? pct(c.value)
      : ratePct(c.value, {
          survived: c.verified_disjoint,
          refuted: c.population - c.verified_disjoint,
        });
  return ` (${share})`;
}

/**
 * One window in full: coverage first, then calibration with its interval.
 * `reason` is the words for having no final verdict — coord's own for the
 * operator, fixed words while presenting.
 */
export function windowText(
  w: CorrectnessWindow,
  reason: string | null = w.calibration.reason
): string {
  const { calibration: c, coverage } = w;
  if (w.population === 0) return "nothing shipped";
  const checked = `Independently checked ${coverage.verified_disjoint} of ${w.population} shipped${coverageShare(coverage)}`;
  if (c.n === 0 && coverage.verified_disjoint > 0) {
    // Checks exist, and none was a random draw with a final verdict: coord's
    // "no verdicts" speaks of those draws, and here would deny the checks.
    return `${checked}; none has a final verdict yet`;
  }
  if (c.value === null) {
    return `${checked}; 0 have a final verdict${reason ? ` — ${reason}` : ""}`;
  }
  const range = interval(c)?.slice(1, -1);
  return `${checked}; of those with a final verdict, ${c.survived} of ${c.n} held (${ratePct(c.value, c)}${range ? `, 95% interval ${range}%` : ""})`;
}

/**
 * The checks that did not hold. Coord counts a refutation outside the random
 * draws apart from the final verdicts, so it is named apart, never left out;
 * with no final verdict there is nothing a zero could be a result of.
 */
export function didNotHoldText(w: CorrectnessWindow): string {
  const { n, refuted } = w.calibration;
  const other = w.otherRefuted;
  const final =
    n === 0
      ? "No final verdicts yet"
      : `${refuted} of ${n} final ${n === 1 ? "verdict" : "verdicts"} did not hold`;
  const lead = `Shipped in ${w.window.days} days: `;
  return other === 0
    ? `${lead}${final}`
    : `${lead}${final}; ${other} requested or rechecked ${other === 1 ? "check" : "checks"} did not hold`;
}

/** The 28-day line: counts only until it holds enough final verdicts. */
export function recentWindowText(
  w: CorrectnessWindow,
  reason: string | null = w.calibration.reason
): string {
  const { calibration: c, coverage } = w;
  const lead = `Last ${w.window.days} days`;
  if (w.population === 0) return `${lead}: nothing shipped`;
  // A window holds the work that shipped in it, whenever it was checked: a
  // line that said only "last 28 days" would deny a verdict given yesterday.
  const cohort = `Shipped in the last ${w.window.days} days`;
  if (c.n >= MIN_VERDICTS_FOR_A_RATE) {
    return `${cohort}: ${windowText(w, reason)}`;
  }
  if (c.n === 0 && coverage.verified_disjoint > 0) {
    return `${cohort}, checked so far: ${coverage.verified_disjoint} of ${w.population}, none with a final verdict yet`;
  }
  return `${cohort}, checked so far: ${coverage.verified_disjoint} of ${w.population}, ${c.survived} of ${c.n} final ${c.n === 1 ? "verdict" : "verdicts"} held${c.n === 0 && reason ? ` — ${reason}` : ""}`;
}

/** Why the final-verdict count differs from the checked count. */
export const CORRECTNESS_LEGEND =
  "A final verdict is a check drawn at random that ended survived or refuted. The checked count also holds unverifiable checks, and those requested or rechecked; a check not proven independent is not in it. Each window holds the work that shipped in it, whenever that was checked. All repositories in this project.";

/**
 * Why there is no reading, for a `could_not_read` block: coord's sub-read
 * runner words an expired read exactly `timeout`.
 */
export function couldNotLookText(reason: string | null): string {
  return reason !== null && /\btime(d )?out\b/i.test(reason)
    ? "Timed out — coord did not finish reading the independent checks this time; nothing here is a zero."
    : "Coord could not look — the independent checks were not read this time; nothing here is a zero.";
}
