/** The checking record at the top of a plan's text, taken apart. Pure (R8). */

/** "Status: …", "**Status (2026-12-02): …**", "> **Status — …". */
const STATUS =
  /^>?[ \t]*\**(?:implementation )?status\**[ \t]*(?:\([^)\n]*\)|\d{4}-\d{2}-\d{2})?\**[ \t]*(?::|[—–-][ \t])/i;
/** Lines about the plan itself, wherever they stand in the block. */
const ABOUT_PLAN =
  /^\**(?:depends[- ]on(?:,? (?:per phase|resolved))?|repos?(?:\(s\))?|repositories|area|initiative-item|parent(?: plan)?|relate[sd](?: to)?|goal|summary|tl;dr|why|problem|origin|done when|difficulty|open|still open|remaining|for user|needs|blocked on|operator (?:decision|order|request)s?[^:\n]{0,40})\**[ \t]*(?:\([^)\n]*\))?\**:/i;
/** It waits, said in a line of its own; a wrapped "held" is not one. */
const HELD_LINE =
  /^[*`]*(?:HELD|BLOCKED|ON HOLD|PAUSED|PARKED|Held behind|Held:|Blocked:)/;
/** Lines of the checking record. */
const RECORD_KEY =
  /^\**(?:(?:previous(?:ly)?|prior|earlier|original|superseded)\b|status\b|re-?vet|vet(?:ted)?\b|verified|verification|deliver(?:y|ed)|read\b|checks\b|independence|history|commits|phases? \d|phase-claimable|phase tasks|progress|update[sd]?\b|amended|adopted|started from|defects found|auto-fixed|surfaced for user|served policy|evidence|advocate|policy|security surface|lane\b|claims?\b|intake|repo[_ ]intake|resolved-divergence|work unit|gates?\b|pr marker|prs?\b|pre-pr|landed|shipped|decided by|found\b|findings?\b|note\b|review\b|measured|ground truth)[^:\n]{0,50}:/i;
const KEYED = /^\**[A-Z][\w /()'-]{1,44}\**[ \t]*(?:\([^)\n]*\))?\**:/;
const LIST = /^(?:[-*+] |\d+[.)] )/;
const HEADING = /^#{1,6} /;
const VETTED = /^[ \t]*(?:re-?)?vetted-by\b[^:\n]{0,40}:[ \t]*(.*)$/im;
/** The plan does not go on, or its check did not hold: that is not folded. */
const STANDS_STILL =
  /^(?:blocked|held|on hold|stopp?ed|stop|paused|parked|waiting|refuted)\b/i;
/** The same of a plan under way, or of a part of it: "Phase 4 HELD". */
const THEN_HELD =
  /^(?!SHIPPED|SUPERSEDED|OBSOLETE).*\b(?:HELD|BLOCKED|ON HOLD|PAUSED|PARKED|STOPPED)\b/;
/** An order not to start, wherever in the record it stands, in any case. */
const DO_NOT_START =
  /\b(?:do|must|should) not (?:yet )?(?:be )?(?:implement|build|start)(?:ed)?\b(?! (?:on|from|with)\b)|(?<!\b(?:was|were|been|is|are|be) )\bheld(?: until\b| behind\b|:| ?[—–] )/i;
/** The plan is over: what once held it does not matter. */
const OVER = /^(?:shipped|superseded|obsolete|implemented|complete|done)\b/i;
/** A verdict that is none or not a good one. In capitals: it is a stamp. */
const NO_PASS =
  /\b(?:REFUTED|UNKNOWN|UNVETTED|INCONCLUSIVE|FALSIFIED|REJECTED|FAILED|NOT[ _]VETTED|NOT[ _]READY)\b/;
const BAD_VERDICT = new RegExp(
  `\\b(?:verdict|VERDICT|Verdict)\\b[^.;\\n]{0,30}?${NO_PASS.source}`
);
/** A short status says what the plan is at; it stays. */
const SHORT = 280;
/** Lines up to this long are taken for wrapped by hand. */
const WRAPPED = 120;

export interface SplitText {
  /** Null when the text does not open with a record. */
  record: {
    markdown: string;
    /** The status line in full, folded or not. */
    status: string;
  } | null;
  rest: string;
}

const bare = (line: string) => line.replace(/^>[ \t]?/, "").trim();

/** Did the writer end the line here, or only the width of the page? */
function endedHere(line: string, next: string, width: number): boolean {
  const first = next.split(/\s/, 1)[0] ?? "";
  return line.length > WRAPPED || line.length + 1 + first.length <= width;
}

interface Part {
  kind: "status" | "record" | "plan";
  lines: string[];
}

/** The leading block, line by line: what is record and what is about the plan. */
function leadingParts(lines: readonly string[]): {
  parts: Part[];
  end: number;
} {
  const parts: Part[] = [{ kind: "status", lines: [lines[0] ?? ""] }];
  const blank = lines.findIndex((l) => l.trim() === "");
  const width = Math.max(
    0,
    ...lines
      .slice(0, blank < 0 ? undefined : blank)
      .map((l) => l.length)
      .filter((n) => n <= WRAPPED)
  );
  let paragraph = false;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const part = parts.at(-1)!;
    if (HEADING.test(line)) return { parts, end: i };
    if (line.trim() === "") {
      const next = lines.slice(i).find((l) => l.trim() !== "");
      if (next === undefined || !RECORD_KEY.test(bare(next))) {
        return { parts, end: i };
      }
      part.lines.push(line);
      continue;
    }
    const text = bare(line);
    if (text === "") {
      part.lines.push(line);
      paragraph = true;
      continue;
    }
    const before = lines[i - 1] ?? "";
    const item = text.replace(LIST, "");
    const start = (kind: Part["kind"]) => parts.push({ kind, lines: [line] });
    if (ABOUT_PLAN.test(item) || HELD_LINE.test(item)) start("plan");
    else if (RECORD_KEY.test(item)) start("record");
    else if (LIST.test(text) || /^>?[ \t]{2,}\S/.test(line))
      part.lines.push(line);
    else if (paragraph) start("plan");
    else if (KEYED.test(text) && endedHere(before, line, width)) start("plan");
    else if (
      part.kind === "status" &&
      /[.!?)][*`_]*\s*$/.test(before) &&
      !/^[a-z]/.test(text) &&
      endedHere(before, line, width)
    ) {
      // A sentence of its own under the status is about the plan.
      start("plan");
    } else part.lines.push(line);
    paragraph = false;
  }
  return { parts, end: lines.length };
}

const joined = (parts: readonly Part[]) =>
  parts
    .flatMap((p) => p.lines)
    .join("\n")
    .trim();

export function splitRecord(text: string): SplitText {
  const none = { record: null, rest: text };
  const start = text.replace(/\r\n?/g, "\n").trimStart();
  if (!STATUS.test(start)) return none;
  const lines = start.split("\n");
  const { parts, end } = leadingParts(lines);
  const status = statusText(parts[0]!.lines.join("\n"));
  const stays = (p: Part) =>
    p.kind === "plan" ||
    (!OVER.test(status) && DO_NOT_START.test(plainLines(p.lines.join(" ")))) ||
    (p.kind === "status" &&
      (STANDS_STILL.test(status) ||
        THEN_HELD.test(status) ||
        NO_PASS.test(firstWords(status))));
  const markdown = joined(parts.filter((p) => !stays(p)));
  const rest = [joined(parts.filter(stays)), lines.slice(end).join("\n").trim()]
    .filter((part) => part !== "")
    .join("\n\n");
  // A text that is all record has nothing else to show.
  if (rest === "" || markdown === "") return none;
  if (markdown.length < SHORT && !VETTED.test(plainLines(markdown))) {
    return none;
  }
  return { record: { markdown, status }, rest };
}

/** The status without its own name. */
function statusText(markdown: string): string {
  return plainLines(markdown).replace(STATUS, "").replace(/\s+/g, " ").trim();
}

/** What the status says first: its first sentence, or as much as fits. */
function firstWords(status: string): string {
  const sentence = /^.*?(?=[.;](?:\s|$))/.exec(status)?.[0] ?? status;
  if (sentence.length <= 100) return sentence;
  return `${sentence.slice(0, sentence.lastIndexOf(" ", 100))}…`;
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
function checkedWords(plain: string, status: string, now: Date): string {
  const by = VETTED.exec(plain)?.[1]?.trim() ?? "";
  if (
    /^[\s(["_]*(?:$|(?:none|no|not|nobody|pending|tbd|n\/a|unvetted|unknown)(?![a-z])|[-–—])/i.test(
      by
    ) ||
    /\b(?:inherited|not re-?run)\b/i.test(firstWords(by)) ||
    BAD_VERDICT.test(plain) ||
    NO_PASS.test(firstWords(by)) ||
    NO_PASS.test(firstWords(status))
  ) {
    return "Status notes by agents.";
  }
  // The line itself is rarely dated; the status or the history says when.
  const iso =
    /\b\d{4}-\d{2}-\d{2}\b/.exec(by)?.[0] ??
    [
      ...`${status}\n${plain}`.matchAll(
        /\bvetted\b\W{0,4}(\d{4}-\d{2}-\d{2})\b/gi
      ),
    ]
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
  /(?<![\w-])(?:operator|user)\b(?!['’]s? (?:direction|instruction|order|request)| (?:direction|instruction|order|request|console|page|surface|box|machine|home)s?\b)|\byour (?:approval|answer|decision|go-ahead|sign-off)\b/i;
/** Any way a person is meant; "operator console" is a place. */
const NAMED =
  /(?<![\w-])(?:operator(?:_\w+)?|user|human)s?\b(?!['’]s? (?:console|page|surface|box|machine|home)s?\b| (?:console|page|surface|box|machine|home)s?\b)|\b(?:waiting|blocked) (?:on|for) you\b|\byour (?:approval|answer|decision|go-ahead|sign-off)\b/i;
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
  /** What the plan is at: the first words of its status. */
  status: string;
  /** What the folded record says, in a line. */
  said: string;
  /** What it says waits for the operator, in its own words. */
  waiting: string[];
  /** It names the operator in a way that is not understood here. */
  namesOperator: boolean;
}

export function recordLine(
  { markdown, status }: { markdown: string; status: string },
  now: Date
): RecordLine {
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
    status: firstWords(status),
    said: checkedWords(plain, status, now),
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
