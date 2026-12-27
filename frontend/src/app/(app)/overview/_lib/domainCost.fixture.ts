/**
 * A two-pair domain-cost body for the tests, built so coord could serve it.
 *
 * coord refuses a reversed pair as a repeat (`parse_roster`), so a second
 * declared pair needs a third rostered domain. {@link withSubstrateRefs} adds
 * one, `substrate-refs`, and keeps every count the body states consistent:
 *
 * - its {@link SUBSTRATE_UNITS} units are taken from the unattributed ones, so
 *   the population partition (unattributed + charged + unmapped = `units_n`)
 *   still holds and the tenant-wide work-unit coverage rises by the same count
 *   in every bucket;
 * - every pair's ratio rows are recomputed from the two domain blocks with
 *   coord's `ratio()` rules ({@link ratioRow});
 * - the new domain has attained no stage (`no_attainment_claims`, as coord
 *   serves every domain today), so the new pair is gated exactly as coord's
 *   `gated_verdict` gates a pair with no common attained stage.
 */

import type {
  ComparisonDimension,
  CostBlock,
  CostDimension,
  DomainCostDomain,
  DomainCostPayload,
  MeasuredComparison,
} from "./domainCost";

/** The third domain's name. */
export const SUBSTRATE_REFS = "substrate-refs";
/** Units the third domain is charged, taken from the unattributed ones. */
export const SUBSTRATE_UNITS = 10;
/** Of those, the shipped ones, every one with both stamps. */
const SUBSTRATE_SHIPPED = 4;
/** Their summed in-progress-to-shipped spans. */
const SUBSTRATE_SPAN_SECS = 36_000;
/** Distinct landed PRs across the third domain's units, all evaluable. */
const SUBSTRATE_LANDED_PRS = 9;

/** coord's `COVERAGE_FLOOR`. */
const COVERAGE_FLOOR = 0.6;

/** `coverage_n / population_n`, or `null` over an empty population (coord's `coverage()`). */
function coverage(d: CostDimension): number | null {
  return d.population_n > 0 ? d.coverage_n / d.population_n : null;
}

/** One pair's ratio row for one dimension, by coord's `ratio()` rules. */
export function ratioRow(
  n: CostDimension,
  d: CostDimension
): ComparisonDimension {
  const row = {
    numerator_value: n.value,
    denominator_value: d.value,
    numerator_coverage: coverage(n),
    denominator_coverage: coverage(d),
  };
  const clears = (c: number | null) => c !== null && c >= COVERAGE_FLOOR;
  if (n.value === null || d.value === null) {
    return { R: null, reason: "value_unknown", ...row };
  }
  if (!clears(row.numerator_coverage) || !clears(row.denominator_coverage)) {
    return { R: null, reason: "coverage", ...row };
  }
  if (d.value === 0) {
    return { R: null, reason: "zero_denominator", ...row };
  }
  return { R: n.value / d.value, reason: null, ...row };
}

/** Every dimension both blocks carry, as coord builds a pair's `dimensions`. */
function ratioRows(
  num: CostBlock,
  den: CostBlock
): Record<string, ComparisonDimension> {
  const rows: Record<string, ComparisonDimension> = {};
  for (const [key, n] of Object.entries(num)) {
    const d = den[key];
    if (n && d) rows[key] = ratioRow(n, d);
  }
  return rows;
}

/** `cost` with its work-unit coverage moved by `delta` units. */
function shiftWorkUnitCoverage(cost: CostBlock, delta: number): CostBlock {
  const wu = cost.work_units;
  if (!wu) return cost;
  return { ...cost, work_units: { ...wu, coverage_n: wu.coverage_n + delta } };
}

/** The third domain's cost block, shaped like `model`'s (another domain's). */
function substrateCost(model: CostBlock, mappedN: number): CostBlock {
  const need = (key: string): CostDimension => {
    const d = model[key];
    if (!d) throw new Error(`the model domain carries no ${key}`);
    return d;
  };
  const perUnit = (key: string): CostDimension => ({
    ...need(key),
    population_n: SUBSTRATE_UNITS,
  });
  return {
    ...model,
    work_units: {
      ...need("work_units"),
      value: SUBSTRATE_UNITS,
      coverage_n: mappedN,
      by_status_class: {
        attested: 0,
        derived: SUBSTRATE_UNITS,
        free_known: 0,
        off_vocabulary: 0,
        unset: 0,
      },
    } as CostDimension,
    wall_clock_secs: {
      ...need("wall_clock_secs"),
      value: SUBSTRATE_SPAN_SECS,
      coverage_n: SUBSTRATE_SHIPPED,
      population_n: SUBSTRATE_SHIPPED,
    },
    prs: {
      ...need("prs"),
      value: SUBSTRATE_LANDED_PRS,
      coverage_n: SUBSTRATE_UNITS,
      population_n: SUBSTRATE_UNITS,
    },
    sessions: { ...perUnit("sessions"), retained_floor_n: 3 } as CostDimension,
    sessions_trailer: perUnit("sessions_trailer"),
    tokens: perUnit("tokens"),
    // Tenant-wide: the same block every bucket carries.
    operator_touches: need("operator_touches"),
  };
}

/**
 * `body` (a fixture declaring the one pair `operations` / `ux`) with a third
 * domain and a second pair, `substrate-refs` against `ux`. Returns the body and
 * both pairs as it lists them.
 */
export function withSubstrateRefs(body: DomainCostPayload): {
  body: DomainCostPayload;
  first: MeasuredComparison;
  second: MeasuredComparison;
} {
  const domains = body.domains;
  const [firstDeclared] = body.comparisons ?? [];
  if (
    !domains ||
    !body.shared ||
    !firstDeclared ||
    firstDeclared.verdict === null
  ) {
    throw new Error(
      "the fixture must carry domains, shared and one measured pair"
    );
  }
  if (body.unattributed_units_n < SUBSTRATE_UNITS) {
    throw new Error("the fixture has too few unattributed units to charge");
  }
  const shifted: DomainCostDomain[] = domains.map((d) => ({
    ...d,
    cost: shiftWorkUnitCoverage(d.cost, SUBSTRATE_UNITS),
  }));
  const byName = (name: string): DomainCostDomain => {
    const d = shifted.find((x) => x.name === name);
    if (!d) throw new Error(`the fixture declares no ${name} domain`);
    return d;
  };
  const ux = byName("ux");
  const operations = byName("operations");
  const mappedN = ux.cost.work_units?.coverage_n;
  if (mappedN === undefined) throw new Error("ux carries no work units");

  const substrate: DomainCostDomain = {
    name: SUBSTRATE_REFS,
    areas: [SUBSTRATE_REFS],
    spec: `domain_spec/${SUBSTRATE_REFS}`,
    stage_reached: null,
    stage_reason: "no_attainment_claims",
    cost: substrateCost(operations.cost, mappedN),
  };

  const first: MeasuredComparison = {
    ...firstDeclared,
    dimensions: ratioRows(
      byName(firstDeclared.numerator).cost,
      byName(firstDeclared.denominator).cost
    ),
  };
  const second: MeasuredComparison = {
    ...firstDeclared,
    numerator: SUBSTRATE_REFS,
    denominator: "ux",
    compared_stage: null,
    ratios_informational: true,
    dimensions: ratioRows(substrate.cost, ux.cost),
    agreement: null,
    agreement_reason: "no_attribution_agreement_record",
    verdict: "UNFALSIFIABLE_AS_MEASURED",
    verdict_reason: "no_common_attained_stage",
  };
  const roster = body.roster as { domains: unknown[] } & Record<
    string,
    unknown
  >;

  return {
    first,
    second,
    body: {
      ...body,
      roster: {
        ...roster,
        domains: [
          ...roster.domains,
          {
            name: substrate.name,
            areas: substrate.areas,
            spec: substrate.spec,
          },
        ],
        compare: [first, second].map(({ numerator, denominator }) => ({
          numerator,
          denominator,
        })),
      },
      domains: [...shifted, substrate],
      shared: {
        ...body.shared,
        cost: shiftWorkUnitCoverage(body.shared.cost, SUBSTRATE_UNITS),
      },
      unattributed_units_n: body.unattributed_units_n - SUBSTRATE_UNITS,
      comparisons: [first, second],
      comparisons_reason: null,
    },
  };
}
