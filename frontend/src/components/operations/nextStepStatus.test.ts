import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console/attention";
import {
  AUTHOR_RED,
  UNKNOWN_AMBER,
  WAITING_AMBER,
} from "@/components/console/statusRow";
import type { NextStep, PlanOfAttack } from "./mergeTypes";
import { NEXT_STEP_ACTOR_CLASS } from "./NextStepView";
import {
  NEXT_STEP_ATTENTION_BY_ACTOR,
  NEXT_STEP_AUTHOR_GLYPH_ACTORS,
  actionLabel,
  actorKindOf,
  attemptsCount,
  etaLabel,
  evidenceLabel,
  fleetBlockerLabel,
  fleetBlockers,
  nextStepAttention,
  nextStepRowStatus,
  noActionTallies,
  ownerReading,
  parseNextStep,
  parsePrRef,
  queueLabel,
  rankedWorkItems,
  sessionKindLabel,
  stepBlockers,
  workItemLabel,
} from "./nextStepStatus";

/**
 * The pure reading of coord's per-PR `next_step` (D1) and plan of attack (D2),
 * plan `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`.
 * The fallback contract is the one this file pins hardest: absence and
 * malformed input are `null` (the caller keeps its own derivation), never a
 * "no action" step.
 */

function step(overrides: Partial<NextStep> = {}): NextStep {
  return {
    action: "fix_red",
    actor: "agent_session",
    session_kind: "fix-red",
    skill: "/babysit-prs",
    reason_code: "intrinsic_red",
    summary: "Fix the failing frontmatter check.",
    evidence: "fresh",
    owner_session: null,
    ...overrides,
  };
}

describe("parseNextStep — absence is UNKNOWN, never 'no action'", () => {
  it.each([
    ["undefined (older coord)", undefined],
    ["null", null],
    ["a string", "fix_red"],
    ["an array", []],
    ["no action", { actor: "agent_session" }],
    ["no actor", { action: "fix_red" }],
    ["an empty action", { action: "", actor: "ci" }],
  ])("returns null for %s", (_label, raw) => {
    expect(parseNextStep(raw)).toBeNull();
  });

  it("returns the step when action and actor are present", () => {
    const s = step();
    expect(parseNextStep(s)).toBe(s);
  });
});

describe("the actor palette (R3)", () => {
  it("agrees with its attention table", () => {
    expect(
      paletteDisagreements(NEXT_STEP_ATTENTION_BY_ACTOR, {
        badgeClass: NEXT_STEP_ACTOR_CLASS,
        authorGlyphKinds: NEXT_STEP_AUTHOR_GLYPH_ACTORS,
      })
    ).toEqual([]);
  });

  it.each([
    ["author", "author", AUTHOR_RED],
    ["agent_session", "author", AUTHOR_RED],
    ["operator", "author", AUTHOR_RED],
    ["coord", "waiting", WAITING_AMBER],
    ["coord_train", "none", NEXT_STEP_ACTOR_CLASS.coord_train],
    ["ci", "none", NEXT_STEP_ACTOR_CLASS.ci],
    ["nobody", "none", NEXT_STEP_ACTOR_CLASS.nobody],
  ] as const)("%s → %s", (actor, attention, cls) => {
    const s = step({ actor });
    expect(nextStepAttention(s)).toBe(attention);
    const status = nextStepRowStatus(s);
    expect(status.kind).toBe(actor);
    expect(NEXT_STEP_ACTOR_CLASS[status.kind]).toBe(cls);
  });

  it("calm actors are never red or amber", () => {
    for (const a of ["coord_train", "ci", "nobody"] as const) {
      expect(NEXT_STEP_ACTOR_CLASS[a]).not.toMatch(/\bbg-(red|amber)-/);
    }
  });

  it("an actor this build does not know floors at the ignorance amber", () => {
    expect(actorKindOf("robot_overlord")).toBe("unknown");
    expect(nextStepAttention(step({ actor: "robot_overlord" }))).toBe(
      "waiting"
    );
    expect(NEXT_STEP_ACTOR_CLASS.unknown).toBe(UNKNOWN_AMBER);
  });
});

describe("labels", () => {
  it("never shows a known coord enum on the row", () => {
    expect(actionLabel("land_in_train")).toBe("Landing in train");
    expect(actionLabel("rebase_stale_base")).toBe("Rebase onto base");
  });

  it("marks an unknown action as unfamiliar rather than inventing a label", () => {
    expect(actionLabel("teleport_pr")).toBe("Next step: teleport pr");
  });

  it("session kind carries its skill", () => {
    expect(sessionKindLabel(step())).toBe("fix-red · /babysit-prs");
    expect(sessionKindLabel(step({ skill: null }))).toBe("fix-red");
    expect(sessionKindLabel(step({ session_kind: null }))).toBeNull();
  });

  it("evidence: silent when fresh, labelled otherwise", () => {
    expect(evidenceLabel(step({ evidence: "fresh" }))).toBeNull();
    expect(
      evidenceLabel(
        step({ evidence: "last_known_same_head", evidence_age_secs: 1800 })
      )
    ).toBe("last known verdict (same head, 30m old)");
    expect(evidenceLabel(step({ evidence: "unknown" }))).toBe(
      "evidence unknown"
    );
    // An absent evidence field is NOT fresh.
    expect(evidenceLabel(step({ evidence: undefined }))).toBe(
      "evidence unknown"
    );
  });

  it("queue position only for land_in_train, and unknown when unserved", () => {
    expect(queueLabel(step())).toBeNull();
    expect(
      queueLabel(
        step({
          action: "land_in_train",
          actor: "coord_train",
          eta: { queue_position: 4, queue_depth: 15 },
        })
      )
    ).toBe("#4 of 15 in the merge train");
    expect(queueLabel(step({ action: "land_in_train", eta: null }))).toBe(
      "place in the merge train unknown"
    );
  });

  it("the ETA is relative to now, and a past time reads 'due now'", () => {
    const now = Date.parse("2026-12-21T15:00:00Z");
    const landing = (at: string) =>
      step({
        action: "land_in_train",
        actor: "coord_train",
        eta: { queue_position: 2, queue_depth: 5, expected_land_at: at },
      });
    expect(etaLabel(landing("2026-12-21T15:40:00Z"), now)).toBe(
      "lands in ~40m"
    );
    expect(etaLabel(landing("2026-12-21T14:00:00Z"), now)).toBe("due now");
    expect(etaLabel(landing("not a time"), now)).toBeNull();
    expect(queueLabel(landing("2026-12-21T15:40:00Z"), now)).toBe(
      "#2 of 5 in the merge train · lands in ~40m"
    );
  });

  it("attempts count only when coord served one", () => {
    expect(attemptsCount(step())).toBeNull();
    expect(attemptsCount(step({ attempts: { count: 3, scope: "head" } }))).toBe(
      3
    );
  });
});

describe("ownerReading — null is 'nobody', absent or {unknown} is UNKNOWN", () => {
  it("null = read, nobody holds it", () => {
    expect(ownerReading(step({ owner_session: null }))).toEqual({
      state: "none",
    });
  });

  it("an absent key is unknown", () => {
    const s = step();
    delete s.owner_session;
    expect(ownerReading(s)).toEqual({ state: "unknown" });
  });

  it("{unknown: true} is unknown", () => {
    expect(ownerReading(step({ owner_session: { unknown: true } }))).toEqual({
      state: "unknown",
    });
  });

  it("a session is held", () => {
    const r = ownerReading(
      step({ owner_session: { session_id: "abcdef0123456789", via: "intent" } })
    );
    expect(r.state).toBe("held");
  });
});

describe("parsePrRef", () => {
  it("reads owner/repo#n and objects", () => {
    expect(parsePrRef("qontinui/qontinui-web#1823")).toEqual({
      repo: "qontinui/qontinui-web",
      prNumber: 1823,
      label: "qontinui-web#1823",
      href: "https://github.com/qontinui/qontinui-web/pull/1823",
    });
    expect(parsePrRef({ repo: "qontinui/x", pr_number: 2 })?.label).toBe("x#2");
  });

  it("rejects what it cannot read", () => {
    expect(parsePrRef("not a ref")).toBeNull();
    expect(parsePrRef({ repo: "qontinui/x" })).toBeNull();
    expect(parsePrRef(42)).toBeNull();
  });
});

describe("plan of attack readers", () => {
  it("ranks ascending and keeps unranked items last in served order", () => {
    const ranked = rankedWorkItems([
      { rank: 2, kind: "pr", pr: "o/r#2" },
      { kind: "pr", pr: "o/r#9" } as never,
      { rank: 1, kind: "check_cluster" },
    ]);
    expect(ranked.map((i) => i.pr ?? i.kind)).toEqual([
      "check_cluster",
      "o/r#2",
      "o/r#9",
    ]);
    expect(rankedWorkItems(undefined)).toEqual([]);
  });

  it("labels a cluster by its checks, repo and size", () => {
    expect(
      workItemLabel({
        rank: 1,
        kind: "check_cluster",
        repo: "qontinui/qontinui-claude-config",
        signature: { key: "k", checks: ["frontmatter (7)"], cluster_size: 32 },
        prs: [
          "qontinui/qontinui-claude-config#1",
          "qontinui/qontinui-claude-config#2",
        ],
      })
    ).toBe("frontmatter (7) in qontinui-claude-config · 32 PRs");
  });

  it("labels a PR item by ref and coord's action", () => {
    expect(
      workItemLabel({
        rank: 2,
        kind: "pr",
        pr: "qontinui/qontinui-web#1823",
        next_step: step({ action: "resolve_conflict" }),
      })
    ).toBe("qontinui-web#1823 · Resolve conflict");
  });

  it("a cluster's count is coord's cluster_size, not the (maybe truncated) list", () => {
    expect(
      workItemLabel({
        rank: 1,
        kind: "check_cluster",
        signature: { key: "k", checks: ["guard (3)"], cluster_size: 34 },
        prs: ["o/r#1"],
      })
    ).toBe("guard (3) · 34 PRs");
    expect(
      workItemLabel({
        rank: 1,
        kind: "check_cluster",
        signature: { key: "k", checks: ["guard (3)"] },
        prs: ["o/r#1"],
      })
    ).toBe("guard (3) · 1 PR");
  });

  it("tolerates malformed coord bodies instead of throwing during render", () => {
    expect(fleetBlockerLabel(undefined)).toBe("Unnamed fleet blocker");
    expect(fleetBlockerLabel("mystery_halt")).toBe(
      "Fleet blocker: mystery halt"
    );
    expect(
      fleetBlockers({
        fleet_blockers: [null, { kind: "verdicts_stale" }, 3] as never,
      })
    ).toEqual([{ kind: "verdicts_stale" }]);
    expect(fleetBlockers({})).toBeNull();
    expect(
      stepBlockers(
        step({ blocked_by: [null, { kind: "pr", ref: "o/r#1" }] as never })
      )
    ).toEqual([{ kind: "pr", ref: "o/r#1" }]);
    expect(workItemLabel({ rank: 1 } as never)).toBe("Work item");
    expect(
      workItemLabel({
        rank: 1,
        kind: "check_cluster",
        repo: 7,
        signature: { key: "k", checks: "not-an-array" },
      } as never)
    ).toBe("a shared failing check");
  });

  it("no-action tallies, largest first", () => {
    const plan: PlanOfAttack = {
      no_action: { hold: 35, wait_ci: 71, land_in_train: 22 },
    };
    expect(noActionTallies(plan)).toEqual([
      ["wait_ci", 71],
      ["hold", 35],
      ["land_in_train", 22],
    ]);
    expect(noActionTallies({})).toEqual([]);
  });
});
