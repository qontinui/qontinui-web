/**
 * The limits no rule can change, the questions the rules stand under,
 * and the words they use.
 *
 * All of it comes from the text before the first rule of policy/overlord-rules, so
 * its words and its order can be changed there without a change to this page. Pure.
 */

import type { Entry } from "./ruleModel";

export interface Question {
  slug: string;
  text: string;
}
export interface Heading {
  title: string;
  questions: Question[];
}
export interface Limit {
  text: string;
  /** "the runner", "coord": who holds it whatever a rule says. */
  heldBy: string;
  /** Slugs of the questions whose rules it touches. */
  questions: string[];
}
export interface Word {
  word: string;
  /** What the rules mean by it. */
  text: string;
}
export interface Layout {
  limits: Limit[];
  headings: Heading[];
  words: Word[];
}

/** The heading of the rules whose question the preamble does not name. */
export const NOT_SORTED = "Not sorted yet";

const PARTS = new Map<string, keyof Layout>([
  ["What no rule and no comment can change", "limits"],
  ["Headings", "headings"],
  ["Words", "words"],
]);

/**
 * The parts of the text before the first rule that the page shows:
 *
 *   ## What no rule and no comment can change
 *   - A session with work left is never closed by the overlord.
 *     Held by: the runner. Questions: close finished
 *   ## Headings
 *   ### How is a stopped or closed session judged?
 *   - verdicts: What do the four answers mean?
 *   ## Words
 *   - run: one look at one session.
 */
export function parseLayout(preamble: string): Layout {
  const limits: Limit[] = [];
  const headings: Heading[] = [];
  const words: Word[] = [];
  let part: keyof Layout | null = null;
  for (const line of preamble.split("\n")) {
    if (line.startsWith("## ")) {
      part = PARTS.get(line.slice(3).trim()) ?? null;
    } else if (part === "words" && line.startsWith("- ")) {
      const named = /^- (.+?): (.+)$/.exec(line);
      if (named) {
        words.push({ word: named[1] ?? "", text: (named[2] ?? "").trim() });
      }
    } else if (part === "limits" && line.startsWith("- ")) {
      limits.push({ text: line.slice(2).trim(), heldBy: "", questions: [] });
    } else if (part === "limits" && line.trim().startsWith("Held by: ")) {
      const limit = limits[limits.length - 1];
      const held = /^Held by: (.*?)\.(?: Questions: (.*))?$/.exec(line.trim());
      if (limit && held) {
        limit.heldBy = held[1] ?? "";
        limit.questions = (held[2] ?? "").split(/\s+/).filter(Boolean);
      }
    } else if (part === "headings" && line.startsWith("### ")) {
      headings.push({ title: line.slice(4).trim(), questions: [] });
    } else if (part === "headings" && line.startsWith("- ")) {
      const question = /^- ([a-z][a-z0-9-]*): (.+)$/.exec(line);
      headings[headings.length - 1]?.questions.push(
        ...(question
          ? [{ slug: question[1] ?? "", text: (question[2] ?? "").trim() }]
          : [])
      );
    }
  }
  return { limits, headings, words };
}

export interface QuestionGroup {
  question: Question;
  rules: Entry[];
}
export interface HeadingGroup {
  title: string;
  questions: QuestionGroup[];
}

/**
 * `rules` under their headings and questions, in the order of the page. Questions
 * without a rule are left out. Rules with an unknown question come last, under
 * {@link NOT_SORTED}, so that no rule can disappear from the page.
 */
export function groupRules(
  rules: readonly Entry[],
  layout: Layout
): HeadingGroup[] {
  const known = new Set(
    layout.headings.flatMap((h) => h.questions.map((q) => q.slug))
  );
  const groups = layout.headings.map((heading) => ({
    title: heading.title,
    questions: heading.questions
      .map((question) => ({
        question,
        rules: rules.filter((r) => r.question === question.slug),
      }))
      .filter((g) => g.rules.length > 0),
  }));
  const rest = rules.filter(
    (r) => r.question === null || !known.has(r.question)
  );
  if (rest.length > 0) {
    groups.push({
      title: NOT_SORTED,
      questions: [
        { question: { slug: "other", text: NOT_SORTED }, rules: rest },
      ],
    });
  }
  return groups.filter((g) => g.questions.length > 0);
}

/** The question with this slug in its own words; the slug when none has it. */
export function questionText(slug: string, layout: Layout): string {
  const questions = layout.headings.flatMap((h) => h.questions);
  return questions.find((q) => q.slug === slug)?.text ?? slug;
}

/** The limits that hold whatever a rule under this question says. */
export function limitsFor(question: string | null, layout: Layout): Limit[] {
  return layout.limits.filter(
    (l) => question !== null && l.questions.includes(question)
  );
}
