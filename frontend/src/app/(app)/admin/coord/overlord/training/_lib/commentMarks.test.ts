import { describe, expect, it } from "vitest";
import {
  activityOf,
  minutesAgo,
  NOW,
  ruleUse,
} from "../../__fixtures__/activity";
import { PROOF } from "../../_rules/__fixtures__/documents";
import type { Entry } from "../../_rules/_lib/ruleModel";
import {
  comment,
  DELETED,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../../_rules/__fixtures__/comments";
import { marksOf, whoActs, type Known } from "./commentMarks";

const NOTHING: Known = {
  unsaved: new Set(),
  notRead: new Set(),
  titleOnly: new Set(),
  overruled: [],
  activity: null,
};
/** All of it is true of `entry`. */
const everything = ({ id }: Entry): Known => ({
  unsaved: new Set([id]),
  notRead: new Set([id]),
  titleOnly: new Set([id]),
  overruled: [
    {
      id: "decision",
      rule: PROOF.clause_id,
      comment: id,
      at: minutesAgo(1700),
    },
  ],
  activity: activityOf([], { comments_used: { [id]: ruleUse() } }),
});
const marks = (entry: Entry, known: Known = NOTHING) =>
  marksOf(entry, known, NOW).map(({ text }) => text);
const means = (entry: Entry, known: Partial<Known>) =>
  marksOf(entry, { ...NOTHING, ...known }, NOW).map((mark) => mark.means);

describe("the marks of a comment", () => {
  it("are none where there is nothing to say", () => {
    expect(marks(RED_TESTS)).toEqual([]);
    expect(marks(NO_WORDS)).toEqual([]);
  });

  it("start with the most important one", () => {
    const said = comment(RESTART.id, "2026-12-03", {
      bounds: 'The operator, 2027-01-03: "again"',
    });
    expect(marks(said, everything(said))).toEqual([
      "not saved yet",
      "not read yet",
      "disagrees with a rule",
      "used 3 times",
      "read only as a title",
      "you added on 3 January",
    ]);
  });

  it("ask you about a suggested one, and nothing else", () => {
    expect(marks(NOT_YOURS, everything(NOT_YOURS))).toEqual([
      "not saved yet",
      "is this right?",
    ]);
  });

  it("say when a deleted one was deleted", () => {
    expect(marks(DELETED, everything(DELETED))).toEqual([
      "not saved yet",
      "deleted on 20 December",
    ]);
    expect(marks({ ...DELETED, changed: null })).toEqual(["deleted"]);
  });

  it("say how often it was found wrong, rather than how often it was used", () => {
    const comments_used = {
      [RED_TESTS.id]: ruleUse({
        wrong: 1,
        wrong_ones: [{ id: "one", session: null }],
      }),
    };
    const activity = activityOf([], { comments_used });
    expect(marks(RED_TESTS, { ...NOTHING, activity })).toEqual([
      "1 found wrong since",
    ]);
  });
});

describe("what a mark means", () => {
  const changed = { date: "2027-01-03", by: "the operator", text: "why" };
  const unread = { notRead: new Set([RED_TESTS.id, NO_WORDS.id]) };
  const titleOnly = new Set([RED_TESTS.id, NO_WORDS.id]);

  it("is that no run read it, or none since it was changed", () => {
    expect(means(RED_TESTS, unread)).toEqual([
      "No run has read it yet. The next one does.",
    ]);
    expect(means({ ...RED_TESTS, changed }, unread)).toEqual([
      "No run has read it since it was changed. The next one does.",
    ]);
  });

  it("promises no reading where the next run reads only the title", () => {
    expect(means(RED_TESTS, { ...unread, titleOnly })).toEqual([
      "No run has read it yet.",
      "Runs read only its title: your newer comments fill the space they have.",
    ]);
  });

  it("names no newer comment for one without words of yours", () => {
    expect(means(NO_WORDS, { titleOnly })).toEqual([
      "Runs read only its title: comments with words of yours come first, and fill the space they have.",
    ]);
  });
});

it("is you who acts on a question to you, and nobody else ever", () => {
  expect(whoActs(NOT_YOURS)).toBe("waiting");
  expect([RED_TESTS, NO_WORDS, DELETED].map(whoActs)).toEqual([
    "none",
    "none",
    "none",
  ]);
});
