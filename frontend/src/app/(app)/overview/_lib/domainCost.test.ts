/**
 * The domain cost words (plan
 * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
 * Phase 8): each readout-table verdict maps to its "what the fleet does"
 * sentence, and every `null` is "unknown — <reason>".
 */

import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console";
import {
  DOMAIN_COST_VERDICT_ATTENTION_BY_KIND,
  DOMAIN_COST_VERDICT_PALETTE,
} from "@/components/operations/domainCostStatus";
import {
  NO_COMMON_ATTAINED_STAGE,
  NO_COMMON_STAGE_SENTENCE,
  VERDICT_SENTENCE,
  dimensionValueText,
  isDomainCostPayload,
  ratioText,
  resolveVerdict,
  unknownText,
  type DomainCostPayload,
  type MeasuredComparison,
} from "./domainCost";
import compounded from "../../../../../test-fixtures/domain-cost/compounded.json";
import { withSubstrateRefs } from "./domainCost.fixture";

const comparison = (verdict: string): MeasuredComparison => ({
  numerator: "operations",
  denominator: "ux",
  coverage_floor: 0.6,
  dimensions: {},
  agreement: null,
  agreement_reason: "no_attribution_agreement_record",
  verdict,
  verdict_reason: "because",
});

describe("verdict palette", () => {
  it("agrees with its audit table", () => {
    expect(
      paletteDisagreements(
        DOMAIN_COST_VERDICT_ATTENTION_BY_KIND,
        DOMAIN_COST_VERDICT_PALETTE
      )
    ).toEqual([]);
  });
});

describe("resolveVerdict", () => {
  it.each([
    ["COMPOUNDED", "compounded", "none"],
    ["INCONCLUSIVE", "inconclusive", "none"],
    ["DID_NOT_COMPOUND", "did_not_compound", "author"],
    ["UNFALSIFIABLE_AS_MEASURED", "unfalsifiable", "waiting"],
  ] as const)("%s → %s (%s)", (wire, kind, attention) => {
    const v = resolveVerdict(comparison(wire));
    expect(v.kind).toBe(kind);
    expect(v.attention).toBe(attention);
    expect(v.sentence).toBe(VERDICT_SENTENCE[kind]);
    expect(v.why).toBe("because");
  });

  it("UNFALSIFIABLE names its action by cause: no common stage is not a coverage gap", () => {
    const noStage = {
      ...comparison("UNFALSIFIABLE_AS_MEASURED"),
      verdict_reason: NO_COMMON_ATTAINED_STAGE,
    };
    expect(resolveVerdict(noStage).sentence).toBe(NO_COMMON_STAGE_SENTENCE);
    expect(
      resolveVerdict({
        ...comparison("UNFALSIFIABLE_AS_MEASURED"),
        ratios_informational: true,
      }).sentence
    ).toBe(NO_COMMON_STAGE_SENTENCE);
    // A coverage or agreement cause keeps the readout table's own action.
    expect(
      resolveVerdict({
        ...comparison("UNFALSIFIABLE_AS_MEASURED"),
        verdict_reason: "work-unit R not computable: coverage",
        ratios_informational: false,
      }).sentence
    ).toBe(VERDICT_SENTENCE.unfalsifiable);
    // Only UNFALSIFIABLE reads the cause.
    expect(
      resolveVerdict({
        ...comparison("COMPOUNDED"),
        verdict_reason: NO_COMMON_ATTAINED_STAGE,
      }).sentence
    ).toBe(VERDICT_SENTENCE.compounded);
  });

  it("an unknown wire verdict is unknown, amber, and named", () => {
    const v = resolveVerdict(comparison("MAYBE"));
    expect(v.kind).toBe("unknown");
    expect(v.attention).toBe("waiting");
    expect(v.sentence).toContain('"MAYBE"');
  });
});

describe("null renders unknown — <reason>", () => {
  it("dimensions", () => {
    expect(
      dimensionValueText("tokens", {
        value: null,
        coverage_n: 0,
        population_n: 5,
        basis: "",
        reason: "no_producer",
      })
    ).toBe("unknown — no_producer");
    expect(dimensionValueText("prs", undefined)).toBe("unknown — not served");
    expect(
      dimensionValueText("wall_clock_secs", {
        value: 7200,
        coverage_n: 1,
        population_n: 1,
        basis: "",
      })
    ).toBe("2h");
  });

  it("ratios and blanks", () => {
    expect(
      ratioText({
        R: null,
        reason: "coverage",
        numerator_value: 1,
        denominator_value: 2,
        numerator_coverage: 0.2,
        denominator_coverage: 0.9,
      })
    ).toBe("unknown — coverage");
    expect(unknownText(null)).toBe("unknown — no reason given");
    // Total over what a body can carry: a non-string reason never throws.
    expect(unknownText(5)).toBe("unknown — no reason given");
    expect(unknownText({ reason: "x" })).toBe("unknown — no reason given");
  });
});

describe("isDomainCostPayload", () => {
  const [pair] = compounded.comparisons;
  /**
   * coord's defensive entry for a pair naming a domain the roster lacks; its
   * parse_roster refuses such a roster today, so no served body carries it.
   */
  const undeclared = {
    numerator: "operations",
    denominator: "platform",
    verdict: null,
    verdict_reason: "compare_names_an_undeclared_domain",
  };

  /**
   * `compounded` listing exactly `pairs`, with `roster.compare` declaring
   * them: coord builds the list and the roster's echo from one declaration.
   */
  const listing = (
    pairs: ReadonlyArray<{ numerator: string; denominator: string }>
  ) => ({
    ...compounded,
    roster: {
      ...compounded.roster,
      compare: pairs.map(({ numerator, denominator }) => ({
        numerator,
        denominator,
      })),
    },
    comparisons: pairs,
    comparisons_reason: pairs.length === 0 ? "no_compare_declared" : null,
  });

  it("accepts a ledger, and a roster-null ledger, and refuses other shapes", () => {
    expect(isDomainCostPayload(compounded)).toBe(true);
    // What coord serves when it cannot read the roster.
    expect(
      isDomainCostPayload({
        ...compounded,
        roster: null,
        roster_error: "path_absent_at_sha",
        roster_error_detail: null,
        domains: null,
        shared: null,
        unmapped_areas: null,
        unmapped_areas_truncated: null,
        unmapped_areas_omitted: null,
        unmapped_units_n: null,
        comparisons: null,
        comparisons_reason: "roster_unavailable",
      })
    ).toBe(true);
    expect(isDomainCostPayload({})).toBe(false);
    expect(isDomainCostPayload({ ...compounded, domains: {} })).toBe(false);
  });

  it("accepts an empty list, two pairs, and a pair naming an undeclared domain", () => {
    expect(isDomainCostPayload(listing([]))).toBe(true);
    // Two pairs over three rostered domains (coord refuses a reversed pair).
    expect(
      isDomainCostPayload(
        withSubstrateRefs(compounded as unknown as DomainCostPayload).body
      )
    ).toBe(true);
    expect(isDomainCostPayload(listing([pair, undeclared]))).toBe(true);
  });

  it("refuses a body with no comparisons list — the singular shape #2679 replaced", () => {
    const {
      comparisons: _list,
      comparisons_reason: _reason,
      ...rest
    } = compounded;
    expect(isDomainCostPayload(rest)).toBe(false);
    expect(
      isDomainCostPayload({
        ...rest,
        comparison: pair,
        comparison_reason: null,
      })
    ).toBe(false);
    expect(isDomainCostPayload({ ...compounded, comparisons: pair })).toBe(
      false
    );
  });

  const { dimensions: _dropped, ...noDims } = pair;
  it.each<[string, unknown]>([
    ["a verdict over no dimensions", noDims],
    ["a non-string verdict", { ...pair, verdict: 7 }],
    ["no verdict at all", { ...pair, verdict: undefined }],
    [
      "a ratio row that is not an object",
      { ...pair, dimensions: { work_units: 0.4 } },
    ],
    ["no numerator", { ...pair, numerator: undefined }],
    ["a non-string denominator", { ...pair, denominator: 3 }],
    ["a null verdict with no reason", { ...undeclared, verdict_reason: null }],
    ["no agreement", { ...pair, agreement: undefined }],
    ["a non-numeric agreement", { ...pair, agreement: "0.9" }],
    [
      "a ratio row with no R",
      { ...pair, dimensions: { work_units: { reason: null } } },
    ],
    [
      "a ratio row with a non-numeric R",
      { ...pair, dimensions: { work_units: { R: "0.4", reason: null } } },
    ],
    ["a non-numeric coverage floor", { ...pair, coverage_floor: "0.6" }],
    ["a measured verdict with no reason", { ...pair, verdict_reason: null }],
    ["a non-string marginal basis", { ...pair, marginal_basis: { text: "x" } }],
    [
      "a non-boolean ratios_informational",
      { ...pair, ratios_informational: 0 },
    ],
    ["an entry that is not an object", "operations/ux"],
    ["a null entry", null],
  ])("refuses the whole body when one pair has %s", (_label, malformed) => {
    expect(
      isDomainCostPayload({ ...compounded, comparisons: [pair, malformed] })
    ).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a null unmapped-area entry", { unmapped_areas: [null] }],
    ["an unmapped area with no name", { unmapped_areas: [{ count: 3 }] }],
    [
      "an unmapped area with a non-numeric count",
      { unmapped_areas: [{ area: "plan-library-ui", count: "3" }] },
    ],
    ["a non-numeric omitted-area count", { unmapped_areas_omitted: "12" }],
    [
      "a roster sha that is not a string",
      { roster_source: { ...compounded.roster_source, sha: 1234 } },
    ],
    [
      "a roster path that is not a string",
      { roster_source: { ...compounded.roster_source, path: null } },
    ],
  ])("refuses a body with %s", (_label, over) => {
    expect(isDomainCostPayload({ ...compounded, ...over })).toBe(false);
  });

  it("refuses a domain without a name or a cost, with a stage that is not text, or with a dimension the formatters cannot read", () => {
    const [ux, ops] = compounded.domains;
    const { cost: _cost, ...noCost } = ux;
    expect(isDomainCostPayload({ ...compounded, domains: [noCost, ops] })).toBe(
      false
    );
    expect(
      isDomainCostPayload({ ...compounded, domains: [{ ...ux, name: 3 }, ops] })
    ).toBe(false);
    expect(
      isDomainCostPayload({
        ...compounded,
        domains: [{ ...ux, stage_reached: { stage: "perceive" } }, ops],
      })
    ).toBe(false);
    expect(
      isDomainCostPayload({
        ...compounded,
        domains: [{ ...ux, cost: { ...ux.cost, tokens: 5 } }, ops],
      })
    ).toBe(false);
    const { value: _value, ...noValue } = ux.cost.work_units;
    for (const work_units of [
      noValue,
      { ...ux.cost.work_units, value: "40" },
      { ...ux.cost.work_units, coverage_n: undefined },
    ]) {
      expect(
        isDomainCostPayload({
          ...compounded,
          domains: [{ ...ux, cost: { ...ux.cost, work_units } }, ops],
        })
      ).toBe(false);
    }
  });
});

describe("withSubstrateRefs (the two-pair test body)", () => {
  const base = compounded as unknown as DomainCostPayload;
  const { body, first, second } = withSubstrateRefs(base);

  it("keeps the population partition and the tenant-wide coverage", () => {
    const charged =
      (body.domains ?? []).reduce(
        (n, d) => n + (d.cost.work_units?.value ?? 0),
        0
      ) + (body.shared?.cost.work_units?.value ?? 0);
    const population = body as unknown as { population: { units_n: number } };
    expect(
      body.unattributed_units_n + charged + (body.unmapped_units_n ?? 0)
    ).toBe(population.population.units_n);
    for (const d of body.domains ?? []) {
      expect(d.cost.work_units?.coverage_n).toBe(charged);
    }
    expect(body.shared?.cost.work_units?.coverage_n).toBe(charged);
  });

  it("recomputes the fixture's pair as coord does, and gates the new one", () => {
    const [declared] = base.comparisons ?? [];
    if (!declared || declared.verdict === null) throw new Error("no pair");
    for (const [key, row] of Object.entries(declared.dimensions)) {
      expect(first.dimensions[key]?.R).toBe(row.R);
      expect(first.dimensions[key]?.reason).toBe(row.reason);
    }
    expect(second.dimensions.work_units?.R).toBe(0.25);
    expect(second.verdict).toBe("UNFALSIFIABLE_AS_MEASURED");
    expect(second.verdict_reason).toBe("no_common_attained_stage");
    expect(body.comparisons).toEqual([first, second]);
  });
});
