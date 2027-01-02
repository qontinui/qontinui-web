/**
 * Which phases a gate's label names, and a phase's name without its number.
 *
 * Labels are free text: "Phase 6 start — after Phase 5", "Phase 10/12 worker
 * reconciliation", "phase 3: phases 1 and 2 on main". The number that counts
 * is the phase the work is for, not one that only has to come first.
 */

import { listWords, withoutMarks } from "./words";

const NUMBER = String.raw`\d+(?:\.\d+)?[a-z]?\b`;
const AND = String.raw`\s*(?:\/|,|\+|&|\band\b|,\s*and\b)\s*(?:[Pp]hases?\s*)?`;
/** "Phase 3", "phases 10, 11 and 12", "Phase 4 and Phase 5", "Phases 3-6". */
const NUMBERED = new RegExp(
  String.raw`\b[Pp]hases?[\s-]*(${NUMBER}(?:(?:${AND}|[-–])${NUMBER})*)`,
  "g"
);
/** "Phase B", "Phases A and C". */
const LETTERED =
  /\b[Pp]hases?\s+([A-Z]\d?\b(?:\s*(?:\/|,|&|\band\b)\s*(?:[Pp]hases?\s*)?[A-Z]\d?\b)*)/g;

/** What stands before a phase that only has to come first. */
const COMES_FIRST =
  /(?:\bafter|\bwaits? (?:for|on)|\bwaiting (?:for|on)|\bonce|\bwhen|\buntil|\bneeds?|\brequires?|\bheld (?:behind|by)|\bdepend(?:s on|ency)|\bprecondition|\bblocked (?:on|by))\s*:?\s*(?:the\s+)?$/i;
/** "Phase 1 schema live -> start Phase 2": this one is meant. */
const IS_STARTED = /\b(?:start|resume at|run|begin)\s*$/i;
/** What stands after a phase that only has to come first. */
const IS_THERE =
  /^\s*(?:\([^)]*\)\s*)?(?:(?:has|have|is|are|must be|must have)\s+)?(?:landed|lands?\b|landing|live\b|on main|merged|merges|served|ships?\b|shipped|closed|deployed)/i;

function numbersIn(text: string): string[] {
  const found: string[] = [];
  for (const part of text.split(/\s*(?:\/|,|\+|&|\band\b)\s*/)) {
    const range = /^(?:[Pp]hases?\s*)?(\d+)\s*[-–]\s*(\d+)$/.exec(part.trim());
    const from = Number(range?.[1]);
    const to = Number(range?.[2]);
    if (range && from < to && to - from < 50) {
      for (let n = from; n <= to; n += 1) found.push(String(n));
      continue;
    }
    const one = /(\d+(?:\.\d+)?[a-z]?|[A-Z]\d?)$/.exec(part.trim());
    if (one?.[1]) found.push(one[1]);
  }
  return [...new Set(found)];
}

const inOrder = new Intl.Collator("en", { numeric: true }).compare;

/** "phase 3", "phases 3 and 4"; null without one. */
export function phaseWords(phases: readonly string[]): string | null {
  return phases.length === 0
    ? null
    : `${phases.length === 1 ? "phase" : "phases"} ${listWords([...phases].sort(inOrder))}`;
}

/** The phases a label names as the ones it is for; none when it names none. */
export function phasesNamedBy(label: string | null | undefined): string[] {
  if (!label) return [];
  const mentions = [...label.matchAll(NUMBERED), ...label.matchAll(LETTERED)]
    .sort((a, b) => a.index - b.index)
    .map((m) => ({
      phases: numbersIn(m[1] ?? ""),
      started: IS_STARTED.test(label.slice(0, m.index)),
      comesFirst:
        COMES_FIRST.test(label.slice(0, m.index)) ||
        IS_THERE.test(label.slice(m.index + m[0].length)),
    }))
    .filter((m) => m.phases.length > 0);
  const meant =
    mentions.find((m) => m.started) ??
    mentions.find((m) => !m.comesFirst) ??
    mentions[0];
  return meant?.phases ?? [];
}

/** All of a name that says only which phase it is: "Phase 2". */
const ONLY_A_NUMBER = /^\W*phases?\W*(?:\d+(?:\.\d+)?[a-z]?|[a-z]\d?)\W*$/i;

/** A first word that is a file, a folder, a piece of code or a repository. */
const IS_A_NAME = /^(?:qontinui|ui-bridge|\S*(?:[_/#{]|::|\.[a-z]|\S[A-Z]))/;

/** "Phase 10 — the spec-ci ingester" reads "The spec-ci ingester". */
export function phaseName(raw: string): string {
  if (ONLY_A_NUMBER.test(raw)) return "";
  const name = withoutMarks(raw)
    .replace(/^phases?\s*[-\s]?\s*[\w.]+\s*(?:[—–:.)-]+\s*)*/i, "")
    .trim();
  const bare = name === "" ? withoutMarks(raw) : name;
  return IS_A_NAME.test(bare)
    ? bare
    : bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** The number or letter a phase's own name carries: "4b" of "Phase 4b: …". */
export function numberInName(raw: string): string | null {
  return (
    /^\W*[Pp]hases?\s*[-\s]?\s*(\d+(?:\.\d+)?[a-z]?|[A-Z]\d?)\b/.exec(
      raw
    )?.[1] ?? null
  );
}
