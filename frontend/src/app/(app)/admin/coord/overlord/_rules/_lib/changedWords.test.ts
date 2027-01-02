import { describe, expect, it } from "vitest";
import { changedWords } from "./changedWords";
import type { Piece } from "./changedWords";

/** The marked text on one line: `-gone-` and `+new+`. */
const marked = (pieces: Piece[]) =>
  pieces
    .map(({ text, mark }) =>
      mark === "gone" ? `-${text}-` : mark === "new" ? `+${text}+` : text
    )
    .join("");

const compare = (before: string, now: string) => {
  const words = changedWords(before, now);
  return [marked(words.before), marked(words.now)];
};

describe("changedWords", () => {
  it("marks the words that went on one side and the ones that came on the other", () => {
    expect(
      compare("closes after ten minutes", "closes after 5 minutes")
    ).toEqual(["closes after -ten- minutes", "closes after +5+ minutes"]);
  });

  it("marks neighbouring words as one piece", () => {
    expect(compare("one", "one two three")).toEqual(["one", "one +two three+"]);
  });

  it("does not break a changed text up where a word or two in it stayed", () => {
    expect(compare("ten a b Monday, never", "five a b Friday, never")).toEqual([
      "-ten a b Monday,- never",
      "+five a b Friday,+ never",
    ]);
    expect(compare("ten a b c Monday", "five a b c Friday")).toEqual([
      "-ten- a b c -Monday-",
      "+five+ a b c +Friday+",
    ]);
  });

  it("marks nothing when more than half of the earlier text went for another", () => {
    expect(compare("the tab stays open", "the tab closes today")).toEqual([
      "the tab -stays open-",
      "the tab +closes today+",
    ]);
    const before = "the tab stays open all day";
    const now = "the tab closes, and nobody is asked";
    expect(compare(before, now)).toEqual([before, now]);
    expect(compare(now, before)).toEqual([now, before]);
  });

  it("marks what was only added, or only taken out, however much it is", () => {
    const long = "the tab closes, and nobody is asked before that";
    expect(compare("the tab closes,", long)[1]).toBe(
      "the tab closes, +and nobody is asked before that+"
    );
    expect(compare(long, "the tab closes,")[0]).toBe(
      "the tab closes, -and nobody is asked before that-"
    );
  });

  it("marks nothing in two equal texts, and all of a text beside none", () => {
    expect(compare("the same", "the same")).toEqual(["the same", "the same"]);
    expect(compare("", "all new")[1]).toBe("+all new+");
    expect(compare("all gone", "")[0]).toBe("-all gone-");
  });

  it("keeps the lines of both texts, and does not call another break a change", () => {
    expect(compare("one two\nthree", "one\ntwo three")).toEqual([
      "one two\nthree",
      "one\ntwo three",
    ]);
  });
});
