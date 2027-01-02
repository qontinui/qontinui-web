/**
 * Dates, spans, counts and names in whole words, for sentences.
 *
 * Rows use the short forms of `components/console/time.ts`.
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** Milliseconds of a timestamp, or null when it is absent or unreadable. */
export function msOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** "29 January", in local time; with the year when it is far from now. */
export function dayWords(ms: number, now: number): string {
  const d = new Date(ms);
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return Math.abs(ms - now) > 180 * DAY ? `${day} ${d.getFullYear()}` : day;
}

export function clockWords(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "29 January 2027, 03:07", in local time. */
export function dayAndTimeWords(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${clockWords(ms)}`;
}

/** "today at 03:07", "tomorrow at 03:07", "yesterday at 03:07", "on 29 January". */
export function onDayWords(ms: number, now: number): string {
  const day = new Date(ms).toDateString();
  if (day === new Date(now).toDateString()) return `today at ${clockWords(ms)}`;
  const beside = (days: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    return d.toDateString();
  };
  if (day === beside(1)) return `tomorrow at ${clockWords(ms)}`;
  if (day === beside(-1)) return `yesterday at ${clockWords(ms)}`;
  return `on ${dayWords(ms, now)}`;
}

/** "since 03:07", "since yesterday at 18:02", "for 3 days". */
export function sinceWords(ms: number, now: number): string {
  const day = onDayWords(ms, now);
  if (day.startsWith("today")) return `since ${clockWords(ms)}`;
  return day.startsWith("yesterday")
    ? `since ${day}`
    : `for ${spanWords(now - ms)}`;
}

export function counted(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "4 days", "3 hours", "12 minutes"; never less than a minute. */
export function spanWords(ms: number): string {
  const minutes = Math.max(1, Math.floor(Math.abs(ms) / MINUTE));
  if (minutes < 60) return counted(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? counted(hours, "hour")
    : counted(Math.floor(hours / 24), "day");
}

/** A time that somebody set, without the cut of `spanWords`: "1 day and 12
 *  hours". */
export function durationWords(ms: number): string {
  const unit = ms >= DAY ? DAY : ms >= HOUR ? HOUR : MINUTE;
  const rest = ms % unit;
  const smaller = unit === DAY ? HOUR : MINUTE;
  return unit === MINUTE || rest < smaller
    ? spanWords(ms)
    : `${spanWords(ms - rest)} and ${spanWords(rest)}`;
}

/** "12 minutes ago". A clock that runs a little ahead reads "just now". */
export function agoWords(ms: number, now: number): string {
  return now - ms < MINUTE ? "just now" : `${spanWords(now - ms)} ago`;
}

/** "qontinui-coord" of "qontinui/qontinui-coord". */
export function repoName(repo: string): string {
  return repo.slice(repo.lastIndexOf("/") + 1);
}

/** Without the marks of the plan's text: a name needs no stars or backticks. */
export function withoutMarks(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A first word that is a file, a folder, a piece of code or a repository. */
const IS_A_NAME = /^(?:qontinui-|ui-bridge|\S*(?:[_/#{]|::|\.[a-z]|\S[A-Z]))/;

/** With a capital letter first, unless the first word is such a name. */
export function capitalised(text: string): string {
  return IS_A_NAME.test(text)
    ? text
    : text.charAt(0).toUpperCase() + text.slice(1);
}

export const iso = (ms: number | null): string | null =>
  ms === null ? null : new Date(ms).toISOString();

/** "a", "a and b", "a, b and c". */
export function listWords(items: readonly string[]): string {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The start of a long text, cut between words, with "…" when it was cut. */
export function shortened(text: string, most: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= most) return flat;
  const space = flat.lastIndexOf(" ", most);
  const cut = flat.slice(0, space > most * 0.6 ? space : most);
  return `${cut.replace(/[\s,;:.–—-]+$/, "")}…`;
}

/** The question itself when the text asks one early, else how it begins. */
export function askedWords(text: string, most: number): string {
  const flat = withoutMarks(text);
  const end = flat.search(/\?(?=["”')\]]*(?:\s|$))/);
  return end >= 20 && end < most
    ? flat.slice(0, end + 1)
    : shortened(flat, most);
}

const SESSION_OR_PLAN =
  /(?<=[(,;])\s*(?:session|plan)\s+(?:[0-9a-f]{8}[\w-]*|\d{4}-\d{2}-\d{2}-[\w-]+)/g;
const IDS = /\s*\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22,}\b/g;
const GATE_ID = String.raw`[0-9a-f]{8}[0-9a-f-]*(?:\s*\([^)]*\))?`;
/** "the resume gate 6bd95fa5-… (pr_merged)", "gates 6bd95fa5 and 556a577e". */
const GATES = new RegExp(
  String.raw`\b((?:the|an?)\s+)?((?:resume|recheck|sibling|trigger)\s+)?gates?\s+${GATE_ID}((?:(?:\s*,\s*and|\s*,|\s*\+|\s+and)\s+${GATE_ID})*)`,
  "gi"
);
/** The sentence goes on with what it names after one of these. */
const GOES_ON =
  /\b(?:until|for|behind|on|by|of|after|before|with|from|to|when|once|and|or|is|as)$/i;
/** Stands in for a gate's name that is left out. */
const LEFT_OUT = "\u0000";

/** A gate's name is left out where it is only added to a sentence. Where the
 *  sentence needs it, "another wait" takes its place. */
const withoutGates = (text: string): string =>
  text
    .replace(
      GATES,
      (
        all: string,
        article: string | undefined,
        kind: string | undefined,
        more: string,
        at: number
      ) => {
        const before = text.slice(0, at).trimEnd();
        const added =
          /^\s*(?:$|[.;,)])/.test(text.slice(at + all.length)) &&
          (/(?:^|[;,(.])$/.test(before) ||
            (kind !== undefined &&
              article === undefined &&
              !GOES_ON.test(before)));
        if (added) return LEFT_OUT;
        const words = more === "" ? "another wait" : "other waits";
        return /(?:^|[.!?])$/.test(before) ? capitalised(words) : words;
      }
    )
    .replace(/[\s;,]*\u0000/g, "");

/** A reason somebody recorded, without the names of sessions and gates. */
export function reasonWords(text: string): string {
  return withoutGates(withoutMarks(text))
    .replace(SESSION_OR_PLAN, "")
    .replace(IDS, (_id, at: number, whole: string) =>
      /(?:^|[(,;:])\s*$/.test(whole.slice(0, at)) ? "" : " …"
    )
    .replace(/[\s,;]+(?=\))/g, "")
    .replace(/\s*\(\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Marks that the runner leaves in place of a last sentence. */
const NO_SENTENCE =
  /^(?:relayed_gate_outcome\b.*|swept-nothing-owed|dismissed)$/s;

/** What a session said when it closed; null when it said nothing. */
export function closingWords(raw: string | null | undefined): string | null {
  const text = raw?.trim() ?? "";
  return NO_SENTENCE.test(text) ? null : reasonWords(text) || null;
}

const ONLY_AN_ID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/;
const STARTED_BY_A_GATE = /^gate-continuation:unit:[0-9a-f-]{36}:(.+)$/s;
const STARTED_FOR_A_CHANGE =
  /^gate-continuation:claim:pr:([\w.-]+\/[\w.-]+)#(\d+)$/;

/** What a session is called. One that coord started has a name made of ids. */
export function sessionName(raw: string | null | undefined): string | null {
  const name = raw?.trim() ?? "";
  const label = STARTED_BY_A_GATE.exec(name)?.[1];
  if (label) return `Session “${label}”`;
  const [, repo, number] = STARTED_FOR_A_CHANGE.exec(name) ?? [];
  if (repo && number) return `The session for #${number} in ${repoName(repo)}`;
  return name.startsWith("gate-continuation:") || ONLY_AN_ID.test(name)
    ? null
    : name || null;
}

/** A session's name behind other words: our own names begin with "The". */
export const inSentence = (name: string | null | undefined): string | null =>
  name?.replace(/^The session for #/, "the session for #") ?? null;

/** "A change arrives" reads "a change arrives" after "when" and "until". */
export function afterWhen(line: string): string {
  return line.replace(
    /^(?:An?|The|Another|All|Somebody|Something|You|Directly|Version|Coord)\b/,
    (word) => word.toLowerCase()
  );
}
