import { describe, expect, it } from "vitest";
import { activityOf, NOW, ruleUse } from "../../__fixtures__/activity";
import {
  entry,
  ONCE,
  PROOF,
  TAB_CLOSES,
  TWICE,
} from "../../_rules/__fixtures__/documents";
import { entryOf } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { rejection, takeOver } from "../../_rules/_lib/suggestions";
import { carriedOut, leaveQuestion, markOf, sourceWords } from "./ruleWords";
import type { Known } from "./ruleWords";

const heldBy = (...links: string[]) => entry("rule", { links });
const PROGRAM = ["enforced-by:runner", "change-by:program"];
const CHECKED = ["enforced-by:runner", "change-by:tighter-only"];
const YOURS = "operator 2026-10-17";

describe("markOf", () => {
  const mark = (rule: Entry, over: Partial<Known> = {}) =>
    markOf(rule, {
      entries: [],
      activity: null,
      overruled: false,
      notRead: false,
      now: NOW,
      ...over,
    });
  const used = (wrong: number) =>
    activityOf([], { rules_used: { rule: ruleUse({ decided: 41, wrong }) } });

  it("says the one thing of a rule that matters most", () => {
    const asked = entry("rule", {
      bounds: "Asked 2027-01-02: wait longer",
      links: [...PROGRAM, YOURS],
    });
    const all = { activity: used(2), overruled: true, notRead: true };
    expect(mark(asked, all)).toBe("change asked for");
    const rule = heldBy(...PROGRAM, YOURS);
    expect(mark(rule, all)).toBe("your comment overrules it");
    expect(mark(rule, { ...all, overruled: false })).toBe(
      "2 found wrong since"
    );
    expect(mark(rule, { activity: used(0), notRead: true })).toBe(
      "not in use yet"
    );
    const gaps = { ...used(0), complete: false };
    expect(mark(rule, { activity: gaps, notRead: true })).toBe(
      "perhaps not in use yet"
    );
    expect(mark(rule, { activity: used(0) })).toBe("built into the runner");
    expect(mark(heldBy(...CHECKED, YOURS), { activity: used(0) })).toBe(
      "the runner checks it too"
    );
    expect(mark(heldBy(YOURS), { activity: used(0) })).toBe("used 41 times");
  });

  it("says of every other rule whose idea it was", () => {
    expect(mark(heldBy(YOURS))).toBe("from your words");
    expect(mark(heldBy("agent 2026-12-24"))).toBe("added by an agent");
    expect(mark(heldBy("question:finished"))).toBe("from the commands");
  });

  it("speaks of several programs as several", () => {
    const both = ["enforced-by:script", "enforced-by:coord"];
    expect(mark(heldBy(...both, "change-by:tighter-only"))).toBe(
      "coord and a script check it too"
    );
  });

  it("says what a suggestion would do", () => {
    const suggestion = entryOf(ONCE);
    const { trigger, action, bounds } = ONCE;
    const same = entryOf({ ...TWICE, trigger, action, bounds });
    expect(mark(suggestion, { entries: [entryOf(TWICE)] })).toBe(
      "would replace a rule"
    );
    expect(mark(suggestion)).toBe("would be a new rule");
    expect(mark(suggestion, { entries: [same] })).toBe("taken over already");
    const waits = entryOf({ ...ONCE, links: ["pr qontinui/qontinui-web#42"] });
    expect(mark(waits)).toBe("waits for a pull request");
  });

  it("says when and how an entry ended", () => {
    const ended = (why: string, links: string[] = [], entries: Entry[] = []) =>
      mark(
        entry("rule", {
          status: "retired",
          bounds: `Changed 2027-01-02 by the operator: ${why}`,
          links,
        }),
        { entries }
      );
    expect(ended("too long")).toBe("deleted on 2 January");
    expect(ended(rejection(""), ["agent 2026-12-26"])).toBe(
      "rejected on 2 January"
    );
    const into = takeOver(TWICE.clause_id);
    const replaces = [`replaces ${TWICE.clause_id}`];
    expect(ended(into, replaces, [entryOf(TWICE)])).toBe(
      "used on 2 January in “It writes at most twice about the same thing”"
    );
    expect(ended(into, replaces)).toBe("used on 2 January in a rule");
    expect(mark(entry("rule", { status: "retired" }))).toBe("deleted");
  });
});

describe("sourceWords", () => {
  it("says whose idea a rule was, and for an agent's also when", () => {
    const words = (...links: string[]) => sourceWords(heldBy(...links), NOW);
    expect(words("agent 2026-12-26")).toBe("Added by an agent on 26 December.");
    expect(words(YOURS)).toBe("From your words.");
    expect(words()).toBe("From the commands.");
  });
});

describe("carriedOut", () => {
  const UPDATE =
    " A change of the runner reaches a computer with its next runner update.";

  it("says who carries the rule out, and what a new text does", () => {
    expect(carriedOut(entryOf(TWICE))).toBe("Every run is told to follow it.");
    expect(carriedOut(entryOf(TAB_CLOSES))).toBe(
      `Built into the runner. A new text changes nothing until the runner changes.${UPDATE}`
    );
    expect(carriedOut(entryOf(PROOF))).toBe(
      `Every run is told to follow it, and the runner also checks it: a new text can only make it stricter.${UPDATE}`
    );
  });

  it("speaks of several programs as several", () => {
    const both = ["enforced-by:script", "enforced-by:coord"];
    expect(carriedOut(heldBy(...both, "change-by:program"))).toBe(
      "Built into coord and a script. A new text changes nothing until they change."
    );
    expect(carriedOut(heldBy(...both, "change-by:tighter-only"))).toBe(
      "Every run is told to follow it, and coord and a script also check it: a new text can only make it stricter."
    );
    expect(carriedOut(heldBy("enforced-by:script", "change-by:program"))).toBe(
      "Built into a script. A new text changes nothing until the script changes."
    );
  });
});

describe("leaveQuestion", () => {
  it("names every rule whose text would be lost", () => {
    expect(leaveQuestion(["It waits an hour"])).toBe(
      "What you wrote for “It waits an hour” is not saved yet. Leave the page and lose it?"
    );
    expect(leaveQuestion(["One", "Two", null])).toBe(
      "What you wrote for “One”, “Two” and a new rule is not saved yet. Leave the page and lose it?"
    );
  });
});
