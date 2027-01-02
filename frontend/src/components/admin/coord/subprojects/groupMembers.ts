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
  capitalised,
  closingWords,
  counted,
  DAY,
  dayWords,
  listWords,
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

// ---------------------------------------------------------------------------
// What was read
// ---------------------------------------------------------------------------

/** Coord says of each part of a group whether it could read it. */
export const wasRead = (
  detail: SubprojectDetailResponse,
  source: string
): boolean =>
  !(detail.verdict?.sources ?? []).some(
    (s) => s.source === source && s.state !== "read"
  );

export type GroupPart = "work_units" | "sessions" | "gates";
const PARTS: readonly GroupPart[] = ["work_units", "sessions", "gates"];

/** The rows of a part; null when nobody could look. An empty list that coord
 *  could not read says nothing about what the group holds. */
export function rowsOf<P extends GroupPart>(
  detail: SubprojectDetailResponse,
  part: P
): SubprojectDetailResponse[P] | null {
  const rows = detail[part];
  return Array.isArray(rows) && (rows.length > 0 || wasRead(detail, part))
    ? rows
    : null;
}

/** A part that the newest answer could not read stays as it was before. */
export function withEarlierParts(
  next: SubprojectDetailResponse,
  before: SubprojectDetailResponse | null
): { detail: SubprojectDetailResponse; kept: GroupPart[] } {
  const kept = PARTS.filter(
    (part) =>
      rowsOf(next, part) === null &&
      before !== null &&
      (rowsOf(before, part)?.length ?? 0) > 0
  );
  return {
    detail: {
      ...next,
      ...Object.fromEntries(kept.map((part) => [part, before?.[part]])),
    },
    kept,
  };
}

// ---------------------------------------------------------------------------

export interface NamedSession {
  id: string;
  /** Null when it has none, and when it is not one of the group's. */
  name: string | null;
  /** Whether it is one of the group's. */
  own: boolean;
}

export const NAMELESS = "a session without a name";

/** What a session is called where its name should stand. */
export const calledWords = ({ name, own }: NamedSession): string =>
  name ?? (own ? NAMELESS : "another session");

export function sessionOf(
  detail: SubprojectDetailResponse,
  id: string
): NamedSession {
  const own = detail.sessions?.find((s) => s.agent_session_id === id);
  return { id, name: sessionName(own?.name), own: own !== undefined };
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

const PR_CLAIM = /^(?:claim:pr:)?([\w.-]+\/[\w.-]+)#(\d+)$/;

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
const NEVER_REPORTED = "never reported";
const NOT_REPORTED_YET = "not reported yet";

/** So long a start is handed to computers before coord gives it up. */
const REPORTS_WITHIN = 7 * DAY;

/** What a live session says of itself when it does not work. */
const STANDS_STILL: Readonly<Record<string, string | undefined>> = {
  waiting_human: "waits for a person",
  blocked: "is blocked",
  stalled: "has stalled",
};

/** Null when it works, or when coord says nothing of it. */
export const standsStill = (status: string | null | undefined) =>
  status && Object.hasOwn(STANDS_STILL, status)
    ? (STANDS_STILL[status] ?? null)
    : null;

function endOf(
  s: SubprojectMemberSession,
  now: number
): Pick<SessionLine, "end" | "over" | "stands"> {
  if (s.pending) {
    const added = msOf(s.added_at);
    const waiting =
      s.liveness !== "closed" &&
      (added === null || now - added < REPORTS_WITHIN);
    return waiting
      ? {
          end: NOT_REPORTED_YET,
          over: false,
          stands: "It has not reported yet.",
        }
      : { end: NEVER_REPORTED, over: true };
  }
  if (s.finish_reason?.trim() === "dismissed")
    return { end: "dismissed", over: true, stands: "Somebody dismissed it." };
  if (s.session_status === "finished") return { end: "finished", over: true };
  const still = standsStill(s.session_status);
  switch (s.liveness) {
    case "live":
      return still === null
        ? { end: "not finished yet", over: false }
        : { end: still, over: false, stands: `It ${still}.` };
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
  const rows = rowsOf(detail, "sessions");
  if (rows === null) return null;
  return rows
    .map((s, i): SessionLine => {
      const { end, over, stands } = endOf(s, now);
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
        stands,
        closingLine: closingWords(s.finish_reason),
        incomplete: over === true && end !== "finished" && end !== "dismissed",
      };
    })
    .sort(
      (a, b) =>
        Number(a.over !== false) - Number(b.over !== false) ||
        (b.lastAt ?? 0) - (a.lastAt ?? 0)
    );
}

/** What the dialog that moves a session calls it. */
export function sessionLabel(
  { name, computer, startedAt }: SessionLine,
  now: number
): string {
  if (name !== null) return name;
  return [
    `the session without a name${computer ? ` on ${computer}` : ""}`,
    startedAt !== null && `started ${dayWords(startedAt, now)}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** How many sessions reported; null when coord could not count them. Its own
 *  total has the starts that never reported in it. */
function reportedTotal(detail: SubprojectDetailResponse): number | null {
  const total = detail.subproject.sessions?.total ?? null;
  const pending = (detail.sessions ?? []).filter((s) => s.pending).length;
  return total === null ? null : Math.max(0, total - pending);
}

/** "66 sessions", or "At least 66 sessions" when coord could not count them.
 *  Null when nothing at all is known of their number. Starts that have not
 *  reported are none of them. */
export function manySessions(detail: SubprojectDetailResponse): string | null {
  const total = reportedTotal(detail);
  if (total !== null) return counted(total, "session");
  const listed = (detail.sessions ?? []).filter((s) => !s.pending).length;
  return listed === 0 ? null : `At least ${counted(listed, "session")}`;
}

export function sessionsWords(
  detail: SubprojectDetailResponse,
  sessions: readonly SessionLine[] | null
): string {
  if (sessions === null) return "Which sessions it has could not be read.";
  const never = sessions.filter((s) => s.end === NEVER_REPORTED).length;
  const waiting = sessions.filter((s) => s.end === NOT_REPORTED_YET).length;
  const reported = sessions.length - never - waiting;
  const many = manySessions(detail);
  const starts = [
    never > 0 && `${counted(never, "start")} that never reported`,
    waiting > 0 &&
      `${counted(waiting, "start")} that ${isOrAre(waiting, "has", "have")} not reported yet`,
  ].filter((s): s is string => s !== false);
  if (reported === 0) {
    if (reportedTotal(detail)) return `${many}. None of them is listed.`;
    return starts.length === 0
      ? "No session belongs to it."
      : `No session has reported. It has ${listWords(starts)}.`;
  }
  const ends = endsWords(
    sessions.filter(
      (s) => s.end !== NEVER_REPORTED && s.end !== NOT_REPORTED_YET
    )
  );
  return `${many}. ${ends}${starts.length > 0 ? ` Not counted: ${listWords(starts)}.` : ""}`;
}

/** How the sessions ended that reported: "All have ended." */
function endsWords(sessions: readonly SessionLine[]): string {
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
  return `${capitalised(ends)}.`;
}

// ---------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------

export interface GroupGate {
  id: string;
  name: string;
  /** The word for what it waits for: "Pull request". */
  tag: string;
  /** Null when how it stands is not known. */
  open: boolean | null;
  /** How it stands, beside its name. */
  reason: string;
  /** Whole sentences for the opened line. */
  says: string[];
  setBy: NamedSession | null;
  /** It waits, and nothing is known to move it. */
  stuck: boolean;
  /** Coord only guesses that it belongs to the group. */
  guessed: boolean;
  /** Coord's own sentence about it; null when it has none. */
  note: string | null;
  /** Coord's own names, for the last line. */
  raw: string;
}

interface StartWords {
  /** While the gate still waits. */
  open: string;
  /** Once it is over. */
  over: string;
}

const RAN = "its session has already started";
const DUE = "its session is about to start";
const EXPIRED = "the start of its session has expired";

/** Each state that coord gives the start behind a gate. A notice, which never
 *  starts anything, reads "never_dispatched" for ever: coord does not say here
 *  which of the two it is. */
export const STARTS: Readonly<Record<string, StartWords | undefined>> = {
  never_dispatched: {
    open: "whether a session starts after it is not known here",
    over: "no session has started after it",
  },
  published_awaiting_spawn: { open: DUE, over: DUE },
  published_deferred: {
    open: DUE,
    over: "no computer has taken its session yet",
  },
  listed_not_acted: {
    open: DUE,
    over: "the computer that should start its session has not done so",
  },
  claimed: { open: DUE, over: "a computer is starting its session" },
  spawned: { open: RAN, over: "a session started after it" },
  work_completed: { open: RAN, over: "a session did its work after it" },
  work_abandoned: { open: RAN, over: "the session after it gave up" },
  work_unreported: {
    open: RAN,
    over: "the session after it did not say how its work ended",
  },
  consumed_unrecognized_outcome: {
    open: RAN,
    over: "how the session after it ended is not known",
  },
  spawn_failed: {
    open: "its session did not start",
    over: "the session after it never started",
  },
  spawn_failed_redriving: {
    open: "its session did not start, and coord tries again",
    over: "the session after it did not start, and coord tries again",
  },
  cancelled: {
    open: "its session was called off",
    over: "its session was called off",
  },
  expired: { open: EXPIRED, over: EXPIRED },
  expired_pending_sweep: { open: EXPIRED, over: EXPIRED },
  held_by_sibling: {
    open: "its session waits for another gate",
    over: "its session waits for another gate",
  },
};

const startWords = (state: string): StartWords | undefined =>
  Object.hasOwn(STARTS, state) ? STARTS[state] : undefined;

const MOVED: Readonly<Record<string, string | undefined>> = {
  not_watched: "Nothing is known to move it.",
  unknown: "Whether anything moves it is not known.",
  landed: "That has happened. The next check ends the wait.",
  retired: "Its pull request was closed, so this wait cannot end by itself.",
};

type GateWords = Pick<GroupGate, "open" | "reason" | "says">;

function openGate(g: SubprojectMemberGate): GateWords {
  const state = g.continuation_state;
  const mover = g.mover?.state ?? "unknown";
  const after =
    state === null
      ? "no session starts after it"
      : (startWords(state) ?? startWords("never_dispatched"))?.open;
  const reason =
    mover === "not_watched" || mover === "retired"
      ? "waits, nothing is known to move it"
      : mover === "landed"
        ? "is about to end"
        : state === "never_dispatched" || after === undefined
          ? "waits"
          : `waits, ${after}`;
  const moved = Object.hasOwn(MOVED, mover) ? MOVED[mover] : undefined;
  return {
    open: true,
    reason,
    says: [
      `Waits until ${afterWhen(kindWords(g.predicate_kind).line)}.`,
      moved,
      after && `${capitalised(after)}.`,
    ].filter((s): s is string => !!s),
  };
}

function gateWords(g: SubprojectMemberGate): GateWords {
  const verdict = gateVerdictGroupOf(g.verdict ?? "");
  if (verdict === "pending" || verdict === "evaluating") return openGate(g);
  const { line } = kindWords(g.predicate_kind);
  if (verdict === null)
    return {
      open: null,
      reason: "how it stands is not known",
      says: [
        `Waits or waited until ${afterWhen(line)}.`,
        "How it stands is not known.",
      ],
    };
  const over = (reason: string, ...more: string[]): GateWords => ({
    open: false,
    reason,
    says: [`Waited until ${afterWhen(line)}.`, ...more],
  });
  if (verdict === "withdrawn") return over("taken back", "It was taken back.");
  if (verdict === "failed")
    return over("can no longer end", "That can no longer happen.");
  const state = g.continuation_state;
  if (state === null) return over("over", "That happened.");
  const words = startWords(state)?.over ?? "what followed is not known";
  return over(`over, ${words}`, `That happened, and ${words}.`);
}

const stuck = (g: SubprojectMemberGate) =>
  g.mover?.state === "not_watched" || g.mover?.state === "retired";

const ONLY_A_GUESS =
  "Whether it belongs to this group is not certain: it was set on the same computer at that time.";

/** The name somebody gave it, else what it waits for. */
export const gateName = (
  g: Pick<SubprojectMemberGate, "phase_name" | "predicate_kind">
): string =>
  withoutMarks(g.phase_name ?? "") || kindWords(g.predicate_kind).line;

/** Open ones first, and among them those that nothing moves. */
export function groupGates(
  detail: SubprojectDetailResponse
): GroupGate[] | null {
  if (!Array.isArray(detail.gates)) return null;
  const rank = (open: boolean | null, g: SubprojectMemberGate) =>
    open === null ? 2 : !open ? 3 : stuck(g) ? 0 : 1;
  return detail.gates
    .map((g) => {
      const words = gateWords(g);
      const guessed = g.attribution === "uncertain";
      const gate: GroupGate = {
        id: g.gate_id,
        name: gateName(g),
        tag: kindWords(g.predicate_kind).label,
        ...words,
        says: guessed ? [...words.says, ONLY_A_GUESS] : words.says,
        stuck: words.open === true && stuck(g),
        guessed,
        note: g.mover?.summary?.trim() || null,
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

/** "25 of its 64 sessions" when coord read the gates of no more; else null.
 *  Starts that never reported are in neither number. */
export function partReadWords({
  members_read: read,
  members_total: total,
  subproject,
}: SubprojectDetailResponse): string | null {
  if (typeof read !== "number" || typeof total !== "number" || read >= total)
    return null;
  const wasCounted = (subproject.sessions?.total ?? null) !== null;
  return `${read} of its ${wasCounted ? `${total} ` : ""}sessions`;
}

export function gatesWords(
  detail: SubprojectDetailResponse,
  gates: readonly GroupGate[] | null
): string {
  if (gates === null) return "Which gates it has could not be read.";
  const waits = gates.filter((g) => g.open);
  const open = waits.length;
  const guessed = waits.filter((g) => g.guessed).length;
  const unclear = gates.filter((g) => g.open === null).length;
  const notKnown =
    unclear > 0 ? ` Of ${unclear} it is not known how it stands.` : "";
  const part = partReadWords(detail);
  const full = gates.length >= MOST_GATES;
  const unread = !wasRead(detail, "gates");
  const more = part
    ? ` Only ${part} were read, so there may be more.`
    : full || (unread && gates.length > 0)
      ? " There may be more."
      : unread
        ? " Not all of its gates could be read."
        : "";
  if (gates.length === 0)
    return more ? `None is known.${more}` : "It has none.";
  if (open > 0)
    return `${open} still ${isOrAre(open, "waits", "wait")}${
      guessed > 0 ? `, ${guessed} of them may belong elsewhere` : ""
    }.${notKnown}${more}`;
  if (unclear > 0)
    return unclear === gates.length
      ? `How ${isOrAre(unclear, "it stands", "they stand")} is not known.${more}`
      : `None is known to wait.${notKnown}${more}`;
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
    ? `At least ${many}. Of the ${prs.length} listed: ${parts}.`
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
