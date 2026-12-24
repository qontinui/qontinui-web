/**
 * `forkStatus` — two forks, reported side by side and never conflated.
 *
 * Plan `2026-09-20-the-operator-plans-page-reads-the-wrong-store` Phase 4b.
 * The KIND-fork half is the one a consumer loses first: grouping by
 * `(kind, slug)` structurally cannot see a fork whose whole distinguishing
 * feature is that the kinds differ, so a page that renders `groups` and stops
 * has silently dropped an entire failure class.
 */

import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console";
import {
  FORK_ATTENTION_BY_KIND,
  FORK_PALETTE,
  ORPHAN_MARKER,
  ORPHAN_MARKER_DETAIL,
  VARIANT_ORDER_CAVEAT,
  type DivergentResponse,
  type DivergentVariant,
  deriveForkCensus,
  deriveForkHealth,
  describeContentFork,
  describeKindFork,
  kindForkKey,
  orderVariants,
  orphanVariantIds,
  shortDigest,
  variantOrigin,
} from "./forkStatus";

function variant(over: Partial<DivergentVariant> = {}): DivergentVariant {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    kind: "plan",
    kind_locked: false,
    content_sha256: "abcdef0123456789abcdef0123456789",
    source_repo: "qontinui-dev-notes/plans",
    source_path: "2026-09-05-a.md",
    title: "A plan",
    status: "vetted",
    current_version: 3,
    updated_at: "2026-09-10T00:00:00Z",
    ...over,
  };
}

const RESPONSE: DivergentResponse = {
  groups: [
    {
      kind: "plan",
      slug: "2026-09-05-a",
      variant_count: 2,
      variants: [
        variant(),
        variant({
          id: "22222222-2222-2222-2222-222222222222",
          content_sha256: "9999999999999999",
          source_repo: "qontinui-web/docs",
          updated_at: "2026-09-18T00:00:00Z",
        }),
      ],
    },
  ],
  total: 1,
  kind_forks: [
    {
      slug: "2026-08-01-b",
      source_repo: "qontinui-dev-notes/plans",
      kinds: ["plan", "report"],
      variant_count: 2,
      resolvable: false,
      variants: [
        variant({ id: "33333333-3333-3333-3333-333333333333", kind: "plan" }),
        variant({ id: "44444444-4444-4444-4444-444444444444", kind: "report" }),
      ],
    },
  ],
  kind_fork_total: 1,
  contested_tenants: [],
  contested_tenant_total: 0,
  tenant_unattributed_count: 0,
};

describe("the palette agrees with its attention table (R3)", () => {
  it("has no disagreement", () => {
    expect(paletteDisagreements(FORK_ATTENTION_BY_KIND, FORK_PALETTE)).toEqual(
      []
    );
  });
});

describe("the kind-fork half — the one a (kind, slug) grouping cannot see", () => {
  it("is carried separately from the content groups", () => {
    const census = deriveForkCensus(RESPONSE);
    expect(census.groups).toHaveLength(1);
    expect(census.kindForks).toHaveLength(1);
    expect(census.kindForkTotal).toBe(1);
    expect(census.contentTotal).toBe(1);
  });

  it("reads an unresolvable fork as one only a person settles", () => {
    const status = describeKindFork(RESPONSE.kind_forks![0]);
    expect(status.kind).toBe("kind_operator");
    expect(status.attention).toBe("author");
    expect(status.reason).toMatch(/409/);
    expect(status.reason).toMatch(/PATCH/);
  });

  it("reads a resolvable fork as one the SCANNER heals, and waits", () => {
    const status = describeKindFork({
      ...RESPONSE.kind_forks![0],
      resolvable: true,
    });
    expect(status.kind).toBe("kind_self_healing");
    expect(status.attention).toBe("waiting");
    expect(status.label).toMatch(/scanner/i);
    // Still a fork until the scan runs — the badge must not say "resolved".
    expect(status.reason).toMatch(/until it runs/i);
  });

  it("keys a key forked in both families as two distinct rows", () => {
    // One (slug, source_repo) forked in the spec family AND the plan family is
    // served as two groups; a key without `family` collides in the list.
    const base = RESPONSE.kind_forks![0];
    const spec = kindForkKey({ ...base, family: "spec" });
    const plan = kindForkKey({ ...base, family: "plan" });
    expect(spec).not.toBe(plan);
    expect(kindForkKey({ ...base, family: "spec" })).toBe(spec);
  });

  it("forwards `resolvable` rather than recomputing it from the variants", () => {
    // A payload whose locked count disagrees with the flag must follow the
    // FLAG: the route computed it over the variants it selected, and a second
    // spelling here is how two rules drift apart.
    const status = describeKindFork({
      ...RESPONSE.kind_forks![0],
      resolvable: true,
      variants: [
        variant({ kind_locked: true }),
        variant({ kind_locked: true }),
      ],
    });
    expect(status.kind).toBe("kind_self_healing");
  });

  it("counts kind forks in the strip even when there is no content fork", () => {
    const health = deriveForkHealth(
      deriveForkCensus({ ...RESPONSE, groups: [], total: 0 }),
      true,
      false
    );
    expect(health.badges.find((b) => b.key === "kind")?.label).toBe(
      "kind forks 1"
    );
    expect(health.level).toBe("red"); // one of them needs an operator
  });

  it("is amber, not red, when every kind fork can heal itself", () => {
    const health = deriveForkHealth(
      deriveForkCensus({
        groups: [],
        total: 0,
        kind_forks: [{ ...RESPONSE.kind_forks![0], resolvable: true }],
        kind_fork_total: 1,
      }),
      true,
      false
    );
    expect(health.level).toBe("amber");
    expect(health.headline).toMatch(/scanner can heal/i);
  });
});

describe("a content fork is always the operator's call", () => {
  it("never offers a self-healing arm", () => {
    const status = describeContentFork(RESPONSE.groups![0]);
    expect(status.kind).toBe("content");
    expect(status.attention).toBe("author");
    expect(status.reason).toMatch(/content judgement/i);
  });
});

describe("a clean read is a measurement; a failed one is not", () => {
  it("calls both-empty-and-both-zero a measured clean", () => {
    const census = deriveForkCensus({
      groups: [],
      total: 0,
      kind_forks: [],
      kind_fork_total: 0,
      contested_tenants: [],
      contested_tenant_total: 0,
      tenant_unattributed_count: 0,
    });
    expect(census.measuredClean).toBe(true);
    const health = deriveForkHealth(census, true, false);
    expect(health.level).toBe("green");
    expect(health.detail).toMatch(/fresh zero/i);
  });

  it("does NOT call an unserved total a clean read", () => {
    const census = deriveForkCensus({ groups: [], kind_forks: [] });
    expect(census.measuredClean).toBe(false);
    expect(census.contentTotal).toBeNull();
    expect(census.kindForkTotal).toBeNull();
  });

  it("does NOT say 'no fork' over a list that returned one", () => {
    // `?? 0` on an unserved `total` turned UNKNOWN into a measured zero, and
    // the strip then contradicted its own page: "No fork in what this read
    // returned" printed above a list rendering that very fork.
    const census = deriveForkCensus({ groups: RESPONSE.groups });
    expect(census.contentTotal).toBeNull();
    expect(census.groups).toHaveLength(1);

    const health = deriveForkHealth(census, true, false);
    expect(health.headline).not.toMatch(/No fork/i);
    expect(health.headline).toMatch(/only a person can settle it/i);
    expect(health.level).toBe("red");
    // The COUNT is still unknown — the rows answer presence, not how many.
    expect(health.badges.find((b) => b.key === "content")?.label).toBe(
      "content forks –"
    );
    expect(health.detail).toMatch(/served no total/i);
  });

  it("says 'the scanner can heal' from the ROWS, and still dashes the unserved count", () => {
    const census = deriveForkCensus({
      groups: [],
      total: 0,
      kind_forks: [{ ...RESPONSE.kind_forks![0], resolvable: true }],
    });
    expect(census.kindForkTotal).toBeNull();
    const health = deriveForkHealth(census, true, false);
    expect(health.headline).toMatch(/scanner can heal/i);
    expect(health.badges.find((b) => b.key === "kind")?.label).toBe(
      "kind forks –"
    );
  });

  it("does not promise the scanner will heal forks the route never listed", () => {
    // `kind_fork_total: 3` with no `kind_forks` at all. The `?? []` made
    // `operatorForks` 0 because the list was EMPTY, not because every fork was
    // self-healing — and the strip then promised a self-heal over three forks
    // it had never seen.
    const census = deriveForkCensus({
      groups: [],
      total: 0,
      kind_fork_total: 3,
    });
    expect(census.kindForksUnstated).toBe(true);
    expect(census.kindForkTotal).toBe(3);

    const health = deriveForkHealth(census, true, false);
    expect(health.headline).not.toMatch(/scanner can heal/i);
    expect(health.headline).toMatch(/unknown, not clean/i);
    expect(health.level).toBe("amber");
    expect(health.detail).toMatch(/absent list is not a measured empty/i);
  });

  it("does not answer the content-fork question from an unserved groups list", () => {
    // Neither a `groups` list nor a `total`: the `?? []` answered "no fork in
    // what this read returned" — a presence claim about a list that never
    // arrived. The kind half IS served and clean here, so nothing but the
    // absent groups list is in play.
    const health = deriveForkHealth(
      deriveForkCensus({ kind_forks: [], kind_fork_total: 0 }),
      true,
      false
    );
    expect(health.headline).not.toMatch(/No fork in what this read returned/i);
    expect(health.headline).not.toMatch(/No copy of any plan disagrees/i);
    expect(health.headline).toMatch(/unknown, not clean/i);
    expect(health.badges.find((b) => b.key === "content")?.label).toBe(
      "content forks –"
    );
  });

  it("is not green on a failed refresh, whatever the detail says", () => {
    const census = deriveForkCensus({
      groups: [],
      total: 0,
      kind_forks: [],
      kind_fork_total: 0,
    });
    const health = deriveForkHealth(census, true, true);
    expect(health.level).toBe("amber");
    expect(health.detail).toMatch(/stale/i);
  });

  it("dashes both counts on an unread page — never a zero", () => {
    const health = deriveForkHealth(null, false, true);
    expect(health.headline).toMatch(/unknown, not clean/i);
    expect(health.badges.map((b) => b.label)).toEqual([
      "content forks –",
      "kind forks –",
      "tenant contests –",
    ]);
  });

  it("dashes an unserved total on a loaded page too", () => {
    const health = deriveForkHealth(
      deriveForkCensus({ groups: [], kind_forks: [] }),
      true,
      false
    );
    expect(health.badges.find((b) => b.key === "content")?.label).toBe(
      "content forks –"
    );
  });
});

describe("variant presentation makes no ranking claim", () => {
  it("orders newest touched first and SAYS that is temporal only", () => {
    const ordered = orderVariants(RESPONSE.groups![0].variants);
    expect(ordered[0].updated_at).toBe("2026-09-18T00:00:00Z");
    expect(VARIANT_ORDER_CAVEAT).toMatch(/not a ranking/i);
    expect(VARIANT_ORDER_CAVEAT).toMatch(/last TOUCHED/);
  });

  it("puts an unparseable timestamp last rather than at the top", () => {
    const ordered = orderVariants([
      variant({ id: "x", updated_at: "not a date" }),
      variant({ id: "y", updated_at: "2026-01-01T00:00:00Z" }),
    ]);
    expect(ordered.map((v) => v.id)).toEqual(["y", "x"]);
  });

  it("states a missing source rather than blanking it", () => {
    expect(
      variantOrigin(variant({ source_repo: null, source_path: null }))
    ).toBe("no source recorded");
    expect(
      variantOrigin(variant({ source_repo: null, source_path: "a.md" }))
    ).toMatch(/no source repo recorded/);
  });

  it("shortens a digest without losing an absent one", () => {
    expect(shortDigest("abcdef0123456789")).toBe("abcdef012345");
    expect(shortDigest(null)).toBe("no digest");
  });
});

describe("orphanVariantIds — a provenance fact, never a winner", () => {
  const SCANNED = variant({
    id: "aaaaaaaa-0000-0000-0000-000000000001",
    captured_by: "runner_scan",
    source_repo: "qontinui-dev-notes/plans",
  });
  const AGENT_ORPHAN = variant({
    id: "aaaaaaaa-0000-0000-0000-000000000002",
    captured_by: "agent",
    source_repo: null,
    source_path: null,
    kind_locked: true,
  });

  it("marks the null-source agent copy beside a runner_scan copy (the triggering pair)", () => {
    const ids = orphanVariantIds([SCANNED, AGENT_ORPHAN]);
    expect([...ids]).toEqual([AGENT_ORPHAN.id]);
  });

  it("never marks the scanner's own copy — the marker promotes nobody", () => {
    expect(orphanVariantIds([SCANNED, AGENT_ORPHAN]).has(SCANNED.id)).toBe(
      false
    );
  });

  it("marks an operator-captured null-source copy the same way", () => {
    const op = { ...AGENT_ORPHAN, captured_by: "operator" };
    expect(orphanVariantIds([SCANNED, op]).has(op.id)).toBe(true);
  });

  it("marks nothing when no sibling STATES runner_scan", () => {
    expect(orphanVariantIds([AGENT_ORPHAN]).size).toBe(0);
    const agentSibling = { ...SCANNED, captured_by: "agent" };
    expect(orphanVariantIds([agentSibling, AGENT_ORPHAN]).size).toBe(0);
  });

  it("never infers runner_scan from an absent captured_by on the sibling", () => {
    const { captured_by: _drop, ...unstated } = SCANNED;
    void _drop;
    expect(orphanVariantIds([unstated, AGENT_ORPHAN]).size).toBe(0);
    expect(
      orphanVariantIds([{ ...SCANNED, captured_by: null }, AGENT_ORPHAN]).size
    ).toBe(0);
  });

  it("marks nothing when the null-source copy's own captured_by is absent — UNKNOWN", () => {
    const { captured_by: _drop, ...unstated } = AGENT_ORPHAN;
    void _drop;
    expect(orphanVariantIds([SCANNED, unstated]).size).toBe(0);
  });

  it("does not mark a scanner-written copy with no repo — the scanner still addresses it", () => {
    const scannedNoRepo = {
      ...AGENT_ORPHAN,
      captured_by: "runner_scan",
    };
    expect(orphanVariantIds([SCANNED, scannedNoRepo]).size).toBe(0);
  });

  it("reads an OMITTED source_repo as unstated, never as null", () => {
    const { source_repo: _drop, ...omitted } = AGENT_ORPHAN;
    void _drop;
    expect(orphanVariantIds([SCANNED, omitted]).size).toBe(0);
  });

  it("says what the marker is not, in words", () => {
    expect(ORPHAN_MARKER).toBe(
      "orphan — no scan source; the scanner will never update this copy"
    );
    expect(ORPHAN_MARKER_DETAIL).toMatch(/not a verdict/);
    expect(ORPHAN_MARKER_DETAIL).not.toMatch(/keep this/i);
  });
});

describe("tenant contests — an empty list is not automatically clean", () => {
  const CLEAN = {
    groups: [],
    total: 0,
    kind_forks: [],
    kind_fork_total: 0,
    contested_tenants: [],
    contested_tenant_total: 0,
    tenant_unattributed_count: 0,
  };
  const health = (res: DivergentResponse) =>
    deriveForkHealth(deriveForkCensus(res), true, false);

  it("is red when a row is contested", () => {
    const h = health({ ...CLEAN, contested_tenant_total: 2 });
    expect(h.level).toBe("red");
    expect(h.headline).toMatch(/two tenants/i);
    expect(h.badges.find((b) => b.key === "tenant")?.label).toBe(
      "tenant contests 2"
    );
  });

  it("is amber, not green, while rows are unattributed", () => {
    const h = health({ ...CLEAN, tenant_unattributed_count: 7 });
    expect(h.level).toBe("amber");
    expect(h.detail).toContain("7 rows have no tenant attributed");
    expect(h.detail).not.toMatch(/fresh zero/i);
  });

  it("is amber when the route serves no contested fields", () => {
    const h = health({
      groups: [],
      total: 0,
      kind_forks: [],
      kind_fork_total: 0,
    });
    expect(h.level).toBe("amber");
    expect(h.badges.find((b) => b.key === "tenant")?.label).toBe(
      "tenant contests –"
    );
  });
});
