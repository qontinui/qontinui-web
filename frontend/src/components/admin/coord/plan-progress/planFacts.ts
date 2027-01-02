/**
 * The facts that decide a plan's state, and the sentences several states
 * share.
 *
 * `null` always means "not known". `readPlanProgress.ts` makes these facts
 * from everything a plan's page reads, `readPlanRow.ts` from one row of
 * coord's list.
 */

import type { Outlook } from "./outlook";
import type { ConfirmedPhases } from "./phaseProof";
import type { FailedStart } from "./starts";
import { unreadPlansWords } from "./waitWords";
import type { SessionMoment } from "./sessions";
import type { DocumentSays, StatusKind } from "./statusWords";
import type { LastChange } from "./types";
import { agoWords, counted, shortened } from "./words";

/** Something only the operator can settle, in words. */
export interface OpenAsk {
  kind: "question" | "approval" | "job";
  text: string;
  since: number | null;
  /** What happens after it; null when that is not known. */
  then: "session" | "session_with_others" | "nothing" | null;
}

/** A session that worked on the plan. */
export interface SessionFact {
  name: string | null;
  /** Its last report, or its start when it never reported. */
  lastAt: number | null;
  lastWas: SessionMoment;
  /** False only for one that has not ended. */
  over: boolean | null;
}

/** A pull request that has not landed, or of which nobody knows whether. */
export interface UnfinishedPullRequest {
  /** "#4760 in qontinui-coord"; null when a list only says that there is one. */
  name: string | null;
  open: boolean;
}

export interface PlanFacts {
  now: number;
  /** What to say while a part is still on its way, because "not known" would
   *  come too early; null when everything that can be read was read. */
  reading: string | null;
  status: {
    kind: StatusKind;
    word: string;
    since: number | null;
    /** It was in progress before. */
    wasStarted: boolean;
  } | null;
  documentSays: DocumentSays | null;
  /** False when nobody could look what its own text says. */
  documentRead: boolean;
  confirmed: ConfirmedPhases | null;
  asks: OpenAsk[] | null;
  /** More than these may be asked. */
  asksUnread: boolean;
  /** Sessions that reported work within the last hour. */
  working: { name: string | null; at: number | null }[] | null;
  outlook: Outlook | null;
  failedStart: FailedStart | null;
  unfinished: UnfinishedPullRequest[] | null;
  /** Landed pull requests that name no phase. */
  landedWithoutPhase: number;
  /** Coord counts it as stopped: no change for 14 days, and nothing next. */
  quiet: boolean | null;
  lastChangeAt: number | null;
  /** A pull request landed, and on which day is not known: `lastChangeAt` may
   *  be too early. */
  landedOnUnknownDay: boolean;
  /** What the last change was, as a sentence. */
  lastChangeWas: string | null;
  /** The newest first. */
  sessions: SessionFact[] | null;
  /** Plans it names as coming first whose state nobody read; null when it is
   *  not known whether it names any. */
  unreadPlans: number | null;
  /** Why it is marked as blocked, as a sentence. */
  blockedBecause: string | null;
  /** How many of its last sessions ended without saying that their work is
   *  complete, in a row. */
  incompleteSessions: number;
  /** Sessions of which coord does not know whether they belong to it. */
  unplaced: number;
  /** Nothing at all is recorded about work on it; null when that is not
   *  known. */
  untouched: boolean | null;
}

/** " 28 days ago", or nothing when the time is not known. */
export function ago(ms: number | null, now: number): string {
  return ms === null ? "" : ` ${agoWords(ms, now)}`;
}

/** "phase 3, the name." */
function missingWords({ number, name }: { number: string; name: string }) {
  const short = shortened(name, 90);
  const which = number === "" ? "" : `phase ${number}, `;
  return `${which}${short}${/[.!?…]$/.test(short) ? "" : "."}`;
}

/** "4 of 16 phases are confirmed." */
export function progressWords(c: ConfirmedPhases): string {
  const n = c.declared;
  if (c.wholePlan) return "One landed pull request covers the whole plan.";
  if (n === 0) return "It names no phases.";
  if (c.confirmed === n)
    return n === 1
      ? "Its one phase is confirmed."
      : n === 2
        ? "Both phases are confirmed."
        : `All ${n} phases are confirmed.`;
  if (c.confirmed === 0)
    return n === 1
      ? "Its one phase is not confirmed."
      : n === 2
        ? "Neither of its 2 phases is confirmed."
        : `None of its ${n} phases is confirmed.`;
  const count = `${c.confirmed} of ${n} phases ${c.confirmed === 1 ? "is" : "are"} confirmed.`;
  const [only] = c.left;
  return n - c.confirmed === 1 && only?.name
    ? `${count} Missing: ${missingWords(only)}`
    : count;
}

export function everyPhaseConfirmed(c: ConfirmedPhases): boolean {
  return c.wholePlan || (c.declared > 0 && c.confirmed === c.declared);
}

/** "1 of 4 phases is not confirmed", to go on after "but". */
export function notConfirmedWords(c: ConfirmedPhases): string {
  const n = c.declared - c.confirmed;
  if (c.declared === 1) return "its one phase is not confirmed";
  if (n === c.declared)
    return n === 2
      ? "neither of its 2 phases is confirmed"
      : `none of its ${n} phases is confirmed`;
  return `${n} of ${c.declared} phases ${n === 1 ? "is" : "are"} not confirmed`;
}

/** "#4784 in qontinui-coord has not landed." */
export function unfinishedWords(
  unfinished: readonly UnfinishedPullRequest[]
): string {
  const [only] = unfinished;
  if (unfinished.length === 1 && only)
    return only.open
      ? `${only.name ?? "A pull request"} has not landed.`
      : only.name === null
        ? "Whether all its pull requests have landed is not known."
        : `Whether ${only.name} has landed is not known.`;
  const open = unfinished.filter((p) => p.open).length;
  const unknown = unfinished.length - open;
  if (unknown === 0) return `${open} pull requests have not landed.`;
  return open === 0
    ? `Whether ${unknown} pull requests have landed is not known.`
    : `${open} of its pull requests ${open === 1 ? "has" : "have"} not landed, and of ${unknown} more that is not known.`;
}

const CHANGE_WORDS: Readonly<Record<string, string>> = {
  status: "The last change was a new status.",
  pull_request_landed: "The last change was a landed pull request.",
  phase_recorded: "The last change was proof recorded for a phase.",
  session_started: "The last change was the start of a session.",
};

/** What the last change was; null when that is not known. */
export function lastChangeWords(change: LastChange | null): string | null {
  return CHANGE_WORDS[change?.kind ?? ""] ?? null;
}

/** What every state of an unfinished plan can add, the most useful first. */
export function moreWords(
  f: PlanFacts,
  { withAge = true } = {}
): (string | null | false)[] {
  return [
    f.confirmed !== null && progressWords(f.confirmed),
    withAge &&
      f.lastChangeAt !== null &&
      (f.landedOnUnknownDay
        ? `The last known change was ${agoWords(f.lastChangeAt, f.now)}. When its pull requests landed is not known.`
        : `The last change was ${agoWords(f.lastChangeAt, f.now)}.`),
    unreadPlansWords(f.unreadPlans),
    f.confirmed !== null &&
      !everyPhaseConfirmed(f.confirmed) &&
      f.landedWithoutPhase > 0 &&
      `${counted(f.landedWithoutPhase, "landed pull request does", "landed pull requests do")} not say for which phase.`,
    f.working === null && "Whether a session works on it now is not known.",
    f.incompleteSessions > 1 &&
      `The last ${f.incompleteSessions} sessions did not report their work complete.`,
  ];
}
