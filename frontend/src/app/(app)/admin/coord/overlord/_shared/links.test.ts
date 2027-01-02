import { describe, expect, it } from "vitest";
import {
  commentHref,
  decisionHref,
  makeRuleHref,
  noteHref,
  pullRequestHref,
  questionHref,
  ruleHref,
  sessionHref,
  startedHref,
} from "./links";

describe("links", () => {
  it("lead to one decision, rule or comment of the overlord's pages", () => {
    expect(decisionHref("d 1")).toBe("/admin/coord/overlord?decision=d%201");
    expect(decisionHref("d-1", "s 1")).toBe(
      "/admin/coord/overlord?decision=d-1&session=s%201"
    );
    expect(ruleHref("a-rule")).toBe("/admin/coord/overlord/rules?rule=a-rule");
    expect(ruleHref("a-rule", 7)).toBe(
      "/admin/coord/overlord/rules?rule=a-rule&version=7"
    );
    expect(makeRuleHref("a-comment")).toBe(
      "/admin/coord/overlord/rules?add=a-comment"
    );
    expect(commentHref("a-comment")).toBe(
      "/admin/coord/overlord/training?comment=a-comment"
    );
  });

  it("lead to what a record names", () => {
    expect(sessionHref("s/1")).toBe("/sessions/s%2F1");
    expect(startedHref("a/1")).toBe("/admin/coord/agents/a%2F1");
    expect(questionHref("q-1")).toBe("/admin/coord/questions/q-1");
    expect(noteHref("n-1")).toBe("/admin/coord/findings?id=n-1");
    expect(pullRequestHref("made-up/program#12")).toBe(
      "https://github.com/made-up/program/pull/12"
    );
  });
});
