/**
 * The words the landing page opens with, verbatim from the operator (2026-12-25). The page shows all
 * of them on its first screen; `statement.test.ts` pins the text, so a rewording is a decision and
 * never a side effect of a layout change.
 *
 * `accents` names the phrases that stand in the logo's colours.
 */

export interface Sentence {
  text: string;
  accents: readonly string[];
}

export const STATEMENT: readonly Sentence[] = [
  {
    text: "Qontinui is the first fully automated factory capable of producing extremely complex applications.",
    accents: ["factory", "complex"],
  },
  {
    text: "It replaces your IT department for new product development.",
    accents: ["IT department"],
  },
  {
    text: "See the progress and accrued cost of your projects with daily updates and live product demos.",
    accents: ["progress", "live product demos."],
  },
  {
    text: "Qontinui is extremely agentic and built on a digital twin of the process of software development, implemented from hundreds of pages of yet unpublished mathematical models of this process.",
    accents: ["digital twin", "mathematical models"],
  },
];

export const STATEMENT_TEXT = STATEMENT.map((sentence) => sentence.text).join(
  " "
);

export interface Word {
  text: string;
  accent: boolean;
}

/** One sentence as words, each marked when it belongs to an accented phrase. */
export function wordsOf(sentence: Sentence): Word[] {
  const words: Word[] = sentence.text
    .split(" ")
    .map((text) => ({ text, accent: false }));
  for (const phrase of sentence.accents) {
    const parts = phrase.split(" ");
    const start = words.findIndex((_, i) =>
      parts.every((part, k) => words[i + k]?.text === part)
    );
    if (start < 0) throw new Error(`"${phrase}" is not in "${sentence.text}"`);
    for (const word of words.slice(start, start + parts.length))
      word.accent = true;
  }
  return words;
}
