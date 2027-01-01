import { describe, expect, it } from "vitest";

import { summarizeVerdict } from "./verdict-formatter";
import { operatorWords } from "./words/operator";
import type { DriftVerdict } from "./types";

function deliveryVerdict(
  driftClass: string,
  components: Record<string, unknown>
): DriftVerdict {
  return {
    instance: "delivery",
    drift_class: driftClass,
    coverage: 1,
    credibility: 0.9,
    staleness_seconds: 0,
    provenance: "join:live",
    components,
  };
}

describe("summarizeVerdict — delivery instance", () => {
  it("reports a fully-landed plan", () => {
    const v = deliveryVerdict("none", {
      status: "shipped",
      all_merged: true,
      prs: [
        { repo: "qontinui-runner", pr: 583, merged: true },
        { repo: "qontinui-schemas", pr: 83, merged: true },
      ],
      unmerged_prs: [],
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("in sync");
    expect(prose).toContain("shipped");
    expect(prose).toContain("2 cited PRs");
    expect(prose).toContain("all merged");
  });

  it("flags a shipped plan with an unmerged cited PR", () => {
    const v = deliveryVerdict("active_negation", {
      status: "shipped",
      all_merged: false,
      prs: [{ repo: "qontinui-web", pr: 999, merged: false }],
      unmerged_prs: [{ repo: "qontinui-web", pr: 999, merged: false }],
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("1 cited PR,");
    expect(prose).toContain("1 still unmerged");
  });

  it("handles a plan with no citations", () => {
    const v = deliveryVerdict("unknown", { status: "draft", prs: [] });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("no cited PRs");
  });

  it("renders a work-unit anchor generically (no plan vocabulary)", () => {
    const v = deliveryVerdict("none", {
      anchor_kind: "work_unit",
      work_unit_id: "11111111-1111-1111-1111-111111111111",
      plan_id: null,
      status: "graduated",
      all_merged: true,
      prs: [{ repo: "qontinui-web", pr: 700, merged: true }],
      unmerged_prs: [],
    });
    const { prose } = summarizeVerdict("delivery", v);
    // Opaque status is surfaced under a generic "Unit status" label, never the
    // plan-specific "Plan status" wording.
    expect(prose).toContain("Unit status");
    expect(prose).toContain("graduated");
    expect(prose).not.toContain("Plan status");
    expect(prose).toContain("1 cited PR,");
    expect(prose).toContain("all merged");
  });

  // Coord plan `2026-08-18-closed-unmerged-citation-pins-shipped-forever`
  // retires a closed-never-merged citation from the delivery predicate and
  // widened `all_merged` to carry that predicate. A unit can therefore deliver
  // while a cited PR still reads `merged: false`.
  it("never says 'all merged' when a citation was retired unlanded", () => {
    const v = deliveryVerdict("none", {
      status: "shipped",
      all_merged: true, // the DELIVERY PREDICATE, not the literal
      prs: [
        { repo: "qontinui-coord", pr: 249, merged: true },
        {
          repo: "qontinui-claude-config",
          pr: 257,
          merged: false,
          terminal_unlanded: true,
        },
      ],
      unmerged_prs: [], // #257 does not block
      terminal_unlanded_count: 1,
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("2 cited PRs");
    expect(prose).toContain("delivered");
    expect(prose).toContain("1 closed without landing");
    // The regression this test exists for: reporting a dead duplicate as merged.
    expect(prose).not.toContain("all merged");
  });

  it("says nothing landed when every citation closed unlanded", () => {
    const v = deliveryVerdict("active_negation", {
      status: "shipped",
      all_merged: false,
      prs: [
        {
          repo: "qontinui-web",
          pr: 11,
          merged: false,
          terminal_unlanded: true,
        },
      ],
      unmerged_prs: [],
      terminal_unlanded_count: 1,
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("none landed");
    // The old fallback understated this as an unremarkable "merge state mixed".
    expect(prose).not.toContain("merge state mixed");
  });

  it("counts the blocking bucket from coord's number when the list is absent", () => {
    // Coord serves each bucket as a count AND (when it fits) a list. Reading
    // only the list understated the blocking bucket to zero, which dropped the
    // "still unmerged" clause entirely and left the vaguest wording standing.
    const v = deliveryVerdict("active_negation", {
      status: "shipped",
      all_merged: false,
      prs: [
        { repo: "qontinui-web", pr: 1, merged: false },
        { repo: "qontinui-web", pr: 2, merged: false },
        { repo: "qontinui-coord", pr: 3, merged: false },
      ],
      blocking_unmerged_count: 2,
      terminal_unlanded_count: 1,
      landed_count: 0,
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("2 still unmerged");
    expect(prose).toContain("1 closed without landing");
    expect(prose).not.toContain("merge state mixed");
  });

  it("never says 'none landed' when coord counted landed citations", () => {
    // The mirror of the "all merged" regression: `all_merged` is absent here
    // (an older or partial verdict), which is not evidence that nothing landed.
    // Asserting "none landed" over three landed citations is the same falsehood
    // pointing the other way.
    const v = deliveryVerdict("none", {
      status: "shipped",
      prs: [
        { repo: "qontinui-web", pr: 1, merged: true },
        { repo: "qontinui-web", pr: 2, merged: true },
        { repo: "qontinui-coord", pr: 3, merged: true },
        {
          repo: "qontinui-runner",
          pr: 4,
          merged: false,
          terminal_unlanded: true,
        },
      ],
      landed_count: 3,
      blocking_unmerged_count: 0,
      terminal_unlanded_count: 1,
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).not.toContain("none landed");
    expect(prose).toContain("3 landed");
    expect(prose).toContain("1 closed without landing");
    // Nor may it claim the predicate coord did not assert.
    expect(prose).not.toContain("all merged");
    expect(prose).not.toContain("delivered");
  });

  it("falls back to plan wording when no anchor_kind is present", () => {
    const v = deliveryVerdict("none", {
      status: "shipped",
      all_merged: true,
      prs: [{ repo: "qontinui-web", pr: 1, merged: true }],
      unmerged_prs: [],
    });
    const { prose } = summarizeVerdict("delivery", v);
    expect(prose).toContain("Plan status");
  });
});

describe("summarizeVerdict — a verdict the page calls blind", () => {
  const prose = (driftClass: string, coverage: number | null) =>
    summarizeVerdict("config", {
      ...deliveryVerdict(driftClass, {}),
      instance: "config",
      coverage,
    }).prose;

  it("does not call a sub-space in sync while a part of it was not read", () => {
    for (const clean of ["none", "ok", "in_sync"]) {
      expect(prose(clean, 0)).toContain(
        "Config is unknown — the observer reports no drift, but at least one part was not read or did not settle."
      );
      // An answer without a coverage is not one with a coverage of none.
      for (const coverage of [0.4, null]) {
        expect(prose(clean, coverage)).toContain(
          "Config is in sync — declared matches actual."
        );
      }
    }
  });

  it("does not put every `unknown` down to a failed read", () => {
    expect(prose("unknown", 0.6)).toContain(
      "Config is unknown — the observer gave no usable verdict for your tenant."
    );
  });
});

describe("summarizeVerdict — the status word (plan 2026-10-23-console-presentation-spaces D3.3)", () => {
  const cited = {
    all_merged: true,
    prs: [{ repo: "qontinui-runner", pr: 583, merged: true }],
    unmerged_prs: [],
  };

  it("quotes coord's status verbatim by default — the operator's view", () => {
    const v = deliveryVerdict("none", {
      ...cited,
      status: "waiting-on-partner-a",
    });
    expect(summarizeVerdict("delivery", v).prose).toContain(
      "Plan status “waiting-on-partner-a”; 1 cited PR, all merged."
    );
  });

  it("quotes the given word instead, in both status clauses", () => {
    const statusWord = (status: string) => `<${status.length}>`;
    const withPrs = deliveryVerdict("none", {
      ...cited,
      status: "waiting-on-partner-a",
    });
    const prose = summarizeVerdict("delivery", withPrs, { statusWord }).prose;
    expect(prose).toContain("Plan status “<20>”; 1 cited PR, all merged.");
    expect(prose).not.toContain("waiting-on");

    const noPrs = deliveryVerdict("none", {
      status: "waiting-on-partner-a",
      prs: [],
    });
    expect(summarizeVerdict("delivery", noPrs, { statusWord }).prose).toContain(
      "Plan status “<20>”; no cited PRs found."
    );
  });

  it("never maps a status coord did not send", () => {
    const statusWord = () => "mapped";
    const v = deliveryVerdict("none", { ...cited });
    const prose = summarizeVerdict("delivery", v, { statusWord }).prose;
    expect(prose).toContain("1 cited PR, all merged.");
    expect(prose).not.toContain("mapped");
  });
});

describe("summarizeVerdict — what a missing staleness means, by the door it came from", () => {
  /** An answer with no `staleness_seconds`, as both doors can send one. */
  const NO_STALENESS: DriftVerdict = {
    drift_class: "nominal",
    coverage: 1,
    credibility: 0.95,
    provenance: "persisted_oplog",
  };

  it("says a twin-door verdict without one was live when read: coord omits it on a live answer", () => {
    for (const doorShape of [undefined, null, "verdict_wrapper"] as const) {
      const { prose, facts } = summarizeVerdict("outbound", NO_STALENESS, {
        doorShape,
      });
      expect(prose, String(doorShape)).toContain(
        "its data was live when read, from persisted_oplog."
      );
      expect(facts).toContainEqual({
        label: "Freshness when read",
        value: "live",
      });
    }
  });

  it("says an envelope door's age is UNKNOWN when none was served, with a reason true of either half — never live", () => {
    const { prose, facts } = summarizeVerdict("outbound", NO_STALENESS, {
      doorShape: "envelope",
    });
    expect(prose).toBe(
      "Outbound is classified “nominal”. Coverage 100%, credibility 95%, from persisted_oplog; no age was served for this reading, so its freshness when read is UNKNOWN."
    );
    expect(facts).toContainEqual({
      label: "Freshness when read",
      value: "UNKNOWN",
      unknownReason: "no age was served for this reading",
    });
    expect(prose).not.toMatch(/\blive\b|coord reported/);
  });

  it("names a served envelope age as its worst bucket's: the class is that bucket's, and the answer has no age of its own", () => {
    const { prose, facts } = summarizeVerdict(
      "outbound",
      { ...NO_STALENESS, staleness_seconds: 45 },
      { doorShape: "envelope" }
    );
    expect(prose).toContain(
      "its worst bucket's data was 45s stale when read, from persisted_oplog."
    );
    expect(prose).not.toContain("its data was");
    expect(facts).toContainEqual({
      label: "Freshness when read",
      value: "45s stale (worst bucket)",
    });
  });

  it("names no bucket for a twin-door verdict's age", () => {
    const { prose, facts } = summarizeVerdict(
      "outbound",
      { ...NO_STALENESS, staleness_seconds: 45 },
      { doorShape: "verdict_wrapper" }
    );
    expect(prose).toContain("its data was 45s stale when read");
    expect(prose).not.toContain("bucket");
    expect(facts).toContainEqual({
      label: "Freshness when read",
      value: "45s stale",
    });
  });
});

describe("summarizeVerdict — a staleness is the verdict's age when it was read", () => {
  it("never words it as an age now: every summary is shown after its read", () => {
    const { prose, facts } = summarizeVerdict(
      "delivery",
      deliveryVerdict("none", { status: "shipped", prs: [] }),
      {}
    );
    expect(prose).toContain("its data was 0s stale when read, from join:live.");
    expect(prose).not.toMatch(/data is \d|data is live/);
    expect(facts.map((f) => f.label)).toContain("Freshness when read");
    expect(facts.map((f) => f.label)).not.toContain("Freshness");
  });
});

describe("the operator's Delivery sentence", () => {
  it.each([
    ["closed", "This work was superseded or dropped."],
    [
      "not-landed",
      "This work has not landed, and its status does not claim it has.",
    ],
    ["unknown", "Whether this work landed is unknown."],
    ["landed", null],
  ] as const)("agrees with a badge of %s", (outcome, said) => {
    expect(operatorWords.delivery.sentence(outcome)).toBe(said);
  });

  it("does not call unread PRs none", () => {
    const { prose } = summarizeVerdict("delivery", {
      instance: "delivery",
      drift_class: "none",
      components: { prs: [], error: "no table" },
    });
    expect(prose).toContain("The cited PRs could not be read (no table).");
    expect(prose).not.toContain("No cited PRs found");
  });
});

describe("summarizeVerdict — a credibility served as text", () => {
  const config = (credibility: string): DriftVerdict => ({
    drift_class: "ok",
    coverage: 0.9,
    credibility,
    provenance: "config_observer_composed",
  });

  it("rates the reading the same in the sentence and the fact", () => {
    const { prose, facts } = summarizeVerdict("config", config("0.9"));
    expect(prose).toContain("credibility 90%");
    expect(facts.map((f) => f.value)).toContain("90%");
  });

  it.each(["n/a", ""])("shows no rating for %j, never NaN or 0", (text) => {
    const { prose, facts } = summarizeVerdict("config", config(text));
    expect(prose).toContain("credibility —");
    expect(JSON.stringify(facts)).not.toMatch(/NaN|"0%"/);
  });
});

describe("summarizeVerdict — a coverage of 0", () => {
  const read = (drift_class: string, coverage: number) =>
    summarizeVerdict("config", { drift_class, coverage }).prose;

  it.each(["ok", "none", "in_sync"])("never calls %s in sync", (cls) => {
    expect(read(cls, 0)).toContain(
      "unknown — the observer reports no drift, but at least one part was not read"
    );
    expect(read(cls, 0)).not.toContain("in sync");
    expect(read(cls, 0.1)).toContain("in sync");
  });

  it("keeps a problem that was found", () => {
    expect(read("divergent", 0)).toContain("diverged");
  });
});

describe("summarizeVerdict — the dependency and schema sentences name what coord serves", () => {
  // The shapes are those of `coord_query_dependency_state` and
  // `coord_query_migration_state`, the only doors the two rows are read from.
  const verdictOf = (
    instance: string,
    components: Record<string, unknown>
  ): DriftVerdict => ({ ...deliveryVerdict("none", components), instance });
  const read = (ecosystem: string) => ({
    ecosystem,
    coverage: 0.6,
    members: [{ workspace_member: "@qontinui/ui-bridge", drift_class: "ok" }],
  });
  const unread = (ecosystem: string) => ({
    ecosystem,
    coverage: 0,
    members: [],
  });
  const ecosystemProse = (ecosystems: unknown[]) =>
    summarizeVerdict("deps", verdictOf("dependency", { ecosystems })).prose;

  it("names an ecosystem once, however many roots coord read there", () => {
    const prose = ecosystemProse([read("npm"), read("cargo"), read("cargo")]);
    expect(prose).toContain("Ecosystems observed: npm, cargo.");
    expect(prose).not.toContain("[object");
  });

  it("does not call an ecosystem observed that coord could not read", () => {
    expect(ecosystemProse([unread("npm"), read("cargo")])).toContain(
      "Ecosystems observed: cargo."
    );
    expect(ecosystemProse([unread("npm")])).not.toContain("Ecosystems");
    expect(ecosystemProse([])).not.toContain("Ecosystems");
  });

  it("names the migration head the database is stamped with", () => {
    const { prose } = summarizeVerdict(
      "schema",
      verdictOf("schema", { applied_head: "rev_02", chain_head: "rev_03" })
    );
    expect(prose).toContain("Stamped alembic head: rev_02.");
  });

  it("says nothing of the head when coord could not read it", () => {
    const { prose } = summarizeVerdict(
      "schema",
      verdictOf("schema", { applied_head: null, chain_head: "rev_03" })
    );
    expect(prose).not.toContain("alembic head");
  });
});

describe("summarizeVerdict — an answer that sums up several places", () => {
  const folded = (over: Partial<DriftVerdict> = {}): DriftVerdict => ({
    drift_class: "none",
    coverage: 1,
    credibility: 0.9,
    provenance: "release_observations",
    staleness_seconds: 7200,
    age_basis: "oldest_surface",
    surfaces_total: 3,
    surfaces_unread: 0,
    worst_surface: null,
    oldest_surface: { surface: "npm", target: "@qontinui/ui-bridge" },
    unknown_reason: null,
    ...over,
  });
  const read = (over: Partial<DriftVerdict> = {}, ageLimit = 3600) =>
    summarizeVerdict("release", folded(over), {
      doorShape: "verdict_wrapper",
      ageLimit,
    });

  it("is in sync only when every place settled", () => {
    expect(read().prose).toContain("Release is in sync");
    const { prose } = read({ surfaces_unread: 1 });
    expect(prose).not.toContain("in sync");
    expect(prose).toContain("1 of 3 readings did not settle the state.");
  });

  it("names the worst and the oldest place apart, and the cause", () => {
    const { prose, facts } = read({
      drift_class: "in_place",
      drift_subclass: "release:stale",
      worst_surface: { surface: "ecs", target: "coord" },
    });
    expect(prose).toContain("Worst surface: ecs · coord.");
    expect(prose).toContain("Oldest surface: npm · @qontinui/ui-bridge.");
    expect(facts.map((f) => f.value)).toContain("in_place (release:stale)");
  });

  it("marks an age past the self-check's limit, and none within it", () => {
    const freshness = (limit: number) => read({}, limit).facts.at(-2)?.value;
    expect(freshness(3600)).toBe(
      "2h stale (oldest surface), older than the self-check's limit of 1h"
    );
    expect(freshness(7200)).toBe("2h stale (oldest surface)");
  });

  it("quotes coord's reason for no live read, and for nothing returned", () => {
    expect(read({ unknown_reason: "observer off" }).prose).toContain(
      "No live read was made (observer off): these are the last stored ones."
    );
    const { prose } = read({
      surfaces_total: 0,
      staleness_seconds: null,
      age_basis: "unknown",
      oldest_surface: null,
      unknown_reason: "observer off",
    });
    expect(prose).toMatch(/coord returned no reading \(observer off\)\.$/);
    expect(prose).not.toContain("live");
  });

  it("dates a settings answer by its secrets, or by nothing", () => {
    const dated = (
      staleness_seconds: number | null,
      basis: "secrets" | "unknown"
    ) =>
      summarizeVerdict(
        "config",
        {
          drift_class: "none",
          coverage: 1,
          credibility: 0.9,
          staleness_seconds,
          age_basis: basis,
        },
        { doorShape: "verdict_wrapper" }
      ).prose;
    expect(dated(7200, "secrets")).toContain("its secrets' data was 2h stale");
    expect(dated(null, "unknown")).toContain("UNKNOWN");
    expect(dated(null, "unknown")).not.toContain("live");
  });
});
