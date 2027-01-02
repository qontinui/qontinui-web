/** The search over every text of an entry, and where it found a word. Pure. */

import { dateInWords } from "./dates";
import { LABELS } from "./entryParts";
import type { Entry, OverlordDocument } from "./ruleModel";

interface Place {
  /** "in Why"; null for the title, which every row shows. */
  where: string | null;
  text: string;
}

/** As it is typed: phones write curly quotes, and nobody minds capitals. */
function plain(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”„]/g, '"').toLowerCase();
}

function placesOf(
  document: OverlordDocument,
  entry: Entry,
  now: Date
): Place[] {
  const label = LABELS[document];
  const dated = (date: string, ...texts: string[]) =>
    [...texts, date && dateInWords(date, now)].join(" ");
  const { changed, request, origin } = entry;
  const places: Place[] = [
    { where: null, text: entry.title },
    { where: `in ${label.when}`, text: entry.when },
    { where: `in ${label.then}`, text: entry.then },
    { where: `in ${label.except}`, text: entry.except.join(" ") },
    { where: `in ${label.why}`, text: entry.why },
    {
      where: "in your words",
      text: entry.words.map((w) => dated(w.date, w.text)).join(" "),
    },
    { where: `in ${label.builtIn}`, text: entry.builtIn },
    {
      where: "in the last change",
      text: changed ? dated(changed.date, changed.by, changed.text) : "",
    },
    {
      where: "in the change you asked for",
      text: request ? dated(request.date, request.text) : "",
    },
    {
      where: "in the day it was written down",
      text: origin ? dated(origin.on) : "",
    },
    { where: "in its id", text: entry.id },
    { where: "in the id of a session", text: entry.sessions.join(" ") },
    { where: "in the id of a decision", text: entry.decisions.join(" ") },
  ];
  return places.map(({ where, text }) => ({ where, text: plain(text) }));
}

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december";
const DAY = new RegExp(`\\b\\d{1,2} (?:${MONTHS})(?: \\d{4})?\\b`, "g");

/** What is looked for: a day such as "3 October" is one term, every other word its own. */
function termsOf(query: string): ((text: string) => boolean)[] {
  const asked = plain(query);
  const days = asked.match(DAY) ?? [];
  const words = asked.replace(DAY, " ").split(/\s+/).filter(Boolean);
  return [
    ...words.map((word) => (text: string) => text.includes(word)),
    // "3 october" stands in "13 october" too.
    ...days.map((day) => {
      const whole = new RegExp(`(?<!\\d)${day}`);
      return (text: string) => whole.test(text);
    }),
  ];
}

/** Does `entry` hold every word of `query`, in any of its texts? */
export function matches(
  document: OverlordDocument,
  entry: Entry,
  query: string,
  now: Date
): boolean {
  const places = placesOf(document, entry, now);
  return termsOf(query).every((isIn) => places.some(({ text }) => isIn(text)));
}

/** Where a word of `query` stands that the title does not have: "in Why", or null. */
export function foundIn(
  document: OverlordDocument,
  entry: Entry,
  query: string,
  now: Date
): string | null {
  const [title, ...others] = placesOf(document, entry, now);
  const missing = termsOf(query).find((isIn) => !isIn(title?.text ?? ""));
  return others.find(({ text }) => missing?.(text))?.where ?? null;
}
