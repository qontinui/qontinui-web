/** What a comment says beside its own text, and where it leads. Pure. */

import { shortId } from "../../_lib/lineWords";
import { dateInWords } from "../../_rules/_lib/dates";
import { NOT_SAID } from "../../_rules/_lib/entryUpdates";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { lastSaid, lastWords } from "../../_rules/_lib/yourWords";
import { decisionHref, noteHref, sessionHref } from "../../_shared/links";

/** What a rule is called; its id as long as its title is not known. */
export function ruleName(id: string, rules: readonly Entry[]): string {
  const rule = rules.find((entry) => entry.id === id);
  if (rule === undefined) return id;
  return rule.state === "deleted" ? `${rule.title} (deleted)` : rule.title;
}

/** You said that it is not right: once restored, it asks you again. */
export function asksAgain({ changed }: Entry): boolean {
  return changed?.text === NOT_SAID;
}

/** Its words are what an agent noted, and nothing shows that they are yours. */
export function isOnlyNoted(comment: Entry): boolean {
  return comment.state === "suggested" || asksAgain(comment);
}

/** The comment as it may be quoted: without words that nothing shows to be yours. */
export function withYourWords(comment: Entry): Entry {
  return isOnlyNoted(comment) ? { ...comment, words: [] } : comment;
}

/** What the row says under "Your words". */
export function wordsInRow(comment: Entry): string {
  const words = lastWords(comment);
  if (isOnlyNoted(comment)) return words && `An agent noted “${words}”`;
  if (words) return `“${words}”`;
  return comment.words.length > 0
    ? "you chose this on the page"
    : "your words were not kept";
}

const onDay = (date: string, now: number) =>
  date ? ` on ${dateInWords(date, new Date(now))}` : "";

/** Why the opened comment shows no words of yours; null when it shows some. */
export function withoutWords(comment: Entry, now: number): string | null {
  if (isOnlyNoted(comment) || lastWords(comment)) return null;
  if (comment.words.length > 0) {
    return `You chose this on the page${onDay(lastSaid(comment), now)}, and wrote nothing beside it.`;
  }
  const counts =
    comment.state === "in_force"
      ? " It only shows an example; a rule counts more."
      : "";
  return `Your words were not kept.${counts}`;
}

/** Who wrote down a comment that waits for your yes or no. */
export function whereFrom(comment: Entry, now: number): string {
  const on = onDay(comment.date, now);
  return lastWords(comment)
    ? `An agent noted these words as yours${on}, and nothing shows that they are.`
    : `An agent wrote this down${on}, and noted no words of yours.`;
}

/** What the comment names, each with the page that shows it. */
export function placesOf({
  sessions,
  decisions,
  notes,
}: Entry): { text: string; href: string }[] {
  const open = (
    what: string,
    ids: readonly string[],
    href: (id: string) => string
  ) =>
    ids.map((id) => ({
      text: `Open ${what}${ids.length > 1 ? ` ${shortId(id)}` : ""}`,
      href: href(id),
    }));
  // Activity finds an older decision only by its session.
  const [session, another] = sessions;
  const at = session && !another ? session : null;
  return [
    ...open("session", sessions, sessionHref),
    ...open("decision", decisions, (id) => decisionHref(id, at)),
    ...open("the agent’s note", notes, noteHref),
  ];
}
