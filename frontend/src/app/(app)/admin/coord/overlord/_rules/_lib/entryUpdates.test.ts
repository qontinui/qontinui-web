import { describe, expect, it } from "vitest";
import {
  entry,
  ONCE,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
  TWICE,
} from "../__fixtures__/documents";
import {
  requestUpdate,
  stateUpdate,
  updateFor,
  withWords,
} from "./entryUpdates";
import { draftOf, entryOf } from "./ruleModel";
import type { Draft } from "./ruleModel";
import { boundsOf } from "./storedText";

const NOTE = { date: "2027-01-05", by: "the operator", reason: "too strict" };
const CHANGED = "Changed 2027-01-05 by the operator: too strict";
const SESSION = "11111111-2222-4333-8444-555555555555";
const proof = entryOf(PROOF);

describe("what a change sends", () => {
  it("sends nothing for a form nobody changed", () => {
    for (const row of [PROOF, TAB_CLOSES, TWICE, ONCE, RESTART_LEFT]) {
      const same = entryOf(row);
      expect(boundsOf(same)).toBe(row.bounds);
      expect(updateFor(same, draftOf(same), NOTE)).toEqual({});
    }
  });

  it("sends only what changed, and writes down the change", () => {
    const update = updateFor(
      proof,
      { ...draftOf(proof), title: "Every item needs proof" },
      NOTE
    );
    expect(update).toEqual({
      trigger:
        "Every item needs proof\nThe overlord judges a session that stopped.",
      bounds: `${PROOF.bounds}\n${CHANGED}`,
    });
  });

  it("keeps one line about changes: the last one", () => {
    const changed = entry("x", {
      bounds: "Why: a\nChanged 2027-01-01 by C: b",
    });
    const { bounds } = updateFor(
      changed,
      { ...draftOf(changed), why: "c" },
      { ...NOTE, reason: "" }
    );
    expect(bounds).toBe(
      "Why: c\nChanged 2027-01-05 by the operator: no reason given"
    );
  });

  it("sends every part of a rule that a form can change", () => {
    const draft: Draft = {
      title: "a",
      when: "b",
      then: "c",
      except: ["d", " "],
      why: "e",
      question: "close",
    };
    expect(updateFor(proof, draft, NOTE)).toEqual({
      trigger: "a\nb",
      action: "c",
      anti_triggers: ["d"],
      bounds: [
        "Why: e",
        'The operator, 2026-10-17: "never call it done without proof"',
        "Built in: The runner checks the proof too.",
        CHANGED,
      ].join("\n"),
      links: [
        "operator 2026-10-17",
        "enforced-by:runner",
        "change-by:tighter-only",
        "question:close",
      ],
    });
  });

  it("lets a rule of one sentence say in its title what is done", () => {
    const closes = entryOf(TAB_CLOSES);
    expect(
      updateFor(closes, { ...draftOf(closes), title: "It closes" }, NOTE)
    ).toMatchObject({ trigger: "It closes", action: "It closes" });
  });

  it("changes the kind of a comment and its rules, and leaves them when the form has none", () => {
    const comment = entryOf(RESTART_LEFT);
    expect(
      updateFor(
        comment,
        { ...draftOf(comment), kind: "finished", rules: ["a", "b"] },
        NOTE
      )
    ).toMatchObject({
      links: [
        "operator 2026-12-03",
        "session one",
        "decision two",
        "kind:finished",
      ],
      depends_on: ["a", "b"],
    });
    const { title, when, then, except, why, question } = draftOf(comment);
    expect(
      updateFor(comment, { title, when, then, except, why, question }, NOTE)
    ).toEqual({});
  });

  it("keeps a reason on one line, where a second one would be read as the rule's own", () => {
    const draft = { ...draftOf(proof), why: "" };
    const note = { ...NOTE, reason: "too\nstrict" };
    expect(updateFor(proof, draft, note).bounds?.split("\n").at(-1)).toBe(
      CHANGED
    );
  });

  it("sends the operator's words although nothing else changed, and never the same twice", () => {
    const words = withWords(proof.words, [
      { date: "2027-01-05", text: "not even then" },
    ]);
    const { bounds } = updateFor(proof, draftOf(proof), NOTE, words);
    expect(bounds?.split("\n").slice(1, 3)).toEqual([
      'The operator, 2027-01-05: "not even then"',
      'The operator, 2026-10-17: "never call it done without proof"',
    ]);
    const then = entry("x", { ...PROOF, bounds });
    expect(updateFor(then, draftOf(then), NOTE, words)).toEqual({});
  });

  it("puts an entry in force, makes it a suggestion or deletes it", () => {
    for (const status of ["active", "proposed", "retired"] as const) {
      expect(stateUpdate(proof, status, NOTE)).toEqual({
        status,
        bounds: `${PROOF.bounds}\n${CHANGED}`,
      });
    }
    const words = [{ date: "2027-01-05", text: "never again" }];
    expect(stateUpdate(proof, "retired", NOTE, words).bounds).toContain(
      'The operator, 2027-01-05: "never again"'
    );
  });

  it("writes a request into the rule, and takes it out again", () => {
    const request = {
      date: "2027-01-05",
      session: SESSION,
      text: "close\nsooner",
    };
    const { bounds } = requestUpdate(proof, request);
    expect(bounds).toBe(
      `${PROOF.bounds}\nAsked 2027-01-05, session ${SESSION}: close sooner`
    );
    expect(requestUpdate(entry("x", { bounds }), null)).toEqual({
      bounds: PROOF.bounds,
    });
  });
});

describe("the operator's words", () => {
  const said = (text: string, date = "2026-12-28") => ({ date, text });

  it("stand with the earlier ones, the new ones first", () => {
    expect(withWords([said("a")], [said("b"), said("c")])).toEqual([
      said("b"),
      said("c"),
      said("a"),
    ]);
  });

  it("stand there once, also when they were typed on other lines", () => {
    const again = said("No, it waits.\nAsk  once.", "2027-01-05");
    expect(withWords([said("No, it waits. Ask once.")], [again])).toEqual([
      again,
    ]);
  });
});
