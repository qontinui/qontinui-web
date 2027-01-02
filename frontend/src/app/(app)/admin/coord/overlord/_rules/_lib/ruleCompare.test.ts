import { describe, expect, it } from "vitest";
import type { Clause } from "../../../prompt-documents/types";
import { clause, entry, ONCE, PROOF, TWICE } from "../__fixtures__/documents";
import {
  changesBetween,
  nearlySame,
  sameRow,
  saysTheSame,
} from "./ruleCompare";
import { entryOf } from "./ruleModel";

describe("changesBetween", () => {
  const active = entry("a");
  const suggested = entry("a", { status: "proposed" });
  const deleted = entry("a", { status: "retired" });
  const reworded = entry("a", { action: "something else" });

  it.each([
    ["a new rule", [], [active], "added", null, active],
    ["a new suggestion", [], [suggested], "suggested", null, suggested],
    ["a new text", [active], [reworded], "changed", active, reworded],
    ["a deleted rule", [active], [deleted], "deleted", active, deleted],
    ["a rule that is gone", [active], [], "deleted", active, null],
    ["a restored rule", [deleted], [active], "restored", deleted, active],
    [
      "a suggestion put in force",
      [suggested],
      [active],
      "put_in_force",
      suggested,
      active,
    ],
    [
      "a suggestion that you rejected and put back",
      [deleted],
      [suggested],
      "suggested_again",
      deleted,
      suggested,
    ],
    [
      "a rule that became a suggestion",
      [active],
      [suggested],
      "suggested_again",
      active,
      suggested,
    ],
  ])("finds %s", (_what, before, now, what, was, is) => {
    expect(changesBetween(before, now)).toEqual([
      { id: "a", what, before: was, now: is },
    ]);
  });

  it.each([
    ["the same text", [active], [active]],
    [
      "another note on who changed it",
      [active],
      [entry("a", { bounds: "Changed 2027-01-04 by an agent: clearer" })],
    ],
    [
      "a change that you only asked for",
      [active],
      [entry("a", { bounds: "Asked 2027-01-04: shorter" })],
    ],
    [
      "other spaces",
      [entry("a", { action: "one two" })],
      [entry("a", { action: "one\ntwo" })],
    ],
    [
      "a new text of a deleted rule",
      [deleted],
      [{ ...reworded, state: "deleted" as const }],
    ],
    [
      "another order of its programs",
      [entry("a", { links: ["enforced-by:runner", "enforced-by:script"] })],
      [entry("a", { links: ["enforced-by:script", "enforced-by:runner"] })],
    ],
    ["a deleted rule that was never there", [], [deleted]],
    ["a deleted rule that is gone", [deleted], []],
  ])("does not call this a change: %s", (_what, before, now) => {
    expect(changesBetween(before, now)).toEqual([]);
  });

  it.each<[string, Partial<Clause>]>([
    ["reason", { bounds: "Why: because" }],
    ["sentence of yours", { bounds: 'The operator, 2027-01-04: "because"' }],
    ["built-in part", { bounds: "Built in: because" }],
    ["heading", { links: ["question:close"] }],
    ["kind", { links: ["kind:general"] }],
    ["way in which it is carried out", { links: ["change-by:program"] }],
    ["program that checks it", { links: ["enforced-by:coord"] }],
    ["rule that it belongs to", { depends_on: ["b"] }],
  ])("calls another %s a change, too", (_what, fields) => {
    expect(changesBetween([active], [entry("a", fields)])).toMatchObject([
      { id: "a", what: "changed" },
    ]);
  });

  it("lists the changes in the order of the document, and last what is gone", () => {
    const before = [entry("gone"), entry("b"), entry("a")];
    const now = [entry("new"), entry("a"), entry("b", { trigger: "other" })];
    expect(changesBetween(before, now).map((c) => c.id)).toEqual([
      "new",
      "b",
      "gone",
    ]);
  });
});

describe("saysTheSame", () => {
  it("is true for a suggestion that the rule has taken over", () => {
    const rule = entryOf({
      ...TWICE,
      trigger: ONCE.trigger,
      action: ONCE.action,
    });
    expect(saysTheSame(entryOf(ONCE), rule)).toBe(true);
    expect(saysTheSame(entryOf(ONCE), entryOf(TWICE))).toBe(false);
  });
});

describe("sameRow", () => {
  it.each([
    ["status", { status: "retired" }],
    ["trigger", { trigger: "x" }],
    ["action", { action: "x" }],
    ["bounds", { bounds: "x" }],
    ["anti_triggers", { anti_triggers: [] }],
    ["depends_on", { depends_on: ["x"] }],
    ["links", { links: [] }],
    ["body", { body: "x" }],
  ] as const)("sees another %s", (_field, other) => {
    const row = structuredClone(PROOF);
    expect(sameRow(PROOF, row)).toBe(true);
    expect(sameRow(PROOF, { ...row, ...other } as typeof PROOF)).toBe(false);
  });

  it("does not see who changed it last: every write notes that anew", () => {
    const by = (who: string) => ({
      ...PROOF,
      bounds: `${PROOF.bounds}\nChanged 2027-01-04 by ${who}: shorter`,
    });
    expect(sameRow(by("the operator"), by("an agent"))).toBe(true);
    expect(sameRow(PROOF, by("an agent"))).toBe(true);
  });

  it("does not see another place in the document", () => {
    expect(sameRow(PROOF, { ...PROOF, position: 9 })).toBe(true);
    expect(sameRow(PROOF, { ...PROOF, body: null })).toBe(true);
  });
});

describe("nearlySame", () => {
  const sentences = {
    proof:
      "A session is finished only when every item it took on has its own proof",
    wait: "A wait counts as work left when nothing watches it",
    closing: "The tab of a finished session closes after ten quiet minutes",
    twice:
      "The overlord writes to a session at most twice about the same thing",
    night: "At night it writes to no session that waits for the operator",
  };
  const rules = Object.entries(sentences).map(([id, trigger]) =>
    entry(id, { trigger, action: trigger })
  );
  const ids = (text: string, except?: string) =>
    nearlySame(text, rules, except).map((r) => r.id);

  it("finds the rule that says it already", () => {
    expect(ids("A session is only finished if each item has proof")).toEqual([
      "proof",
    ]);
    expect(ids("Close the tab of finished sessions after ten minutes")).toEqual(
      ["closing"]
    );
    expect(ids("Write at most two times about the same thing")).toEqual([
      "twice",
    ]);
  });

  it("sees the same word in its other forms", () => {
    const rule = entry("judges", { trigger: "It judges closed tabs" });
    expect(nearlySame("Judge and close the tab", [rule])).toEqual([rule]);
  });

  it("finds none for another subject, or for a few words", () => {
    expect(ids("A red check is not always an error in the code")).toEqual([]);
    expect(ids("session finished")).toEqual([]);
    expect(ids("")).toEqual([]);
  });

  it("leaves out the rule being edited, and rules no run follows", () => {
    expect(ids(sentences.proof, "proof")).toEqual([]);
    const deleted = clause("old", {
      trigger: sentences.proof,
      status: "retired",
    });
    expect(nearlySame(sentences.proof, [entryOf(deleted)])).toEqual([]);
  });

  it("gives the closest first, and no more than asked for", () => {
    const copies = [
      entry("loose", {
        trigger: `${sentences.twice}, also after a day, a week or a month`,
      }),
      entry("same", { trigger: sentences.twice }),
    ];
    expect(nearlySame(sentences.twice, copies).map((r) => r.id)).toEqual([
      "same",
      "loose",
    ]);
    expect(nearlySame(sentences.twice, copies, null, 1)).toHaveLength(1);
  });
});
