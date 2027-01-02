import { describe, expect, it } from "vitest";
import { NOW, sessionId } from "../../__fixtures__/activity";
import { PROOF } from "../../_rules/__fixtures__/documents";
import { NOT_SAID } from "../../_rules/_lib/entryUpdates";
import { entryOf, type Entry } from "../../_rules/_lib/ruleModel";
import {
  comment,
  NO_WORDS,
  NOT_YOURS,
  RED_TESTS,
  RESTART,
} from "../../_rules/__fixtures__/comments";
import {
  asksAgain,
  placesOf,
  ruleName,
  whereFrom,
  withoutWords,
  withYourWords,
  wordsInRow,
} from "./commentFacts";

/** You said "No" to it. */
const DENIED: Entry = {
  ...NOT_YOURS,
  state: "deleted",
  changed: { date: "2027-01-04", by: "the operator", text: NOT_SAID },
};
/** You chose an answer on a page, and wrote nothing beside it. */
const CHOSEN = comment("chosen", "2026-12-20", {
  bounds: 'The operator, 2027-01-02: ""',
});

it("calls a rule by its title, and says when it is deleted", () => {
  const rule = entryOf(PROOF);
  expect(ruleName(rule.id, [rule])).toBe(
    "A session is finished only when every item has proof"
  );
  expect(ruleName(rule.id, [{ ...rule, state: "deleted" }])).toBe(
    "A session is finished only when every item has proof (deleted)"
  );
  expect(ruleName(rule.id, [])).toBe("finished-only-with-proof");
});

it("asks again only about a comment that you denied", () => {
  expect([DENIED, NOT_YOURS, RED_TESTS].map(asksAgain)).toEqual([
    true,
    false,
    false,
  ]);
});

describe("the words in a row", () => {
  it("are yours, or said to be what an agent noted", () => {
    expect(wordsInRow(RED_TESTS)).toBe("“red is never done”");
    const noted = "An agent noted “no pushes on Fridays”";
    expect(wordsInRow(NOT_YOURS)).toBe(noted);
    expect(wordsInRow(DENIED)).toBe(noted);
  });

  it("are not quoted as yours when an agent noted them", () => {
    expect(withYourWords(NOT_YOURS).words).toEqual([]);
    expect(withYourWords(DENIED).words).toEqual([]);
    expect(withYourWords(RED_TESTS)).toBe(RED_TESTS);
  });

  it("say why there are none", () => {
    expect(wordsInRow(NO_WORDS)).toBe("your words were not kept");
    expect(wordsInRow(CHOSEN)).toBe("you chose this on the page");
    expect(wordsInRow({ ...NOT_YOURS, words: [] })).toBe("");
  });
});

describe("a comment without words of yours", () => {
  it("says what it counts while it is in force", () => {
    expect(withoutWords(NO_WORDS, NOW)).toBe(
      "Your words were not kept. It only shows an example; a rule counts more."
    );
    expect(withoutWords({ ...NO_WORDS, state: "deleted" }, NOW)).toBe(
      "Your words were not kept."
    );
  });

  it("says when you chose it", () => {
    expect(withoutWords(CHOSEN, NOW)).toBe(
      "You chose this on the page on 2 January, and wrote nothing beside it."
    );
  });

  it("says nothing where there are words, yours or noted", () => {
    expect(
      [RED_TESTS, NOT_YOURS, DENIED].map((one) => withoutWords(one, NOW))
    ).toEqual([null, null, null]);
  });
});

it("says who wrote down what waits for your yes or no", () => {
  expect(whereFrom(NOT_YOURS, NOW)).toBe(
    "An agent noted these words as yours on 1 January, and nothing shows that they are."
  );
  expect(whereFrom({ ...NOT_YOURS, words: [], date: "" }, NOW)).toBe(
    "An agent wrote this down, and noted no words of yours."
  );
});

describe("where a comment leads", () => {
  it("is its session, its decision, found by the session, and the agent's note", () => {
    expect(placesOf(RESTART)).toEqual([
      { text: "Open session", href: "/sessions/one" },
      {
        text: "Open decision",
        href: "/admin/coord/overlord?decision=two&session=one",
      },
    ]);
    expect(placesOf(NOT_YOURS)).toEqual([
      {
        text: "Open the agent’s note",
        href: "/admin/coord/findings?id=1b2c3d4e-0000-4000-8000-000000000001",
      },
    ]);
    expect(placesOf(NO_WORDS)).toEqual([]);
  });

  it("tells several apart, and does not guess the session of a decision", () => {
    const both = comment("both", "2027-01-01", {
      links: [
        `session ${sessionId(1)}`,
        "session another-session",
        "decision two",
      ],
    });
    expect(placesOf(both)).toEqual([
      {
        text: "Open session 0190aaaa",
        href: `/sessions/${sessionId(1)}`,
      },
      {
        text: "Open session another-",
        href: "/sessions/another-session",
      },
      {
        text: "Open decision",
        href: "/admin/coord/overlord?decision=two",
      },
    ]);
  });
});
