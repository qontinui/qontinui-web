/**
 * sessionConsoleStatus — pure status derivation for the consolidated sessions
 * console.
 *
 * Plan `2026-08-26-sessions-console-consolidation.md` Phase 1. Follows the
 * shape `planStatus.ts` / `treeStatus.ts` carry (first established by the
 * since-retired `alertStatus.ts`): **status derivation
 * lives in a pure, unit-tested module** (R8), so the words an operator reads
 * are testable without a DOM and no page derives a status inline in JSX.
 *
 * ## The two axes, and why neither may stand in for the other
 *
 * This surface reads a JOIN across two coord id spaces, and there are two
 * independent things that can be unknown about a row. §4 of the plan is
 * explicit that conflating them is the trap:
 *
 * | Axis | Question | Vocabulary |
 * |---|---|---|
 * | **read** | did the list read land at all? | `console/readFailure.ts` — {@link readIsUnknown} |
 * | **join** | the read landed and the row is here — is the other half of the join present? | the wire's own {@link SessionRowClass} discriminant |
 *
 * `readIsUnknown(loaded=true, readFailed=false)` returns `false` for a row
 * whose join half is missing, and it is RIGHT to: that read landed. So the
 * page imports `readFailure.ts` for the read axis and keys the join axis on
 * `row_class`. Two axes, two spellings, neither one standing in for the other.
 *
 * ## Absence is not zero (D2)
 *
 * Every accessor below that answers "what does this row say about X?" returns
 * `null` for *we do not know* and the renderer prints `–`. A `lifecycle_only`
 * row's transcript/lineage is `null`, never `"none"`; an `agent_only` row's
 * heartbeat/state is `null`, never `false`, `0` or `"closed"`. This is the
 * direct mitigation for the join hazard `qontinui-coord`'s
 * `crates/coord/tests/session_liveness_id_space.rs` exists to pin — a join
 * miss there manufactured a confident `owner_live = Some(false)` and fed it to
 * a reclaim engine armed in production.
 */

import type { BoundedReadMeta } from "@/components/admin/coord/cursorPager";
import { type Attention } from "@/components/console/attention";
import {
  AUTHOR_RED,
  INERT,
  UNKNOWN_AMBER,
  WAITING_AMBER,
  type RowStatus,
  type StatusPalette,
} from "@/components/console/statusRow";
import type { SessionAccountStamp } from "@/services/agent-sessions-api";
import type { SessionRow } from "./types";

// ---------------------------------------------------------------------------
// Wire types
// ---------------------------------------------------------------------------

/**
 * D1's join discriminant, verbatim off the wire.
 *
 * `null` is the fourth answer and the load-bearing one: the read landed, the
 * row is here, and the agent half either did not answer or did not carry this
 * row. It is UNKNOWN — never `lifecycle_only`, which is a positive claim that
 * no `coord.agent_sessions` row can exist (`claude_code_session_id IS NULL`).
 */
export type SessionRowClass = "linked" | "lifecycle_only" | "agent_only" | null;

/**
 * One `coord.agent_sessions` row as coord's `/coord/agent-sessions` emits it.
 *
 * The account stamp ({@link SessionAccountStamp}) rides on it verbatim — the
 * web backend passes the agent row through untouched, so an ABSENT key still
 * means "coord does not serve it" by the time it reaches the console.
 */
export interface AgentSessionHalf extends SessionAccountStamp {
  id: string;
  user_id?: string | null;
  device_id?: string | null;
  first_seen?: string | null;
  last_seen?: string | null;
  label?: string | null;
  closed_at?: string | null;
  name?: string | null;
  derived_name?: string | null;
  summary?: string | null;
  /** coord's own agent-session lifecycle word: `live` | `stale` | `closed`. */
  status?: string | null;
}

/**
 * One row of `GET /operations/sessions?shape=consolidated`.
 *
 * Every `coord.sessions` field is OPTIONAL here, and that is the contract
 * rather than laziness: an `agent_only` row has no `coord.sessions` row at
 * all, so the backend omits those keys entirely instead of writing `null`
 * (absence is what we have; a `null` would read as "coord wrote null"). A
 * consumer must render absent and null identically, as unknown.
 */
export interface ConsolidatedSessionRow extends Partial<
  Omit<SessionRow, "device_id">
> {
  id: string;
  /**
   * Widened to nullable against `SessionRow`'s non-null `device_id`: coord's
   * `agent_sessions.device_id` IS nullable, and an `agent_only` row carries
   * that column rather than a `coord.sessions` one.
   */
  device_id?: string | null;
  row_class: SessionRowClass;
  agent_session?: AgentSessionHalf | null;
  /** The bridge column. Present only on the lifecycle half. */
  claude_code_session_id?: string | null;
  /**
   * `coord.sessions.session_status` — the WORK axis, verbatim off the wire.
   *
   * A THIRD independent axis beside the two in this module's header, and coord
   * says so in its own words: a row can be `state=active` AND
   * `session_status=finished`, or `state=closed` AND never-finished. Liveness
   * (`state`) and work (`session_status`) are orthogonal, and folding one into
   * the other is the specific mistake this field exists to make impossible.
   *
   * Optional AND nullable, and — as everywhere else on this type — the two are
   * the SAME claim: coord serializes the column with
   * `skip_serializing_if = "Option::is_none"`, so an absent key means the
   * session has never reported a work status, or coord is deployed ahead of the
   * migration that added the column. Neither is "not finished" as a measured
   * fact. See {@link isSessionFinished}.
   */
  session_status?: string | null;
}

/** Envelope from `GET /operations/sessions?shape=consolidated`. */
export interface ConsolidatedSessionsResponse {
  count: number;
  scope: string;
  shape: string;
  sessions: ConsolidatedSessionRow[];
  row_class_counts: Record<string, number>;
  /**
   * Sessions the `device` / `status` SERVER filter hid although coord's agent
   * half matched it — the two halves disagree (lifecycle `active`, agent
   * `stale`; or different machines). Not rows of any class, so not in
   * `row_class_counts`. Optional: absent from a backend that predates it, which
   * is "not reported", never zero — the console shows nothing rather than `0`.
   */
  withheld_by_filter?: number;
  /**
   * The lifecycle half's read — coord's `GET /sessions`, which stops at its
   * own hardcoded `LIMIT 500`: the most recently STARTED sessions, closed ones
   * included. `bound` is the shared bounded-read envelope (`BoundedReadMeta`,
   * the one frontend spelling of it) over what coord SERVED, before the web
   * route's own tab / search / machine narrowing — complete, full, or of
   * unknown size ({@link HalfExtent}).
   *
   * Optional, and so is `bound`: absent from a backend that predates them.
   * The console then reads the half as complete — exact counts, no
   * disclosure — which IS a claim, the one it made before the field existed;
   * it is kept for deploy skew only ({@link halfMayBeIncomplete}).
   */
  lifecycle_half?: { read: string; bound?: BoundedReadMeta };
  /**
   * `{read: "ok", bound}`, or `{read: "failed", detail}` — the join axis's own
   * read. Its ceiling is the 500 most recently SEEN agent sessions. A failed
   * read carries no `bound` (there is no page to bound); an older backend
   * carries none either.
   */
  agent_half: { read: string; detail?: string; bound?: BoundedReadMeta };
}

// ---------------------------------------------------------------------------
// The two 500-row ceilings (plan
// `2026-11-08-sessions-console-hides-its-columns-and-paints-a-green-empty-fleet-before-the-first-read`
// Phase 3)
// ---------------------------------------------------------------------------

/**
 * May this half's read hold fewer rows than coord has?
 *
 * `true` when the half's `bound` is present and does not prove the page is
 * everything — `truncated !== false`, the bounded-read contract's own bit for
 * it. The web route builds each half in one of THREE arms (`_half_bound` in
 * the operations route):
 *
 * - below the ceiling, `bounded_read.complete` (`truncated: false`) — `false`;
 * - a FULL page, `bounded_read.unknown(shown, limit)` with `shown >= limit`
 *   (nothing fetched past it, `truncated: null`) — `true`;
 * - a coord body with no `sessions` list, `bounded_read.unknown(0, limit)`
 *   (nothing countable served) — `true` as well.
 *
 * It does not say WHICH of the last two a half is, and the console reads them
 * oppositely — a full page makes every count a floor, an answer of unknown
 * size supports no number at all — so the console reads each half through
 * {@link halfExtent}, which tells them apart by `shown` against `limit`.
 *
 * An ABSENT bound is `false`, and that IS a claim: the console reads such a
 * half as complete and paints exact counts over it, which is what it showed
 * before the route served a bound at all. It is kept for deploy skew only — a
 * frontend ahead of a backend that predates the field — since the route this
 * console ships with bounds every half it read. A FAILED agent read carries no
 * bound either and is never read that way: {@link sessionsCeiling} gives it
 * its own `failed` extent, because no page arrived to be complete.
 */
export function halfMayBeIncomplete(
  bound: BoundedReadMeta | null | undefined
): boolean {
  return bound != null && bound.truncated !== false;
}

/**
 * How much of coord one half of the consolidated read holds — the five
 * answers the console renders differently:
 *
 * | `kind` | when | the counts over it |
 * |---|---|---|
 * | `complete` | `truncated: false` — below its ceiling | exact |
 * | `capped` | not complete, `shown >= limit` — the page came back FULL | floors; the disclosure names `shown` |
 * | `unknown` | any OTHER bound that is not complete — the route's `unknown(0, limit)` for a body with no list | no number at all: dashes, and words saying the half's size is unknown |
 * | `failed` | the AGENT half's read failed (`agent_half.read: "failed"`) — no page arrived | floors for rows and machines (the lifecycle rows were read; sessions only the agent half holds were not), and dashes for the join classes and the status counts: the route withholds every row's class |
 * | `unreported` | an ANSWERED half with no bound — a backend predating it | exact ({@link halfMayBeIncomplete} says why) |
 *
 * The first three are read off the half's `bound` ({@link halfExtent});
 * `failed` off the agent half's `read`, which only the agent half can fail —
 * a failed lifecycle read fails the whole request. `shown` is what coord
 * SERVED, which can pass the limit the route asked for, so it — not `limit` —
 * is the number a full half is named by.
 */
export type HalfExtent =
  | { kind: "complete" }
  | { kind: "capped"; shown: number }
  | { kind: "unknown" }
  | { kind: "failed" }
  | { kind: "unreported" };

/** Read one half's {@link HalfExtent} off its `bound`. */
export function halfExtent(
  bound: BoundedReadMeta | null | undefined
): HalfExtent {
  if (bound == null) return { kind: "unreported" };
  if (!halfMayBeIncomplete(bound)) return { kind: "complete" };
  return bound.shown >= bound.limit
    ? { kind: "capped", shown: bound.shown }
    : { kind: "unknown" };
}

/** Each half's {@link HalfExtent}. */
export interface SessionsCeiling {
  /** The lifecycle half — the most recently STARTED sessions. */
  lifecycle: HalfExtent;
  /** The agent half — the most recently SEEN agent sessions. */
  agent: HalfExtent;
}

/** Neither half reported a bound — what a caller passing none means. */
export const NO_CEILING: SessionsCeiling = {
  lifecycle: { kind: "unreported" },
  agent: { kind: "unreported" },
};

/** Read each half's extent off the consolidated response. */
export function sessionsCeiling(
  payload:
    | Pick<ConsolidatedSessionsResponse, "lifecycle_half" | "agent_half">
    | null
    | undefined
): SessionsCeiling {
  return {
    lifecycle: halfExtent(payload?.lifecycle_half?.bound),
    // A failed agent read carries no bound, exactly as an older backend's
    // answer does — and it must not READ as one: that would paint the
    // failure as a complete read.
    agent:
      payload?.agent_half?.read === "failed"
        ? { kind: "failed" }
        : halfExtent(payload?.agent_half?.bound),
  };
}

/** Did the agent half's read fail outright? */
export function isAgentHalfFailed(ceiling: SessionsCeiling): boolean {
  return ceiling.agent.kind === "failed";
}

/** Did either half come back FULL? Then a fleet count is at best a floor. */
export function isCapped(ceiling: SessionsCeiling): boolean {
  return ceiling.lifecycle.kind === "capped" || ceiling.agent.kind === "capped";
}

/** Did either half answer with a size nobody can state? */
export function isSizeUnknown(ceiling: SessionsCeiling): boolean {
  return (
    ceiling.lifecycle.kind === "unknown" || ceiling.agent.kind === "unknown"
  );
}

/**
 * How a fleet count over this read may be stated: `exact`; a `floor` — a half
 * came back full, or the agent half FAILED (the lifecycle rows were read, but
 * sessions only the agent half holds were not); or not at all — `unknown`, a
 * half's size is unknown. The unknown arm outranks the floor: a floor is a
 * claim about a read whose size is known, and one half's is not.
 */
export type CountBasis = "exact" | "floor" | "unknown";

export function countBasis(ceiling: SessionsCeiling): CountBasis {
  if (isSizeUnknown(ceiling)) return "unknown";
  if (isCapped(ceiling) || isAgentHalfFailed(ceiling)) return "floor";
  return "exact";
}

/**
 * The sentence under the list that says what this read could not hold — or
 * `null` when no half is full or of unknown size. A FAILED agent half is the
 * strip's to name.
 *
 * A FULL half is named by its own ordering and by the rows it SERVED, because
 * that is what decides which rows fell off: the lifecycle half keeps the most
 * recently STARTED sessions, the agent half the most recently SEEN. A half of
 * UNKNOWN size is named as exactly that — never by a ceiling it did not reach.
 */
export function ceilingDisclosure(ceiling: SessionsCeiling): string | null {
  const { lifecycle, agent } = ceiling;
  const sentences: string[] = [];
  const full = [
    lifecycle.kind === "capped"
      ? `the ${lifecycle.shown} sessions started last`
      : null,
    agent.kind === "capped" ? `the ${agent.shown} agents seen last` : null,
  ].filter((h): h is string => h !== null);
  if (full.length > 0) {
    sentences.push(
      `This list holds ${full.join(" and ")}. Older ones may be missing; a search finds some of them.`
    );
  }
  if (lifecycle.kind === "unknown" || agent.kind === "unknown") {
    sentences.push(
      "How many sessions there are is not known: part of the answer could not be counted."
    );
  }
  return sentences.length > 0 ? sentences.join(" ") : null;
}

/**
 * What `agent_only` can claim while the lifecycle half it was compared against
 * may be incomplete — or `null` while that half is complete (or reported no
 * bound), when the class's own claim stands.
 *
 * The class is a set difference against the lifecycle rows coord SERVED, so
 * beyond the lifecycle ceiling — or over a lifecycle answer of unknown size —
 * it no longer says "no coord.sessions row exists": the row's lifecycle twin
 * may simply be one coord did not serve. The class and its agent half are kept
 * (they are real); the claim is narrowed to what was actually compared.
 */
export function agentOnlyQualifier(lifecycle: HalfExtent): string | null {
  switch (lifecycle.kind) {
    case "capped":
      return `no coord.sessions row among the ${lifecycle.shown} most recently started that coord served — one may exist beyond its ceiling`;
    case "unknown":
      return "no coord.sessions row among the lifecycle rows coord served — that half's size is unknown, so one may exist that it did not serve";
    default:
      return null;
  }
}

/**
 * One count as a count slot renders it — a tab's count, a stat, a strip
 * badge: its text, and the sentence its `title` carries beside it.
 */
export interface CountCell {
  /** `null` renders `–`: unknown, never zero. */
  value: number | string | null;
  title?: string;
}

/**
 * A floor of zero where the slot has room for words. Named for the ROWS — a
 * floor counts only the rows read — so it reads true under any label
 * ("machines 0 among rows read"), never "0 of those [machines] read".
 */
export const ZERO_AMONG_ROWS_READ = "0 among rows read";

/** The sentence every floor carries in its `title`. */
const FLOOR_TITLE =
  "a floor: it counts only the rows read, and this read did not reach every session";

/** …and a floor of zero, which says what it counted rather than "none". */
const FLOOR_ZERO_TITLE =
  "0 among the rows read: it counts only the rows read, and this read did not reach every session, so the true count may be higher";

/**
 * The `title` of a count the failed agent half left unestablished — the join
 * classes, and agent-only — once its read failed.
 */
export const AGENT_HALF_DID_NOT_ANSWER =
  "the agent half did not answer — unknown, not zero";

/**
 * A fleet count — rows, a join class, a tab — as one count slot renders it. ONE spelling per {@link CountBasis}:
 *
 * - `exact`   → `n`
 * - `floor`   → `≥n`. A floor of ZERO is never `≥0` (true of every count, it
 *   says nothing): it is {@link ZERO_AMONG_ROWS_READ} where the slot has room
 *   for words, and a bare `0` in a `compact` one — a tab's monospace count.
 * - `unknown` → `null`, which every console primitive renders `–`
 *
 * Every floor carries its sentence in `title` — a bare `0` above all, whose
 * title is the only place left to say it counts only the rows read. `title`
 * is the slot's own sentence, kept, with the floor's added after it. `agent-only` is not a fleet count (see {@link agentOnlyStat}).
 */
export function fleetCount(
  n: number,
  basis: CountBasis,
  opts: { compact?: boolean; title?: string } = {}
): CountCell {
  if (basis !== "floor") {
    return { value: basis === "exact" ? n : null, title: opts.title };
  }
  const floor = n === 0 ? FLOOR_ZERO_TITLE : FLOOR_TITLE;
  return {
    value: n > 0 ? `≥${n}` : opts.compact ? 0 : ZERO_AMONG_ROWS_READ,
    title: opts.title ? `${opts.title} — ${floor}` : floor,
  };
}

/**
 * The `linked` stat. A row is linked when a lifecycle row READ bridges an
 * agent row READ, so the count can be higher than shown only through a
 * session this read could not link:
 *
 * - the lifecycle half came back full — a bridged session may have started
 *   before its ceiling: a floor;
 * - some row is unresolved — either its agent twin was not in coord's answer
 *   (past the agent ceiling, or excluded by coord's own status/device/search
 *   filter: the backend's "capped or filtered out"), so it may be linked; or
 *   it is an OLDER coord.sessions row sharing a newer row's bridge, which can
 *   never be linked. The two are not told apart here, so any unresolved row
 *   floors the count — a floor the second cause can never exceed, which
 *   errs safe. With nothing unresolved and the lifecycle half complete, the count
 *   is exact whatever the agent half did;
 * - a half of unknown size: nothing established (`–`);
 * - a FAILED agent read: `–` — the route withholds EVERY row's class
 *   (`row_class: null` for all of them, shells included).
 *
 * `meaning` is the stat's own sentence; `unresolved` the rows of this read
 * whose class is null.
 */
export function linkedCount(
  n: number,
  ceiling: SessionsCeiling,
  meaning: string,
  unresolved: number
): CountCell {
  if (isAgentHalfFailed(ceiling)) {
    return { value: null, title: AGENT_HALF_DID_NOT_ANSWER };
  }
  const basis: CountBasis = isSizeUnknown(ceiling)
    ? "unknown"
    : ceiling.lifecycle.kind === "capped" || unresolved > 0
      ? "floor"
      : "exact";
  return fleetCount(n, basis, { title: meaning });
}

/**
 * The `lifecycle-only` stat. Unlike `linked`, this class is a fact of the
 * LIFECYCLE row alone — a session with no Claude Code session id — so how it
 * may be stated depends on the lifecycle half alone: exact while every
 * lifecycle row was read (whatever the agent half did), a floor once that
 * half came back full, `–` when its size is unknown. A FAILED agent read still
 * dashes it: the route then withholds every row's class, shells included.
 */
export function lifecycleOnlyCount(
  n: number,
  ceiling: SessionsCeiling,
  meaning: string
): CountCell {
  if (isAgentHalfFailed(ceiling)) {
    return { value: null, title: AGENT_HALF_DID_NOT_ANSWER };
  }
  const basis: CountBasis =
    ceiling.lifecycle.kind === "unknown"
      ? "unknown"
      : ceiling.lifecycle.kind === "capped"
        ? "floor"
        : "exact";
  return fleetCount(n, basis, { title: meaning });
}

/** The `agent-only` stat's value, and the sentence its `title` carries. */
export interface AgentOnlyStat extends CountCell {
  title: string;
}

const AGENT_ONLY_MEANING =
  "an allocated agent session no coord.sessions row bridges — heartbeat and state are unknown, not closed";

/**
 * The `agent-only` stat — NOT a {@link fleetCount}. `agent_only` is a SET
 * DIFFERENCE: the agent rows read, less the ones a lifecycle row READ
 * bridges. Which way `n` can be wrong therefore depends on WHICH half stopped:
 *
 * | lifecycle | agent | `n` is | renders |
 * |---|---|---|---|
 * | complete | complete | exact | `n` |
 * | complete | full | a floor — agent sessions past the ceiling may be unmatched too | `≥n` |
 * | full | complete | a CEILING — a row's lifecycle twin may lie past the lifecycle ceiling | `≤n`; `0` is exact |
 * | full | full | neither — both errors at once | `n unmatched among rows read` |
 * | either of unknown size | | nothing established | `–` |
 * | any | FAILED | nothing established — no agent row was read | `–` |
 *
 * An `unreported` half reads as complete, as it does for every count. A
 * FAILED agent half never does: "every agent session was read" would be the
 * one thing that read did not do.
 */
export function agentOnlyStat(
  n: number,
  ceiling: SessionsCeiling
): AgentOnlyStat {
  const { lifecycle, agent } = ceiling;
  if (agent.kind === "failed") {
    return { value: null, title: AGENT_HALF_DID_NOT_ANSWER };
  }
  if (lifecycle.kind === "unknown" || agent.kind === "unknown") {
    return {
      value: null,
      title:
        "agent sessions no coord.sessions row bridges — not stated: a half of this read is of unknown size, so no number here would be a total, a floor or a ceiling",
    };
  }
  if (lifecycle.kind === "capped" && agent.kind === "capped") {
    return {
      value: `${n} unmatched among rows read`,
      title: `agent sessions read that matched no coord.sessions row among the ${lifecycle.shown} most recently started that coord served — neither a floor nor a ceiling of the fleet's agent-only sessions: a row's twin may lie past the lifecycle ceiling, and agent sessions past the agent ceiling were not read`,
    };
  }
  if (lifecycle.kind === "capped") {
    return n === 0
      ? {
          // At most none is none: every agent session was read, and each one
          // matched a lifecycle row coord served.
          value: 0,
          title:
            "none: every agent session was read, and each has a coord.sessions row among those coord served",
        }
      : {
          value: `≤${n}`,
          title: `at most ${n}: each is an allocated agent session with ${agentOnlyQualifier(lifecycle)}`,
        };
  }
  if (agent.kind === "capped") {
    return {
      value: n > 0 ? `≥${n}` : ZERO_AMONG_ROWS_READ,
      title: `${AGENT_ONLY_MEANING} — ${
        n > 0 ? "at least this many" : "0 among the rows read"
      }: it counts only the rows read, and the agent half stopped at its ceiling, so agent sessions past it were not read`,
    };
  }
  return { value: n, title: AGENT_ONLY_MEANING };
}

// ---------------------------------------------------------------------------
// The status vocabulary (R3)
// ---------------------------------------------------------------------------

/**
 * The one state a row shows, in the operator's words.
 *
 * It folds coord's two axes — `state` (is it alive?) and `session_status` (is
 * its work done, or stuck?) — into the single question an operator has about
 * a session: does it need me, is it getting on, or has it stopped?
 * {@link deriveSessionStatus} holds the precedence.
 */
export type SessionStatusKind =
  | "needs-you"
  | "stuck"
  | "working"
  | "not-started"
  | "quiet"
  | "finished"
  | "ended"
  | "unknown";

/**
 * The audited kind → attention table (R3). Red only where a person must act;
 * amber for a session that stopped getting on, and for ignorance.
 */
export const SESSION_ATTENTION_BY_KIND: Record<SessionStatusKind, Attention> = {
  "needs-you": "author",
  stuck: "waiting",
  quiet: "waiting",
  unknown: "waiting",
  working: "none",
  "not-started": "none",
  finished: "none",
  ended: "none",
};

/** Kind → badge classes, built only from the shared console colour families. */
export const SESSION_STATUS_CLASS: Record<SessionStatusKind, string> = {
  "needs-you": AUTHOR_RED,
  stuck: WAITING_AMBER,
  quiet: WAITING_AMBER,
  // R3's ignorance floor — amber's lighter sibling. Still amber, never calm.
  unknown: UNKNOWN_AMBER,
  working: "bg-green-500/15 text-green-200 border-green-500/30",
  "not-started": "bg-blue-500/15 text-blue-200 border-blue-500/30",
  finished: INERT,
  ended: INERT,
};

/** Red ⇔ ✕: exactly the kinds whose declared attention is `author`. */
export const SESSION_AUTHOR_GLYPH_KINDS: ReadonlySet<SessionStatusKind> =
  new Set(
    (Object.keys(SESSION_ATTENTION_BY_KIND) as SessionStatusKind[]).filter(
      (k) => SESSION_ATTENTION_BY_KIND[k] === "author"
    )
  );

export const SESSION_STATUS_PALETTE: StatusPalette<SessionStatusKind> = {
  badgeClass: SESSION_STATUS_CLASS,
  authorGlyphKinds: SESSION_AUTHOR_GLYPH_KINDS,
  doneGlyphKinds: new Set<SessionStatusKind>(["finished"]),
};

// ---------------------------------------------------------------------------
// D2 — the absence accessors. `null` means UNKNOWN and renders `–`.
// ---------------------------------------------------------------------------

/**
 * Does this row's LIFECYCLE half exist?
 *
 * `false` only for `agent_only`, where coord has told us in terms that
 * `POST /agents/allocate` wrote an `agent_sessions` row and no `sessions` row.
 * `null` while the join axis is unknown.
 */
export function hasLifecycleHalf(row: ConsolidatedSessionRow): boolean | null {
  if (row.row_class === null || row.row_class === undefined) return null;
  return row.row_class !== "agent_only";
}

/**
 * Does this row's AGENT half exist?
 *
 * `false` only for `lifecycle_only`, which is a structural claim and not an
 * observation: the session has no `claude_code_session_id` at all, so no
 * `coord.agent_sessions` row CAN exist for it. `null` while the join axis is
 * unknown — including for a bridged row the (capped, filtered) agent read did
 * not carry.
 */
export function hasAgentHalf(row: ConsolidatedSessionRow): boolean | null {
  if (row.row_class === null || row.row_class === undefined) return null;
  return row.row_class !== "lifecycle_only";
}

/**
 * The row's last heartbeat, or `null` when coord served none. Read off the row
 * itself: an unresolved join says nothing against a heartbeat that is there.
 */
export function lastHeartbeatAt(row: ConsolidatedSessionRow): string | null {
  return row.last_heartbeat_at ?? null;
}

/** The agent-session id this row's lineage/transcript hangs off, if known. */
export function agentSessionId(row: ConsolidatedSessionRow): string | null {
  if (row.agent_session?.id) return row.agent_session.id;
  if (row.row_class === "agent_only") return row.id;
  return null;
}

/** What an open row cannot show and why, or `null` when nothing is missing. */
export function rowClassExplanation(
  row: ConsolidatedSessionRow,
  opts: { lifecycle?: HalfExtent } = {}
): string | null {
  switch (row.row_class) {
    case "linked":
      return null;
    case "lifecycle_only":
      return "No agent ran in this session, so it has no account, transcript or history.";
    case "agent_only": {
      const narrowed =
        opts.lifecycle && agentOnlyQualifier(opts.lifecycle) !== null;
      return narrowed
        ? "Only the agent's record of this session was found in the sessions read, so its last heartbeat is not known."
        : "Only the agent's record of this session exists, so its last heartbeat is not known.";
    }
    default:
      return "The agent's record of this session was not found in the sessions read, so its account is not known.";
  }
}

// ---------------------------------------------------------------------------
// Heartbeat + status derivation
// ---------------------------------------------------------------------------

/**
 * When a silent session counts as quiet: coord's own default
 * (`COORD_SESSION_STALENESS_THRESHOLD_SECS`, 600 s). The runner sends a
 * heartbeat every 60 s, so a shorter limit here called healthy sessions late.
 */
const QUIET_AFTER_MS = 600_000;

/** Options carried so a test can render deterministically without stubbing time. */
export interface DeriveOptions {
  /** The clock, epoch ms. Defaults to `Date.now()`. */
  now?: number;
}

/**
 * The row's own lifecycle word, whichever half served it.
 *
 * `row.state` is read whenever it is there, also on an unresolved row
 * (`row_class: null`): the join could not find the OTHER half, which says
 * nothing against the state coord served on THIS one. Nothing is inferred
 * from the missing half.
 */
function liveness(
  row: ConsolidatedSessionRow
): "active" | "stale" | "closed" | "expected" | "pending" | null {
  switch (row.state ?? row.agent_session?.status ?? null) {
    case "active":
    case "live":
      return "active";
    case "stale":
      return "stale";
    case "closed":
      return "closed";
    case "expected":
      return "expected";
    case "pending_resolution":
      return "pending";
    default:
      return null;
  }
}

/**
 * The state a row shows. The first arm that fits wins:
 * ended → needs you → finished → not started → quiet → stuck → working.
 *
 * A session that waits for a person still does so when it is silent, and a
 * finished one is not "quiet"; but a silent one is never "working".
 */
export function deriveSessionStatus(
  row: ConsolidatedSessionRow,
  options: DeriveOptions = {}
): RowStatus<SessionStatusKind> {
  const as = (
    kind: SessionStatusKind,
    label: string,
    reason?: string
  ): RowStatus<SessionStatusKind> => ({
    kind,
    label,
    reason,
    attention: SESSION_ATTENTION_BY_KIND[kind],
  });
  const now = options.now ?? Date.now();
  const alive = liveness(row);

  if (alive === "closed") {
    return as(
      "ended",
      "ended",
      endedUnfinished(row)
        ? "did not say it was finished"
        : row.state == null
          ? "not known whether it finished"
          : undefined
    );
  }
  if (alive === "pending") {
    return as(
      "needs-you",
      "needs you",
      "stopped on a conflict you must settle"
    );
  }
  if (row.session_status === "waiting_human") {
    return as("needs-you", "needs you", "asked you a question");
  }
  if (isSessionFinished(row)) {
    return as("finished", "finished", "said its work is done; still open");
  }
  if (alive === "expected") {
    return as(
      "not-started",
      "not started",
      "waiting for a computer to start it"
    );
  }
  if (alive === null) {
    return as(
      "unknown",
      "unknown",
      row.state
        ? `state “${row.state}” is not known to this page`
        : "no state was reported for this session"
    );
  }
  if (alive === "stale") {
    return as("quiet", "quiet", "has stopped reporting");
  }
  const heard = rowTimestamp(row);
  if (heard !== null) {
    const age = now - new Date(heard).getTime();
    if (Number.isNaN(age)) {
      return as("unknown", "unknown", "its last report has no readable time");
    }
    if (age >= QUIET_AFTER_MS) {
      return as("quiet", "quiet", "not heard from for 10 minutes or more");
    }
  }
  if (row.session_status === "blocked") {
    return as("stuck", "blocked", "reported that it is blocked");
  }
  if (row.session_status === "stalled") {
    return as("stuck", "stuck", "reported that it is stuck");
  }
  return as("working", "working");
}

/**
 * Did this ended session stop without ever saying it was finished?
 *
 * `false` where that cannot be told: an agent-only row (no `state` of its own)
 * carries no work report at all. Also `false` for a plain terminal, which has
 * no work to report.
 */
function endedUnfinished(row: ConsolidatedSessionRow): boolean {
  return row.state != null && !isPlainTerminal(row) && !isSessionFinished(row);
}

/**
 * A terminal no agent session ever ran in: it has no work to finish.
 *
 * Read off the row's own bridge column rather than `row_class`, which the
 * backend withholds from every row when the agent read failed.
 */
export function isPlainTerminal(row: ConsolidatedSessionRow): boolean {
  return (
    row.session_kind === "terminal_shell" &&
    !row.claude_code_session_id &&
    !row.agent_session &&
    row.state !== "expected" &&
    row.session_status == null
  );
}

// ---------------------------------------------------------------------------
// The groups: the tabs, and the order of the list
// ---------------------------------------------------------------------------

/** One tab. Every row belongs to exactly one. */
export type SessionGroup =
  | "needs-you"
  | "stuck"
  | "working"
  | "not-started"
  | "stopped"
  | "unknown"
  | "finished"
  | "ended"
  | "terminals";

/** In the order of the list: what needs a person first, what is over last. */
export const SESSION_GROUPS: readonly SessionGroup[] = [
  "needs-you",
  "stuck",
  "working",
  "not-started",
  "stopped",
  "unknown",
  "finished",
  "ended",
  "terminals",
];

export function sessionGroup(
  row: ConsolidatedSessionRow,
  options: DeriveOptions = {}
): SessionGroup {
  const { kind } = deriveSessionStatus(row, options);
  if (kind === "needs-you") return kind;
  if (isPlainTerminal(row)) return "terminals";
  if (kind === "quiet") return "stopped";
  if (kind === "ended") return endedUnfinished(row) ? "stopped" : "ended";
  return kind;
}

// ---------------------------------------------------------------------------
// The finished badge of a SAVED TAB LIST
// ---------------------------------------------------------------------------
//
// The list above folds `finished` into its one state. A saved tab list is a
// snapshot that recorded only whether each session had finished, so its badge
// keeps this small vocabulary (`savedSessionListStatus.ts`).

/** The one kind: the session said its work is done. */
export type SessionWorkKind = "finished";

/** Nothing to do about a finished session. Audited by `console/attention.test.ts`. */
export const SESSION_WORK_ATTENTION_BY_KIND: Record<
  SessionWorkKind,
  Attention
> = {
  finished: "none",
};

/** Green: done (style guide R3). */
export const SESSION_WORK_CLASS: Record<SessionWorkKind, string> = {
  finished: "bg-green-500/15 text-green-200 border-green-500/30",
};

export const SESSION_WORK_PALETTE: StatusPalette<SessionWorkKind> = {
  badgeClass: SESSION_WORK_CLASS,
  // No red on this axis, so no `✕` — the set is empty rather than absent so
  // the audit reads it as a measured "none", not as a forgotten field.
  authorGlyphKinds: new Set<SessionWorkKind>(),
  // `✓` — the colourblind-safe half of "done", so the marker survives at any
  // contrast and does not rely on the green alone.
  doneGlyphKinds: new Set<SessionWorkKind>(["finished"]),
};

/**
 * The wire words that mean "the agent declared its work complete".
 *
 * `finished` is coord's canonical spelling. `done` is the pre-Phase-4 legacy
 * alias: coord's `SessionStatus::parse` still ACCEPTS it (so old writers and
 * old rows keep gating correctly) while `SessionStatus::as_str` NEVER emits
 * it — verified against `qontinui-coord` `crates/coord/src/sessions.rs` on
 * origin/main, 2026-09-03. It is accepted here anyway, deliberately: this
 * field is a plain nullable `TEXT` column that coord re-serves verbatim, so a
 * legacy row written before the rename can still carry the old word past a
 * decoder that never normalised it. Accepting it costs one set member; missing
 * it would silently un-finish a real row.
 */
export const SESSION_FINISHED_WORDS: ReadonlySet<string> = new Set([
  "finished",
  "done",
]);

/**
 * Has this session declared its work complete?
 *
 * `false` for an absent or `null` `session_status`, which is UNKNOWN, not a
 * measured no: coord omits the key for a session that never reported on its
 * work. So a `false` may say "it never said it was finished" and nothing
 * stronger. To tell *unfinished* from *never reported*, read
 * {@link ConsolidatedSessionRow.session_status} itself.
 */
export function isSessionFinished(row: ConsolidatedSessionRow): boolean {
  const word = row.session_status;
  // Absent OR null — the same claim (see the field's own doc), and neither is
  // evidence of anything.
  if (word == null) return false;
  return SESSION_FINISHED_WORDS.has(word);
}

/** The timestamp a row's time slot reports — the most recent thing it said. */
export function rowTimestamp(row: ConsolidatedSessionRow): string | null {
  return (
    row.last_heartbeat_at ??
    row.agent_session?.last_seen ??
    row.started_at ??
    row.agent_session?.first_seen ??
    null
  );
}

/**
 * Sort: by group ({@link SESSION_GROUPS}), then newest first — except among
 * sessions that need a person, where the one that started first leads (coord
 * does not serve since when a session has waited).
 *
 * "Newest" is the last report for a session that stopped, but the START for any
 * that is still open: those report every minute, so sorting them by it would
 * move the row an operator is reading at every poll.
 *
 * A stable total order, so a poll that returns the same rows re-renders them
 * in the same places. A row with no timestamp sorts last in its group: an
 * unknown time is not a recent one.
 */
export function compareSessionRows(
  a: ConsolidatedSessionRow,
  b: ConsolidatedSessionRow,
  options: DeriveOptions = {}
): number {
  const group = sessionGroup(a, options);
  const byGroup =
    SESSION_GROUPS.indexOf(group) -
    SESSION_GROUPS.indexOf(sessionGroup(b, options));
  if (byGroup !== 0) return byGroup;
  const at = (r: ConsolidatedSessionRow) => {
    const iso =
      group === "stopped" || group === "ended"
        ? rowTimestamp(r)
        : (r.started_at ?? r.agent_session?.first_seen);
    const time = iso ? new Date(iso).getTime() : Number.NaN;
    return Number.isNaN(time) ? null : time;
  };
  const [ta, tb] = [at(a), at(b)];
  if (ta !== tb) {
    if (ta === null) return 1;
    if (tb === null) return -1;
    return group === "needs-you" ? ta - tb : tb - ta;
  }
  return a.id.localeCompare(b.id);
}

// ---------------------------------------------------------------------------
// The opening verdict (R1)
// ---------------------------------------------------------------------------

export interface SessionsHealth {
  /**
   * `neutral` is "nothing here needs you", over a list that is usually not
   * the whole fleet. Never green: an all-clear over rows nobody read would be
   * a claim the page did not observe.
   */
  level: "neutral" | "amber" | "red";
  headline: string;
  detail: string;
}

/**
 * What coord was asked for. Both members are SERVER filters, so the rows the
 * strip counts are the answer to exactly this. The filters on the page narrow
 * only the list, never the strip.
 */
export interface SessionsReferent {
  /** The applied search, or `""` / absent for none. */
  query?: string;
  /** The computer a `?device=` link narrowed the answer to, as labelled. */
  machine?: string | null;
}

/** The page's opening verdict, derived from the rows already read (R1). */
export function deriveSessionsHealth(
  rows: ConsolidatedSessionRow[],
  opts: {
    /** The READ axis — `readIsUnknown(loaded, readFailed)`. */
    readUnknown: boolean;
    /** Has coord answered at least once? Before it has, nothing is counted. */
    loaded: boolean;
    referent?: SessionsReferent;
    ceiling?: SessionsCeiling;
    options?: DeriveOptions;
  }
): SessionsHealth {
  if (opts.readUnknown) {
    return {
      level: "amber",
      headline: "Sessions could not be read",
      detail: "This does not mean there are none.",
    };
  }
  if (!opts.loaded) {
    return { level: "neutral", headline: "Reading sessions…", detail: "" };
  }

  const count: Partial<Record<SessionGroup, number>> = {};
  const computers = new Set<string>();
  for (const row of rows) {
    const group = sessionGroup(row, opts.options);
    count[group] = (count[group] ?? 0) + 1;
    const device = row.device_id ?? row.agent_session?.device_id;
    if (group === "working" && device) computers.add(String(device));
  }
  const needs = count["needs-you"] ?? 0;
  const stuck = count.stuck ?? 0;
  const working = count.working ?? 0;
  const ceiling = opts.ceiling ?? NO_CEILING;
  const halfFailed = isAgentHalfFailed(ceiling);
  const sizeUnknown = isSizeUnknown(ceiling);

  const query = opts.referent?.query?.trim();
  const where = `${query ? ` matching “${query}”` : ""}${
    opts.referent?.machine ? ` on ${opts.referent.machine}` : ""
  }`;
  const some = (n: number, verb: string) =>
    `${n} session${n === 1 ? "" : "s"}${where} ${verb}`;

  // Past a limit, or with half the list missing, there may be more than these.
  const read = countBasis(ceiling) === "exact" ? "" : " among those read";

  let headline: string;
  if (needs > 0) {
    headline = some(needs, needs === 1 ? "needs you" : "need you");
  } else if (rows.length === 0) {
    headline = `No sessions${where}${read}`;
  } else {
    headline = where
      ? `No session${where} needs you${read}`
      : "No session in this list needs you";
  }

  const parts: string[] = [];
  if (stuck > 0) parts.push(`${stuck} stuck`);
  if (rows.length > 0) {
    parts.push(
      working === 0
        ? "none working"
        : `${working} working on ${computers.size} computer${computers.size === 1 ? "" : "s"}`
    );
  }
  if (halfFailed || sizeUnknown) {
    parts.push(
      "part of the list could not be read, so sessions may be missing"
    );
  }

  return {
    level:
      needs > 0
        ? "red"
        : stuck > 0 || halfFailed || sizeUnknown
          ? "amber"
          : "neutral",
    headline,
    detail: parts.join(" · "),
  };
}
