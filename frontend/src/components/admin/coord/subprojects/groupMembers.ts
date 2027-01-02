/**
 * What belongs to a session group, in the words of a plan's page: its
 * sessions, its gates, its pull requests and the note for the next session.
 *
 * A list that coord did not send is null, and no count stands for it.
 */

import { gateVerdictGroupOf } from "@/app/(app)/admin/coord/gates/gateStatus";
import { kindWords } from "@/components/admin/coord/plan-progress/conditionWords";
import { gateHref } from "@/components/admin/coord/plan-progress/links";
import {
  END_NOT_KNOWN,
  type SessionLine,
} from "@/components/admin/coord/plan-progress/sessions";
import {
  afterWhen,
  counted,
  HOUR,
  msOf,
  repoName,
  sessionName,
  withoutMarks,
} from "@/components/admin/coord/plan-progress/words";
import type {
  SubprojectDetailResponse,
  SubprojectMemberGate,
  SubprojectMemberPr,
  SubprojectMemberSession,
} from "@/lib/api/operations/coordSubprojects";
import { githubPrUrl } from "./subprojectStatus";

export interface NamedSession {
  id: string;
  /** Null when the session is not one of the group's. */
  name: string | null;
}

export function sessionOf(
  detail: SubprojectDetailResponse,
  id: string
): NamedSession {
  const own = detail.sessions?.find((s) => s.agent_session_id === id);
  return { id, name: sessionName(own?.name) };
}

const isOrAre = (n: number, one: string, many: string) =>
  n === 1 ? one : many;

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const CAME_BY: Readonly<Record<string, string | undefined>> = {
  root: "started this group",
  parent: "started by another session of this group",
  gate_continuation: "started by one of its gates",
  work_unit_dispatch: "started for one of its plans",
  spawn: "started from this page",
  declared: "said that it belongs to this group",
  operator_move: "was moved here by hand",
  auto_attach: "was added automatically",
  followup_edge: "came with a follow-up of one of its plans",
  split: "came from another group",
  backfill: "was found afterwards",
  merge: "came with a merged group",
  anchor: "went on with work of this group",
  work_evidence: "worked on the code of this group",
};

const PR_CLAIM = /^claim:pr:([\w.-]+\/[\w.-]+)#(\d+)$/;

function cameBy({
  joined_via,
  via_ref,
}: Pick<SubprojectMemberSession, "joined_via" | "via_ref">): string {
  const pr = joined_via === "anchor" ? PR_CLAIM.exec(via_ref ?? "") : null;
  if (pr) return `went on with #${pr[2]} in ${repoName(pr[1] ?? "")}`;
  return Object.hasOwn(CAME_BY, joined_via)
    ? (CAME_BY[joined_via] ?? "")
    : "belongs to this group";
}

/** What made a session come to the group, where a person can open it. */
export function cameFrom(
  s: Pick<SubprojectMemberSession, "joined_via" | "via_ref">
): { words: string; href: string } | null {
  if (s.joined_via === "gate_continuation" && s.via_ref)
    return { words: "Open its gate", href: gateHref(s.via_ref) };
  const pr = PR_CLAIM.exec(s.via_ref ?? "");
  const href = pr && githubPrUrl(`${pr[1]}#${pr[2]}`);
  return pr && href
    ? { words: `Open #${pr[2]} in ${repoName(pr[1] ?? "")}`, href }
    : null;
}

const SILENT = "went silent";

/** A session that reports does so within minutes of its start. */
const REPORTS_WITHIN = HOUR;

function endOf(
  s: SubprojectMemberSession,
  now: number
): Pick<SessionLine, "end" | "over"> {
  if (s.pending) {
    const waiting =
      s.liveness !== "closed" && now - (msOf(s.added_at) ?? 0) < REPORTS_WITHIN;
    return waiting
      ? { end: "not reported yet", over: false }
      : { end: "never reported", over: true };
  }
  if (s.session_status === "finished") return { end: "finished", over: true };
  switch (s.liveness) {
    case "live":
      return { end: "not finished yet", over: false };
    case "closed":
      return { end: "closed", over: true };
    case "stale":
      return { end: SILENT, over: true };
    default:
      return { end: END_NOT_KNOWN, over: null };
  }
}

function lastOf(
  s: SubprojectMemberSession
): Pick<SessionLine, "lastAt" | "lastWas"> {
  const ended = s.liveness === "closed" ? msOf(s.closed_at) : null;
  if (ended !== null) return { lastAt: ended, lastWas: "ended" };
  const reported = msOf(s.last_seen);
  return reported !== null
    ? { lastAt: reported, lastWas: "reported" }
    : { lastAt: msOf(s.added_at), lastWas: "started" };
}

/** Those that have not ended first, then the newest. */
export function groupSessions(
  detail: SubprojectDetailResponse,
  now: number
): SessionLine[] | null {
  if (!Array.isArray(detail.sessions)) return null;
  return detail.sessions
    .map((s, i): SessionLine => {
      const { end, over } = endOf(s, now);
      return {
        key: s.agent_session_id ?? s.coord_session_id ?? `session-${i}`,
        id: s.agent_session_id,
        name: sessionName(s.name),
        computer: s.device_name,
        what: cameBy(s),
        phases: [],
        startedAt: msOf(s.first_seen) ?? msOf(s.added_at),
        ...lastOf(s),
        end,
        over,
        closingLine: s.finish_reason?.trim() || null,
        incomplete: over === true && end !== "finished",
      };
    })
    .sort(
      (a, b) =>
        Number(a.over !== false) - Number(b.over !== false) ||
        (b.lastAt ?? 0) - (a.lastAt ?? 0)
    );
}

/** "66 sessions", or "At least 66 sessions" when coord could not count them. */
export function manySessions(detail: SubprojectDetailResponse): string {
  const total = detail.subproject.sessions?.total ?? null;
  return total === null
    ? `At least ${counted(detail.sessions?.length ?? 0, "session")}`
    : counted(total, "session");
}

export function sessionsWords(
  detail: SubprojectDetailResponse,
  sessions: readonly SessionLine[] | null
): string {
  if (sessions === null) return "Which sessions it has could not be read.";
  const open = sessions.filter((s) => s.over === false).length;
  const silent = sessions.filter((s) => s.end === SILENT).length;
  const unknown = sessions.filter((s) => s.over === null).length;
  const number = (n: number) => (n === 1 ? "one" : String(n));
  const rest = sessions.length - open - silent - unknown;
  const parts = [
    open > 0 && `${number(open)} ${isOrAre(open, "has", "have")} not ended yet`,
    silent > 0 && `${number(silent)} went silent`,
    unknown > 0 && `of ${number(unknown)} the end is not known`,
    open === 0 && rest > 0 && "the others have ended",
  ].filter((p): p is string => p !== false);
  const ends =
    sessions.length === 1
      ? open === 1
        ? "it has not ended yet"
        : silent === 1
          ? "it went silent"
          : unknown === 1
            ? "whether it has ended is not known"
            : "it has ended"
      : rest === sessions.length
        ? "all have ended"
        : parts.join(", ");
  return `${manySessions(detail)}. ${ends.charAt(0).toUpperCase()}${ends.slice(1)}.`;
}

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

export interface GroupGate {
  id: string;
  name: string;
  /** The word for what it waits for: "Pull request". */
  tag: string;
  open: boolean;
  /** How it stands, beside its name. */
  reason: string;
  /** Whole sentences for the opened line. */
  says: string[];
  setBy: NamedSession | null;
  /** Coord's own names, for the last line. */
  raw: string;
}

/** What followed the end of a gate that can start a session. */
const AFTER_IT: Readonly<Record<string, string | undefined>> = {
  work_completed: "a session did its work after it",
  spawned: "a session started after it",
  work_abandoned: "the session after it gave up",
  work_unreported: "the session after it never reported",
  spawn_failed: "the session after it never started",
  cancelled: "its session was called off",
  never_dispatched: "its session has not started yet",
  published_awaiting_spawn: "its session is about to start",
  held_by_sibling: "its session waits for another gate",
};

const MOVED: Readonly<Record<string, string | undefined>> = {
  not_watched: "Nothing is known to move it.",
  unknown: "Whether anything moves it is not known.",
  landed: "That has happened. The next check ends the wait.",
};

type GateWords = Pick<GroupGate, "open" | "reason" | "says">;

function openGate(g: SubprojectMemberGate): GateWords {
  const starts = g.continuation_state !== null;
  const mover = g.mover?.state ?? "unknown";
  const reason =
    mover === "not_watched"
      ? "waits, nothing is known to move it"
      : mover === "landed"
        ? "is about to end"
        : starts
          ? "waits, then a session starts"
          : "waits, no session starts after it";
  const moved = Object.hasOwn(MOVED, mover) ? MOVED[mover] : undefined;
  return {
    open: true,
    reason,
    says: [
      `Waits until ${afterWhen(kindWords(g.predicate_kind).line)}.`,
      moved,
      starts ? "Then a session starts." : "No session starts after it.",
    ].filter((s): s is string => s !== undefined),
  };
}

function gateWords(g: SubprojectMemberGate): GateWords {
  const verdict = gateVerdictGroupOf(g.verdict ?? "");
  if (verdict === "pending" || verdict === "evaluating") return openGate(g);
  const { line } = kindWords(g.predicate_kind);
  const over = (reason: string, ...more: string[]): GateWords => ({
    open: false,
    reason,
    says: [`Waited until ${afterWhen(line)}.`, ...more],
  });
  if (verdict === "withdrawn") return over("taken back", "It was taken back.");
  if (verdict === "failed")
    return over("can no longer end", "That can no longer happen.");
  if (verdict === null)
    return over("how it stands is not known", "How it stands is not known.");
  const state = g.continuation_state;
  if (state === null) return over("over", "That happened.");
  const after = Object.hasOwn(AFTER_IT, state) ? AFTER_IT[state] : undefined;
  const words = after ?? "what followed is not known";
  return over(`over, ${words}`, `That happened, and ${words}.`);
}

const stuck = (g: SubprojectMemberGate) => g.mover?.state === "not_watched";

/** Open ones first, and among them those that nothing moves. */
export function groupGates(
  detail: SubprojectDetailResponse
): GroupGate[] | null {
  if (!Array.isArray(detail.gates)) return null;
  const rank = (open: boolean, g: SubprojectMemberGate) =>
    !open ? 2 : stuck(g) ? 0 : 1;
  return detail.gates
    .map((g) => {
      const words = gateWords(g);
      const { label, line } = kindWords(g.predicate_kind);
      const gate: GroupGate = {
        id: g.gate_id,
        name: withoutMarks(g.phase_name ?? "") || line,
        tag: label,
        ...words,
        setBy:
          g.registered_by_session === null
            ? null
            : sessionOf(detail, g.registered_by_session),
        raw: [
          g.predicate_kind,
          g.verdict,
          g.mover?.state,
          g.continuation_state,
          g.gate_id,
        ]
          .filter(Boolean)
          .join(" · "),
      };
      return { gate, rank: rank(words.open, g) };
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ gate }) => gate);
}

/** Coord lists no more of them. */
const MOST_GATES = 100;

/** "25 of its 66 sessions" when coord read the gates of no more; else null.
 *  Its own total leaves out starts that never reported, so the page's does. */
export function partReadWords({
  members_read: read,
  members_total: total,
  subproject,
}: SubprojectDetailResponse): string | null {
  if (typeof read !== "number" || typeof total !== "number" || read >= total)
    return null;
  const all = subproject.sessions?.total ?? null;
  return `${read} of its ${all === null ? "" : `${all} `}sessions`;
}

export function gatesWords(
  detail: SubprojectDetailResponse,
  gates: readonly GroupGate[] | null
): string {
  if (gates === null) return "Which gates it has could not be read.";
  const open = gates.filter((g) => g.open).length;
  const part = partReadWords(detail);
  const full = gates.length >= MOST_GATES;
  const more = part
    ? ` Only ${part} were read, so there may be more.`
    : full
      ? " There may be more."
      : "";
  if (gates.length === 0)
    return part ? `None is known.${more}` : "It has none.";
  if (open > 0)
    return `${open} still ${isOrAre(open, "waits", "wait")}.${more}`;
  return `${full ? `None of the ${gates.length} listed waits` : "None waits"} any more.${more}`;
}

// ---------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------

export interface GroupPullRequest {
  repo: string;
  number: number;
  state: string;
  author: NamedSession | null;
}

/** Each state with its words, in the order of the list. */
const PR_STATES: readonly (readonly [
  state: string | null,
  words: string,
  counted: string,
])[] = [
  ["draft", "open, a draft", "open"],
  ["open", "open", "open"],
  ["merged", "landed", "landed"],
  ["closed", "closed", "closed"],
  [null, "not known", "not known"],
];

function prState(p: SubprojectMemberPr) {
  const state = p.state?.toLowerCase() ?? null;
  const at = PR_STATES.findIndex(([s]) => s === state);
  const rank = at === -1 ? PR_STATES.length - 1 : at;
  const [, words = "not known", many = "not known"] = PR_STATES[rank] ?? [];
  // A draft is open too: both stand together, the newest first.
  return { rank: many === "open" ? 0 : rank, words };
}

export function groupPullRequests(
  detail: SubprojectDetailResponse
): GroupPullRequest[] | null {
  if (!Array.isArray(detail.prs)) return null;
  return detail.prs
    .map((p) => ({ p, ...prState(p) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ p, words }) => ({
      repo: p.repo,
      number: p.number,
      state: words,
      author:
        p.author_agent_session_id === null
          ? null
          : sessionOf(detail, p.author_agent_session_id),
    }));
}

export function pullRequestsWords(
  detail: SubprojectDetailResponse,
  prs: readonly GroupPullRequest[] | null
): string {
  if (prs === null) return "They could not be read.";
  if (prs.length === 0) return "None is known.";
  const counts = new Map<string, number>();
  for (const p of prs) {
    const many = PR_STATES.find(([, words]) => words === p.state)?.[2] ?? "";
    counts.set(many, (counts.get(many) ?? 0) + 1);
  }
  const parts = [...counts].map(([words, n]) => `${n} ${words}`).join(", ");
  const total = Math.max(detail.prs_total ?? 0, prs.length);
  const many = counted(total, "pull request");
  return total > prs.length
    ? `${many}. Of the ${prs.length} listed: ${parts}.`
    : `${many}: ${parts}.`;
}

// ---------------------------------------------------------------------------
// The note
// ---------------------------------------------------------------------------

export interface GroupNote {
  text: string;
  by: NamedSession | null;
  at: number | null;
}

/** What one of its sessions left for the next one. */
export function groupNote(detail: SubprojectDetailResponse): GroupNote | null {
  const {
    next_steps_note: note,
    next_steps_note_by: by,
    next_steps_note_at: at,
  } = detail.subproject;
  const text = note?.trim();
  if (!text) return null;
  const id = /^session:(.+)$/.exec(by ?? "")?.[1];
  return { text, by: id ? sessionOf(detail, id) : null, at: msOf(at) };
}
