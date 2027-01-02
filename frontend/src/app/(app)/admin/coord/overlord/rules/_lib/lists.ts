/**
 * The lists of the Rules page: first what changed or waits for a look, then the
 * headings of the rules, and the deleted ones last. Pure.
 */

import { groupRules } from "../../_rules/_lib/ruleLayout";
import type {
  Heading,
  Layout,
  QuestionGroup,
} from "../../_rules/_lib/ruleLayout";
import type { Entry } from "../../_rules/_lib/ruleModel";
import {
  replacedBy,
  wasRejected,
  wentIntoRule,
} from "../../_rules/_lib/suggestions";
import type { NoRuleCase } from "@/lib/api/operations/overlordActivity";
import type { Place } from "./place";

/** The lists that are no heading of the rules, as the address names them. */
export const CHANGED = "changed";
export const SUGGESTED = "suggested";
export const NO_RULE = "no-rule";
export const DELETED = "deleted";
/** The heading of the rules whose question the document does not name. */
const OTHER = "other";

/** The page opens where stopped and closed sessions are judged. */
const FIRST_QUESTION = "verdicts";

/** One line of the list on the left. */
export interface ListName {
  /** In the address and in the test id. */
  key: string;
  title: string;
  /** How many need a look; null where nothing does. */
  count: number | null;
}

/** A heading with its rules; its key is the slug of its first question. */
export interface RuleHeading {
  key: string;
  title: string;
  questions: QuestionGroup[];
}

const keyOf = (heading: Heading | undefined): string =>
  heading?.questions[0]?.slug ?? OTHER;

/** What stands in the lists. */
export interface Lists {
  headings: RuleHeading[];
  suggested: Entry[];
  /** The deleted rules and what became of old suggestions, newest first. */
  deleted: Entry[];
}

const changedOn = (entry: Entry) => entry.changed?.date ?? "";

/**
 * The entries in their lists. One that you delete or reject stays where it stood
 * for as long as it is open there, so that it can be restored in the same place.
 */
export function listsOf(
  entries: readonly Entry[],
  layout: Layout,
  /** Where you are; the search leaves it out, and shows each entry once. */
  { heading, rule }: Pick<Place, "heading" | "rule"> = {
    heading: null,
    rule: null,
  }
): Lists {
  const stays = (entry: Entry) =>
    entry.id === rule && entry.state === "deleted" && heading !== null;
  const suggested = entries.filter(
    (e) => e.state === "suggested" || (stays(e) && heading === SUGGESTED)
  );
  const rules = entries.filter(
    (e) =>
      e.state === "in_force" ||
      (stays(e) && heading !== SUGGESTED && heading !== DELETED)
  );
  return {
    headings: groupRules(rules, layout).map((group) => ({
      ...group,
      key: keyOf(layout.headings.find((h) => h.title === group.title)),
    })),
    suggested,
    deleted: entries
      .filter((e) => e.state === "deleted")
      .sort((a, b) => changedOn(b).localeCompare(changedOn(a))),
  };
}

/** The headings that stand in a list; with `goesOn` those after its own follow. */
export function headingsIn(
  { headings }: Lists,
  list: string,
  goesOn: boolean
): RuleHeading[] {
  const from = headings.findIndex(({ key }) => key === list);
  return from < 0 ? [] : headings.slice(from, goesOn ? undefined : from + 1);
}

/** The entries of a list from top to bottom; of every list when `list` is null. */
export function entriesIn(
  lists: Lists,
  list: string | null,
  goesOn: boolean
): Entry[] {
  const { headings, suggested, deleted } = lists;
  if (list === SUGGESTED) return suggested;
  if (list === DELETED) return deleted;
  const shown = list === null ? headings : headingsIn(lists, list, goesOn);
  const rules = shown.flatMap((h) => h.questions.flatMap((q) => q.rules));
  return list === null ? [...rules, ...suggested, ...deleted] : rules;
}

/** The list that is open when the address names none. */
export function arrivalList(
  headings: readonly RuleHeading[],
  layout: Layout
): string | null {
  const wanted = keyOf(
    layout.headings.find((h) =>
      h.questions.some(({ slug }) => slug === FIRST_QUESTION)
    )
  );
  return (headings.find((h) => h.key === wanted) ?? headings[0])?.key ?? null;
}

/** The list in which an entry stands. */
export function listOf(entry: Entry, layout: Layout): string {
  if (entry.state === "deleted") return DELETED;
  if (entry.state === "suggested") return SUGGESTED;
  return keyOf(
    layout.headings.find((h) =>
      h.questions.some(({ slug }) => slug === entry.question)
    )
  );
}

/** The question of a rule that you add while `list` is open: its first one. */
export function questionFor(
  list: string | null,
  layout: Layout
): string | null {
  const heading = layout.headings.find((h) => keyOf(h) === list);
  return heading?.questions[0]?.slug ?? null;
}

export function listNames(
  toLookAt: { changed: number; suggested: number; noRule: number },
  headings: readonly RuleHeading[],
  /** The list that is open: it does not go away under the reader. */
  open: string | null
): ListName[] {
  const look = (key: string, title: string, count: number): ListName[] =>
    count > 0 || open === key ? [{ key, title, count: count || null }] : [];
  return [
    ...look(CHANGED, "Changed", toLookAt.changed),
    ...look(SUGGESTED, "Suggested", toLookAt.suggested),
    ...look(NO_RULE, "Cases without a rule", toLookAt.noRule),
    ...headings.map(({ key, title }) => ({ key, title, count: null })),
    { key: DELETED, title: "Deleted", count: null },
  ];
}

/**
 * A deleted entry that comes back as a suggestion: it was one, or the rule it would
 * replace is in force, and the two would contradict each other.
 */
export function returnsAsSuggestion(
  entry: Entry,
  entries: readonly Entry[]
): boolean {
  return (
    wasRejected(entry) ||
    wentIntoRule(entry) ||
    replacedBy(entry, entries) !== null
  );
}

/** The cases for which no rule was written, in force or not. */
export function openCases(
  cases: readonly NoRuleCase[],
  entries: readonly Entry[]
): NoRuleCase[] {
  const written = new Set(entries.flatMap((e) => e.decisions));
  return cases.filter(({ id }) => !written.has(id));
}
