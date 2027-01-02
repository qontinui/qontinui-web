/**
 * The words the follow-ups page shows: a readable first line for a note an
 * agent wrote, and the instructions a session is started with.
 */

import { formatAnchor, type OpenFollowup } from "./followupStatus";

/** A file, a line number or a commit in brackets: detail for the full note. */
const BRACKETED_REFERENCE =
  /\s*\((?=[^()]*(?:\/|\.[a-z]{1,4}\b|:\d|\b[0-9a-f]{7,40}\b))[^()]*\)/g;
/** "P5 web: ", "Phase 4.3: ": the plan's own numbering. */
const PHASE_LABEL =
  /^(?:P\d+|(?:Phase|Step)\s+\d+(?:\.\d+)*)(?:\s+[a-z-]+)?:\s+/i;
/** "src/lib/api.ts: ", "my-repo src/lib/: ", "driver.rs:12-40: ". */
const FILE_LABEL =
  /^(?:[\w.-]+\s+)?[^\s:]*(?:\/|\.[a-z]{1,4}(?=:))[^\s:]*(?::[\d,-]+)?:\s+/i;
/** "phases/verification.rs:178" reads as "verification.rs". */
const FILE_PATH =
  /(?:[\w.@-]+\/)*([\w-]+\.[a-z]{1,4})(?::\d[\d,-]*)?(?![\w/.])/g;
const FIRST_SENTENCE =
  /^.{25,}?(?:(?<!\b(?:e\.g|i\.e|vs|cf|etc))[.!?;](?=\s)|\s(?:--|—)(?=\s))/;

/**
 * The note's first sentence without file references and code marks. Only a
 * line to scan by: the opened row shows the note itself, unshortened.
 */
export function followupTitle(note: string): string {
  const flat = note.replace(/\s+/g, " ").trim();
  const bare = flat
    .replace(/`|\*\*/g, "")
    .replace(/^(?:#+|[-*])\s+/, "")
    .replace(BRACKETED_REFERENCE, "")
    .replace(PHASE_LABEL, "")
    .replace(FILE_LABEL, "")
    .replace(FILE_PATH, "$1")
    .trim();
  const sentence = (FIRST_SENTENCE.exec(bare)?.[0] ?? bare)
    .replace(/\s*(?:[.;]|--|—)$/, "")
    .trim();
  if (sentence === "") return flat;
  // A plain word gets its capital; a name from the code keeps its spelling.
  return /^[a-z]+(?:\s|$)/.test(sentence)
    ? sentence.charAt(0).toUpperCase() + sentence.slice(1)
    : sentence;
}

/** "3 days", "1 day", "today"; `null` when it is unknown. */
export function daysText(days: number | null | undefined): string | null {
  if (typeof days !== "number" || Number.isNaN(days)) return null;
  const whole = Math.floor(days);
  if (whole < 1) return "today";
  return whole === 1 ? "1 day" : `${whole.toLocaleString("en-US")} days`;
}

/** "waiting 74 days", "waiting 71 to 74 days"; an unknown age is said. */
export function waitingText(followups: readonly OpenFollowup[]): string {
  const ages = followups
    .map((f) => f.age_days)
    .filter((d): d is number => typeof d === "number" && !Number.isNaN(d))
    .map(Math.floor);
  if (ages.length < followups.length) return "waiting for an unknown time";
  const least = Math.min(...ages);
  const most = Math.max(...ages);
  if (most < 1) return "left today";
  return least === most
    ? `waiting ${daysText(most)}`
    : `waiting ${Math.max(0, least).toLocaleString("en-US")} to ${daysText(most)}`;
}

/** What to give a session so that it can do the work and record the outcome. */
export function followupInstructions(followup: OpenFollowup): string {
  const { note, from_title, from_slug } = followup;
  const route = `/api/v1/plan-library/edges/${followup.edge_id}`;
  const files = (followup.anchors ?? []).map((a) => `- ${formatAnchor(a)}`);
  const pr = followup.state === "fixing" ? followup.resolution_pr : null;
  return [
    pr
      ? `Finish this follow-up. ${pr} is meant to fix it and has not landed: get it landed, or put the follow-up back.`
      : "Do this follow-up. A plan left it behind and nobody has picked it up.",
    "",
    note.trim(),
    "",
    `Left behind by: ${from_title} (${from_slug})`,
    ...(files.length > 0 ? ["Files it names:", ...files] : []),
    "",
    "First check on the current main branch that it is still true. Then record the outcome:",
    ...(pr
      ? [
          `- The pull request will not land: POST ${route}/resolution {"resolution": "open", "resolution_note": "<why>"}`,
        ]
      : [
          `- Your fix is in an open pull request: POST ${route}/resolution {"resolution": "fixing", "resolution_pr": "<owner/name#number>"}`,
          `- It was fixed before: the same route, {"resolution": "already_fixed", "resolution_commit": "<sha>"}`,
          `- It should not be done: the same route, {"resolution": "dismissed", "resolution_note": "<why>"}`,
          `- It is too big for one change: write a plan for it, then PATCH ${route} {"to_id": "<the plan's artifact id>"}`,
        ]),
  ].join("\n");
}
