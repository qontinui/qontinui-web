/** The checking record at the top of a plan's text, taken apart. Pure (R8). */

/** "Status: …", "**Status (2026-12-02): …**", "> **Status — …". */
const STATUS =
  /^>?[ \t]*\**(?:implementation )?status\**[ \t]*(?:\([^)\n]*\)|\d{4}-\d{2}-\d{2})?\**[ \t]*(?::|[—–-][ \t])/i;
/** Blocks that go on with the record. */
const MORE =
  /^>?[ \t]*\**(?:vetted-by|re-?vetted|verified|read|checks|independence|history|commits|done when)\b[^:\n]{0,40}:/i;
/** Lines that stand in the record's block and are about the plan itself. The
 *  colon follows at once: "origin/main abc: …" is a wrapped line of prose. */
const CONTENT =
  /^>?[ \t]*\**(?:(?:goal|summary|tl;dr|why|problem|origin)\**[ \t]*(?:\([^)\n]*\))?\**|operator (?:decision|order|request)s?\b[^:\n]{0,40}):/i;
const HEADING = /^#{1,6} /;
const VETTED = /^[ \t]*(?:re-?)?vetted-by\b[^:\n]{0,40}:[ \t]*(.*)$/im;
/** A short status says what the plan is at; it stays. */
const SHORT = 280;

export interface SplitText {
  /** Null when the text does not open with a record. */
  record: { markdown: string } | null;
  rest: string;
}

/** Where the record ends: its first line that is not part of it. */
function recordEnd(lines: readonly string[]): number {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (HEADING.test(line) || CONTENT.test(line)) return i;
    if (line.trim() !== "" || i === 0) continue;
    const next = lines.slice(i).find((l) => l.trim() !== "");
    if (next === undefined || !MORE.test(next)) return i;
  }
  return lines.length;
}

export function splitRecord(text: string): SplitText {
  const none = { record: null, rest: text };
  const start = text.replace(/\r\n?/g, "\n").trimStart();
  if (!STATUS.test(start)) return none;
  const lines = start.split("\n");
  const end = recordEnd(lines);
  const markdown = lines.slice(0, end).join("\n").trimEnd();
  const rest = lines.slice(end).join("\n").trimStart();
  // A text that is all record has nothing else to show.
  if (rest === "") return none;
  if (markdown.length < SHORT && !VETTED.test(plainLines(markdown))) {
    return none;
  }
  return { record: { markdown }, rest };
}

function plainLines(markdown: string): string {
  return markdown.replace(/^>[ \t]?/gm, "").replace(/[*`]/g, "");
}

function dayWords(iso: string, now: Date): string | null {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    ...(d.getUTCFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** The writer's own check, which is no second reader. */
const SELF =
  /^(?:self|author|inline|(?:this|the (?:same|invoking|authoring|implementing)) (?:session|agent))\b|^\w+ \(self\)/i;

/** Who checked it, as far as the record says so. */
function checkedWords(plain: string, now: Date): string {
  const by = VETTED.exec(plain)?.[1]?.trim() ?? "";
  if (
    by === "" ||
    /^(?:(?:none|no|not|nobody|pending|tbd|n\/a|unvetted)\b|[-–—])/i.test(by)
  ) {
    return "Status notes by agents.";
  }
  // The line itself is rarely dated; the status or the history says when.
  const iso =
    /\b\d{4}-\d{2}-\d{2}\b/.exec(by)?.[0] ??
    [...plain.matchAll(/\bvetted\b\W{0,4}(\d{4}-\d{2}-\d{2})\b/gi)]
      .map((m) => m[1] ?? "")
      .sort()
      .at(-1);
  const day = iso ? dayWords(iso, now) : null;
  const who = SELF.test(by)
    ? "Checked by the agent that wrote it"
    : "Checked by agents";
  return `${who}${day ? ` ${day}` : ""}.`;
}

/** The operator as a person, not "the operator console" or an old order. */
const OPERATOR =
  /(?<![\w-])(?:operator|user)\b(?!['’]s? (?:direction|instruction|order|request)| (?:direction|instruction|order|request|console|page|surface|box|machine|home)s?\b)/i;
/** Any way a person is meant; "operator console" is a place. */
const NAMED =
  /(?<![\w-])(?:operator(?:_\w+)?|user|human)s?\b(?!['’]s? (?:console|page|surface|box|machine|home)s?\b| (?:console|page|surface|box|machine|home)s?\b)|\b(?:waiting|blocked) (?:on|for) you\b/i;
const WAITS =
  /\b(?:wait(?:s|ing)?|await(?:s|ing)?|needs?|requires?|pending|blocked|held|owed|unanswered|open question|surfaced for (?:the )?user|(?:operator|user) (?:must|has to|decides|to decide))\b/i;
const NOT =
  /\b(?:no|none|nothing|not|never|without|n't|answered|resolved|approved|cleared|was|were|had)\b/i;
/** Counted as none: nothing was handed to the operator. */
const SURFACED_NONE =
  /\b(?:surfaced for (?:the )?user:?\s*(?:0|none|no)\b|0 surfaced for (?:the )?user\b)/gi;
const WAITS_SHOWN = 3;

/** Where the operator stands beside a wait, or -1: both in one long sentence
 *  can be about two things. */
function waitNearOperator(s: string): number {
  const who = new RegExp(OPERATOR, "gi");
  const near = [...s.matchAll(who)].find(({ index }) =>
    WAITS.test(s.slice(Math.max(0, index - 60), index + 70))
  );
  return near?.index ?? -1;
}

/** Its sentences; a wrapped line is no end, a new "Key:" is. */
function sentences(plain: string): string[] {
  return plain
    .replace(/\n(?![ \t]*(?:[-*+] |\d+[.)] |[A-Z][\w /-]{1,28}:))/g, " ")
    .split(/\n|(?<=[.;!?)])\s+(?=[A-Z(])/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s !== "");
}

export interface RecordLine {
  /** What the folded record says, in a line. */
  said: string;
  /** What it says waits for the operator, in its own words. */
  waiting: string[];
  /** It names the operator in a way that is not understood here. */
  namesOperator: boolean;
}

export function recordLine(markdown: string, now: Date): RecordLine {
  const plain = plainLines(markdown);
  const named = sentences(plain)
    .map((s) => ({ s, asks: s.replace(SURFACED_NONE, "") }))
    .filter(({ asks }) => NAMED.test(asks));
  const waits = named
    .filter(
      ({ asks }) =>
        waitNearOperator(asks) >= 0 &&
        !NOT.test(asks) &&
        !/^(?:history|previously)\b/i.test(asks)
    )
    .map(({ s }) => s);
  return {
    said: checkedWords(plain, now),
    waiting: waits
      .slice(0, WAITS_SHOWN)
      .map((s) => (s.length > 300 ? around(s) : s)),
    namesOperator: named.length > Math.min(waits.length, WAITS_SHOWN),
  };
}

/** The part of a long sentence that names the operator. */
function around(s: string): string {
  const at = waitNearOperator(s);
  const from = at > 150 ? s.indexOf(" ", at - 120) + 1 : 0;
  const part = s.slice(from, from + 290).trimEnd();
  return `${from > 0 ? "…" : ""}${part}${from + 290 < s.length ? "…" : ""}`;
}
