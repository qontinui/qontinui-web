import { describe, expect, it } from "vitest";
import {
  clause,
  compile,
  entry,
  ONCE,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
  TWICE,
} from "../__fixtures__/documents";
import {
  entriesOf,
  entryOf,
  newComment,
  newId,
  newRule,
  stateOf,
} from "./ruleModel";
import type { Draft, NewComment } from "./ruleModel";

const proof = entryOf(PROOF);

describe("from a row to an entry", () => {
  it("reads a rule out of the fields coord has", () => {
    expect(entryOf(PROOF)).toEqual({
      id: "finished-only-with-proof",
      title: "A session is finished only when every item has proof",
      when: "The overlord judges a session that stopped.",
      then: "It checks each item against its proof.\nAn item without proof is work left.",
      except: ["A session that only answered a question needs no proof."],
      why: "A wrong finish loses work.",
      words: [{ date: "2026-10-17", text: "never call it done without proof" }],
      builtIn: "The runner checks the proof too.",
      changed: null,
      request: null,
      state: "in_force",
      question: "finished",
      kind: null,
      heldBy: ["runner"],
      reach: "tighter_only",
      replaces: null,
      waitsFor: null,
      rules: [],
      sessions: [],
      decisions: [],
      session: null,
      decision: null,
      notes: [],
      origin: { by: "the operator", on: "2026-10-17" },
      date: "2026-10-17",
      typedAt: "",
      fromOperator: true,
      position: 0,
      editable: true,
      clause: PROOF,
    });
  });

  it("reads a comment: what it says, its case and the rules it belongs to", () => {
    expect(entryOf(RESTART_LEFT)).toMatchObject({
      title: "Only a restart was left",
      when: "It answered “work left”.",
      then: "The right answer was “needs the operator”. Ask once.",
      words: [{ date: "2026-12-03", text: "this one waits for me" }],
      kind: "needs-operator",
      rules: ["finished-only-with-proof"],
      session: "one",
      decision: "two",
      date: "2026-12-03",
      fromOperator: true,
    });
  });

  it("knows every session and every decision a comment is about", () => {
    const links = ["session one", "session two", "decision 3", "decision 4"];
    expect(entry("x", { links })).toMatchObject({
      sessions: ["one", "two"],
      decisions: ["3", "4"],
      session: "one",
      decision: "3",
    });
  });

  it("reads what a new text does to a rule, and the rule a suggestion replaces", () => {
    expect(entryOf(TAB_CLOSES).reach).toBe("program");
    expect(entryOf(TWICE)).toMatchObject({
      reach: "text",
      fromOperator: false,
    });
    expect(entryOf(ONCE)).toMatchObject({
      state: "suggested",
      replaces: "write-at-most-twice",
    });
  });

  it("says nothing twice: an action that repeats the title is left out", () => {
    expect(entryOf(TAB_CLOSES).then).toBe("");
  });

  it("leaves out links it does not know", () => {
    expect(
      entry("x", { links: ["kind:odd", "enforced-by:cat", "change-by:magic"] })
    ).toMatchObject({ kind: null, heldBy: [], reach: "text", question: null });
  });

  it("reads when the words of a comment were typed in a chat", () => {
    const links = [
      "operator 2026-12-01",
      "said 2026-12-01T17:00:30.000Z line 12",
    ];
    expect(entry("x", { links }).typedAt).toBe("2026-12-01T17:00:30.000Z");
  });

  it("reads what it was taken from, and the pull request a suggestion waits for", () => {
    const links = ["finding one", "finding two", "pr made-up/program#12"];
    expect(entry("x", { links })).toMatchObject({
      notes: ["one", "two"],
      waitsFor: "made-up/program#12",
    });
  });

  it("says who wrote it first, and when, whatever was changed since", () => {
    const origin = (...links: string[]) =>
      entry("x", {
        bounds: "Changed 2027-01-04 by the operator: restored",
        links,
      }).origin;
    expect(origin("agent 2026-12-26")).toEqual({
      by: "an agent",
      on: "2026-12-26",
    });
    expect(origin("operator 2026-10-17")).toEqual({
      by: "the operator",
      on: "2026-10-17",
    });
    // The agent's suggestion for a rule that the operator gave.
    expect(origin("operator 2026-10-17", "agent 2026-12-26")?.by).toBe(
      "an agent"
    );
    expect(origin()).toBeNull();
  });

  it("calls an entry of an agent by its own date", () => {
    expect(entry("x", { links: ["agent 2026-10-14"] })).toMatchObject({
      date: "2026-10-14",
      fromOperator: false,
    });
  });

  it("calls an entry yours once you were the last to change it", () => {
    const changedBy = (who: string) =>
      entry("x", {
        bounds: `Changed 2027-01-04 by ${who}: shorter`,
        links: ["agent 2026-10-14"],
      }).fromOperator;
    expect(changedBy("the operator")).toBe(true);
    expect(changedBy("an agent")).toBe(false);
  });

  it("knows which rows a run follows", () => {
    expect(
      (["active", "confirmed", "proposed", "gap", "retired"] as const).map(
        stateOf
      )
    ).toEqual(["in_force", "in_force", "suggested", "suggested", "deleted"]);
  });

  it("puts the entries in the order of the document", () => {
    const rows = [clause("b", { position: 2 }), clause("a", { position: 1 })];
    expect(entriesOf(rows).map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("reads a row that coord stores as one block, and lets nobody change it", () => {
    const block = compile("", [PROOF]).split("\n\n").slice(1).join("\n\n");
    const row = clause("finished-only-with-proof", {
      status: "proposed",
      trigger: "",
      action: "",
      position: 7,
      body: block,
    });
    const read = entryOf(row);
    expect(read).toEqual({
      ...proof,
      position: 7,
      editable: false,
      clause: row,
    });
  });
});

describe("a new entry", () => {
  const draft: Draft = {
    title: "It waits for the operator's answer",
    when: "",
    then: "",
    except: [],
    why: "An answer is on its way.",
    question: "owes",
  };

  it("is a rule in force that the operator gave", () => {
    const created = newRule(draft, new Set(), "2027-01-05", null);
    expect(created).toEqual({
      clause_id: "it-waits-for-the-operators-answer",
      category: "overlord-rules",
      status: "active",
      tier: null,
      trigger: "It waits for the operator's answer",
      action: "It waits for the operator's answer",
      bounds: "Why: An answer is on its way.",
      escalate_if: "",
      anti_triggers: [],
      depends_on: [],
      links: ["operator 2027-01-05", "question:owes"],
    });
    expect(entryOf({ ...created, position: 0, source: null })).toMatchObject({
      ...draft,
      fromOperator: true,
      date: "2027-01-05",
    });
  });

  it("names the decision that no rule fitted", () => {
    const created = newRule(draft, new Set(), "2027-01-05", "one, two");
    expect(created.links).toEqual([
      "operator 2027-01-05",
      "decision one two",
      "question:owes",
    ]);
    const rule = entryOf({ ...created, position: 0, source: null });
    expect(rule.decisions).toEqual(["one two"]);
  });

  it("is a comment with the operator's words, word for word, on one line", () => {
    const comment: NewComment = {
      kind: "work-left",
      words: "two items,\nno proof",
      title: "“Build, test” was marked finished, but it still had work to do.",
      happened: "It was marked finished.",
      right: "The right answer was “work left”.",
      rules: ["finished-only-with-proof"],
      session: "one, two",
      decision: null,
    };
    const created = newComment(
      comment,
      new Set(),
      new Date("2027-01-05T10:30:00Z")
    );
    expect(created).toMatchObject({
      category: "overlord-examples",
      status: "active",
      bounds: 'The operator, 2027-01-05: "two items, no proof"',
      depends_on: ["finished-only-with-proof"],
      links: [
        "kind:work-left",
        "operator 2027-01-05",
        "said 2027-01-05T10:30:00.000Z",
        "session one two",
      ],
    });
  });

  it("gets an id from its first words, and never one that is taken", () => {
    expect(newId("Él cierra: the tab!", new Set())).toBe("el-cierra-the-tab");
    expect(newId("a b c d e f g h i j k", new Set())).toBe("a-b-c-d-e-f-g-h-i");
    expect(newId("A rule", new Set(["a-rule", "a-rule-2"]))).toBe("a-rule-3");
    expect(newId("???", new Set())).toBe("entry");
  });
});
