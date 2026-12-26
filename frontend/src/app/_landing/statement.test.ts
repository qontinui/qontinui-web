import { describe, expect, it } from "vitest";

import { STATEMENT, STATEMENT_TEXT, wordsOf } from "./statement";

/** Typed out a second time on purpose: this is the operator's text of 2026-12-25, not a copy of the module's. */
const OPERATOR_TEXT =
  "Qontinui is the first fully automated factory capable of producing extremely complex applications. " +
  "It replaces your IT department for new product development. " +
  "See the progress and accrued cost of your projects with daily updates and live product demos. " +
  "Qontinui is extremely agentic and built on a digital twin of the process of software development, " +
  "implemented from hundreds of pages of yet unpublished mathematical models of this process.";

describe("the opening statement", () => {
  it("is the operator's text, word for word", () => {
    expect(STATEMENT_TEXT).toBe(OPERATOR_TEXT);
  });

  it("splits into words that put the same text together again", () => {
    for (const sentence of STATEMENT) {
      expect(
        wordsOf(sentence)
          .map(({ text }) => text)
          .join(" ")
      ).toBe(sentence.text);
    }
  });

  it("accents every word of a phrase, and no other", () => {
    for (const sentence of STATEMENT) {
      const accented = wordsOf(sentence).filter(({ accent }) => accent);
      expect(accented.map(({ text }) => text).join(" ")).toBe(
        sentence.accents.join(" ")
      );
    }
  });

  it("refuses a phrase its sentence does not contain", () => {
    expect(() =>
      wordsOf({ text: "One two three.", accents: ["two four"] })
    ).toThrow(/two four/);
  });
});
