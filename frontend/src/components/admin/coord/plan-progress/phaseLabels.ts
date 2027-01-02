/**
 * Which phases a gate's label names, and a phase's name without its number.
 *
 * Labels are free text: "Phase 6 start — after Phase 5", "Phase 10/12 worker
 * reconciliation", "phase 3: phases 1 and 2 on main". The number that counts
 * is the phase the work is for, not one that only has to come first.
 */

import { capitalised, listWords, withoutMarks } from "./words";

const PHASE = "(?:[Pp]hases?|PHASES?)";
const NUMBER = String.raw`\d{1,3}(?:\.\d+)?[a-z]?\b`;
/** "B", "C1", "A17": how coord reads a phase with a letter. */
const LETTER = String.raw`[A-Z]\d*\b`;
/** "3, 7-day soak", "5 + 2 follow-ups": that number counts something. */
const COUNTS = String.raw`(?!%|[-–\s]*(?:seconds?|secs?|minutes?|mins?|hours?|days?|weeks?|months?|more|others?|follow-?ups|repos|repositories)\b)`;
const JOINED = String.raw`\s*(?:\/|,\s*and\b|,|\+|&|\band\b|[-–]|\bto\b)\s*`;
/** "2, 24h soak", "2 and 3d of quiet": a time, and no phase. "3, 3d" are two
 *  phases. */
const NO_TIME = String.raw`(?!\d{2,}\s?(?:h|d|w|min)\b|\d\s?(?:h|d|w|min)\s+(?:of|soak|quiet|waits?|pause|window|later|after)\b)`;
/** "3", "10, 11 and 12", "4 and Phase 5", "3-6", "A to C". */
const listPattern = (one: string, counted = "") =>
  `${one}(?:${JOINED}(?:${PHASE}\\s*)?${NO_TIME}${one}${counted})*`;
const NUMBERED = new RegExp(
  String.raw`\b${PHASE}[\s-]*(${listPattern(NUMBER, COUNTS)})`,
  "g"
);
const LETTERED = new RegExp(
  String.raw`\b${PHASE}\s+(${listPattern(LETTER)})`,
  "g"
);

/** What stands before a phase that only has to come first. */
const COMES_FIRST =
  /(?:\bafter|\bwaits? (?:for|on)|\bwaiting (?:for|on)|\bonce|\bwhen|\buntil|\bneeds?|\brequires?|\bheld (?:behind|by)|\bdepend(?:s on|ency)|\bprecondition|\bblocked (?:on|by))\s*:?\s*(?:the\s+)?$/i;
/** No such words are longer, with what may stand between. */
const LONGEST_BEFORE = 40;
/** "Phase 1 schema live -> start Phase 2": this one is meant. */
const IS_STARTED = /\b(?:start|resume at|run|begin)\s*$/i;
/** What stands after a phase that only has to come first. */
const IS_THERE =
  /^\s*(?:\([^)]*\)\s*)?(?:(?:has|have|is|are|must be|must have)\s+)?(?:landed|lands?\b|landing|live\b|on main|merged|merges|served|ships?\b|shipped|closed|deployed)/i;

/** "Phase 2 - 4 repos": after one phase such a dash begins its name. */
const withoutName = (mention: string, list: string) =>
  /^phase(?!s)/i.test(mention) ? (list.split(/\s+[-–]\s+/)[0] ?? "") : list;

/** "3-6", "1-3b" and "A to C", with everything between; null for anything
 *  else. */
function rangeIn(part: string): string[] | null {
  // "phases-3-5-6-landed" lists them.
  if (/\d+(?:-\d+){2,}$/.test(part)) return part.match(/\d+/g);
  const ends =
    /(\d+|\b[A-Z])([a-z]?)\s*(?:[-–]|\bto\b)\s*(\d+|[A-Z])([a-z]?)$/.exec(part);
  const [, first, firstPart = "", last, lastPart = ""] = ends ?? [];
  if (!first || !last) return null;
  const letters = /[A-Z]/.test(first);
  if (letters !== /[A-Z]/.test(last)) return null;
  const at = (end: string) => (letters ? end.charCodeAt(0) : Number(end));
  const [from, to] = [at(first), at(last)];
  if (from >= to || to - from >= 50) return null;
  const all = Array.from({ length: to - from + 1 }, (_, n) =>
    letters ? String.fromCharCode(from + n) : String(from + n)
  );
  return [first + firstPart, ...all.slice(1, -1), last + lastPart];
}

function numbersIn(text: string): string[] {
  const found = text
    .split(/\s*(?:\/|,|\+|&|\band\b)\s*/)
    .flatMap(
      (part) =>
        rangeIn(part) ??
        part.match(/(?:\d+(?:\.\d+)?[a-z]?|\b[A-Z]\d*)$/)?.[0] ??
        []
    );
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
export function phasesNamedBy(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const label = raw.replace(/\s+/g, " ");
  const before = (m: RegExpExecArray) =>
    label.slice(Math.max(0, m.index - LONGEST_BEFORE), m.index);
  const mentions = [...label.matchAll(NUMBERED), ...label.matchAll(LETTERED)]
    .sort((a, b) => a.index - b.index)
    .map((m) => ({
      phases: numbersIn(withoutName(m[0], m[1] ?? "")),
      started: IS_STARTED.test(before(m)),
      comesFirst:
        COMES_FIRST.test(before(m)) ||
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
const ONLY_A_NUMBER = /^\W*phases?\W*(?:\d+(?:\.\d+)?[a-z]?|[a-z]\d*)\W*$/i;
/** "Phase 10 — ", "Phase C1: ", "Phase 7 (": a number, and what parts it from
 *  the name. Without that it belongs to the name: "Phase 0 is a gate". */
const ITS_NUMBER = new RegExp(
  String.raw`^${PHASE}\s*-?\s*${listPattern(`(?:${NUMBER}|${LETTER})`)}\s*(?:(?:[—–:.)-]+\s*)+|(?=\())`
);

/** "Phase 10 — the spec-ci ingester" reads "The spec-ci ingester". */
export function phaseName(raw: string): string {
  if (ONLY_A_NUMBER.test(raw)) return "";
  const whole = withoutMarks(raw);
  return capitalised(whole.replace(ITS_NUMBER, "").trim() || whole);
}

const NUMBER_IN_NAME = new RegExp(
  String.raw`^\W*${PHASE}\s*-?\s*(${NUMBER}|${LETTER})`
);

/** The number or letter a phase's own name carries: "4b" of "Phase 4b: …". */
export function numberInName(raw: string): string | null {
  return NUMBER_IN_NAME.exec(raw)?.[1] ?? null;
}
