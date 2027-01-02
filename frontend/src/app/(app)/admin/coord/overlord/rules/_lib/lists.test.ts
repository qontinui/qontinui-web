import { describe, expect, it } from "vitest";
import {
  entry,
  ONCE,
  PREAMBLE,
  PROOF,
  RULES,
  TAB_CLOSES,
  TWICE,
} from "../../_rules/__fixtures__/documents";
import { parseLayout } from "../../_rules/_lib/ruleLayout";
import { entryOf } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { rejection, takeOver } from "../../_rules/_lib/suggestions";
import {
  arrivalList,
  CHANGED,
  DELETED,
  entriesIn,
  listNames,
  listOf,
  listsOf,
  NO_RULE,
  openCases,
  questionFor,
  returnsAsSuggestion,
  SUGGESTED,
} from "./lists";

const LAYOUT = parseLayout(PREAMBLE);
const ENTRIES = RULES.map(entryOf);

function deleted(id: string, day: string, why: string, links: string[] = []) {
  return entry(id, {
    status: "retired",
    bounds: `Changed 2027-01-${day} by the operator: ${why}`,
    links,
  });
}
const ids = (entries: readonly Entry[]) => entries.map((e) => e.id);
const headingsOf = (
  entries: readonly Entry[],
  place?: Parameters<typeof listsOf>[2]
) =>
  listsOf(entries, LAYOUT, place).headings.map(({ key, questions }) => ({
    [key]: questions.flatMap(({ rules }) => ids(rules)),
  }));

describe("listsOf", () => {
  it("puts each rule under its heading, and one with an unknown question last", () => {
    expect(headingsOf(ENTRIES)).toEqual([
      { finished: [PROOF.clause_id] },
      { close: [TAB_CLOSES.clause_id] },
      { other: [TWICE.clause_id] },
    ]);
    expect(ids(listsOf(ENTRIES, LAYOUT).suggested)).toEqual([ONCE.clause_id]);
  });

  it("lists the deleted ones newest first, and what became of old suggestions", () => {
    const entries = [
      deleted("older", "02", "too long"),
      deleted("newer", "05", "no longer true"),
      deleted("went-in", "04", takeOver("one"), ["replaces one"]),
    ];
    expect(ids(listsOf(entries, LAYOUT).deleted)).toEqual([
      "newer",
      "went-in",
      "older",
    ]);
  });

  it("leaves a rule where it stood when you delete it there", () => {
    const gone = entry("gone", {
      status: "retired",
      links: ["question:close"],
    });
    const open = { heading: "close", rule: "gone" };
    expect(headingsOf([gone], open)).toEqual([{ close: ["gone"] }]);
    expect(headingsOf([gone], { heading: "close", rule: null })).toEqual([]);
    expect(headingsOf([gone], { heading: null, rule: "gone" })).toEqual([]);
    expect(headingsOf([gone], { heading: DELETED, rule: "gone" })).toEqual([]);
    expect(headingsOf([gone])).toEqual([]);
  });

  it("leaves a suggestion where it stood when you reject it there", () => {
    const gone = entry("gone", { status: "retired" });
    const open = { heading: SUGGESTED, rule: "gone" };
    expect(ids(listsOf([gone], LAYOUT, open).suggested)).toEqual(["gone"]);
    expect(headingsOf([gone], open)).toEqual([]);
  });
});

describe("entriesIn", () => {
  const lists = listsOf(
    [...ENTRIES, deleted("gone", "02", "too long")],
    LAYOUT
  );

  it("names the entries of one list, or of a heading and all that follow it", () => {
    expect(ids(entriesIn(lists, "close", false))).toEqual([
      TAB_CLOSES.clause_id,
    ]);
    expect(ids(entriesIn(lists, "close", true))).toEqual([
      TAB_CLOSES.clause_id,
      TWICE.clause_id,
    ]);
    expect(ids(entriesIn(lists, SUGGESTED, true))).toEqual([ONCE.clause_id]);
    expect(ids(entriesIn(lists, DELETED, true))).toEqual(["gone"]);
    expect(entriesIn(lists, CHANGED, true)).toEqual([]);
  });

  it("names every entry when no list is given", () => {
    expect(entriesIn(lists, null, true)).toHaveLength(RULES.length + 1);
  });
});

describe("arrivalList", () => {
  const judged = parseLayout(
    "## Headings\n### First\n- which: Which?\n### Judged\n- reads: Read?\n- verdicts: What do the answers mean?"
  );
  const headings = (...questions: string[]) =>
    listsOf(
      questions.map((q) => entry(q, { links: [`question:${q}`] })),
      judged
    ).headings;

  it("is the heading that says how a session is judged", () => {
    expect(arrivalList(headings("which", "verdicts"), judged)).toBe("reads");
  });

  it("is the first one when that heading has no rule", () => {
    expect(arrivalList(headings("which"), judged)).toBe("which");
    expect(arrivalList([], judged)).toBeNull();
  });
});

describe("questionFor", () => {
  it("is the first question of the open heading, whether it has a rule or not", () => {
    expect(questionFor("finished", LAYOUT)).toBe("finished");
    expect(questionFor("close", LAYOUT)).toBe("close");
  });

  it("is none where no heading of the page is open", () => {
    for (const list of [null, SUGGESTED, DELETED, "other"]) {
      expect(questionFor(list, LAYOUT)).toBeNull();
    }
  });
});

describe("listOf", () => {
  it("names the list in which an entry stands", () => {
    expect(ENTRIES.map((e) => listOf(e, LAYOUT))).toEqual([
      "finished",
      "close",
      "other",
      SUGGESTED,
    ]);
    expect(listOf(deleted("gone", "02", "too long"), LAYOUT)).toBe(DELETED);
  });
});

describe("listNames", () => {
  const { headings } = listsOf(ENTRIES, LAYOUT);
  const names = (
    toLookAt: Parameters<typeof listNames>[0],
    open: string | null = null
  ) =>
    listNames(toLookAt, headings, open).map(({ key, count }) => [key, count]);

  it("starts with what needs a look, counted, and ends with the deleted ones", () => {
    expect(names({ changed: 4, suggested: 1, noRule: 2 })).toEqual([
      [CHANGED, 4],
      [SUGGESTED, 1],
      [NO_RULE, 2],
      ["finished", null],
      ["close", null],
      ["other", null],
      [DELETED, null],
    ]);
  });

  it("leaves out what has nothing to look at, unless it is open", () => {
    const nothing = { changed: 0, suggested: 0, noRule: 0 };
    expect(names(nothing)[0]).toEqual(["finished", null]);
    expect(names(nothing, SUGGESTED)[0]).toEqual([SUGGESTED, null]);
  });
});

describe("returnsAsSuggestion", () => {
  it("is so for what was a suggestion, and while the rule it replaces is in force", () => {
    const rule = entry("one");
    const why = (text: string, links: string[] = []) =>
      returnsAsSuggestion(deleted("gone", "02", text, links), [rule]);
    expect(why(rejection(""), ["agent 2026-12-26"])).toBe(true);
    expect(why(takeOver("gone-too"), ["replaces gone-too"])).toBe(true);
    expect(why("too long", ["replaces one"])).toBe(true);
    expect(why("too long")).toBe(false);
    expect(why("too long", ["replaces another"])).toBe(false);
  });
});

describe("openCases", () => {
  const noRule = (id: string) => ({
    id,
    session: { id: null, coord_id: null, title: null },
    at: "2027-01-03T10:00:00Z",
    missing: "A session waits for a person who left.",
  });
  const cases = [noRule("first"), noRule("second")];

  it("leaves out the decision that a rule was written for, in whatever words", () => {
    for (const status of ["active", "proposed", "retired"] as const) {
      const written = entry("left", { status, links: ["decision first"] });
      expect(openCases(cases, [written])).toEqual([cases[1]]);
    }
  });

  it("keeps a case that only reads like a rule", () => {
    const similar = entry("similar", {
      trigger: "It asks who took over\nA session waits for a person who left.",
    });
    expect(openCases(cases, [similar])).toEqual(cases);
  });
});
