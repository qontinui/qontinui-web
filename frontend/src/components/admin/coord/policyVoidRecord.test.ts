import { describe, expect, it } from "vitest";
import { derivePolicyVoid, derivePolicyVoidAnswer } from "./policyVoidRecord";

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
    expect(v.skippedSuggestions).toBe(1);
    expect(v.suggestionsUnreadable).toBe(false);
  });

  it("counts unreadable suggestions instead of reading them as none", () => {
    const base = { why_policy_cannot_answer: "why" };
    const none = derivePolicyVoid({ policy_void: base });
    expect(none).toMatchObject({
      kind: "present",
      suggestions: [],
      skippedSuggestions: 0,
      suggestionsUnreadable: false,
    });
    const notArray = derivePolicyVoid({
      policy_void: { ...base, suggestions: { label: "x" } },
    });
    expect(notArray).toMatchObject({
      kind: "present",
      suggestions: [],
      skippedSuggestions: 0,
      suggestionsUnreadable: true,
    });
    expect(
      derivePolicyVoid({ policy_void: { ...base, suggestions: null } })
    ).toMatchObject({ skippedSuggestions: 0, suggestionsUnreadable: false });
    const junk = derivePolicyVoid({
      policy_void: { ...base, suggestions: [null, "s", [1], { label: "l" }] },
    });
    expect(junk).toMatchObject({
      kind: "present",
      suggestions: [],
      skippedSuggestions: 4,
      skippedSuggestionIndexes: [0, 1, 2, 3],
      suggestionsUnreadable: false,
    });
  });

  it("counts unreadable consulted clauses the same way", () => {
    const base = { why_policy_cannot_answer: "why" };
    expect(
      derivePolicyVoid({
        policy_void: {
          ...base,
          clauses_consulted: [{ doc: "d", clause: "c" }, { doc: "d" }, 3],
        },
      })
    ).toMatchObject({
      clauses: [{ doc: "d", clause: "c", version: null }],
      skippedClauses: 2,
      clausesUnreadable: false,
    });
    expect(
      derivePolicyVoid({ policy_void: { ...base, clauses_consulted: "x" } })
    ).toMatchObject({
      clauses: [],
      skippedClauses: 0,
      clausesUnreadable: true,
    });
    expect(
      derivePolicyVoid({ policy_void: { ...base, clauses_consulted: null } })
    ).toMatchObject({ skippedClauses: 0, clausesUnreadable: false });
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
