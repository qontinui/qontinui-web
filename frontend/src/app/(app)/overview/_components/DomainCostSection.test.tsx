/**
 * The "What each domain has cost" readout — plan
 * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
 * Phase 8.
 *
 * Three fixture payloads, one per verdict the plan's acceptance names
 * (compounded / did-not-compound / unfalsifiable), each asserting the card
 * text an operator reads — the verdict, the readout table's "what the fleet
 * does" sentence, the stage, the per-domain cost with its coverage. Then the
 * `comparisons` list itself: one verdict per declared pair in declaration
 * order, an empty list's reason, and a pair coord could not measure. Then the
 * null cases, because the one rule this surface holds is that a `null`
 * renders "unknown — <reason>" and never `0` or a dash.
 *
 * The fixtures live in `test-fixtures/domain-cost/` and are the SAME bodies
 * the UI Bridge specs under `specs/pages/overview-domain-cost-*` stub the
 * route with; the last block pins that, that every id those specs target is
 * one this section renders for that body, and that the page's own validator
 * accepts each body, so the on-page spec, this test and the hook cannot drift
 * onto different payloads or different ids.
 *
 * Two of the three are forward-looking. compounded.json and
 * did-not-compound.json carry a stage both domains attained, and
 * did-not-compound.json an attribution agreement of 0.9: coord serves those
 * only once Phase 6's stage-tagged attainment claims and the Phase-3
 * agreement producer exist. Until then every body coord serves reads
 * `stage_reached: null`, `agreement: null` and every pair
 * UNFALSIFIABLE_AS_MEASURED, as unfalsifiable.json does.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { DomainCostSection } from "./DomainCostSection";
import {
  isDomainCostPayload,
  type DomainCostPayload,
  type MeasuredComparison,
  type UnmeasuredComparison,
} from "../_lib/domainCost";
import { withSubstrateRefs } from "../_lib/domainCost.fixture";
import type { UseDomainCostResult } from "../_hooks/useDomainCost";
// compounded and did-not-compound assume Phase 6's attained stages (and
// did-not-compound the Phase-3 agreement record), which coord does not serve
// yet; unfalsifiable is a body coord serves today. See the header.
import compoundedJson from "../../../../../test-fixtures/domain-cost/compounded.json";
import didNotCompoundJson from "../../../../../test-fixtures/domain-cost/did-not-compound.json";
import unfalsifiableJson from "../../../../../test-fixtures/domain-cost/unfalsifiable.json";

const compounded = compoundedJson as unknown as DomainCostPayload;
const didNotCompound = didNotCompoundJson as unknown as DomainCostPayload;
const unfalsifiable = unfalsifiableJson as unknown as DomainCostPayload;

function read(
  data: DomainCostPayload | null,
  over: Partial<UseDomainCostResult> = {}
): UseDomainCostResult {
  return {
    data,
    loading: false,
    error: null,
    refresh: async () => undefined,
    ...over,
  };
}

/** A fixture's one declared pair — every fixture declares exactly one, measured. */
function onlyPair(body: DomainCostPayload): MeasuredComparison {
  const [pair] = body.comparisons ?? [];
  if (!pair || pair.verdict === null) {
    throw new Error("the fixture declares no measured pair");
  }
  return pair;
}

/**
 * `body` with `roster.compare` naming exactly `pairs`. coord builds the list
 * and the roster's `compare` echo from one declaration, so a stub that
 * replaces the list replaces the declaration too.
 */
function declaring(
  body: DomainCostPayload,
  pairs: ReadonlyArray<{ numerator: string; denominator: string }>
): DomainCostPayload {
  return {
    ...body,
    roster: {
      ...(body.roster as Record<string, unknown>),
      compare: pairs.map(({ numerator, denominator }) => ({
        numerator,
        denominator,
      })),
    },
  };
}

/**
 * The element carrying a UI Bridge id. The ids are `data-testid`s because
 * that is the attribute the UI Bridge SDK READS as an element's id on an
 * unregistered element (`data-ui-bridge-id` is an attribute it WRITES), so
 * these are exactly the ids the on-page specs target.
 */
const byUi = (id: string): HTMLElement => screen.getByTestId(id);

const UI = "overview.summary.domain-cost";
/** The first declared pair's ids. */
const PAIR = `${UI}.comparison-0`;

describe("DomainCostSection — the three verdicts", () => {
  it("COMPOUNDED: says proceed, and shows each domain's cost with coverage", () => {
    render(<DomainCostSection read={read(compounded)} />);

    expect(byUi(`${PAIR}.verdict-sentence`)).toHaveTextContent(
      "Proceed to domain 3, and record the reuse floor as the explanation."
    );
    expect(byUi(`${PAIR}.verdict-sentence`).dataset.verdict).toBe("compounded");
    expect(byUi(`${PAIR}.verdict`)).toHaveTextContent("Compounded");
    expect(byUi(`${PAIR}.verdict-reason`)).toHaveTextContent(
      "work-unit R 0.400 <= 0.5 and wall-clock R 0.500 < 1"
    );
    // Not informational: both domains attained a stage.
    expect(byUi(`${PAIR}.verdict-reason`)).not.toHaveTextContent(
      "context, not a test"
    );
    expect(byUi(`${PAIR}.ratio-work_units`)).toHaveTextContent("0.40");
    // "Marginal" is stated on screen, with coord's own basis for it.
    expect(byUi(`${PAIR}.marginal-basis`)).toHaveTextContent(
      "Compared cost is marginal: marginal = domain-specific cost"
    );
    expect(byUi(`${PAIR}.ratio-wall_clock_secs`)).toHaveTextContent("0.50");

    // One card per domain, titled, with its stage.
    expect(
      screen.getByRole("heading", { name: "Domain cost: ux" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Domain cost: operations" })
    ).toBeInTheDocument();
    expect(byUi(`${UI}.domain-operations.stage`)).toHaveTextContent(
      "Stage reached: perceive"
    );
    const ops = byUi(`${UI}.domain-operations.work_units`);
    expect(ops).toHaveTextContent("Work units");
    expect(ops).toHaveTextContent("16");
    expect(ops).toHaveTextContent("62 of 77 observed");
    // 72 000 s of wall-clock renders as a duration, not a raw second count.
    expect(byUi(`${UI}.domain-operations.wall_clock_secs`)).toHaveTextContent(
      "20h"
    );
  });

  it("DID_NOT_COMPOUND: says stop opening domains, on the red verdict", () => {
    render(<DomainCostSection read={read(didNotCompound)} />);

    const sentence = byUi(`${PAIR}.verdict-sentence`);
    expect(sentence).toHaveTextContent(
      "Each new domain costs about the same. Stop opening new domains, and run the twin audit before any domain-3 work is ranked."
    );
    expect(sentence.dataset.verdict).toBe("did_not_compound");
    expect(byUi(`${PAIR}.verdict`)).toHaveTextContent("Did not compound");
    // Red means someone must act: the strip reads red and the badge carries ✕.
    expect(
      byUi(`${PAIR}.verdict`).querySelector('[data-health-level="red"]')
    ).not.toBeNull();
    expect(byUi(`${PAIR}.verdict`)).toHaveTextContent("✕");
    expect(byUi(`${PAIR}.agreement`)).toHaveTextContent(
      "Attribution agreement: 0.90"
    );
    expect(byUi(`${PAIR}.ratio-work_units`)).toHaveTextContent("0.95");
  });

  it("UNFALSIFIABLE_AS_MEASURED: names why no verdict is read, and every unknown", () => {
    render(<DomainCostSection read={read(unfalsifiable)} />);

    // The cause is no common attained stage, which attribution coverage cannot
    // clear, so the readout table's coverage action is not the one shown.
    expect(byUi(`${PAIR}.verdict-sentence`)).toHaveTextContent(
      "No verdict is read until both domains have attained a common stage. No claim in either direction is reported."
    );
    expect(byUi(`${PAIR}.verdict-sentence`)).not.toHaveTextContent(
      "attribution coverage"
    );
    expect(byUi(`${PAIR}.verdict`)).toHaveTextContent(
      "Unfalsifiable as measured"
    );
    expect(byUi(`${PAIR}.verdict-reason`)).toHaveTextContent(
      "no_common_attained_stage"
    );
    expect(byUi(`${PAIR}.verdict-reason`)).toHaveTextContent(
      "context, not a test"
    );
    // Stage and ratios are unknown WITH their reason — never blank.
    expect(byUi(`${UI}.domain-ux.stage`)).toHaveTextContent(
      "Stage reached: unknown — no_attainment_claims"
    );
    expect(byUi(`${PAIR}.ratio-work_units`)).toHaveTextContent(
      "unknown — coverage"
    );
    expect(byUi(`${PAIR}.agreement`)).toHaveTextContent(
      "unknown — no_attribution_agreement_record"
    );
  });
});

describe("DomainCostSection — one verdict per declared pair", () => {
  it("renders two declared pairs as two verdicts, in declaration order", () => {
    // A third rostered domain, because coord refuses a reversed pair. It has
    // attained no stage, so its pair is gated as coord gates one today.
    const { body } = withSubstrateRefs(compounded);
    render(<DomainCostSection read={read(body)} />);

    const pairs = within(byUi(`${UI}.comparisons`)).getAllByTestId(
      /^overview\.summary\.domain-cost\.comparison-\d+$/
    );
    expect(
      pairs.map((p) => [p.dataset.numerator, p.dataset.denominator])
    ).toEqual([
      ["operations", "ux"],
      ["substrate-refs", "ux"],
    ]);
    // Each pair's verdict, in document order.
    expect(
      screen.getAllByTestId(/\.verdict-sentence$/).map((s) => s.dataset.verdict)
    ).toEqual(["compounded", "unfalsifiable"]);
    // The readout table's fleet action is written for ONE comparison, so it
    // renders under the first declared pair only; the second names that pair
    // instead of carrying an action ("proceed to domain 3") meant for it.
    expect(byUi(`${UI}.comparison-0.verdict-sentence`)).toHaveTextContent(
      "Proceed to domain 3"
    );
    expect(byUi(`${UI}.comparison-0.verdict-sentence`).dataset.decides).toBe(
      "true"
    );
    const later = byUi(`${UI}.comparison-1.verdict-sentence`);
    expect(later.dataset.decides).toBe("false");
    expect(later).toHaveTextContent(
      "Reported, not acted on: the fleet's decision follows the first declared pair, operations against ux."
    );
    expect(later).not.toHaveTextContent("attribution coverage");
    expect(byUi(`${UI}.comparison-0.verdict`)).toHaveTextContent(
      "operations against ux"
    );
    expect(byUi(`${UI}.comparison-1.verdict`)).toHaveTextContent(
      "substrate-refs against ux"
    );
    expect(byUi(`${UI}.comparison-0.ratio-work_units`)).toHaveTextContent(
      "0.40"
    );
    expect(byUi(`${UI}.comparison-1.ratio-work_units`)).toHaveTextContent(
      "0.25"
    );
    // Every id under the section is unique — no pair's ids shadow another's.
    const ids = Array.from(
      document.querySelectorAll(`[data-testid^="${UI}"]`),
      (el) => el.getAttribute("data-testid")
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("a roster declaring no pair names its reason, and renders no verdict", () => {
    render(
      <DomainCostSection
        read={read({
          ...declaring(compounded, []),
          comparisons: [],
          comparisons_reason: "no_compare_declared",
        })}
      />
    );
    expect(byUi(`${UI}.verdict-unknown`)).toHaveTextContent(
      "Verdict: unknown — no_compare_declared"
    );
    expect(screen.queryByTestId(`${UI}.comparisons`)).toBeNull();
    expect(screen.queryAllByTestId(/\.verdict-sentence$/)).toHaveLength(0);
    // No pair declared is not no cost known: the domain cards still render.
    expect(byUi(`${UI}.domains`)).toBeInTheDocument();
  });

  it("a pair naming an undeclared domain renders its reason as unknown, never a verdict", () => {
    // coord's parse_roster refuses a roster whose `compare` names an
    // undeclared domain (served as `roster_error: malformed`), so no served
    // body carries this entry today: coord's arm for it is defensive, and so
    // is this rendering. The stub declares both pairs, as coord would.
    const undeclared: UnmeasuredComparison = {
      numerator: "operations",
      denominator: "platform",
      verdict: null,
      verdict_reason: "compare_names_an_undeclared_domain",
    };
    render(
      <DomainCostSection
        read={read({
          ...declaring(compounded, [onlyPair(compounded), undeclared]),
          comparisons: [onlyPair(compounded), undeclared],
        })}
      />
    );

    const pair = byUi(`${UI}.comparison-1`);
    expect(pair.dataset.numerator).toBe("operations");
    expect(pair.dataset.denominator).toBe("platform");
    expect(byUi(`${UI}.comparison-1.verdict-unknown`)).toHaveTextContent(
      "Verdict for operations against platform: unknown — compare_names_an_undeclared_domain."
    );
    // No badge, no action sentence, no ratios: nothing stands in for a verdict.
    expect(
      within(pair).queryAllByTestId(
        /\.(verdict|verdict-strip|verdict-sentence|verdict-reason|ratios|agreement)$/
      )
    ).toHaveLength(0);
    expect(pair.querySelector("[data-verdict]")).toBeNull();
    expect(pair.querySelector("[data-health-level]")).toBeNull();
    // The measured pair before it still reads its own verdict.
    expect(byUi(`${UI}.comparison-0.verdict-sentence`).dataset.verdict).toBe(
      "compounded"
    );
  });

  it("an unmeasured first pair is named as the decider whose verdict is unknown", () => {
    const undeclared: UnmeasuredComparison = {
      numerator: "operations",
      denominator: "platform",
      verdict: null,
      verdict_reason: "compare_names_an_undeclared_domain",
    };
    render(
      <DomainCostSection
        read={read({
          ...declaring(compounded, [undeclared, onlyPair(compounded)]),
          comparisons: [undeclared, onlyPair(compounded)],
        })}
      />
    );
    const later = byUi(`${UI}.comparison-1.verdict-sentence`);
    expect(later.dataset.decides).toBe("false");
    expect(later).toHaveTextContent(
      "Reported, not acted on: the fleet's decision follows the first declared pair, operations against platform, whose verdict is unknown."
    );
  });
});

describe("DomainCostSection — null renders unknown, never 0 or a dash", () => {
  it("a dimension with no producer reads unknown with its reason", () => {
    render(<DomainCostSection read={read(compounded)} />);
    const tokens = byUi(`${UI}.domain-ux.tokens`);
    expect(tokens).toHaveTextContent("unknown — no_producer");
    const [tokensValue] = within(tokens).getAllByRole("cell");
    expect(tokensValue.textContent).toBe("unknown — no_producer");
    const touches = byUi(`${UI}.domain-ux.operator_touches`);
    expect(touches).toHaveTextContent("unknown — store_empty");
    // Sessions is unknown by construction. The retained floor coord serves
    // beside it (30 for ux) is never shown as the value.
    const sessions = byUi(`${UI}.domain-ux.sessions`);
    const [sessionsValue] = within(sessions).getAllByRole("cell");
    expect(sessionsValue.textContent).toBe("unknown — allocations_pruned");
    expect(sessions).not.toHaveTextContent("30");
    expect(byUi(`${PAIR}.ratio-sessions`)).toHaveTextContent(
      "unknown — value_unknown"
    );
    // The only dash on the card is the one inside "unknown — …".
    for (const cell of within(byUi(`${UI}.domain-ux.cost`)).getAllByRole(
      "cell"
    )) {
      expect(cell.textContent?.trim()).not.toBe("—");
      expect(cell.textContent?.trim()).not.toBe("–");
    }
  });

  it("an unreadable roster says so, and renders no domain cards or verdicts", () => {
    const body: DomainCostPayload = {
      ...unfalsifiable,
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
    };
    render(<DomainCostSection read={read(body)} />);
    expect(byUi(`${UI}.roster-unknown`)).toHaveTextContent(
      "unknown — path_absent_at_sha"
    );
    expect(screen.queryByTestId(`${UI}.domains`)).toBeNull();
    expect(screen.queryByRole("heading", { name: /Domain cost:/ })).toBeNull();
    expect(screen.queryByTestId(`${UI}.comparisons`)).toBeNull();
    // The roster-null return also holds back the list-level verdict line.
    expect(screen.queryByTestId(`${UI}.verdict-unknown`)).toBeNull();
  });

  it("a read that never answered is unknown with the failure, not an empty ledger", () => {
    render(
      <DomainCostSection
        read={read(null, {
          error: "coord read deadline (20000 ms) exceeded — unknown",
        })}
      />
    );
    expect(byUi(`${UI}.unread`)).toHaveTextContent(
      "unknown — coord read deadline (20000 ms) exceeded"
    );
  });

  it("a read still in flight is unknown — not read yet", () => {
    render(<DomainCostSection read={read(null, { loading: true })} />);
    expect(byUi(`${UI}.unread`)).toHaveTextContent("unknown — not read yet");
  });

  it("a failed LATEST read keeps the figures and says they are the last read", () => {
    render(
      <DomainCostSection read={read(compounded, { error: "HTTP 502" })} />
    );
    expect(byUi(`${PAIR}.verdict-sentence`)).toHaveTextContent(
      "Proceed to domain 3"
    );
    expect(byUi(`${UI}.provenance`)).toHaveTextContent(
      "the latest read failed (HTTP 502); these are the last figures read"
    );
  });

  it("an unrecognised verdict string is unknown, never guessed into a row", () => {
    render(
      <DomainCostSection
        read={read({
          ...compounded,
          comparisons: [{ ...onlyPair(compounded), verdict: "SORT_OF" }],
        })}
      />
    );
    expect(byUi(`${PAIR}.verdict-sentence`)).toHaveTextContent(
      'unknown — coord returned verdict "SORT_OF"'
    );
    expect(byUi(`${PAIR}.verdict-sentence`).dataset.verdict).toBe("unknown");
  });
});

describe("DomainCostSection — the attribution line", () => {
  it("counts the unmapped areas coord omitted past its list bound, not only the listed ones", () => {
    // Count arithmetic only: coord omits areas only once it has listed 500,
    // so one listed area beside 12 omitted is not a body coord serves. It
    // isolates listed + omitted, and that an incomplete list ends in "…".
    const body: DomainCostPayload = {
      ...compounded,
      unmapped_areas_omitted: 12,
    };
    render(<DomainCostSection read={read(body)} />);
    expect(byUi(`${UI}.attribution`)).toHaveTextContent(
      "13 areas are on no domain's list (plan-library-ui 3, …)"
    );
  });
});

describe("DomainCostSection — provenance", () => {
  it("names a global roster, so a tenant does not read it as its own", () => {
    const global: DomainCostPayload = {
      ...compounded,
      roster_source: { ...compounded.roster_source, registry_scope: "global" },
    };
    const { unmount } = render(<DomainCostSection read={read(global)} />);
    expect(byUi(`${UI}.provenance`)).toHaveTextContent("(global roster)");
    unmount();
    // The fixtures' roster is the tenant's own: nothing is appended.
    render(<DomainCostSection read={read(compounded)} />);
    expect(byUi(`${UI}.provenance`)).not.toHaveTextContent("global");
  });
});

describe("the UI Bridge specs stub the same payloads this test renders", () => {
  const specsDir = join(__dirname, "../../../../../specs/pages");
  interface DomainCostSpec {
    id: string;
    metadata: {
      routeStubs: Array<{ urlPattern: string; body: unknown }>;
      settleUntilPresent?: Array<{ id: string }>;
    };
    states: Array<{
      assertions: Array<{
        target: { criteria: { id: string; textContains?: string } };
      }>;
    }>;
  }
  const readSpec = (specId: string): DomainCostSpec =>
    JSON.parse(
      readFileSync(join(specsDir, specId, "state-machine.derived.json"), "utf8")
    ) as DomainCostSpec;
  const cases = [
    ["overview-domain-cost-compounded", compoundedJson],
    ["overview-domain-cost-did-not-compound", didNotCompoundJson],
    ["overview-domain-cost-unfalsifiable", unfalsifiableJson],
  ] as const;

  it.each(cases)("%s", (specId, fixture) => {
    // The page's hook accepts the body, so a fixture edit it would refuse
    // fails here rather than only on Spec CI's live page.
    expect(isDomainCostPayload(fixture)).toBe(true);
    const spec = readSpec(specId);
    expect(spec.id).toBe(specId);
    const stub = spec.metadata.routeStubs.find((s) =>
      s.urlPattern.includes("/api/v1/operations/domain-cost")
    );
    expect(stub?.body).toEqual(fixture);
  });

  it.each(cases)(
    "%s targets only ids this section renders for that payload, with their text",
    (specId, fixture) => {
      const spec = readSpec(specId);
      render(
        <DomainCostSection
          read={read(fixture as unknown as DomainCostPayload)}
        />
      );
      for (const anchor of spec.metadata.settleUntilPresent ?? []) {
        expect(byUi(anchor.id)).toBeInTheDocument();
      }
      for (const state of spec.states) {
        for (const { target } of state.assertions) {
          const el = byUi(target.criteria.id);
          if (target.criteria.textContains !== undefined) {
            expect(el).toHaveTextContent(target.criteria.textContains);
          }
        }
      }
    }
  );
});
