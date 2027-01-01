/**
 * What the presented words make of a value, where a wrong sentence would pass
 * the page's guard against internal terms: it is plain, and untrue.
 */

import { describe, expect, it } from "vitest";
import { deliveryOutcome } from "../delivery-badge";
import type { DriftVerdict } from "../types";
import { summarizeVerdict } from "../verdict-formatter";
import { operatorWords } from "./operator";
import { presentedWords } from "./presented";

describe("an age", () => {
  it.each([
    [47, "hours", "47 h old"],
    [48, "hours", "2 days old"],
    [201, "hours", "8 days old"],
    [59, "minutes", "59 min old"],
  ] as const)("of %d %s reads %s", (value, unit, said) => {
    expect(presentedWords.reading.age(value, unit)).toBe(said);
    expect(presentedWords.selfCheck.age(value, unit)).toBe(said);
  });

  it("stays in hours for the operator", () => {
    expect(operatorWords.reading.age(201, "hours")).toBe("201h stale");
  });
});

describe("a failed read", () => {
  it.each([
    [504, "it took too long"],
    [408, "it took too long"],
    [403, "access was refused"],
    [404, "it was not found"],
    [429, "it was asked too often"],
    [502, "the service reported an error"],
    [422, "the request was refused"],
  ])("of status %d gives its cause and no code", (status, cause) => {
    expect(presentedWords.probe.unread(` (HTTP ${status})`)).toBe(
      `the live reading could not be fetched (${cause})`
    );
    expect(presentedWords.plans.failed(status)).toBe(
      `the list of work could not be read (${cause})`
    );
  });

  it("names no cause where the failure carried no status", () => {
    expect(presentedWords.probe.unread("")).toBe(
      "the live reading could not be fetched"
    );
  });

  it("is told apart, in a part's panel, from the reading its status shows", () => {
    expect(
      presentedWords.drawer.ownFailed("verdict", " (HTTP 504)", true)
    ).toBe(
      "The details for this panel could not be loaded (it took too long). The status below was read separately."
    );
    // With no answer behind the status, there is no other reading to point to.
    expect(
      presentedWords.drawer.ownFailed("verdict", " (HTTP 504)", false)
    ).toBe(
      "The details for this panel could not be loaded (it took too long)."
    );
    expect(presentedWords.status.access.live).toBe("Meant to be read live");
  });
});

describe("a figure the reading did not state", () => {
  it("is said to be missing, not shown as a dash", () => {
    expect(presentedWords.reading.coverage("—")).toBe("coverage not stated");
    expect(presentedWords.reading.trust("—", 0.4)).toBe("no trust rating");
    expect(presentedWords.reading.coverage("40%")).toBe("coverage 40%");
  });
});

describe("a reading that covered nothing", () => {
  it("is not one that covered a little, though both round to 0%", () => {
    expect(presentedWords.reading.trust("90%", 0.004)).toBe("trust rating 90%");
  });

  it("is never shown with a trust rating", () => {
    expect(presentedWords.reading.trust("90%", 0)).toBe("no trust rating");
    const { prose, facts } = summarizeVerdict(
      "settings",
      {
        instance: "settings",
        drift_class: "none",
        coverage: 0,
        credibility: 0.9,
      },
      {},
      presentedWords
    );
    expect(prose).toBe(
      "Settings: unknown, this reading does not settle it. At least one source was not read, so the reading has no trust rating."
    );
    expect(facts.map((fact) => fact.value)).not.toContain("90%");
    expect(presentedWords.reading.trust("90%", 0.2)).toBe("trust rating 90%");
  });
});

describe("a coverage that is not the share that was read", () => {
  const prose = (subspace: string, verdict: DriftVerdict) =>
    summarizeVerdict(
      subspace,
      verdict,
      { doorShape: "verdict_wrapper" },
      presentedWords
    ).prose;

  it("is not called that for an answer from coord's cache", () => {
    // coord halves a cached answer's coverage and caps it at 0.4.
    expect(
      prose("schema", {
        drift_class: "none",
        coverage: 0.4,
        credibility: 0.7,
        staleness_seconds: 600,
      })
    ).toBe(
      "Database structure: in step, what is there matches what was declared. The reading counts as covering 40% of it, with a trust rating of 70%, and was 10 min old when read."
    );
  });

  it("is not said to have covered nothing when one block of several was read", () => {
    const text = prose("deps", {
      drift_class: "none",
      coverage: 0,
      credibility: 0.7,
      components: {
        ecosystems: [
          { ecosystem: "npm", coverage: 0.6, members: [] },
          { ecosystem: "cargo", coverage: 0, members: [] },
        ],
      },
    });
    expect(text).toContain(
      "At least one source was not read, so the reading has no trust rating."
    );
    expect(text).not.toMatch(/0%|nothing was read/);
  });
});

describe("a condition coord files under a general class", () => {
  it.each([
    ["active_negation", "infra_health:unavailable", "down, or about to be"],
    ["pending", "webhook_pulse:no_pulse_row", "not heard from yet"],
    [
      "active_negation",
      "workers:no_leader_tick",
      "stopped, nothing is running some background jobs",
    ],
    [
      "pending",
      "dependency:lock_stale",
      "behind, its recorded versions are out of date or missing",
    ],
    [
      "in_place",
      "dependency:installed_outside_declared",
      "holding an installed version outside the declared range",
    ],
    ["active_negation", "x:added_later", "in conflict with what was declared"],
    ["in_place", null, "different from what was declared"],
    ["missing-env", null, "missing a setting it needs"],
    ["orphaned-env", null, "holding a setting nothing uses"],
    ["missing-secret-grant", null, "without access to a secret it needs"],
    [
      "pending",
      "workers:stale",
      "late, some background jobs have not run on time",
    ],
    [
      "active_negation",
      "workers:dead",
      "stopped, some background jobs no longer run",
    ],
    [
      "active_negation",
      "webhook_pulse:gap",
      "silent, expected events have stopped arriving",
    ],
    [
      "none",
      "memory:stale",
      "in step, but nothing new has been written lately",
    ],
    ["pending", "x:added_later", "not yet as declared"],
  ])("%s with %s reads: %s", (drift_class, drift_subclass, said) => {
    const { prose } = summarizeVerdict(
      "health",
      { instance: "health", drift_class, drift_subclass },
      {},
      presentedWords
    );
    expect(prose).toContain(`: ${said}.`);
  });
});

describe("a reading that sums up several places", () => {
  const settings = (over: Partial<DriftVerdict>) =>
    summarizeVerdict(
      "release",
      {
        drift_class: "none",
        coverage: 0.24,
        credibility: 0.7,
        staleness_seconds: 18_222_854,
        age_basis: "oldest_surface",
        surfaces_total: 10,
        surfaces_unread: 5,
        worst_surface: null,
        oldest_surface: { surface: "npm", target: "@acme/secret" },
        unknown_reason: "observer disabled (QONTINUI_X=0)",
        ...over,
      },
      { doorShape: "verdict_wrapper", ageLimit: 3600 },
      presentedWords
    );

  it("says what was not settled, which place is oldest, and no record's name", () => {
    const { prose, facts } = settings({});
    expect(prose).toBe(
      "Releases: unknown, this reading does not settle it. The reading counts as covering 24% of it, with a trust rating of 70%, and its oldest part was 211 days old when read. The places were not read live; these are the last stored readings of them. 5 of 10 readings did not settle the state. Oldest reading: Package."
    );
    expect(prose + JSON.stringify(facts)).not.toMatch(/acme|QONTINUI/);
    expect(facts.map((fact) => fact.value)).toContain(
      "211 days old (the oldest reading in it), older than the self-check's limit of 1 h"
    );
  });

  it.each([
    ["health:degraded", "fleet", "working, but with a fault", "Computers"],
    ["health:down", "web-prod", "down", "Website"],
    ["release:failed_deploy", "ecs", "behind, the last update failed", null],
    ["release:in_flight", "pypi", "being updated now", "Package"],
    ["other", "never-heard-of", null, "Other place"],
  ])("names the cause %s and the place %s", (sub, surface, cause, place) => {
    const { prose } = settings({
      drift_class: "in_place",
      drift_subclass: sub,
      worst_surface: { surface, target: null },
    });
    if (cause) expect(prose).toContain(cause);
    expect(prose).toContain(
      `Worst result: ${place ?? presentedWords.delivery.surface(surface)}.`
    );
    expect(prose).not.toContain("never-heard-of");
  });

  it("says no reading was returned, never 0 of 0", () => {
    const { prose } = settings({
      // What the backend serves for an empty list of surfaces.
      drift_class: "unknown",
      coverage: 0,
      credibility: null,
      staleness_seconds: null,
      age_basis: "unknown",
      surfaces_total: 0,
      surfaces_unread: 0,
      oldest_surface: null,
    });
    expect(prose).toMatch(/No reading was returned\.$/);
    expect(prose).not.toMatch(/0 of 0|live|trust/);
  });
});

describe("a drift class", () => {
  it.each([
    // coord: the declared side contradicts itself, or two records do.
    ["divergent", "in conflict, the records of it contradict each other"],
    // The outside services' own classes (coord `outbound_budget_observer.rs`).
    ["nominal", "within its limit"],
    ["burning", "on course to use up its limit"],
    [
      "cooling_down",
      "paused for now, an outside service asked it to slow down",
    ],
    ["exhausted", "its limit is used up, or almost"],
    ["a_class_added_later", "in a state this page has no plain words for yet"],
  ])("%s reads: %s", (driftClass, said) => {
    expect(presentedWords.verdict.drift(driftClass)).toBe(said);
  });
});

describe("a delivery record", () => {
  const verdict = (components: Record<string, unknown>): DriftVerdict => ({
    instance: "delivery",
    drift_class: "none",
    components,
  });

  it("is unknown, not unlanded, when it does not say whether it landed", () => {
    expect(deliveryOutcome(verdict({}))).toBe("unknown");
    expect(deliveryOutcome(verdict({ all_merged: null }))).toBe("unknown");
    expect(deliveryOutcome(verdict({ all_merged: false }))).toBe("not-landed");
    expect(deliveryOutcome(verdict({ all_merged: true }))).toBe("landed");
  });

  it("says its pull requests could not be read, never that there are none", () => {
    const unread = verdict({ prs: [], error: "no table", status: "shipped" });
    const { prose } = summarizeVerdict("delivery", unread, {}, presentedWords);
    expect(prose).toContain("The pull requests could not be read.");
    expect(prose).not.toMatch(/no pull request/i);
  });

  it("blames the name, not the reading, when no record can have that name", () => {
    const { prose } = summarizeVerdict(
      "delivery",
      verdict({ prs: [], error: "unparseable_slug" }),
      {},
      presentedWords
    );
    expect(prose).toContain("That is not a recorded name.");
    expect(prose).not.toContain("could not be read");
  });
});
