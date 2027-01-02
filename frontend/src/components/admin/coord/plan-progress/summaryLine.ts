import { withoutMarks } from "./words";

const SUMMARY = /^(?:> ?)?Summary: ?(.*)$/;
/** Where the line after it starts something new: "Status:", "- a point". */
const NEW_LINE = /^(?:#|[-*+] |\d+[.)] |[A-Z][\w ()/'-]{1,40}:)/;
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
