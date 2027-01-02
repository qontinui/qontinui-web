import { withoutMarks } from "./words";

const SUMMARY = /^(?:> ?)?Summary: ?(.*)$/;
/** Where the line after it starts something new: "Status:", "- a point", a
 *  rule, a table, a comment. Any other word with a colon goes on with it, and
 *  so does one of these in the middle of a sentence. */
const NEW_LINE =
  /^(?:#|[-*+] |\d+[.)] |---|\||<!--|(?:Status|Created|Date|Author|Owner|Session|Lane|Scope|Checks|Repos?|Repositor(?:y|ies)|Work[- ][Uu]nit|Plan|Tenant|Depends[- ][Oo]n|Supersedes|Superseded[- ][Bb]y|Replaces|Related|Source|Origin|Priority|Intake-exempt|Vetted|Audience|Delivers|Resolves-Followup)\b[^:]{0,40}:)/;
/** A summary stands at the top of a plan, in its record or right after it. */
const TOP = 80;

/** The plan's own "Summary:" line, or null when it has none. */
export function summaryOf(body: string): string | null {
  const lines = body.split(/\r?\n/, TOP).map(withoutMarks);
  const at = lines.findIndex((line) => SUMMARY.test(line));
  if (at < 0) return null;
  const words = [SUMMARY.exec(lines[at] ?? "")?.[1] ?? ""];
  for (const line of lines.slice(at + 1)) {
    const text = line.replace(/^> ?/, "");
    if (text === "" || NEW_LINE.test(text)) break;
    words.push(text);
  }
  return words.join(" ").trim() || null;
}
