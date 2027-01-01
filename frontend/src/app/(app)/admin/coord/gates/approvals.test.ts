import { describe, expect, it } from "vitest";
import {
  approvalKindOf,
  approvalQuestion,
  branchCleanupOf,
  followUpOnApproval,
  plainCleanupQuestion,
  shownQuestion,
} from "./approvals";

const row = (predicate: Record<string, unknown>) => ({
  predicate,
  continuation_spawn: null,
  continuation_will_dispatch: null,
  continuation_action: null,
});
const reap = (extra: Record<string, unknown> = {}) =>
  row({
    kind: "operator_approval",
    prompt:
      "Reap branch qontinui/qontinui-coord:feat/x? No session coverage — confirm nothing local still uses it.",
    ...extra,
  });

describe("approvals", () => {
  it("reads coord's own branch question as a clean-up", () => {
    expect(branchCleanupOf(reap())).toEqual({
      repo: "qontinui/qontinui-coord",
      branch: "feat/x",
      prNumber: null,
      why: null,
    });
    expect(approvalKindOf(reap())).toBe("branch-cleanup");
  });

  it("words a clean-up the same from its text alone, unless the text was cut", () => {
    const question = approvalQuestion(reap())!;
    const words = "Is branch feat/x in qontinui/qontinui-coord finished with?";
    expect(plainCleanupQuestion(question)).toBe(words);
    expect(shownQuestion({ ...reap(), title: "t" })).toBe(words);
    expect(plainCleanupQuestion("Reap branch a/b:feat/lo")).toBeNull();
    expect(plainCleanupQuestion("Ship it?")).toBeNull();
  });

  it("carries the pull request and the reason coord recorded", () => {
    const got = branchCleanupOf(
      reap({
        coverage_probe: {
          verdict: "uncovered",
          reason: "no_evidence",
          pr_number: 7,
        },
      })
    );
    expect(got?.prNumber).toBe(7);
    expect(got?.why).toMatch(/No agent session is known/);
    // A reason this page has no words for is said as a failed check.
    expect(
      branchCleanupOf(reap({ coverage_probe: { reason: "brand_new" } }))?.why
    ).toBe("Coord could not check this branch");
  });

  it("leaves every other question a decision, so none is hidden", () => {
    for (const prompt of [
      "Approve the staging deploy?",
      "Reap branch with no colon?",
      "Reap branch :branch?",
      "Reap branch repo:?",
      "Should we Reap branch a/b:c?",
      "",
      undefined,
    ])
      expect(approvalKindOf(row({ kind: "operator_approval", prompt }))).toBe(
        "decision"
      );
  });

  it("keeps a branch question whose approval sets something off a decision", () => {
    const gate = {
      ...reap(),
      continuation_spawn: {},
      continuation_will_dispatch: true,
      continuation_action: "merge_pr",
    };
    expect(approvalKindOf(gate)).toBe("decision");
    // A notify-only follow-up starts nothing.
    expect(
      approvalKindOf({
        ...gate,
        continuation_will_dispatch: false,
        continuation_action: "notify_only",
      })
    ).toBe("branch-cleanup");
  });

  it("has no question when none was registered", () => {
    expect(approvalQuestion(row({ prompt: "  " }))).toBeNull();
    expect(approvalQuestion(row({}))).toBeNull();
    expect(approvalQuestion(row({ prompt: " ok? " }))).toBe("ok?");
  });

  it("says what approving sets off, and unknown when coord did not say", () => {
    const f = (
      continuation_spawn: Record<string, unknown> | null,
      continuation_will_dispatch: boolean | null,
      continuation_action: string | null = null
    ) =>
      followUpOnApproval({
        continuation_spawn,
        continuation_will_dispatch,
        continuation_action,
      });
    expect(f(null, null)).toBe("none");
    expect(f({}, false, "notify_only")).toBe("none");
    expect(f({}, true)).toBe("agent");
    expect(f({}, true, "run_skill")).toBe("agent");
    // A merge starts no agent, and reopening the gate does not undo it.
    expect(f({}, true, "merge_pr")).toBe("merge");
    expect(f({}, true, "deploy")).toBe("deploy");
    expect(f({}, true, "migrate")).toBe("migrate");
    expect(f({}, true, "brand_new")).toBe("unknown");
    expect(f({}, null)).toBe("unknown");
  });
});
