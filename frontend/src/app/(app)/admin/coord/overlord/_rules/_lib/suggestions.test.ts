import { describe, expect, it } from "vitest";
import { entry, ONCE, TWICE } from "../__fixtures__/documents";
import { entryOf } from "./ruleModel";
import {
  acceptedText,
  rejectedBecause,
  rejection,
  replacedBy,
  takenOver,
  takeOver,
  wasRejected,
  wentIntoRule,
} from "./suggestions";

const suggestion = entryOf(ONCE);
const rule = entryOf(TWICE);
const deleted = (why: string, links: string[]) =>
  entry("gone", {
    status: "retired",
    bounds: `Changed 2027-01-02 by the operator: ${why}`,
    links,
  });

describe("a suggestion", () => {
  it("knows the rule it would replace, as long as that one is in force", () => {
    expect(replacedBy(suggestion, [rule])).toBe(rule);
    const retired = entryOf({ ...TWICE, status: "retired" });
    expect(replacedBy(suggestion, [retired])).toBeNull();
    expect(replacedBy(rule, [suggestion])).toBeNull();
  });

  it("gives the rule its text, and keeps what only the rule has", () => {
    const said = { date: "2026-10-17", text: "never write twice" };
    const text = acceptedText(
      { ...rule, rules: ["a"], words: [said] },
      { ...suggestion, why: "", question: null }
    );
    expect(text).toMatchObject({
      title: suggestion.title,
      then: suggestion.then,
      why: rule.why,
      question: rule.question,
      rules: ["a"],
      words: [...suggestion.words, said],
    });
  });
});

describe("a suggestion that was taken over", () => {
  const text = { trigger: ONCE.trigger, action: ONCE.action };
  const reads = entryOf({ ...TWICE, ...text, bounds: ONCE.bounds });

  it("has nothing left to give: the rule holds all of it", () => {
    expect(takenOver(suggestion, [rule])).toBe(false);
    expect(takenOver(suggestion, [reads])).toBe(true);
    const ended = entryOf({ ...ONCE, status: "retired" });
    expect(takenOver(ended, [reads])).toBe(false);
  });

  it("is not taken over as long as its reason, its question or your words are missing", () => {
    const another = { ...suggestion, why: "Another reason." };
    expect(takenOver(another, [reads])).toBe(false);
    const moved = { ...suggestion, question: "close" };
    expect(takenOver(moved, [reads])).toBe(false);
    const wordless = entryOf({ ...TWICE, ...text, bounds: "" });
    expect(takenOver({ ...suggestion, why: "" }, [wordless])).toBe(false);
  });

  it("is known by what it says about its end", () => {
    const went = (why: string, links = ["replaces one"]) =>
      wentIntoRule(deleted(why, links));
    expect(went(takeOver("one"))).toBe(true);
    expect(went(takeOver("another"))).toBe(false);
    expect(went("too long")).toBe(false);
    expect(went(takeOver("one"), [])).toBe(false);
  });
});

describe("a suggestion that you rejected", () => {
  const AGENT = ["agent 2026-12-26"];

  it("is known by what it says about its end, with a reason or without", () => {
    expect(wasRejected(deleted(rejection("we never do this"), AGENT))).toBe(
      true
    );
    expect(wasRejected(deleted(rejection(" "), AGENT))).toBe(true);
    expect(wasRejected(deleted("too long", AGENT))).toBe(false);
  });

  it("is never a rule of yours, whatever you wrote when you deleted it", () => {
    const yours = ["operator 2026-10-17"];
    expect(wasRejected(deleted("rejected: too strict", yours))).toBe(false);
  });

  it("keeps your reason on one line", () => {
    const text = rejection("we never\ndo this");
    expect(text).toBe("rejected: we never do this");
    expect(rejectedBecause(text)).toBe("we never do this");
    expect(rejectedBecause(rejection(""))).toBe("");
  });
});
