/**
 * The twin's self-fidelity, as the Completeness tab's header reads it: coord's
 * twin-fidelity report through `GET /api/v1/digital-twin/subspace/twin_fidelity/raw`
 * (plan `2026-10-11-twin-honesty-and-reachability` Phase 9).
 *
 * The read is honest about what it does not know. Every field coord does not
 * serve is `null` and renders UNKNOWN, never 0:
 *  - a 404 means coord serves no `twin_fidelity` read on the twin door yet —
 *    the probe lands with the cached report (that plan's Phase 4b), and
 *    until then there is nothing to read;
 *  - a 403 means the report is Qontinui-internal and this operator's tenant
 *    is not the system tenant;
 *  - a body with no report (`observed: false`, or none of the report's fields)
 *    is UNKNOWN with the reason coord gave, never a zero report.
 *
 * Pure functions (unit-tested in `twin-fidelity.test.ts`).
 */

import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import type { RawVerdictResponse } from "./types";
import { operatorWords } from "./words/operator";
import type { TwinWords } from "./words/types";

/**
 * The sub-space whose raw read carries the twin's self-fidelity report. The
 * Completeness header and the Twin map read it through ONE query key
 * (`useSubspaceRaw(FIDELITY_SUBSPACE, true)`), so they cannot disagree.
 */
export const FIDELITY_SUBSPACE = "twin_fidelity";

/** The report's numbers the header shows; `null` is UNKNOWN. */
export interface FidelityReportView {
  /** How many sub-spaces the self-check covered (coord's `total`). */
  total: number | null;
  observabilityRate: number | null;
  blindCount: number | null;
  honestyViolations: number | null;
  staleEvidenceViolations: number | null;
  staleAtDecisionViolations: number | null;
  /**
   * The report's age in seconds as of its read: `age_seconds` as coord served
   * it, else from `computed_at` against the read's time.
   */
  ageSeconds: number | null;
  /**
   * Where {@link ageSeconds} came from: `served` is coord's own `age_seconds`;
   * `computed_at` is this page's arithmetic over the report's `computed_at`;
   * `null` when the body carries neither (the age is UNKNOWN).
   */
  ageSource: "served" | "computed_at" | null;
  /** How old a reading may be before the self-check calls it out of date. */
  boundSecs: number | null;
}

/** What the header can say about the twin's self-fidelity. */
export type FidelityRead =
  | { kind: "loading" }
  | { kind: "internal" }
  | { kind: "unknown"; reason: string }
  | { kind: "report"; report: FidelityReportView };

/** The query state the read is derived from (a `useSubspaceRaw` result). */
export interface FidelityQueryState {
  data: RawVerdictResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The fields a twin-fidelity report carries; one of them marks a report. */
const REPORT_FIELDS = [
  "observability_rate",
  "blind_count",
  "honesty_violations",
  "total",
] as const;

/**
 * The moment a report's age is taken against: the read's own time (the
 * query's `dataUpdatedAt`), else `nowMs` while no read has landed. A served
 * `age_seconds` is the report's age when coord answered, so an age computed
 * from `computed_at`, and a computed-at time derived from `age_seconds`, are
 * taken against that same moment — never against a render, which would move
 * them on every re-render and set two views of one report apart. Every view of
 * the report (the Completeness header, the Twin map's Honesty figure) calls
 * this, so they cannot disagree.
 */
export function fidelityReadAt(
  query: { readonly dataUpdatedAt?: number },
  nowMs: number
): number {
  const at = query.dataUpdatedAt;
  return typeof at === "number" && at > 0 ? at : nowMs;
}

/**
 * Read the header's state from the raw-verdict query. `nowMs` dates a report
 * that carries `computed_at` but no `age_seconds`; pass the read's own time
 * (the query's `dataUpdatedAt`) so that age is as of the read, like a served
 * `age_seconds` is.
 */
export function readFidelity(
  query: FidelityQueryState,
  nowMs: number,
  words: TwinWords = operatorWords
): FidelityRead {
  if (query.isLoading) return { kind: "loading" };
  if (query.isError) {
    const status = httpStatusOf(query.error);
    if (status === 403) return { kind: "internal" };
    if (status === 404) {
      return { kind: "unknown", reason: words.selfCheck.notServed };
    }
    return {
      kind: "unknown",
      reason: words.selfCheck.failed(
        status === null ? "" : ` (HTTP ${status})`
      ),
    };
  }

  // Neither answered, failed nor in flight: react-query is holding the read
  // (it makes none while this browser is offline). coord was not asked, so
  // it did not "return no report".
  if (query.data === undefined) {
    return { kind: "unknown", reason: words.selfCheck.unread };
  }
  const report = query.data.verdict as Record<string, unknown> | undefined;
  if (!report || typeof report !== "object") {
    return { kind: "unknown", reason: words.selfCheck.noReport };
  }
  if (report.observed === false) {
    const reason =
      typeof report.reason === "string" && report.reason !== ""
        ? report.reason
        : null;
    return { kind: "unknown", reason: words.selfCheck.notObserved(reason) };
  }
  if (!REPORT_FIELDS.some((field) => field in report)) {
    return { kind: "unknown", reason: words.selfCheck.noReport };
  }

  let ageSeconds = finiteNumber(report.age_seconds);
  let ageSource: FidelityReportView["ageSource"] =
    ageSeconds === null ? null : "served";
  if (ageSeconds === null && typeof report.computed_at === "string") {
    const computedMs = Date.parse(report.computed_at);
    if (!Number.isNaN(computedMs)) {
      ageSeconds = Math.max(0, Math.round((nowMs - computedMs) / 1000));
      ageSource = "computed_at";
    }
  }

  const bound = finiteNumber(report.bound_secs);
  return {
    kind: "report",
    report: {
      total: finiteNumber(report.total),
      observabilityRate: finiteNumber(report.observability_rate),
      blindCount: finiteNumber(report.blind_count),
      honestyViolations: finiteNumber(report.honesty_violations),
      staleEvidenceViolations: finiteNumber(report.stale_evidence_violations),
      staleAtDecisionViolations: finiteNumber(
        report.stale_at_decision_violations
      ),
      ageSeconds,
      ageSource,
      boundSecs: bound !== null && bound > 0 ? bound : null,
    },
  };
}

/**
 * The age past which coord's self-check calls a reading out of date, in
 * seconds, or `null` when this workspace is served none: coord's own limit,
 * never one of this page's. Every view that dates a reading marks it against
 * this (`useAgeLimit`).
 */
export function ageLimitOf(query: FidelityQueryState): number | null {
  const read = readFidelity(query, 0);
  return read.kind === "report" ? read.report.boundSecs : null;
}

/**
 * When the report was computed — its `computed_at`, else `nowMs` less its
 * `age_seconds` — or `null` when the body carries neither (the provenance
 * chip then says UNKNOWN rather than inventing a time).
 */
export function reportComputedAt(
  data: RawVerdictResponse | undefined,
  nowMs: number
): string | number | null {
  const report = data?.verdict as Record<string, unknown> | undefined;
  if (!report || typeof report !== "object") return null;
  if (
    typeof report.computed_at === "string" &&
    !Number.isNaN(Date.parse(report.computed_at))
  ) {
    return report.computed_at;
  }
  const age = finiteNumber(report.age_seconds);
  return age === null ? null : nowMs - age * 1000;
}

/**
 * One sub-space's row of the report (coord `twin_fidelity.rs`
 * `SubspaceFidelity`). Every field coord did not send is `null`.
 */
export interface SubspaceFidelityView {
  subspace: string;
  /** The twin currently observes this sub-space. */
  observed: boolean | null;
  coverage: number | null;
  stalenessSeconds: number | null;
  /**
   * `false` is an honesty violation. `null` when the fold could not judge
   * this sub-space (`honesty_evaluated: false`) — not evidence of honesty.
   */
  honest: boolean | null;
}

/**
 * The report's per-sub-space rows, by sub-space id — or `null` when the body
 * is no report or carries no `subspaces` list (a coord predating it), which
 * is UNKNOWN rather than "no sub-space measured".
 */
export function reportSubspaces(
  data: RawVerdictResponse | undefined
): ReadonlyMap<string, SubspaceFidelityView> | null {
  const report = data?.verdict as Record<string, unknown> | undefined;
  if (!report || typeof report !== "object" || report.observed === false) {
    return null;
  }
  if (!Array.isArray(report.subspaces)) return null;
  const out = new Map<string, SubspaceFidelityView>();
  for (const raw of report.subspaces as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.subspace !== "string" || out.has(row.subspace)) continue;
    const judged = row.honesty_evaluated !== false;
    out.set(row.subspace, {
      subspace: row.subspace,
      observed: typeof row.observed === "boolean" ? row.observed : null,
      coverage: finiteNumber(row.coverage),
      stalenessSeconds: finiteNumber(row.staleness_seconds),
      honest: judged && typeof row.honest === "boolean" ? row.honest : null,
    });
  }
  return out;
}

/**
 * The ids of the rows `isOne` holds for, in the report's order. `null` when
 * they cannot be named, because the report carries no rows, or their number is
 * not `count`: names that do not add up to the number beside them would
 * contradict it.
 */
function namesBehind(
  data: RawVerdictResponse | undefined,
  count: number | null,
  isOne: (row: SubspaceFidelityView) => boolean
): string[] | null {
  const rows = reportSubspaces(data);
  if (rows === null || count === null || count === 0) return null;
  const ids = [...rows.values()].filter(isOne).map((row) => row.subspace);
  return ids.length === count ? ids : null;
}

/** The parts behind the honesty-violations count. */
export function honestyViolators(
  data: RawVerdictResponse | undefined,
  count: number | null
): string[] | null {
  return namesBehind(data, count, (row) => row.honest === false);
}

/**
 * coord's sample of decisions. The report judges its honesty as one more row,
 * and leaves it out of the blind count and its total.
 */
const DECISION_ROW = "decision";

/** The parts behind the self-check's blind count. */
export function selfCheckBlind(
  data: RawVerdictResponse | undefined,
  count: number | null
): string[] | null {
  return namesBehind(
    data,
    count,
    (row) => row.observed === false && row.subspace !== DECISION_ROW
  );
}

/** A count, or UNKNOWN for `null`. */
export function formatCount(value: number | null): string {
  return value === null ? "UNKNOWN" : String(value);
}

/**
 * The report's age, worded as of its read — never in the present tense: the
 * number does not grow while the page stays open. It says whose number it is:
 * coord's served `age_seconds`, or this page's arithmetic over `computed_at`.
 */
export function reportAgeText(
  report: Pick<FidelityReportView, "ageSeconds" | "ageSource">,
  words: TwinWords = operatorWords
): string {
  if (report.ageSeconds === null || report.ageSource === null) {
    return "report age UNKNOWN";
  }
  return words.selfCheck.reportAge(
    formatAge(report.ageSeconds, words),
    report.ageSource
  );
}

/** A report age in words, or UNKNOWN for `null`. */
export function formatAge(
  seconds: number | null,
  words: TwinWords = operatorWords
): string {
  if (seconds === null) return "UNKNOWN";
  const { age } = words.selfCheck;
  if (seconds < 60) return age(seconds, "seconds");
  if (seconds < 3600) return age(Math.round(seconds / 60), "minutes");
  return age(Math.round(seconds / 3600), "hours");
}
