import { describe, expect, it } from "vitest";
import { derivePolicyVoid, derivePolicyVoidAnswer } from "./questionPolicyVoid";

describe("derivePolicyVoid", () => {
  it("separates an absent record from an unreadable one", () => {
    expect(derivePolicyVoid({})).toEqual({ kind: "absent" });
    expect(derivePolicyVoid({ policy_void: null })).toEqual({ kind: "absent" });
    expect(derivePolicyVoid({ policy_void: "x" })).toEqual({
      kind: "unreadable",
    });
    expect(
      derivePolicyVoid({ policy_void: { why_policy_cannot_answer: "  " } })
    ).toEqual({ kind: "unreadable" });
  });

  it("keeps a surviving suggestion's ORIGINAL index — the choice coord resolves", () => {
    const v = derivePolicyVoid({
      policy_void: {
        why_policy_cannot_answer: "why",
        clauses_consulted: [{ doc: "d", clause: "c", version: "7" }],
        suggestions: [
          { label: "broken" },
          { label: "ok", doc: "d", clause_name: "n", clause_text: "t" },
        ],
      },
    });
    expect(v.kind).toBe("present");
    if (v.kind !== "present") return;
    expect(v.clauses).toEqual([{ doc: "d", clause: "c", version: null }]);
    expect(v.suggestions.map((s) => s.index)).toEqual([1]);
    expect(v.suggestions[0].rationale).toBeNull();
  });
});

describe("derivePolicyVoidAnswer", () => {
  it("reads none, suggestion:<i>, an unknown value, and unanswered", () => {
    expect(derivePolicyVoidAnswer({})).toBeNull();
    expect(derivePolicyVoidAnswer({ policy_void_response: "none" })).toEqual({
      kind: "none",
    });
    expect(
      derivePolicyVoidAnswer({ policy_void_response: "suggestion:2" })
    ).toEqual({ kind: "suggestion", index: 2 });
    expect(derivePolicyVoidAnswer({ policy_void_response: "later" })).toEqual({
      kind: "other",
      raw: "later",
    });
  });
});
