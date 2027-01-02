/**
 * Pure derivations for the pass drill-down on `/admin/coord/overlord/flow`,
 * the reader of coord's `GET /coord/overlord/passes[/{pass_id}]`.
 *
 * Same rule as `overlordFlowStatus.ts`: an entry that cannot be read makes the
 * whole list UNKNOWN (`null`). A shorter list would hide the very pass or
 * terminal an operator opened this panel to find.
 */

import type { ActivityHours } from "@/lib/api/operations/overlordActivity";
import { HOUR, NOT_KNOWN, counted } from "../../_lib/words";
import type { PassMode, PassScope } from "./overlordFlowStatus";
import { count, isObj, modeOf, scopeOf, str, time } from "./overlordFlowStatus";
import {
  reasonSentences,
  stateCounts,
  stateWords,
  withoutWords,
} from "./tabWords";

/** coord's `MAX_LIST_LIMIT`: asking for more is clamped, not refused. */
export const PASS_LIST_LIMIT = 200;

/** The query for a window's passes. `nowMs` is the caller's, so this stays pure. */
export function passesQuery(hours: ActivityHours, nowMs: number): string {
  const since = new Date(nowMs - hours * HOUR);
  const qs = new URLSearchParams();
  qs.set("since", since.toISOString());
  qs.set("limit", String(PASS_LIST_LIMIT));
  return qs.toString();
}

function strings(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((s) => typeof s === "string")
    ? (v as string[])
    : null;
}

export interface PassSummary {
  passId: string;
  deviceId: string | null;
  runnerPort: number | undefined;
  runnerBuild: string | null;
  scope: PassScope;
  mode: PassMode;
  /** `null` = the list did not arrive: unknown, never "none skipped". */
  skippedSteps: string[] | null;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | undefined;
  /** State in words → count, largest first; `null` = could not be read. */
  histogram: Array<[string, number]> | null;
  /** `triage-sessions.py` as run. */
  triageVersion: string | null;
  rowCount: number;
}

export interface PassList {
  passes: PassSummary[];
  /** How many passes match, when coord said. */
  total: number | undefined;
  /** `undefined` = coord did not say whether it cut the list. */
  truncated: boolean | undefined;
}

export interface PassRow {
  terminalId: string;
  claudeSessionId: string | null;
  sessionName: string | null;
  account: string | null;
  verdict: string;
  codes: string[];
  /** The round's own notes on the reason; `null` = they could not be read. */
  prose: string[] | null;
  action: string;
  actionOutcome: string | null;
}

export interface PassDetail extends PassSummary {
  /** UNKNOWN first, then by verdict and name, so the unread rows lead. */
  rows: PassRow[];
}

function histogramOf(raw: unknown): Array<[string, number]> | null {
  if (!isObj(raw)) return null;
  const states: Record<string, number> = {};
  for (const [verdict, n] of Object.entries(raw)) {
    const v = count(n);
    if (v === undefined) return null;
    states[verdict] = v;
  }
  return stateCounts(states);
}

function passOf(p: unknown): PassSummary | null {
  if (!isObj(p)) return null;
  const passId = str(p.pass_id);
  const startedAt = time(p.started_at);
  const rowCount = count(p.row_count);
  if (!passId || !startedAt || rowCount === undefined) return null;
  // `p.ended_at` present but unparseable would word a time it cannot state.
  if (p.ended_at !== null && p.ended_at !== undefined && !time(p.ended_at)) {
    return null;
  }
  return {
    passId,
    deviceId: str(p.device_id),
    runnerPort: count(p.runner_port),
    runnerBuild: str(p.runner_build),
    scope: scopeOf(p.scope),
    mode: modeOf(p.mode),
    skippedSteps: strings(p.skipped_steps),
    startedAt,
    endedAt: str(p.ended_at),
    exitCode: count(p.exit_code),
    histogram: histogramOf(p.verdict_histogram),
    triageVersion: isObj(p.overlord_versions)
      ? str(p.overlord_versions["triage-sessions.py"])
      : null,
    rowCount,
  };
}

/** Narrow coord's pass list. `null` = not a list answer, or an unreadable pass. */
export function readPassList(body: unknown): PassList | null {
  if (!isObj(body) || body.ok !== true || !Array.isArray(body.passes)) {
    return null;
  }
  const passes: PassSummary[] = [];
  for (const raw of body.passes) {
    const p = passOf(raw);
    if (!p) return null;
    passes.push(p);
  }
  return {
    passes,
    total: count(body.total_matching),
    truncated: typeof body.truncated === "boolean" ? body.truncated : undefined,
  };
}

function rowOf(r: unknown): PassRow | null {
  if (!isObj(r)) return null;
  const terminalId = str(r.terminal_id);
  const verdict = str(r.verdict);
  const action = str(r.action);
  const codes = strings(r.reason_codes);
  if (!terminalId || !verdict || !action || !codes) return null;
  // `detail` is free-form: absent `reasons` is none recorded, a malformed one
  // is unknown.
  const prose = isObj(r.detail) ? r.detail.reasons : null;
  return {
    terminalId,
    claudeSessionId: str(r.claude_session_id),
    sessionName: str(r.session_name),
    account: str(r.account),
    verdict,
    codes,
    prose: prose === undefined ? [] : strings(prose),
    action,
    actionOutcome: str(r.action_outcome),
  };
}

function rowOrder(a: PassRow, b: PassRow): number {
  const unknownFirst =
    Number(b.verdict === "UNKNOWN") - Number(a.verdict === "UNKNOWN");
  return (
    unknownFirst ||
    a.verdict.localeCompare(b.verdict) ||
    (a.sessionName ?? a.terminalId).localeCompare(b.sessionName ?? b.terminalId)
  );
}

/** Narrow coord's one-pass answer. `null` = unreadable pass or any unreadable row. */
export function readPassDetail(body: unknown): PassDetail | null {
  if (!isObj(body) || body.ok !== true || !isObj(body.pass)) return null;
  const pass = passOf(body.pass);
  if (!pass || !Array.isArray(body.pass.rows)) return null;
  const rows: PassRow[] = [];
  for (const raw of body.pass.rows) {
    const r = rowOf(raw);
    if (!r) return null;
    rows.push(r);
  }
  return { ...pass, rows: rows.sort(rowOrder) };
}

/** How many states the row's reason names before it says how many more. */
const REASON_STATES = 3;

/** What a round found: the largest numbers, and always the tabs it could not read. */
function foundWords({ histogram, rowCount }: PassSummary): string {
  if (histogram === null) return "What it found could not be read.";
  if (histogram.length === 0) {
    // Coord defaults an omitted histogram to `{}`, whatever rows the pass has.
    return rowCount === 0
      ? "No tab is recorded."
      : "What it found is not recorded.";
  }
  const shown = histogram.slice(0, REASON_STATES);
  const unread = histogram.find(([words]) => words === stateWords("UNKNOWN"));
  if (unread && !shown.includes(unread)) shown.push(unread);
  const words = shown.map(([state, n]) => `${n} ${state}`);
  const more = histogram.length - shown.length;
  if (more > 0) words.push(counted(more, "other state", "other states"));
  return `${words.join(" · ")}.`;
}

/** How a round ended; empty when every step was done. */
function endWords(exitCode: number | undefined): string {
  if (exitCode === undefined) return " How it ended is not known.";
  if (exitCode === 0) return "";
  return exitCode === 1
    ? " Something did not work or could not be confirmed."
    : " It ended with an error.";
}

/** What one round found and how it ended, in one line. */
export function passReason(p: PassSummary): string {
  return foundWords(p) + endWords(p.exitCode);
}

const STEPS = new Map([
  ["close", "closing finished sessions"],
  ["limit", "handing over sessions at their usage limit"],
  ["name", "naming sessions"],
  ["layout", "arranging the tabs"],
  ["nudge", "messages to stopped sessions"],
  // The daily round, which only finds out who needs a message, writes one of these.
  ["send", "sending the messages"],
  ["nudge_send", "sending the messages"],
]);

export function skippedWords({ skippedSteps }: PassSummary): string {
  if (skippedSteps === null) return "Which steps were left out is not known.";
  if (skippedSteps.length === 0) return "No step was left out.";
  const steps = skippedSteps.map((step) => STEPS.get(step) ?? "another step");
  return `Left out: ${[...new Set(steps)].join(", ")}.`;
}

const ACTIONS = new Map([
  ["close", "close the tab"],
  ["limit_handoff", "hand the session to another account"],
  ["name", "name the session"],
  ["nudge", "send a message"],
  ["layout", "arrange the tabs"],
]);

const OUTCOMES = new Map([
  ["done", "done"],
  ["sent_unconfirmed", "sent, not confirmed"],
  ["skipped", "left out after a second look"],
  ["failed", "failed"],
]);

/** What the round did with a tab: "send a message: done". */
export function actionWords(row: PassRow): string {
  if (row.action === "none") return "nothing";
  const action = ACTIONS.get(row.action) ?? "something else";
  const outcome = OUTCOMES.get(row.actionOutcome ?? "") ?? "outcome not known";
  return `${action}: ${outcome}`;
}

/** Why the tab is in its state; `null` when only the record itself says it. */
export function reasonsWords(row: PassRow): string | null {
  const sentences = reasonSentences(row.codes).join(" ");
  if (sentences) return sentences;
  if (row.codes.length > 0) return null;
  if (row.prose === null) return "not known: the reason could not be read";
  return row.prose.length > 0 ? null : "no reason recorded";
}

/** What has no words here, as it was recorded: shown only when asked for. */
export function asRecorded(row: PassRow): string[] {
  const noted = row.codes.length === 0 ? (row.prose ?? []) : [];
  const action =
    row.action === "none" || ACTIONS.has(row.action) ? [] : [row.action];
  return [...withoutWords(row.verdict, row.codes), ...action, ...noted];
}

/** Some rounds wrote down "unknown" in place of an account. */
export function accountWords(row: PassRow): string {
  return row.account === null || row.account === "unknown"
    ? NOT_KNOWN
    : row.account;
}

/** Says so when coord served fewer or more rows than the pass recorded. */
export function rowCountMismatch(p: PassDetail): string | null {
  return p.rows.length === p.rowCount
    ? null
    : `This round recorded ${counted(p.rowCount, "tab", "tabs")}, but ${p.rows.length} are listed here: the table is not complete.`;
}
