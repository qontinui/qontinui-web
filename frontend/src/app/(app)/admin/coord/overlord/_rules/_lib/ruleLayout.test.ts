import { describe, expect, it } from "vitest";
import { entry, PREAMBLE, RULES } from "../__fixtures__/documents";
import { groupRules, limitsFor, parseLayout, questionText } from "./ruleLayout";
import type { HeadingGroup } from "./ruleLayout";
import { entriesOf } from "./ruleModel";

const layout = parseLayout(PREAMBLE);

const shape = (groups: HeadingGroup[]) =>
  groups.map(({ title, questions }) => [
    title,
    ...questions.map((q) => [q.question.text, ...q.rules.map((r) => r.id)]),
  ]);

describe("parseLayout", () => {
  it("reads the limits with who holds them, the questions in their order, and the words", () => {
    expect(layout).toEqual({
      limits: [
        {
          text: "A session with work left is never closed.",
          heldBy: "the runner, and coord",
          questions: ["finished", "close"],
        },
        {
          text: "Nothing is written to a session that works.",
          heldBy: "coord",
          questions: [],
        },
      ],
      headings: [
        {
          title: "How is a stopped session judged?",
          questions: [
            { slug: "finished", text: "When is a session finished?" },
            { slug: "owes", text: "What does a session still owe?" },
          ],
        },
        {
          title: "How does a finished session end?",
          questions: [{ slug: "close", text: "When does its tab close?" }],
        },
      ],
      words: [
        { word: "run", text: "one look at one session." },
        {
          word: "second look",
          text: "a run that was booked before: it reads what the first one wrote.",
        },
      ],
    });
  });

  it("takes only what stands under its own headings, and only whole lines of them", () => {
    const text = [
      "- a list of its own",
      "## Something else",
      "- another list",
      "### And a heading",
      "## Headings",
      "- before: no heading stands above it",
      "### First",
      "- a line without a question",
      "##  Words ",
      "text between two lists",
      "- one: that is explained",
      "a word: outside the list",
      "- a word that nobody explains",
    ].join("\n");
    expect(parseLayout(text)).toEqual({
      limits: [],
      headings: [{ title: "First", questions: [] }],
      words: [{ word: "one", text: "that is explained" }],
    });
    expect(parseLayout("")).toEqual({
      limits: [],
      headings: [],
      words: [],
    });
  });
});

describe("groupRules", () => {
  it("puts each rule under its question, and leaves out questions without one", () => {
    expect(shape(groupRules(entriesOf(RULES.slice(0, 2)), layout))).toEqual([
      [
        "How is a stopped session judged?",
        ["When is a session finished?", "finished-only-with-proof"],
      ],
      [
        "How does a finished session end?",
        ["When does its tab close?", "tab-closes-after-ten-minutes"],
      ],
    ]);
  });

  it("loses no rule: one with an unknown question, or with none, comes last", () => {
    const rules = [
      entry("unknown", { links: ["question:colour"] }),
      entry("none"),
      entry("known", { links: ["question:close"] }),
    ];
    expect(shape(groupRules(rules, layout))).toEqual([
      [
        "How does a finished session end?",
        ["When does its tab close?", "known"],
      ],
      ["Not sorted yet", ["Not sorted yet", "unknown", "none"]],
    ]);
    expect(shape(groupRules(rules, parseLayout("")))).toEqual([
      ["Not sorted yet", ["Not sorted yet", "unknown", "none", "known"]],
    ]);
  });
});

describe("questionText", () => {
  it("is the question in its own words, or its short name when none has it", () => {
    expect(questionText("close", layout)).toBe("When does its tab close?");
    expect(questionText("colour", layout)).toBe("colour");
  });
});

describe("limitsFor", () => {
  it("gives the limits of a question, and none for a rule without one", () => {
    expect(limitsFor("close", layout).map((l) => l.text)).toEqual([
      "A session with work left is never closed.",
    ]);
    expect(limitsFor("owes", layout)).toEqual([]);
    expect(limitsFor(null, layout)).toEqual([]);
  });
});
