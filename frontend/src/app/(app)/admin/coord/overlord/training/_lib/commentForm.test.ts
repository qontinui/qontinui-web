import { describe, expect, it } from "vitest";
import {
  comment,
  NO_WORDS,
  RED_TESTS,
  RESTART,
} from "../../_rules/__fixtures__/comments";
import { draftOf, entryOf, type Draft } from "../../_rules/_lib/ruleModel";
import {
  clauseFrom,
  formOf,
  isWritten,
  KIND_CHOICES,
  labelOf,
  newWords,
  problemOf,
  titleOf,
  type FormText,
} from "./commentForm";

const TODAY = "2027-01-04";
const NOW = new Date("2027-01-04T14:02:00Z");

/** The form of a new comment that says `words`. */
const written = (words: string, draft: Partial<Draft> = {}): FormText => {
  const form = formOf(null);
  return { ...form, words, draft: { ...form.draft, ...draft } };
};
/** The form of `RESTART` with something changed in it. */
const changed = (draft: Partial<Draft>, words = ""): FormText => ({
  from: RESTART,
  draft: { ...draftOf(RESTART), ...draft },
  words,
});
/** What coord stores, as an entry. */
const stored = (form: FormText) =>
  entryOf({ ...clauseFrom(form, NOW), position: 0, source: null });

describe("the form", () => {
  it("opens empty for a new comment, and with the text of one that is there", () => {
    expect(formOf(null)).toMatchObject({
      from: null,
      draft: { title: "", when: "", then: "", kind: "general", rules: [] },
      words: "",
    });
    expect(formOf(RESTART)).toEqual({
      from: RESTART,
      draft: draftOf(RESTART),
      words: "",
    });
  });

  it("holds something unsaved only after you changed it", () => {
    expect(isWritten(formOf(null))).toBe(false);
    expect(isWritten(formOf(RESTART))).toBe(false);
    expect(isWritten(changed({}, "again"))).toBe(true);
    expect(isWritten(changed({ rules: [] }))).toBe(true);
    expect(isWritten(written("", { kind: "finished" }))).toBe(true);
  });

  it("asks for the kind in the words of the same choice on Activity", () => {
    expect(KIND_CHOICES["needs-operator"]).toBe("It needed a decision from me");
  });
});

describe("the sentence for the list", () => {
  it("is the one you wrote, or else the first one of your comment", () => {
    const words = "Red tests are  work left.\nAlways.";
    expect(titleOf(written(words, { title: " Red is red " }))).toBe(
      "Red is red"
    );
    expect(titleOf(written(words))).toBe("Red tests are work left.");
    expect(titleOf(written("Ask only once"))).toBe("Ask only once");
  });

  it("is no first word alone, and never longer than a title may be", () => {
    expect(titleOf(written("No. Red tests are work left. Always."))).toBe(
      "No. Red tests are work left."
    );
    const title = titleOf(written("word ".repeat(100)));
    expect(title).toMatch(/word…$/);
    expect(title.length).toBeLessThanOrEqual(200);
  });
});

describe("what is stored", () => {
  it("is all of a new comment, with your words as you wrote them", () => {
    const form = written(" Ask only once,\n then wait. Always. ", {
      when: "It asked twice.",
      rules: ["a-rule"],
    });
    expect(stored(form)).toMatchObject({
      id: "ask-only-once-then-wait",
      title: "Ask only once, then wait.",
      when: "It asked twice.",
      then: "",
      words: [{ date: TODAY, text: "Ask only once, then wait. Always." }],
      kind: "general",
      rules: ["a-rule"],
      state: "in_force",
      date: TODAY,
      fromOperator: true,
      // Of two comments on one day, a run reads the newer one first.
      typedAt: NOW.toISOString(),
    });
  });

  it("is all that a removed comment held, with what you wrote on top", () => {
    const form = changed({ then: "Ask once.", kind: "general" }, "still mine");
    const { id, sessions, decisions, date } = RESTART;
    expect(stored(form)).toMatchObject({
      ...{ id, sessions, decisions, date },
      title: "Only a restart was left",
      then: "Ask once.",
      kind: "general",
      rules: ["finished-only-with-proof"],
      words: [
        { date: TODAY, text: "still mine" },
        { date: "2026-12-03", text: "this one waits for me" },
      ],
    });
  });
});

describe("your words", () => {
  it("are those you typed, on one line; none, where you typed none", () => {
    expect(newWords(changed({}, " still\n mine "), TODAY)).toEqual({
      date: TODAY,
      text: "still mine",
    });
    expect(newWords(changed({ then: "Ask once." }), TODAY)).toBeUndefined();
  });

  it("are your choice alone, where you change a comment that has none", () => {
    const form = formOf(NO_WORDS);
    expect(newWords(form, TODAY)).toBeUndefined();
    const draft = { ...form.draft, then: "It asks." };
    expect(newWords({ ...form, draft }, TODAY)).toEqual({
      date: TODAY,
      text: "",
    });
  });
});

describe("what the form still needs", () => {
  it("is your comment, or the sentence of one that is there", () => {
    expect(problemOf(written("Ask once"))).toBeNull();
    expect(problemOf(written(" \n ", { title: "Ask once" }))).toEqual({
      field: "words",
      text: "Write your comment.",
    });
    expect(problemOf(changed({ title: " " }))).toEqual({
      field: "title",
      text: "Write one sentence that says what to do.",
    });
  });

  it.each([
    ["words", "Your comment", 2000, "2,001"],
    ["title", "What it should do, in one sentence", 200, "201"],
    ["when", "What happened", 2000, "2,001"],
    ["then", "What is right", 2000, "2,001"],
  ] as const)(
    "is a shorter text in the field that has too much: %s",
    (field, label, most, has) => {
      const withText = (length: number) => {
        const text = "x".repeat(length);
        return field === "words"
          ? written(text)
          : written("Ask once", { [field]: text });
      };
      expect(problemOf(withText(most))).toBeNull();
      expect(problemOf(withText(most + 1))).toEqual({
        field,
        text: `Shorten “${label}”: it has ${has} characters, ${most.toLocaleString("en-GB")} are possible.`,
      });
    }
  );

  it("names the box for your words by what it is there for", () => {
    expect(labelOf("words", formOf(RESTART))).toBe("Add to your words");
    expect(labelOf("words", formOf(NO_WORDS))).toBe("Your words");
  });

  it("is nothing for a comment that is there", () => {
    const all = [RED_TESTS, RESTART, NO_WORDS, comment("one", "2027-01-01")];
    expect(all.map((entry) => problemOf(formOf(entry)))).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});
