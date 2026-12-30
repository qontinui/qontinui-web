import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findFirst, type ElementQuery } from "@qontinui/ui-bridge-auto";
import {
  checkQuery,
  QUERY_KEYS,
  RAW_ELEMENT_KEYS,
  specQueryProblems,
} from "./criterion-keys";

const RECT = { x: 10, y: 10, width: 20, height: 10 };

/** A registered element that every `match` query below matches. */
function subject() {
  const parent = document.createElement("section");
  parent.setAttribute("aria-label", "Panel");
  const element = document.createElement("button");
  element.textContent = "Save changes";
  element.setAttribute("aria-label", "Save");
  element.setAttribute("aria-selected", "true");
  element.setAttribute("aria-expanded", "true");
  element.setAttribute("aria-pressed", "true");
  element.setAttribute("data-purpose", "submit");
  element.setAttribute("data-semantic-type", "action");
  element.setAttribute("data-aliases", "store, keep");
  const child = document.createElement("span");
  child.setAttribute("role", "img");
  element.append(child);
  parent.append(element);
  return {
    id: "save",
    type: "button",
    label: "Save",
    element,
    getState: () => ({
      visible: true,
      enabled: true,
      checked: true,
      focused: true,
      textContent: "Save changes",
      rect: RECT,
      computedStyles: { color: "red" },
    }),
  };
}

function matches(query: unknown): boolean {
  const elements = [subject()] as unknown as Parameters<typeof findFirst>[0];
  return findFirst(elements, query as ElementQuery).match !== null;
}

type FilterKey = {
  [K in keyof typeof QUERY_KEYS]: (typeof QUERY_KEYS)[K] extends "filters"
    ? K
    : never;
}[keyof typeof QUERY_KEYS];

const FAR = { x: 500, y: 500, width: 5, height: 5 };

/**
 * One value that matches the subject and one that does not, per filtering key.
 * The type makes this list complete. `textPattern` has no JSON spelling.
 */
const CASES: Record<
  Exclude<FilterKey, "textPattern">,
  { match: unknown; miss: unknown }
> = {
  id: { match: "save", miss: "other" },
  role: { match: "button", miss: "tab" },
  tagName: { match: "button", miss: "a" },
  text: { match: "Save changes", miss: "Save" },
  textContains: { match: "changes", miss: "discard" },
  ariaLabel: { match: "Save", miss: "Discard" },
  ariaSelected: { match: true, miss: false },
  ariaExpanded: { match: true, miss: false },
  ariaPressed: { match: true, miss: false },
  attributes: {
    match: { "data-purpose": "submit" },
    miss: { "data-purpose": "reset" },
  },
  visible: { match: true, miss: false },
  enabled: { match: true, miss: false },
  checked: { match: true, miss: false },
  focused: { match: true, miss: false },
  within: { match: { x: 0, y: 0, width: 100, height: 100 }, miss: FAR },
  parent: { match: { tagName: "section" }, miss: { tagName: "form" } },
  ancestor: { match: { tagName: "section" }, miss: { tagName: "form" } },
  hasChild: { match: { role: "img" }, miss: { role: "link" } },
  style: { match: { color: "red" }, miss: { color: "blue" } },
  and: { match: [{ id: "save" }], miss: [{ id: "save" }, { id: "other" }] },
  or: { match: [{ id: "other" }, { id: "save" }], miss: [{ id: "other" }] },
  not: { match: { id: "other" }, miss: { id: "save" } },
  fuzzyText: { match: "Save changes", miss: "zzzz qqqq" },
  purpose: { match: "submit", miss: "reset" },
  semanticType: { match: "action", miss: "input" },
  alias: { match: "store", miss: "drop" },
  near: {
    match: { query: { id: "save" }, maxDistance: 5 },
    miss: { query: { id: "other" }, maxDistance: 5 },
  },
};

describe("the matcher reads every key this module accepts", () => {
  it.each(Object.entries(CASES))("%s", (key, { match, miss }) => {
    expect(matches({ [key]: match })).toBe(true);
    expect(matches({ [key]: miss })).toBe(false);
    expect(checkQuery({ [key]: match }, "q")).toEqual([]);
  });

  const RAW_CASES: Record<(typeof RAW_ELEMENT_KEYS)[number], unknown> = {
    tagName: "form",
    role: "dialog",
    text: "Other",
    textContains: "other",
    ariaLabel: "Other",
    attributes: { "aria-label": "Other" },
  };
  it.each(Object.entries(RAW_CASES))("parent.%s", (key, miss) => {
    expect(matches({ parent: { [key]: miss } })).toBe(false);
    expect(checkQuery({ parent: { [key]: miss } }, "q")).toEqual([]);
  });
});

describe("the matcher ignores what this module refuses", () => {
  // If one of these starts to filter, the package reads it now: accept it.
  it.each([
    { text_contains: "nowhere" },
    { accessibleName: "nowhere" },
    { visibilityRatio: { minRatio: 1 } },
    { _compiledIndex: "nowhere" },
    { fuzzyThreshold: 1 },
    { parent: { id: "nowhere" } },
    { parent: { text: "" } },
    { textContains: "" },
    { attributes: {} },
    { style: {} },
    { and: [{ near: { query: { id: "nowhere" } } }] },
    {},
  ])("%j", (query) => {
    expect(matches(query)).toBe(true);
    expect(checkQuery(query, "q")).toHaveLength(1);
  });
});

describe("checkQuery", () => {
  it.each([
    [
      { role: "tab", text_contains: "x" },
      /"text_contains" \(use "textContains"\)/,
    ],
    [{ accessibleName: "x" }, /"accessibleName" \(use "ariaLabel"\)/],
    [{ constructor: "x" }, /does not read "constructor"$/],
    [{ not: { text_contains: "x" } }, /^q\.not: .*"text_contains"/],
    [{ or: [{ id: "a" }, { text_contains: "x" }] }, /^q\.or\[1\]: /],
    [{ near: { query: { text_contains: "x" } } }, /^q\.near\.query: /],
    [{ ancestor: { id: "x" } }, /^q\.ancestor: .*"id" on a parent/],
    [{ hasChild: {} }, /^q\.hasChild: empty/],
    [{ and: [] }, /^q\.and: not a list/],
    [null, /^q: not an element query$/],
  ])("refuses %j", (query, message) => {
    expect(checkQuery(query, "q")).toEqual([expect.stringMatching(message)]);
  });

  it("accepts a modifier beside the key it tunes", () => {
    expect(checkQuery({ fuzzyText: "a", fuzzyThreshold: 0.9 }, "q")).toEqual(
      []
    );
  });

  it("does not look inside the free-form maps", () => {
    expect(
      checkQuery({ attributes: { text_contains: "x" }, style: { a: "b" } }, "q")
    ).toEqual([]);
  });
});

describe("specQueryProblems", () => {
  const bad = { text_contains: "x" };

  it("finds a bad query everywhere the run hands one to the matcher", () => {
    const problems = specQueryProblems({
      id: "p",
      states: [
        {
          id: "s",
          assertions: [{ id: "a", target: { criteria: bad } }],
          excludedElements: [bad],
          conditions: [{ element: bad, property: "visible", expected: true }],
        },
      ],
      transitions: [
        {
          id: "t",
          actions: [
            {
              type: "click",
              target: bad,
              waitAfter: { type: "element", query: bad },
            },
          ],
        },
      ],
      metadata: { settleUntilPresent: [bad] },
    });
    expect(problems.map((p) => p.split(": ")[0])).toEqual([
      "state s assertion a target.criteria",
      "state s excludedElements[0]",
      "state s conditions[0].element",
      "transition t actions[0].target",
      "transition t actions[0].waitAfter.query",
      "metadata.settleUntilPresent[0]",
    ]);
  });

  function waitProblems(waitAfter: unknown): string[] {
    const target = { id: "a" };
    return specQueryProblems({
      transitions: [{ id: "t", actions: [{ target, waitAfter }] }],
    });
  }

  it.each(["element", "vanish", "change", "stable"])(
    "refuses a %s wait with no query",
    (type) => {
      expect(waitProblems({ type, querry: { id: "b" } })).toEqual([
        expect.stringMatching(/waits for nothing$/),
      ]);
    }
  );

  it("refuses a wait type the runtime drops", () => {
    expect(waitProblems({ type: "state" })).toHaveLength(1);
  });

  it("accepts a timed or idle wait, or none", () => {
    expect(waitProblems({ type: "idle" })).toEqual([]);
    expect(waitProblems({ type: "time", ms: 5 })).toEqual([]);
    expect(waitProblems(undefined)).toEqual([]);
  });

  it("finds nothing in any committed spec", () => {
    const root = join(__dirname, "../../specs/pages");
    const files = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name, "state-machine.derived.json"));
    const problems: string[] = [];
    let read = 0;
    for (const file of files) {
      let text: string;
      try {
        text = readFileSync(file, "utf-8");
      } catch {
        continue; // a page directory with no derived spec
      }
      read++;
      for (const p of specQueryProblems(JSON.parse(text))) {
        problems.push(`${file.slice(root.length + 1)}: ${p}`);
      }
    }
    expect(read).toBeGreaterThan(50);
    expect(problems).toEqual([]);
  });
});
