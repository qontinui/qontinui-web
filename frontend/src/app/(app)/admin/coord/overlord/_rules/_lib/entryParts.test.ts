import { describe, expect, it } from "vitest";
import {
  entry,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
} from "../__fixtures__/documents";
import { comparedParts, entryParts, holders } from "./entryParts";
import type { ComparedPart, Part, Texts } from "./entryParts";
import {
  COMMENTS_DOCUMENT,
  draftOf,
  entryOf,
  RULES_DOCUMENT,
} from "./ruleModel";
import type { Words } from "./ruleModel";

const NOW = new Date("2027-01-05T12:00:00Z");
const plain = (parts: Part[]) =>
  parts.map(({ label, items }) => [
    label,
    ...items.map((item) => item.map((piece) => piece.text).join("")),
  ]);

describe("entryParts", () => {
  it("names the parts of a rule in the order a person reads them", () => {
    expect(plain(entryParts(RULES_DOCUMENT, entryOf(PROOF), NOW))).toEqual([
      ["When", "The overlord judges a session that stopped."],
      [
        "Then",
        "It checks each item against its proof.",
        "An item without proof is work left.",
      ],
      ["Except", "A session that only answered a question needs no proof."],
      ["Why", "A wrong finish loses work."],
      ["Your words", "“never call it done without proof” (17 October)"],
      ["Built in", "The runner checks the proof too."],
    ]);
  });

  it("calls the parts of a comment what they are", () => {
    expect(
      plain(entryParts(COMMENTS_DOCUMENT, entryOf(RESTART_LEFT), NOW))
    ).toEqual([
      ["What happened", "It answered “work left”."],
      ["What is right", "The right answer was “needs the operator”. Ask once."],
      ["Your words", "“this one waits for me” (3 December)"],
    ]);
  });

  it("shows no empty part", () => {
    expect(entryParts(RULES_DOCUMENT, entryOf(TAB_CLOSES), NOW)).toEqual([]);
  });

  it("gives words without a date as they are, and no empty quotes for none", () => {
    const rule = entryOf(TAB_CLOSES);
    const said = (...words: Words[]) =>
      plain(entryParts(RULES_DOCUMENT, { ...rule, words }, NOW));
    const chosen = { date: "2027-01-05", text: "" };
    expect(said({ date: "", text: "a" }, chosen)).toEqual([
      ["Your words", "“a”"],
    ]);
    expect(said(chosen)).toEqual([]);
  });
});

describe("holders", () => {
  it.each([
    [[], "a program"],
    [["runner"], "the runner"],
    [["script", "coord"], "coord and a script"],
    [["script", "coord", "runner"], "the runner, coord and a script"],
  ])("names every program that holds the rule: %s", (held, words) => {
    const links = held.map((holder) => `enforced-by:${holder}`);
    expect(holders(entry("rule", { links }))).toBe(words);
  });
});

describe("comparedParts", () => {
  const rule = entryOf(PROOF);
  const names = (id: string) => `“${id}”`;
  const compare = (now: Texts, before: Texts = rule) =>
    comparedParts(RULES_DOCUMENT, before, now, names, NOW);
  const changed = (parts: readonly ComparedPart[]) =>
    parts.filter((p) => p.changed).map((p) => p.label);
  const texts = (items: Part["items"]) =>
    items.map((item) => item.map((piece) => piece.text).join(""));

  it("marks what differs, and says which parts do", () => {
    const parts = compare({
      ...draftOf(rule),
      title: "A session is finished when every item has proof",
      then: "It checks each item.\nAn item without proof is work left.",
      except: [],
    });
    expect(parts.map((p) => p.label)).toEqual([
      "In one sentence",
      "When",
      "Then",
      "Except",
      "Why",
    ]);
    expect(changed(parts)).toEqual(["In one sentence", "Then", "Except"]);
    expect(parts[0]?.before).toEqual([
      [
        { text: "A session is finished ", mark: null },
        { text: "only", mark: "gone" },
        { text: " when every item has proof", mark: null },
      ],
    ]);
    const then = parts[2];
    expect(then?.before).toHaveLength(2);
    expect(then?.now.flat().filter((piece) => piece.mark)).toEqual([
      { text: "item.", mark: "new" },
    ]);
    expect(parts[3]).toMatchObject({ list: true, now: [] });
  });

  it("does not call other spaces a change, and leaves out what neither text has", () => {
    const short = entryOf(TAB_CLOSES);
    const parts = compare(
      { ...draftOf(short), title: `${short.title} ` },
      short
    );
    expect(parts.map((p) => p.label)).toEqual(["In one sentence"]);
    expect(changed(parts)).toEqual([]);
  });

  it("shows where it stands, its kind, its rules and your words when they differ", () => {
    const parts = compare({
      ...draftOf(rule),
      question: null,
      kind: "general",
      rules: ["one", "two"],
      words: [{ date: "", text: "ask me first" }, ...rule.words],
    });
    const last = parts.slice(-4);
    expect(last.map((p) => [p.label, texts(p.before), texts(p.now)])).toEqual([
      ["Heading", ["“finished”"], ["Not sorted yet"]],
      ["Kind", [], ["Not about one decision"]],
      ["Rules", [], ["“one”", "“two”"]],
      [
        "Your words",
        ["“never call it done without proof” (17 October)"],
        ["“ask me first”", "“never call it done without proof” (17 October)"],
      ],
    ]);
    expect(changed(last)).toHaveLength(4);
  });

  it("shows what is built in when a program does something else now", () => {
    const builtIn = "The runner asks for the proof too.";
    const parts = compare({ ...rule, builtIn });
    expect(changed(parts)).toEqual(["Built in"]);
    const last = parts[parts.length - 1];
    expect(last?.now.flat().filter((piece) => piece.mark)).toEqual([
      { text: "asks for", mark: "new" },
    ]);
  });

  it("shows who carries it out when that changed", () => {
    const said = (now: Partial<Texts>, before: Partial<Texts> = {}) => {
      const parts = compare({ ...rule, ...now }, { ...rule, ...before });
      return parts
        .filter((part) => part.changed)
        .map((part) => [part.label, ...texts(part.before), ...texts(part.now)]);
    };
    const all = ["runner", "coord", "script"] as const;
    expect(said({ reach: "program" }, { reach: "text", heldBy: [] })).toEqual([
      ["Carried out by", "every run", "the runner"],
    ]);
    expect(said({ heldBy: [...all] }, { heldBy: [] })).toEqual([
      [
        "Carried out by",
        "every run, and checked by a program",
        "every run, and checked by the runner, coord and a script",
      ],
    ]);
    expect(
      said({ reach: "text", heldBy: ["coord"] }, { reach: "text", heldBy: [] })
    ).toEqual([["Carried out by", "every run", "every run and coord"]]);
  });

  it("shows a kind that somebody took away", () => {
    const comment = entryOf(RESTART_LEFT);
    const [kind, ...others] = compare(
      { ...comment, kind: null },
      comment
    ).filter((part) => part.changed);
    expect(others).toEqual([]);
    expect(texts(kind?.before ?? [])).toEqual([
      "It needed a decision from you",
    ]);
    expect(kind?.now).toEqual([]);
  });

  it("takes what a form leaves out for unchanged", () => {
    const comment = entryOf(RESTART_LEFT);
    const { title, when, then, except, why, question } = draftOf(comment);
    const form = { title, when, then, except, why, question };
    expect(changed(compare(form, comment))).toEqual([]);
    expect(changed(compare(draftOf(rule)))).toEqual([]);
  });

  it("keeps the items of a list apart", () => {
    const parts = compare({ ...draftOf(rule), except: ["one", "another"] });
    const except = parts.find((p) => p.field === "except");
    expect(texts(except?.now ?? [])).toEqual(["one", "another"]);
  });
});
