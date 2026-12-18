/**
 * The domain cost ledger — what reaching autonomy in each declared domain has
 * cost, and whether the second domain came cheaper than the first — as the
 * wire shape and the words the Overview renders it in.
 *
 * Plan `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
 * Phase 8, over coord's `GET /coord/domain-cost` (Phases 1+2), proxied
 * verbatim by the web backend at `GET /api/v1/operations/domain-cost`.
 *
 * Every number coord serves is `{value, coverage_n, population_n, basis}` plus
 * a `reason` when `value` is `null`, and the rule this module holds is the
 * wire's own: **`null` renders "unknown — <reason>", never `0` and never a
 * dash.** A dimension nobody produces (tokens today) and a domain that spent
 * nothing are different facts, and the falsification verdict depends on the
 * reader being able to tell them apart.
 *
 * Pure: no fetch, no React. `DomainCostSection` renders what this returns.
 */

import { formatDurationSecs } from "@/components/operations/fleetReadout";
import {
  DOMAIN_COST_VERDICT_ATTENTION_BY_KIND,
  type DomainCostVerdictKind,
} from "@/components/operations/domainCostStatus";
import type { RowStatus } from "@/components/console/statusRow";

// ============================================================================
// Wire shape (coord `domain_cost.rs` `assemble_body`)
// ============================================================================

/** One numeric dimension in the D6 shape. */
export interface CostDimension {
  value: number | null;
  coverage_n: number;
  population_n: number;
  basis: string;
  /** Why `value` is null — `no_producer`, `store_absent`, … */
  reason?: string | null;
  /** Wall-clock only: units excluded as a bulk restamp. */
  excluded_restamp_n?: number;
}

/** The dimensions coord serves, in its own order (`DIMENSIONS`). */
export const COST_DIMENSIONS = [
  "work_units",
  "wall_clock_secs",
  "prs",
  "sessions",
  "sessions_trailer",
  "operator_touches",
  "tokens",
] as const;
export type CostDimensionKey = (typeof COST_DIMENSIONS)[number];

/** A bucket's cost. Keyed by `string` so a dimension newer than this build is not dropped. */
export type CostBlock = Partial<Record<CostDimensionKey, CostDimension>> &
  Record<string, CostDimension | undefined>;

export interface DomainCostDomain {
  name: string;
  areas: string[];
  spec: string | null;
  /** The furthest attained stage (`perceive` / `judge` / `decide`), or `null`. */
  stage_reached: string | null;
  /** Why `stage_reached` is null, e.g. `no_attainment_claims`. */
  stage_reason: string | null;
  cost: CostBlock;
}

export interface DomainCostShared {
  areas: string[];
  cost: CostBlock;
  /** Shared units charged to NO domain — no first-consumer record exists yet. */
  shared_unassigned_n: number;
  units: Array<{
    slug: string;
    area: string | null;
    first_consumer: string | null;
    reason?: string | null;
  }>;
}

/** One dimension's ratio row inside a pair's `dimensions`. */
export interface ComparisonDimension {
  R: number | null;
  reason: string | null;
  numerator_value: number | null;
  denominator_value: number | null;
  numerator_coverage: number | null;
  denominator_coverage: number | null;
}

/** A declared pair coord measured: a ratio per dimension, and a verdict. */
export interface MeasuredComparison {
  numerator: string;
  denominator: string;
  coverage_floor: number;
  marginal_basis?: string;
  compared_stage?: string | null;
  /** True while no stage both domains attained exists — the ratios are then context, not a test. */
  ratios_informational?: boolean;
  dimensions: Record<string, ComparisonDimension>;
  agreement: number | null;
  agreement_reason: string | null;
  /** COMPOUNDED | INCONCLUSIVE | DID_NOT_COMPOUND | UNFALSIFIABLE_AS_MEASURED. */
  verdict: string;
  verdict_reason: string;
}

/**
 * A declared pair coord could not measure. coord emits one only defensively
 * (`compare_names_an_undeclared_domain`): its `parse_roster` already refuses a
 * roster whose `compare` names an undeclared domain, and serves that roster as
 * `roster_error: malformed`, so no served body carries this entry today. It
 * has no `dimensions` and no verdict, only the reason; coord would keep it in
 * the list rather than skip it, so the list stays one-to-one with the roster's
 * `compare`.
 */
export interface UnmeasuredComparison {
  numerator: string;
  denominator: string;
  verdict: null;
  verdict_reason: string;
}

/** One `comparisons[]` entry; `verdict === null` tells the two apart. */
export type DomainCostComparison = MeasuredComparison | UnmeasuredComparison;

export interface DomainCostPayload {
  computed_at: string;
  as_of: string | null;
  roster_source: {
    repo: string | null;
    path: string;
    sha: string | null;
    /** Which registry row named the roster repo: the tenant's own, or the unscoped one. */
    registry_scope?: "tenant" | "global" | null;
    read_at: string;
  };
  /** `null` when the roster could not be read — `roster_error` says why. */
  roster: unknown | null;
  roster_error: string | null;
  roster_error_detail?: string | null;
  /** `null` exactly when `roster` is — never an empty list standing in for "unknown". */
  domains: DomainCostDomain[] | null;
  shared: DomainCostShared | null;
  /** At most 500 entries; `unmapped_areas_omitted` counts the areas past that bound. */
  unmapped_areas: Array<{ area: string; count: number }> | null;
  unmapped_areas_truncated?: boolean | null;
  unmapped_areas_omitted?: number | null;
  /** Units across every unmapped area, listed or omitted. */
  unmapped_units_n?: number | null;
  unattributed_units_n: number;
  /**
   * One entry per ordered pair the roster's `compare` list declares, in that
   * order. `[]` when it declares none; `null` exactly when the roster could
   * not be read — `comparisons_reason` says which.
   */
  comparisons: DomainCostComparison[] | null;
  /**
   * Why there is no pair: `no_compare_declared` for `[]`, `roster_unavailable`
   * for `null`. `null` while the list holds any pair.
   */
  comparisons_reason: string | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNumberOrNull(v: unknown): boolean {
  return v === null || typeof v === "number";
}

function isStringOrNull(v: unknown): boolean {
  return v === null || typeof v === "string";
}

/**
 * One cost dimension, `{value, coverage_n, population_n, …}`: the formatters
 * call number methods on a non-null `value`, so anything else there is refused.
 */
function isCostDimension(v: unknown): boolean {
  return (
    isObject(v) &&
    isNumberOrNull(v.value) &&
    typeof v.coverage_n === "number" &&
    typeof v.population_n === "number"
  );
}

/** A cost block: an object whose every dimension is a cost dimension. */
function isCostBlock(v: unknown): boolean {
  return isObject(v) && Object.values(v).every(isCostDimension);
}

/**
 * A domain: a string `name`, a cost block, and a `stage_reached` the card
 * renders as text — a string, or `null` for "unknown — <reason>".
 */
function isDomain(v: unknown): boolean {
  return (
    isObject(v) &&
    typeof v.name === "string" &&
    isStringOrNull(v.stage_reached) &&
    isCostBlock(v.cost)
  );
}

/**
 * One `comparisons[]` entry: string `numerator` and `denominator`, then
 * EITHER a measured pair — string `verdict` and `verdict_reason`, a numeric
 * `coverage_floor`, an `agreement` that is a number or `null`, a
 * `marginal_basis` that is a string when present, a `ratios_informational`
 * that is a boolean when present, and an object of `dimensions` whose every
 * row is an object with an `R` that is a number or `null` — OR a `null`
 * verdict with the string `verdict_reason` saying why. Those are the fields
 * the section formats with number methods or renders as text.
 */
function isComparison(v: unknown): boolean {
  if (
    !isObject(v) ||
    typeof v.numerator !== "string" ||
    typeof v.denominator !== "string"
  ) {
    return false;
  }
  if (v.verdict === null) return typeof v.verdict_reason === "string";
  return (
    typeof v.verdict === "string" &&
    typeof v.verdict_reason === "string" &&
    typeof v.coverage_floor === "number" &&
    isNumberOrNull(v.agreement) &&
    (v.marginal_basis === undefined || typeof v.marginal_basis === "string") &&
    (v.ratios_informational === undefined ||
      typeof v.ratios_informational === "boolean") &&
    isObject(v.dimensions) &&
    Object.values(v.dimensions).every(
      (row) => isObject(row) && isNumberOrNull(row.R)
    )
  );
}

/**
 * Accept a body only when every field the section formats with a number or
 * string method, or renders as text, has the type it is rendered as: the
 * provenance (`computed_at` a string, `roster_source` an object whose `path`
 * is a string and whose `sha` is a string or `null`), every domain as
 * `isDomain` reads one (each cost dimension a `{value, coverage_n,
 * population_n}` object whose `value` is a number or `null`), a `comparisons`
 * list (or `null`) whose every entry is a pair as `isComparison` reads one,
 * and unmapped areas the attribution line can format (each `{area, count}`,
 * the omitted count a number). The proxy forwards whatever coord says, and a
 * body of another shape — including a PARTIAL one, or one with no
 * `comparisons` at all — is a failed read, never an empty or half-rendered
 * ledger. The reason fields other than `verdict_reason` are not checked,
 * because each renders through the total `unknownText`; nor are `basis` and
 * `roster_error_detail`, which render only as tooltips.
 */
export function isDomainCostPayload(body: unknown): body is DomainCostPayload {
  if (!isObject(body)) return false;
  const { comparisons, domains, shared } = body;
  return (
    typeof body.computed_at === "string" &&
    isObject(body.roster_source) &&
    typeof body.roster_source.path === "string" &&
    isStringOrNull(body.roster_source.sha) &&
    typeof body.unattributed_units_n === "number" &&
    (domains === null || (Array.isArray(domains) && domains.every(isDomain))) &&
    (comparisons === null ||
      (Array.isArray(comparisons) && comparisons.every(isComparison))) &&
    (shared === null ||
      shared === undefined ||
      (isObject(shared) && typeof shared.shared_unassigned_n === "number")) &&
    (body.unmapped_areas === null ||
      body.unmapped_areas === undefined ||
      (Array.isArray(body.unmapped_areas) &&
        body.unmapped_areas.every(
          (u) =>
            isObject(u) &&
            typeof u.area === "string" &&
            typeof u.count === "number"
        ))) &&
    (body.unmapped_areas_omitted === null ||
      body.unmapped_areas_omitted === undefined ||
      typeof body.unmapped_areas_omitted === "number")
  );
}

// ============================================================================
// Words
// ============================================================================

/**
 * "unknown — <reason>" — the one spelling every null takes. Total: a reason
 * that is not a non-blank string reads "no reason given" rather than throwing.
 */
export function unknownText(reason: unknown): string {
  return `unknown — ${
    typeof reason === "string" && reason.trim() ? reason : "no reason given"
  }`;
}

export const DIMENSION_LABEL: Record<CostDimensionKey, string> = {
  work_units: "Work units",
  wall_clock_secs: "Wall-clock",
  prs: "Pull requests landed",
  sessions: "Agent sessions",
  sessions_trailer: "Sessions (commit trailers)",
  operator_touches: "Operator touches",
  tokens: "Tokens",
};

/** A dimension label, falling back to the wire key for one this build does not know. */
export function dimensionLabel(key: string): string {
  return (DIMENSION_LABEL as Record<string, string>)[key] ?? key;
}

/** A dimension's value, formatted; `null` → "unknown — <reason>". */
export function dimensionValueText(
  key: string,
  dim: CostDimension | undefined
): string {
  if (!dim) return unknownText("not served");
  if (dim.value === null) return unknownText(dim.reason);
  if (key === "wall_clock_secs") return formatDurationSecs(dim.value);
  return dim.value.toLocaleString("en-US");
}

/** "40 of 52 observed" — how much of the population the value saw. */
export function coverageText(dim: CostDimension | undefined): string {
  if (!dim) return unknownText("not served");
  return `${dim.coverage_n} of ${dim.population_n} observed`;
}

/** A ratio, or "unknown — <reason>". */
export function ratioText(row: ComparisonDimension | undefined): string {
  if (!row) return unknownText("not compared");
  if (row.R === null) return unknownText(row.reason);
  return row.R.toFixed(2);
}

/** "Stage reached: perceive" / "unknown — no_attainment_claims". */
export function stageText(domain: DomainCostDomain): string {
  return domain.stage_reached ?? unknownText(domain.stage_reason);
}

// ============================================================================
// The verdict — the readout table's rows
// ============================================================================

/** The exact wire strings (`domain_cost.rs` `verdict_wire`). */
const VERDICT_WIRE: Record<string, DomainCostVerdictKind> = {
  COMPOUNDED: "compounded",
  INCONCLUSIVE: "inconclusive",
  DID_NOT_COMPOUND: "did_not_compound",
  UNFALSIFIABLE_AS_MEASURED: "unfalsifiable",
};

const VERDICT_LABEL: Record<DomainCostVerdictKind, string> = {
  compounded: "Compounded",
  inconclusive: "Inconclusive",
  did_not_compound: "Did not compound",
  unfalsifiable: "Unfalsifiable as measured",
  unknown: "Unknown verdict",
};

/**
 * "What the fleet does" — the falsification readout table's third column,
 * verbatim in substance. These sentences ARE the decision rule; a reader
 * seeing the verdict must see the action it commits the fleet to. The table
 * is written for ONE comparison (the second domain against the first), so
 * the section renders a sentence under the first declared pair only.
 */
export const VERDICT_SENTENCE: Record<
  Exclude<DomainCostVerdictKind, "unknown">,
  string
> = {
  compounded:
    "Proceed to domain 3, and record the reuse floor as the explanation.",
  inconclusive:
    "Proceed to domain 3, which the vision says should be much cheaper. Two consecutive inconclusive domains are read as did not compound.",
  did_not_compound:
    "Each new domain costs about the same. Stop opening new domains, and run the twin audit before any domain-3 work is ranked.",
  unfalsifiable:
    "The only ranked work is attribution coverage. No claim in either direction is reported.",
};

/**
 * coord's `verdict_reason` when no stage is attained by BOTH domains
 * (`domain_cost.rs` `NO_COMMON_ATTAINED_STAGE`). The readout table is read
 * "per stage k both domains have attained", so it has no row for this cause,
 * and its UNFALSIFIABLE action (work on attribution coverage) does not fit:
 * no amount of coverage clears it, only a stage both domains attain.
 */
export const NO_COMMON_ATTAINED_STAGE = "no_common_attained_stage";

/** The action for an UNFALSIFIABLE verdict whose cause is {@link NO_COMMON_ATTAINED_STAGE}. */
export const NO_COMMON_STAGE_SENTENCE =
  "No verdict is read until both domains have attained a common stage. No claim in either direction is reported.";

export interface DomainCostVerdict extends RowStatus<DomainCostVerdictKind> {
  /** The readout table's "what the fleet does" sentence. */
  sentence: string;
  /** Coord's own justification (`verdict_reason`). */
  why: string;
}

/**
 * A measured pair's verdict. An unmeasured pair has none to resolve (the
 * caller renders its `verdict_reason` as unknown), and neither has an empty
 * or `null` list (the caller renders `comparisons_reason`). An unrecognised
 * verdict string renders `unknown` with the raw string named — never guessed
 * into a row.
 */
export function resolveVerdict(
  comparison: MeasuredComparison
): DomainCostVerdict {
  const kind: DomainCostVerdictKind =
    VERDICT_WIRE[comparison.verdict] ?? "unknown";
  // The action follows the verdict's CAUSE as well as its kind: an
  // UNFALSIFIABLE verdict for want of a common attained stage is not one more
  // attribution coverage can clear.
  const noCommonStage =
    kind === "unfalsifiable" &&
    (comparison.verdict_reason === NO_COMMON_ATTAINED_STAGE ||
      comparison.ratios_informational === true);
  const sentence =
    kind === "unknown"
      ? `${unknownText(`coord returned verdict "${comparison.verdict}", which this build has no sentence for`)}.`
      : noCommonStage
        ? NO_COMMON_STAGE_SENTENCE
        : VERDICT_SENTENCE[kind];
  return {
    kind,
    label: VERDICT_LABEL[kind],
    reason: comparison.verdict_reason,
    attention: DOMAIN_COST_VERDICT_ATTENTION_BY_KIND[kind],
    sentence,
    why: comparison.verdict_reason,
  };
}
