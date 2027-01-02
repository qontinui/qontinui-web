import { describe, expect, it } from "vitest";
import { numberInName, phaseName, phasesNamedBy } from "./phaseLabels";

describe("the phases a label names", () => {
  it.each([
    ["Phases 3, 4d", ["3", "4d"]],
    ["Phases 1, 2, 2d", ["1", "2", "2d"]],
    ["Phase 2, 3d and 4", ["2", "3d", "4"]],
  ])("takes a letter of “%s” for a part, not for days", (label, phases) => {
    expect(phasesNamedBy(label)).toEqual(phases);
  });

  it.each([
    ["Phase 3, 7-day soak", ["3"]],
    ["Phase 2, 2027-01-10 recheck", ["2"]],
    ["Phase 1, 30 days after the roll-out", ["1"]],
    ["Phase 5 + 2 follow-ups", ["5"]],
    ["Phase 4 and 12 hours of quiet", ["4"]],
    ["Phase 2, 24h", ["2"]],
    ["Phase 2 and 3d of quiet", ["2"]],
  ])("does not take the other number of “%s” for a phase", (label, phases) => {
    expect(phasesNamedBy(label)).toEqual(phases);
  });

  it.each([
    ["Phases 1 to 3", ["1", "2", "3"]],
    ["Phases 3-6", ["3", "4", "5", "6"]],
    ["Phases A-C", ["A", "B", "C"]],
    ["phases A to C of the cutover", ["A", "B", "C"]],
    ["PHASE 3 start", ["3"]],
    ["Phase 3, 4 and 5 on one computer", ["3", "4", "5"]],
    ["Phases 1, 2, Phase 4", ["1", "2", "4"]],
    ["Phases 2-5 prerequisites", ["2", "3", "4", "5"]],
    ["Phase 2 and 3 claims await the cap", ["2", "3"]],
    ["Part B (Phases 1, 6-9) — waits", ["1", "6", "7", "8", "9"]],
    ["fleet-phase4-6-pending", ["4", "5", "6"]],
    ["phases-3-5-6-landed", ["3", "5", "6"]],
    ["Phase A17, B21 and C1", ["A17", "B21", "C1"]],
    ["Phase 2 - 4 repos", ["2"]],
    ["Phase 3 - 100% rollout", ["3"]],
    ["Phase 3, 50% of it", ["3"]],
    ["Phases 2 - 4", ["2", "3", "4"]],
    ["Phase 2-4", ["2", "3", "4"]],
    ["Phases 1-3b", ["1", "2", "3b"]],
    ["Phases 1a to 3", ["1a", "2", "3"]],
  ])("names every phase of “%s”", (label, phases) => {
    expect(phasesNamedBy(label)).toEqual(phases);
  });

  it("does not take a letter of an ordinary word for a phase", () => {
    expect(phasesNamedBy("phase a migration in")).toEqual([]);
    expect(phasesNamedBy("PHASE A start")).toEqual(["A"]);
  });

  it("reads a label of any length at once", () => {
    const label = `after${" ".repeat(4000)}x ${"Phase 1 ".repeat(500)}`;
    const begun = performance.now();
    expect(phasesNamedBy(label)).toEqual(["1"]);
    expect(performance.now() - begun).toBeLessThan(200);
  });
});

describe("the name of a phase", () => {
  it.each([
    ["Phase Cleanup of the old tables", "Phase Cleanup of the old tables"],
    ["Phase out the old poller", "Phase out the old poller"],
    ["Phase 0 is a gate, not a step.", "Phase 0 is a gate, not a step."],
    ["Phase Two — The reader", "Phase Two — The reader"],
    ["Phase 2b. The reader", "The reader"],
    ["Phase 7 (optional): the sweep", "(optional): the sweep"],
    ["Phase 10 — the spec-ci ingester", "The spec-ci ingester"],
    ["Phase C1: the letters", "The letters"],
    ["Phase A17 — the census", "The census"],
    ["PHASE 3: the cutover", "The cutover"],
  ])("of “%s” is “%s”", (raw, name) => {
    expect(phaseName(raw)).toBe(name);
  });

  it("gives the number or the letter it carries", () => {
    expect(numberInName("Phase 4b: cutover")).toBe("4b");
    expect(numberInName("PHASE C1 — letters")).toBe("C1");
    expect(numberInName("Phase B21 — The schema")).toBe("B21");
    expect(numberInName("Phase Two — The reader")).toBeNull();
    expect(numberInName("Phase out the old poller")).toBeNull();
  });
});
