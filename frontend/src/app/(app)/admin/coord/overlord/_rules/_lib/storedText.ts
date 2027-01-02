/**
 * Text as coord stores it: what has to be taken out of a typed text, and the
 * labelled lines of `bounds`, read and written. Pure.
 */

import { CLAUSE_HEADER } from "../../../prompt-documents/_lib/clauseRows";
import type { Bounds, Draft } from "./ruleModel";
import { LABEL } from "./servedText";

/**
 * The lines of a typed or pasted text. Cut wherever Python's `splitlines` cuts, so
 * that no program behind the page sees another line than the page does.
 */
export function linesOf(text: string): string[] {
  return text.split(/\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/);
}

/** One line: coord ends a field at a blank line and a list item at its line. */
export function oneLine(text: string): string {
  // The blanks that Python's `split` knows and `\s` does not.
  return text
    .split(/[\s\u001c-\u001f\u0085]+/)
    .filter(Boolean)
    .join(" ");
}

/**
 * `text` as coord can store and return it: no blank lines, and no line that would
 * be read as the start of another field or another entry.
 */
export function storable(text: string): string {
  return linesOf(text)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const start = line.trimStart();
      if (LABEL.test(line)) return start.slice("- ".length);
      return start.startsWith(CLAUSE_HEADER.trim())
        ? start.slice("## ".length)
        : line;
    })
    .join("\n")
    .trim();
}

/** The draft as it will be stored: what the form shows before it is sent. */
export function storedDraft(draft: Draft): Draft {
  return {
    ...draft,
    title: oneLine(storable(draft.title)),
    when: storable(draft.when),
    then: storable(draft.then),
    except: draft.except.map((e) => oneLine(storable(e))).filter(Boolean),
    why: oneLine(draft.why),
  };
}

/** Why a draft cannot be saved yet; empty when it can. */
export function draftProblems(draft: Draft): string[] {
  const { title } = storedDraft(draft);
  if (!title) return ["Write one sentence that says what it does."];
  return title.length > 200
    ? ["The first sentence is longer than 200 characters."]
    : [];
}

/** `links` with every link of `prefix` replaced by `value` (null: removed). */
export function withLink(
  links: readonly string[],
  prefix: string,
  value: string | null
): string[] {
  const rest = links.filter((l) => !l.startsWith(prefix));
  return value === null
    ? rest
    : [...rest, prefix + oneLine(value).replace(/,/g, "")];
}

// ------------------------------------------------------- the lines of `bounds`

const WHY = "Why: ";
const BUILT_IN = "Built in: ";
const WORDS = /^The operator(?:, (\d{4}-\d{2}-\d{2}))?: "(.*)"$/s;
const CHANGED = /^Changed (\d{4}-\d{2}-\d{2}) by (.+?): (.*)$/s;
const ASKED =
  /^Asked (\d{4}-\d{2}-\d{2})(?:, session ([0-9a-f-]{36}))?: (.*)$/s;

/**
 * What the lines say. Nothing they hold is left out: a line without a label
 * belongs to the reason, and what stands on two lines is joined. Only of two
 * changes the last one counts.
 */
export function readBounds(text: string): Bounds {
  const why: string[] = [];
  const builtIn: string[] = [];
  const read: Bounds = {
    why: "",
    words: [],
    builtIn: "",
    changed: null,
    request: null,
  };
  for (const line of text.split("\n")) {
    const said = WORDS.exec(line);
    const change = CHANGED.exec(line);
    const asked = ASKED.exec(line);
    if (said) {
      read.words.push({ date: said[1] ?? "", text: said[2] ?? "" });
    } else if (change) {
      const [, date = "", by = "", reason = ""] = change;
      read.changed = { date, by, text: reason };
    } else if (asked) {
      const [, date = "", session, wanted = ""] = asked;
      const earlier = read.request;
      read.request = {
        date,
        session: session ?? earlier?.session ?? null,
        text: earlier ? `${earlier.text} ${wanted}` : wanted,
      };
    } else if (line.startsWith(BUILT_IN)) {
      builtIn.push(line.slice(BUILT_IN.length).trim());
    } else {
      why.push(line.startsWith(WHY) ? line.slice(WHY.length) : line);
    }
  }
  read.why = why.join("\n").trim();
  read.builtIn = builtIn.join(" ");
  return read;
}

export function boundsOf(parts: Bounds): string {
  const lines: string[] = [];
  if (parts.why.trim()) lines.push(WHY + oneLine(parts.why));
  for (const said of parts.words) {
    const date = said.date ? `, ${said.date}` : "";
    lines.push(`The operator${date}: "${oneLine(said.text)}"`);
  }
  if (parts.builtIn.trim()) lines.push(BUILT_IN + oneLine(parts.builtIn));
  if (parts.changed) {
    const { date, by, text } = parts.changed;
    lines.push(`Changed ${date} by ${oneLine(by)}: ${oneLine(text)}`);
  }
  if (parts.request) {
    const { date, session, text } = parts.request;
    const taken = session ? `, session ${session}` : "";
    lines.push(`Asked ${date}${taken}: ${oneLine(text)}`);
  }
  return lines.join("\n");
}

/** `bounds` without the line on its last change, which says nothing about the text. */
export function withoutLastChange(bounds: string): string {
  return bounds
    .split("\n")
    .filter((line) => !CHANGED.test(line))
    .join("\n");
}
