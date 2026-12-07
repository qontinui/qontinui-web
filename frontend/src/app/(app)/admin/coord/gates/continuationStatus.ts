/**
 * continuationStatus — the derived state of one gate's CONTINUATION, and R3's
 * audited severity table for it.
 *
 * Plan `2026-09-09-continuation-dispatch-fails-silently-three-times-in-four`
 * Phase 1. Sibling of `gateStatus.ts` and built the same way: the derivation is
 * a pure, unit-tested module (R8), the vocabulary is a CLOSED union so
 * `paletteDisagreements` has something total to audit (R3), and every colour
 * comes from `console/statusRow`'s exported families rather than a fresh
 * literal (§4.1).
 *
 * ## Why this module exists
 *
 * coord has projected the whole continuation lifecycle on its gate reads for
 * months — `continuation_consumed_outcome`, `continuation_deferred_count`,
 * `continuation_deferred_reason`, and the dispatched/consumed/cancelled/
 * deferred/expired stamps — and the console rendered NONE of it. Two
 * populations were therefore invisible on a surface whose entire job is to
 * show them:
 *
 * - **21 gates whose outcome begins `spawn_failed: no Tauri AppHandle (runner
 *   has no webview runtime) — cannot open a visible terminal`.** Those rows
 *   also carry `continuation_consumed_at`, so every reader that asks "was this
 *   consumed?" answers *yes* and the failure disappears. A consumed
 *   continuation that FAILED must not read like one that worked.
 * - **41 gates carrying 1021 deferrals between them — median 27, max 58.** A
 *   continuation pushed back 58 times was indistinguishable from one pushed
 *   back once.
 *
 * ## The reading of each outcome word, and the one that is NOT success
 *
 * `continuation_consumed_outcome` is written by TWO producers and coord's own
 * `normalize_consume_outcome` documents the split. The runner writes the
 * `spawn*` pair the instant the spawn attempt resolves and never revises it, so
 * it answers only *"did a process start?"*. The continuation session itself
 * writes the `work_*` triple later, and answers *"did the work happen?"* — it
 * may supersede a `spawned` exactly once.
 *
 * So **`spawned` is not a success reading**. It says a process started and the
 * work outcome was never reported: either the session is still running (and
 * will supersede it) or it went quiet. That is an open question, and R3's
 * amber — "waiting on something else, it will clear itself" — is the honest
 * hue for it. Painting it green would re-create precisely the invisibility this
 * module was written to remove.
 *
 * A NULL outcome on a consumed row is one step worse and is rendered as its own
 * kind ({@link ContinuationKind} `consumed_silent`): the runner claimed the
 * continuation and never said what came of it. It must not read as success and
 * it must not read as failure — we have no claim either way, so it takes the
 * ignorance floor (`UNKNOWN_AMBER`), never green and never red.
 *
 * ## The three escalations, and where their numbers come from
 *
 * All three mirror `prPipeline`'s `blocked` → `blocked-stale` move: a WAITING
 * state is a promise that something else will clear the row, and once the
 * premise of that promise is demonstrably false the row goes red. Every waiting
 * reading whose premise is CHECKABLE gets checked — a promise nobody audits is
 * the same defect as a failure nobody renders.
 *
 * - `dispatched` → `dispatch_stalled` at {@link DISPATCH_STALE_MS} (15
 *   minutes, the window the retired `summarizeContinuationLifecycle` used).
 *   Only fires when NO deferral explains the silence — a deferred row has a
 *   stated reason and is reported as deferred instead of as unexplained.
 * - `deferred` → `deferral_stuck` at {@link DEFERRAL_STUCK_COUNT}. The runner
 *   rate-limits the deferred stamp to **once per hour per gate**
 *   (`should_post_deferred_stamp`, `agent_runtime.rs`), so a count of N is a
 *   FLOOR on N hours of refusal, and 24 is a full day of a machine saying no.
 *   Past that the retry loop is demonstrably not getting there.
 * - `deferred` → `deferral_abandoned` at {@link DEFERRAL_SILENT_MS}, on the AGE
 *   of the last deferral rather than on its count. The count answers "how hard
 *   is this being refused"; it cannot answer "is anyone still asking". Without
 *   this arm a row dispatched 16 minutes ago and never acked read red while one
 *   dispatched six days ago, deferred twice six days ago and pulled by nobody
 *   since read calm amber over a reason string promising it was still
 *   "re-deliverable" — and nothing contradicted that until coord's 7-day TTL
 *   sweep.
 *
 * Silence wins over count when both fire: "nothing is pulling this any more" is
 * the fact that changes what the operator does, and a 58-count row gone quiet
 * needs a different fix from a 58-count row still being actively refused. The
 * count wins when the deferral TIME is missing, though — that test needs no
 * timestamp, and letting ignorance about *when* erase a judgement that never
 * depended on it would put a row BELOW the evidence, which is the ignorance
 * floor upside down.
 *
 * All of that applies only to a deferral belonging to the dispatch currently in
 * flight. coord re-stamps `continuation_dispatched_at` on re-dispatch and never
 * clears the deferral columns, so a deferral older than the dispatch is a
 * previous cycle's and decides nothing about this one — and currency is only
 * decidable when BOTH stamps are readable. When either is corrupt the deferral
 * decides the row on its own evidence with the missed test named, because the
 * two corruption cases have identical reachability and must not answer
 * differently: an arm that exited before consulting the count would drop a
 * known-stuck row out of red on the strength of a timestamp that judgement
 * never needed. See {@link deferralReading}.
 *
 * None of the three is a liveness claim: nothing here probes a device. Each
 * reads a stamp coord holds against a cadence the producer documents, and the
 * operator judges — the same discipline `gateStatus`'s `stale` reading takes.
 */

import type { Attention } from "@/components/console/attention";
import type { RowStatus, StatusPalette } from "@/components/console/statusRow";
import {
  AUTHOR_RED,
  INERT,
  UNKNOWN_AMBER,
  WAITING_AMBER,
} from "@/components/console/statusRow";

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

/**
 * A dispatched-but-unconsumed continuation older than this reads as
 * `dispatch_stalled` rather than `dispatched`.
 *
 * 15 minutes, carried over from the (never-rendered)
 * `summarizeContinuationLifecycle` this module replaces. The signal is AGE, not
 * device liveness — the console wires no liveness feed and must never claim
 * one.
 */
export const DISPATCH_STALE_MS = 15 * 60 * 1_000;

/**
 * Deferrals at or above this count read as `deferral_stuck` (red) instead of
 * `deferred` (amber).
 *
 * The runner stamps a deferral at most once per hour per gate, so 24 is a floor
 * on a full day of the target machine refusing the spawn. Against the observed
 * production population (median 27, max 58) this splits the genuinely-wedged
 * continuations from the ones riding out a transient — which is the whole
 * distinction the plan says is missing.
 */
export const DEFERRAL_STUCK_COUNT = 24;

/**
 * A deferred, unconsumed continuation whose LAST deferral is older than this
 * reads as `deferral_abandoned` (red) instead of `deferred` (amber) — however
 * few times it was pushed back.
 *
 * Amber's promise on a deferred row is *"a runner is still pulling this and
 * will retry"*, and that promise has a measurable heartbeat. The runner's
 * backstop re-lists a deferred row every ~300s
 * (`CONTINUATION_BACKSTOP_POLL_SECS_DEFAULT`) and stamps a deferral at most
 * once an hour per gate (`CONTINUATION_DEFERRED_STAMP_INTERVAL =
 * Duration::from_secs(3600)`, qontinui-runner `agent_runtime.rs`). So while
 * ANY runner is still pulling the row, `continuation_deferred_at` refreshes at
 * least hourly. A `deferred_at` much older than that means nothing is pulling
 * it any more — which is `dispatch_stalled`'s condition with a reason attached,
 * and amber is then asserting a premise that is false.
 *
 * **Three hours = three stamp intervals.** The post is best-effort (the runner
 * swallows any non-2xx or transport error), so ONE missed hour is plausibly a
 * transient coord blip and must not turn a healthy row red. Three consecutive
 * misses is not: a row still being pulled had three opportunities to refresh
 * this stamp and took none. It is deliberately far tighter than coord's own
 * `ttl_7d_elapsed` sweep, which is what used to be the only thing that ever
 * contradicted the amber.
 *
 * Longer than {@link DISPATCH_STALE_MS} on purpose. That window asks "has any
 * runner EVER acked this?", where 15 minutes of total silence is already
 * damning. This one asks "has the runner that WAS acking stopped?", and the
 * honest bar for declaring a demonstrated puller gone is the loss of a signal
 * whose cadence we know.
 */
export const DEFERRAL_SILENT_MS = 3 * 60 * 60 * 1_000;

// ---------------------------------------------------------------------------
// The vocabulary
// ---------------------------------------------------------------------------

/**
 * The continuation vocabulary the row renders. Closed on purpose: coord's
 * outcome column is free TEXT with a documented producer vocabulary, and a
 * palette cannot be audited against an open one. Anything unreadable
 * normalises to `unknown` exactly once, here.
 */
export type ContinuationKind =
  | "armed"
  | "inert"
  | "held_by_sibling"
  | "held"
  | "dispatched"
  | "dispatch_stalled"
  | "deferred"
  | "deferral_stuck"
  | "deferral_abandoned"
  | "spawned"
  | "work_completed"
  | "work_abandoned"
  | "work_unreported"
  | "spawn_failed"
  | "consumed_silent"
  | "cancelled"
  | "expired"
  | "unknown";

/**
 * The audited kind → attention table. TOTAL over {@link ContinuationKind}, one
 * documented row each:
 *
 * | kind | attention | why |
 * |---|---|---|
 * | `armed` | `none` | A continuation is attached and will fire when the anchor clears. The normal, healthy resting state of an open gate. |
 * | `inert` | `none` | Attached, but coord's own `continuation_will_dispatch` says clearing dispatches nothing (a `notify_only` payload). Correct behaviour, not a lost dispatch — so calm, and visibly different from `armed` so nobody reads a safety net that is not there. |
 * | `held_by_sibling` | `waiting` | The gate CLEARED, but coord's all-gates-cleared fanout is holding the continuation until the open same-class gates on its anchor leave `open` — coord names them in `dispatch_held_by`. Waiting on nameable gates, not lost; reading it as `armed` ("will fire when the anchor clears") would describe a clearance that already happened. A held `notify_only` row is the same kind (coord reads it `held_by_sibling` too); its reason says nothing will dispatch even then. |
 * | `held` | `waiting` | The gate CLEARED and coord's clearance fanout ran, but it found no eligible device (or the agent registry vetoed the spawn) and stamped a `coord_hold.<code>` reason instead of dispatching. Waiting on a nameable condition — a device coming online, a lane reopening, the registry re-enabling the agent — which coord's hold re-drive re-checks; not lost, but not `armed` either, which would describe a clearance that already happened. |
 * | `dispatched` | `none` | coord emitted it and a runner has not yet acked. In flight; nobody is blocked. |
 * | `dispatch_stalled` | `author` | Emitted, unconsumed past {@link DISPATCH_STALE_MS}, and NO deferral explains it. Nothing retries it into existence; a human decides. |
 * | `deferred` | `waiting` | A runner saw it and pushed back with a stated reason (thread pressure, a cap, a duplicate anchor). The row stays pending and re-deliverable — this is exactly amber's promise. |
 * | `deferral_stuck` | `author` | Pushed back {@link DEFERRAL_STUCK_COUNT}+ times and still being pushed back. The promise amber makes is demonstrably not being kept. |
 * | `deferral_abandoned` | `author` | Deferred, unconsumed, and the last deferral is older than {@link DEFERRAL_SILENT_MS}. Amber's premise on a deferred row is that a runner is still pulling it, and that has a known heartbeat; past three stamp intervals nothing is pulling it any more. Same condition as `dispatch_stalled`, with a reason attached. |
 * | `spawned` | `waiting` | A process started; the work outcome was **never reported**. Not success — see the module header. The session may still supersede it, which is what makes this amber rather than red. |
 * | `work_completed` | `none` | The continuation session reported it finished the work. The ONLY success reading in this vocabulary. |
 * | `work_abandoned` | `author` | The session reported it gave up. The work the gate existed for did not happen. |
 * | `work_unreported` | `waiting` | The runner's PTY-exit fallback: the session ended without reporting. A statement of ignorance about a terminal process — R3's ignorance floor, never green and never red. |
 * | `spawn_failed` | `author` | The runner consumed it and no session opened. The 21-row population this plan exists for; it was reading as "consumed". |
 * | `consumed_silent` | `waiting` | Consumed, outcome never claimed. Worse than a recorded `spawn_failed` — but we hold no claim either way, so it takes the ignorance floor rather than borrowing red. |
 * | `cancelled` | `none` | Somebody withdrew it, and coord had NOT already expired it. A CHOICE, terminal, costs nobody anything — the same reading `gateStatus` gives `withdrawn`. |
 * | `expired` | `author` | coord's stall watcher gave up on it: it will never dispatch. Nothing re-arms it on its own. Beats `cancelled` when both stamps are present. |
 * | `unknown` | `waiting` | An outcome string this build has no reading for. R3's ignorance floor. |
 *
 * Note `dispatched` is `none` while `spawned` is `waiting`, which looks
 * backwards until you read what each is waiting ON. `dispatched` waits on a
 * runner to pick the row up, which is ordinary queueing and by far the most
 * common in-flight state. `spawned` waits on a claim about whether the WORK
 * happened — the claim this plan exists because nobody was making.
 */
export const CONTINUATION_ATTENTION_BY_KIND: Record<
  ContinuationKind,
  Attention
> = {
  armed: "none",
  inert: "none",
  held_by_sibling: "waiting",
  held: "waiting",
  dispatched: "none",
  dispatch_stalled: "author",
  deferred: "waiting",
  deferral_stuck: "author",
  deferral_abandoned: "author",
  spawned: "waiting",
  work_completed: "none",
  work_abandoned: "author",
  work_unreported: "waiting",
  spawn_failed: "author",
  consumed_silent: "waiting",
  cancelled: "none",
  expired: "author",
  unknown: "waiting",
};

/** In-flight and nobody is blocked — the same blue `prPipeline` gives `landing`. */
const IN_MOTION_BLUE = "bg-blue-500/15 text-blue-200 border-blue-500/30";
/** The one success reading. */
const DONE_GREEN = "bg-green-500/15 text-green-200 border-green-500/30";
/** Terminal and deliberate — the dashed "not in play" treatment. */
const NOT_IN_PLAY =
  "bg-transparent text-muted-foreground border-border border-dashed";

export const CONTINUATION_KIND_CLASS: Record<ContinuationKind, string> = {
  armed: INERT,
  inert: NOT_IN_PLAY,
  held_by_sibling: WAITING_AMBER,
  held: WAITING_AMBER,
  dispatched: IN_MOTION_BLUE,
  dispatch_stalled: AUTHOR_RED,
  deferred: WAITING_AMBER,
  deferral_stuck: AUTHOR_RED,
  deferral_abandoned: AUTHOR_RED,
  spawned: UNKNOWN_AMBER,
  work_completed: DONE_GREEN,
  work_abandoned: AUTHOR_RED,
  work_unreported: UNKNOWN_AMBER,
  spawn_failed: AUTHOR_RED,
  consumed_silent: UNKNOWN_AMBER,
  cancelled: NOT_IN_PLAY,
  expired: AUTHOR_RED,
  unknown: UNKNOWN_AMBER,
};

/** Red ⇔ the colourblind-safe `✕`: exactly the `author` kinds, derived. */
export const CONTINUATION_AUTHOR_GLYPH_KINDS: ReadonlySet<ContinuationKind> =
  new Set(
    (Object.keys(CONTINUATION_ATTENTION_BY_KIND) as ContinuationKind[]).filter(
      (k) => CONTINUATION_ATTENTION_BY_KIND[k] === "author"
    )
  );

/**
 * The kinds whose whole content is *"we do not know whether the work
 * happened"*, as opposed to the ones that are merely waiting on a runner.
 *
 * This is the population the plan calls invisible, and it is a SET rather than
 * `attention === "waiting"` because the two differ by exactly the deferral
 * kinds: a deferred continuation has a stated reason and a live retry loop, so
 * it is waiting on something nameable, while these four are silence. The gates
 * table counts and filters on this directly.
 */
export const CONTINUATION_UNKNOWN_OUTCOME_KINDS: ReadonlySet<ContinuationKind> =
  new Set<ContinuationKind>([
    "spawned",
    "work_unreported",
    "consumed_silent",
    "unknown",
  ]);

export const CONTINUATION_STATUS_PALETTE: StatusPalette<ContinuationKind> = {
  badgeClass: CONTINUATION_KIND_CLASS,
  authorGlyphKinds: CONTINUATION_AUTHOR_GLYPH_KINDS,
  // `work_completed` alone. `spawned` deliberately does NOT get the ✓ — the
  // glyph would restate exactly the success claim the module header refuses.
  doneGlyphKinds: new Set<ContinuationKind>(["work_completed"]),
};

// ---------------------------------------------------------------------------
// The deferral reason grammar
// ---------------------------------------------------------------------------

/**
 * Bytes as GiB with two decimals — the precision the runner's floors are quoted
 * in. An absent capture renders `?`, never `0.00 GiB` — absence is not zero.
 */
function gib(bytes: string | undefined): string {
  if (bytes === undefined) return "? GiB";
  return `${(Number(bytes) / 1024 ** 3).toFixed(2)} GiB`;
}

/**
 * coord's reserved namespace for a clearance hold (`CLEARANCE_HOLD_PREFIX`,
 * qontinui-coord `gates.rs`). Matched exactly as coord writes it.
 */
export const CLEARANCE_HOLD_PREFIX = "coord_hold.";

/** coord's cap on a hold reason (`CLEARANCE_HOLD_REASON_MAX`, `gates.rs`). */
const CLEARANCE_HOLD_REASON_MAX = 200;

/** Is this `continuation_deferred_reason` one of coord's clearance holds? */
export function isClearanceHold(reason: string | null | undefined): boolean {
  return Boolean(reason?.trim().startsWith(CLEARANCE_HOLD_PREFIX));
}

/** The prose for a hold code (the reason with `coord_hold.` stripped). */
function humanizeHoldCode(code: string): string {
  switch (code) {
    case "device_drained":
      return "a device resolved, but its agent lane is closed (drained) or could not be read";
    case "pin_stale":
      return "the pinned device is offline (or not bound to this tenant) and no other eligible device resolved";
    case "pin_drained":
      return "the pinned device is drained and no other eligible device resolved";
    case "lane_closed":
      return "the pinned device's dispatch role closes its agent lane and no other eligible device resolved";
    case "lane_unknown":
      return "the pinned device's agent lane could not be read and no other eligible device resolved";
    case "device_state_unreadable":
      return "coord could not read this tenant's device state";
    case "no_device_online":
      return "no device in this tenant is online";
    case "no_eligible_device":
      return "devices are online, but every one is lane-closed or otherwise excluded";
  }
  const caps = /^no_capable_device:(.*)$/.exec(code);
  if (caps) {
    const list = (caps[1] ?? "")
      .split("|")
      .map((c) => c.trim())
      .filter((c) => c !== "");
    if (list.length === 0)
      return "no online device advertises the required capabilities";
    if (list.length === 1) return `no online device advertises ${list[0]}`;
    return `no online device advertises all of ${list.join(", ")}`;
  }
  const veto = /^registry_veto:(.*)$/.exec(code);
  if (veto) {
    const disposition = (veto[1] ?? "").trim();
    return disposition
      ? `the agent registry vetoed the spawn (${disposition})`
      : "the agent registry vetoed the spawn";
  }
  // A code this build has no reading for: still a hold, named as coord wrote it.
  return code || "(no code)";
}

/**
 * The COMPLETE `continuation_deferred_reason` vocabulary, transcribed from its
 * producer's own table (`post_continuation_deferred`, qontinui-runner
 * `agent_runtime.rs`):
 *
 * | reason | meaning |
 * |---|---|
 * | `thread_pressure:<severity>:<observed>_over_<limit>` | the machine is out of OS threads |
 * | `commit_pressure:<severity>:<observed>_under_<limit>` | the machine is short of free memory (bytes) |
 * | `duplicate_anchor:<terminal_id>` | a live session already owns the anchor |
 * | `duplicate_anchor:reserved` | a permit holder reserved the anchor (an in-flight dispatch, or a session mid-account-migration) |
 * | `device_drain:drained` \| `device_drain:unknown` | the runner found the device drained \| could not establish the drain state (documented on `drain_stamp_reason`, not in the table) |
 * | `spawn_authorization_<label>` | the agent registry refused the spawn |
 * | `at_cap:<cap>` | the runner's fixed continuation cap (retired in newer builds) |
 *
 * `at_cap:` is written only by runner builds that predate the fixed cap's
 * retirement (plan
 * `2026-10-03-retire-the-continuation-session-cap-and-let-the-queue-pre-check-read-both-resource-lanes`,
 * whose builds decide load admission by the memory and thread lanes alone).
 * Which builds those are is a per-machine fact this page cannot see, and
 * historical rows carry it either way, so it stays readable and is worded so
 * it is true for either. `commit_pressure` is accepted with `_over_`
 * as well as `_under_`: an unlanded runner branch spelled it `_over_`.
 *
 * All but `spawn_authorization_` follow `<class>:<detail>`; that one is
 * `_`-delimited and predates the grammar, which the producer documents as the exception rather
 * than quietly fixing. coord itself also writes one non-runner reason directly
 * (`"no runner online"`, `gate_routes.rs`), which matches no constructor and
 * falls through to the verbatim arm below — correctly, since it is already
 * plain English.
 *
 * ## coord's own clearance holds (`coord_hold.<code>`)
 *
 * coord ALSO writes this column itself, for a different event: a gate that
 * cleared and whose clearance fanout found no eligible device for the
 * continuation (`clearance_hold_reason`, qontinui-coord `gates.rs`), or whose
 * spawn the agent registry vetoed (`registry_veto_hold_reason`, same file).
 * The row is never dispatched — the runner never saw it — so these are HOLDS,
 * not deferrals, and {@link deriveContinuationStatus} renders them as the
 * `held` kind. coord reserves the prefix: its `continuation-deferred` route
 * refuses a runner reason beginning `coord_hold.`, so every such reason is
 * coord's. The closed set its classifier writes, in its precedence order:
 *
 * | reason | meaning |
 * |---|---|
 * | `coord_hold.device_drained` | a device resolved, but its agent lane is closed or unreadable |
 * | `coord_hold.pin_stale` | the pinned device is offline (or not this tenant's), and nothing else resolved |
 * | `coord_hold.pin_drained` | the pinned device is drained, and nothing else resolved |
 * | `coord_hold.lane_closed` | the pinned device's dispatch role closes its agent lane, and nothing else resolved |
 * | `coord_hold.lane_unknown` | the pinned device's agent lane could not be read, and nothing else resolved |
 * | `coord_hold.device_state_unreadable` | coord could not read the tenant's device census at all |
 * | `coord_hold.no_device_online` | no device in the tenant is online |
 * | `coord_hold.no_capable_device:<cap\|cap>` | devices are online, none advertises every required capability (`\|`-joined, since tokens carry their own `:`) |
 * | `coord_hold.no_eligible_device` | online (and capable) devices exist, but every one is lane-closed or otherwise excluded |
 * | `coord_hold.registry_veto:<disposition>` | the agent registry vetoed the spawn (plan Phase 2b) |
 *
 * A `coord_hold.` code this build does not know renders `held: <code>` — still
 * named as a hold, never verbatim-as-a-deferral and never blank. coord caps a
 * hold reason at 200 characters, so a long capability list may arrive cut.
 *
 * `count` is the row's `continuation_deferred_count`, which for a hold counts
 * how many times coord has stamped it. It is appended to a hold as `(×N)`, and
 * is ignored for every runner reason (whose count the badge label carries).
 *
 * Unrecognised input is returned VERBATIM, never blanked and never guessed at:
 * an unreadable reason the operator can still read beats a confident wrong one.
 */
export function humanizeDeferralReason(
  raw: string | null | undefined,
  count?: number | null
): string | null {
  const reason = raw?.trim();
  if (!reason) return null;

  if (isClearanceHold(reason)) {
    const times =
      typeof count === "number" && Number.isFinite(count) && count > 0
        ? ` (×${count})`
        : "";
    // coord cuts a hold reason at CLEARANCE_HOLD_REASON_MAX (200) characters,
    // so one AT the cap may have lost the tail of its capability list.
    const cut =
      [...reason].length >= CLEARANCE_HOLD_REASON_MAX
        ? ` (coord caps a hold reason at ${CLEARANCE_HOLD_REASON_MAX} characters, so this may be cut short)`
        : "";
    return `held: ${humanizeHoldCode(reason.slice(CLEARANCE_HOLD_PREFIX.length))}${cut}${times}`;
  }

  const thread = /^thread_pressure:([^:]+):(\d+)_over_(\d+)$/.exec(reason);
  if (thread) {
    const [, severity, observed, limit] = thread;
    return `the machine was out of OS threads (${severity}) — ${observed} observed against a limit of ${limit}`;
  }

  const commit = /^commit_pressure:([^:]+):(\d+)_(?:under|over)_(\d+)$/.exec(
    reason
  );
  if (commit) {
    const [, severity, observed, limit] = commit;
    return `the machine was low on memory (${severity}) — ${gib(observed)} free against a floor of ${gib(limit)}`;
  }

  const cap = /^at_cap:(.+)$/.exec(reason);
  if (cap) {
    return `the runner was already at its continuation cap of ${cap[1]} (a fixed cap that newer runner builds no longer have)`;
  }

  // `reserved` is the producer's literal for a permit holder, not a terminal id.
  if (reason === "duplicate_anchor:reserved") {
    return "this anchor was already reserved — by a dispatch that had not yet spawned, or by a session mid-account-migration (the runner does not say which)";
  }

  const anchor = /^duplicate_anchor:(.+)$/.exec(reason);
  if (anchor) {
    return `a live session already owned this anchor (terminal ${anchor[1]})`;
  }

  // Only the two classes the producer writes; any other class falls through
  // verbatim rather than being worded as a state the runner never reported.
  if (reason === "device_drain:drained") {
    return "the runner found this device drained by coord, so it deferred the autonomous spawn until the drain lifts";
  }
  if (reason === "device_drain:unknown") {
    return "the runner could not establish this device's coord drain state, so it deferred the autonomous spawn";
  }

  const authz = /^spawn_authorization_(.+)$/.exec(reason);
  if (authz) {
    return `the agent registry refused the spawn (${authz[1]})`;
  }

  return reason;
}

/** What coord recorded about the dispatch being pushed back. */
export interface ContinuationDeferral {
  /** Deferral count as coord reported it. Meaningless unless `countKnown`. */
  count: number;
  /**
   * `false` when coord stamped a deferral but no usable count came with it (a
   * hand-edited NULL in a NOT-NULL-DEFAULT-0 column). The count then renders
   * `?`, never `0` — absence is not zero.
   */
  countKnown: boolean;
  /** The reason in plain English, via {@link humanizeDeferralReason}. */
  reason: string | null;
  /** coord's raw reason string, for the `raw` slot. */
  rawReason: string | null;
  /** When the LAST deferral was stamped (RFC 3339). */
  at: string | null;
  /** `count >= DEFERRAL_STUCK_COUNT` — the retry promise is not being kept. */
  stuck: boolean;
  /**
   * The reason is coord's own clearance hold (`coord_hold.…`), not a runner
   * pushing back a dispatch. The same three columns carry both, so a caller
   * counting "a runner deferred this" must exclude these.
   */
  hold: boolean;
}

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

/** The fields this derivation reads — a structural subset of `GateOverviewRow`. */
export interface ContinuationStatusInput {
  continuation_spawn?: Record<string, unknown> | null;
  continuation_action?: string | null;
  continuation_will_dispatch?: boolean | null;
  continuation_dispatched_at?: string | null;
  continuation_consumed_at?: string | null;
  continuation_consumed_outcome?: string | null;
  continuation_cancelled_at?: string | null;
  continuation_cancel_reason?: string | null;
  continuation_deferred_at?: string | null;
  continuation_deferred_reason?: string | null;
  continuation_deferred_count?: number | null;
  continuation_expired_at?: string | null;
  continuation_expired_reason?: string | null;
  /**
   * coord's DERIVED holder list (`GateResponse.dispatch_held_by`, plan
   * `2026-10-03-a-continuation-follow-up-pr-is-orphaned-and-a-cleared-gate-is-held-by-an-anchor-sibling`
   * D1.2): the open same-class gates on this gate's anchor that the
   * all-gates-cleared fanout is waiting on. coord fills it only for a cleared,
   * undispatched, uncancelled, unconsumed continuation (a drain expiry
   * `never_dispatched_at_clearance` included, which the fanout still
   * dispatches); `[]` everywhere else. Absent on a coord predating D1.2.
   */
  dispatch_held_by?: readonly string[] | null;
}

export interface ContinuationStatus {
  /** The badge the row renders, through {@link CONTINUATION_STATUS_PALETTE}. */
  status: RowStatus<ContinuationKind>;
  /**
   * Non-null whenever the dispatch was EVER pushed back — including on a gate
   * that has since dispatched, been consumed or expired. "Deferred 58 times
   * before it finally ran" is pressure the row must keep showing after the
   * kind has moved on.
   */
  deferral: ContinuationDeferral | null;
  /** The `<detail>` half of a `marker: detail` outcome, when there is one. */
  outcomeDetail: string | null;
  /** coord's `continuation_consumed_outcome` verbatim, for the `raw` slot. */
  rawOutcome: string | null;
  /**
   * Is {@link status} ABOUT the deferral — i.e. does the badge already say
   * what {@link deferral} says?
   *
   * A caller that renders both the badge and a separate "after N deferrals"
   * history chip must suppress the chip when this is `true`, or the row states
   * the same fact twice with a tooltip ("pushed back BEFORE this state") that
   * contradicts the badge beside it.
   *
   * This is a per-row flag and not a kind-membership test on purpose. Three of
   * the readings this module produces are `unknown` — an unreadable outcome,
   * an unreadable dispatch time, and an unreadable deferral time — so the KIND
   * cannot say what a badge is about, and a set of "deferral kinds" would leave
   * exactly one hole while looking complete.
   *
   * The invariant is STRUCTURAL, not conventional. Every deferral reading is
   * built by {@link deferralReading} — or, for coord's own clearance hold, by
   * {@link holdReading} — both module-level and therefore unable to see the
   * `wrap` closure that stamps this field; each has a single call site
   * spelled `wrap(…Reading(…), true)`. So a reading added to that helper
   * enrols itself, and one added anywhere else cannot claim the flag by
   * accident. While the block lived inline beside `wrap`, this paragraph
   * claimed the same thing and was simply wrong — a new arm could have called
   * `wrap(status(…))` and defaulted the flag to `false`, which is the exact
   * shape of the double-render bug the flag exists to prevent.
   *
   * `false` whenever a deferral is present but HISTORIC — a previous dispatch
   * cycle's stamps on a row coord has since re-dispatched. The chip is exactly
   * right there, which is the case that makes the flag worth carrying.
   */
  deferralRendered: boolean;
}

/** Split `"spawn_failed: no Tauri AppHandle …"` into its marker and detail. */
function splitOutcome(outcome: string): {
  marker: string;
  detail: string | null;
} {
  const idx = outcome.indexOf(":");
  if (idx < 0) return { marker: outcome.trim(), detail: null };
  const detail = outcome.slice(idx + 1).trim();
  return { marker: outcome.slice(0, idx).trim(), detail: detail || null };
}

function readDeferral(g: ContinuationStatusInput): ContinuationDeferral | null {
  const rawCount = g.continuation_deferred_count;
  const countKnown = typeof rawCount === "number" && Number.isFinite(rawCount);
  const count = countKnown ? (rawCount as number) : 0;
  // A stamped `continuation_deferred_at`/`_reason` with a zero or absent count
  // still means a deferral happened — the count column is the thing that can be
  // missing, not the event.
  const stamped = Boolean(
    g.continuation_deferred_at || g.continuation_deferred_reason
  );
  // The ONLY gate on "is there a deferral at all". Everything below reports
  // what coord recorded; nothing below re-decides existence.
  if (!stamped && count <= 0) return null;
  return {
    count,
    // `countKnown` answers "did coord send a usable number", and nothing else.
    // It used to be `countKnown && count > 0`, which sent a genuine
    // `deferred_count: 0` arriving beside a stamped `deferred_at` down the
    // same branch as "no count came with it" and rendered `deferred ×?` — the
    // null/zero collapse this module refuses everywhere else. A real zero is a
    // measurement; the early return above is what handles its absence.
    countKnown,
    reason: humanizeDeferralReason(
      g.continuation_deferred_reason,
      countKnown ? count : null
    ),
    rawReason: g.continuation_deferred_reason?.trim() || null,
    at: g.continuation_deferred_at ?? null,
    stuck: countKnown && count >= DEFERRAL_STUCK_COUNT,
    hold: isClearanceHold(g.continuation_deferred_reason),
  };
}

/** `N time(s)`, or the honest phrase when coord sent no usable count. */
function timesPhrase(d: ContinuationDeferral): string {
  return d.countKnown
    ? `${d.count} time${d.count === 1 ? "" : "s"}`
    : "an unrecorded number of times";
}

/**
 * The muted history chip for a deferral the row has MOVED PAST (the caller
 * shows it only when `deferralRendered` is false). A coord clearance hold is
 * worded as a hold: no runner saw the row, so "pushed back" would be false.
 * The obvious case is an expired held row — coord's hold TTL expiry keeps
 * the `coord_hold.` reason on it.
 */
export function deferralHistoryChip(d: ContinuationDeferral): {
  text: string;
  title: string;
} {
  const n = d.countKnown ? String(d.count) : "?";
  const plural = d.countKnown && d.count === 1 ? "" : "s";
  if (d.hold) {
    return {
      text: `after ${n} hold${plural}`,
      title: `coord stamped a hold on this continuation ${timesPhrase(d)} (at clearance and on each re-drive pass)${
        d.reason ? `; last: ${d.reason}` : ""
      }`,
    };
  }
  return {
    text: `after ${n} deferral${plural}`,
    title: d.reason
      ? `Dispatch was pushed back before this state; last reason: ${d.reason}`
      : "Dispatch was pushed back before reaching this state",
  };
}

/**
 * The deferral sentence for the row's problem panel, or `null` when there is
 * nothing to add. `lastRelative` is the caller's rendering of `deferral.at`.
 *
 * A `held` row gets `null`: its badge reason already names the hold, its
 * reason and its count. Any other row whose deferral is a hold (an expired
 * held row) is worded as coord's hold — never as a runner's hourly stamp,
 * which is what makes a runner deferral count a floor on hours of refusal and
 * is false for a hold.
 */
export function deferralProblemNote(
  s: ContinuationStatus,
  lastRelative: string | null
): string | null {
  const d = s.deferral;
  if (!d) return null;
  const when = lastRelative ? ` (last ${lastRelative})` : "";
  if (d.hold) {
    if (s.status.kind === "held") return null;
    return `coord stamped a hold on this continuation ${timesPhrase(d)} (at clearance and on each re-drive pass) before this state, finding no device it could dispatch to or a registry veto${
      d.reason ? `; last: ${d.reason}` : ""
    }${when}. The count is coord's own hold stamps, not a measure of time.`;
  }
  return `Dispatch pushed back ${timesPhrase(d)}${
    d.reason ? `; last time ${d.reason}` : ""
  }${when}.${
    d.countKnown
      ? " The runner stamps at most one deferral an hour per gate, so that count is a floor on how many hours it has been refused."
      : " coord recorded a deferral but no count, so how many times is unknown."
  }`;
}

/** `deferred ×58`, or `deferred ×?` when the count column gave us nothing. */
function deferralLabel(d: ContinuationDeferral): string {
  return `deferred ×${d.countKnown ? d.count : "?"}`;
}

/**
 * The reading the DEFERRAL columns support, or `null` when they do not decide
 * this row at all.
 *
 * **Module-level on purpose.** The caller's `wrap` — which is what stamps
 * `ContinuationStatus.deferralRendered` — is a closure inside
 * {@link deriveContinuationStatus}, so a reading added here CANNOT reach it and
 * cannot return a deferral status with the flag defaulted to `false`. The one
 * call site does `wrap(deferralReading(…), true)`. That is the difference
 * between an invariant and a convention: while this lived inline beside `wrap`,
 * "there is no way to return without setting the flag" was a comment asking the
 * next author to remember, not something the compiler held.
 *
 * ## Whose dispatch is the deferral about?
 *
 * coord's `stamp_continuation_dispatched` (`gates.rs`) re-stamps
 * `continuation_dispatched_at`, NULLs the two expiry columns and resets
 * `continuation_deferred_count` to 0. It NULLs `continuation_deferred_at` /
 * `_reason` only when the reason is a `coord_hold.` hold, and leaves a RUNNER
 * deferral's time and reason in place. So a re-dispatched row can still carry
 * a previous cycle's runner deferral stamps (with a count of 0). Its own doc says the stamp goes "precisely to gates whose anchor can still be
 * re-cleared", so a re-dispatch carrying a previous cycle's deferral stamps is a
 * DESIGNED path. Such a deferral says nothing about the dispatch now in flight,
 * so this returns `null` and the caller judges on the dispatch age instead —
 * without that, a row coord dispatched three seconds ago read red "nothing
 * pulling".
 *
 * **The currency cut is an exact instant, and the runner's stamp cadence is
 * not.** `should_post_deferred_stamp` (qontinui-runner `agent_runtime.rs`) is
 * an in-process per-gate map that a re-dispatch does not reset, so a gate
 * re-dispatched within an hour of its last deferral stamp can be actively
 * deferred by a runner that is rate-limited from saying so. Past
 * {@link DISPATCH_STALE_MS} that row reads `dispatch_stalled` — "no runner has
 * claimed it since; the deferrals are from an earlier dispatch" — every clause
 * of which is literally true, but the runner's silence there is the rate limit
 * rather than absence. The error direction is toward attention rather than
 * false calm, which is the right way round for R3, and no cheaper signal
 * distinguishes the two; it is written down so the next reader does not have to
 * rediscover it.
 *
 * ## Currency is only DECIDABLE when both stamps are readable
 *
 * With either one unreadable the two cannot be ordered, so the deferral's own
 * evidence — which does not depend on the dispatch stamp at all — decides, and
 * the caveat is named in the reason. Both corruption cases resolve the same
 * way, which they must: they have identical reachability, and an arm that
 * exits before consulting the count would put a known-stuck row BELOW the
 * evidence on the strength of a timestamp that judgement never needed.
 */
function deferralReading(
  deferral: ContinuationDeferral | null,
  dispatchedMs: number,
  now: number
): RowStatus<ContinuationKind> | null {
  if (!deferral) return null;

  const deferredMs = deferral.at ? new Date(deferral.at).getTime() : Number.NaN;
  const deferredTimeKnown = !Number.isNaN(deferredMs);
  const dispatchTimeKnown = !Number.isNaN(dispatchedMs);

  // Historic — a previous dispatch cycle's stamps. The only branch that hands
  // the row back to the dispatch-age readings.
  if (deferredTimeKnown && dispatchTimeKnown && deferredMs < dispatchedMs) {
    return null;
  }

  const why = deferral.reason ? ` — last time: ${deferral.reason}` : "";
  const times = deferral.countKnown
    ? `${deferral.count} time${deferral.count === 1 ? "" : "s"}`
    : "an unrecorded number of times";
  // Named rather than implied: a reading that could not run one of its tests
  // must say so, or it claims more than it checked.
  const caveat = dispatchTimeKnown
    ? ""
    : ". coord recorded no readable dispatch time, so whether this deferral belongs to the dispatch now in flight could not be checked";

  // The COUNT test needs neither timestamp, so it is consulted first whenever a
  // timestamp is missing. The AGE test outranks it when it CAN run: "nothing is
  // pulling this any more" needs a different fix from "still being actively
  // refused", and only the age can tell them apart.
  if (!deferredTimeKnown) {
    if (deferral.stuck) {
      return status(
        "deferral_stuck",
        deferralLabel(deferral),
        `a runner has pushed this dispatch back ${times}; the retry loop is not getting to it${why}. coord recorded no readable time for the last deferral, so whether it is STILL being refused could not be checked — the count alone is enough for this reading${caveat}`
      );
    }
    return status(
      "unknown",
      "deferral time unreadable",
      `coord recorded ${times} deferred${why}, but no readable time for the last one — whether any runner is still pulling this cannot be established${caveat}`
    );
  }
  if (now - deferredMs >= DEFERRAL_SILENT_MS) {
    return status(
      "deferral_abandoned",
      `${deferralLabel(deferral)} — nothing pulling`,
      `pushed back ${times}, and the last deferral is older than the runner's hourly stamp allows for a row anything is still pulling; it is not being retried${why}${caveat}`
    );
  }
  if (deferral.stuck) {
    return status(
      "deferral_stuck",
      deferralLabel(deferral),
      `a runner has pushed this dispatch back ${times} and is still doing so; the retry loop is not getting to it${why}${caveat}`
    );
  }
  return status(
    "deferred",
    deferralLabel(deferral),
    `a runner saw this continuation and pushed it back; it is still being re-listed, so it stays pending and re-deliverable${why}${caveat}`
  );
}

/**
 * The `held` reading, or `null` when the row carries no clearance hold.
 *
 * Reached only for an undispatched, unconsumed, uncancelled, unexpired row
 * (step 5), which is the only kind coord stamps a hold on: its
 * `CLEARANCE_HOLD_STAMP_SQL` guards `dispatched_at`, `cancelled_at` and
 * `expired_at IS NULL`, and its dispatch stamp clears a `coord_hold.` reason.
 * A runner deferral cannot reach here at all — coord accepts one only on a
 * dispatched row — so on an undispatched row the deferral columns are a hold
 * or nothing.
 *
 * Module-level for the same reason as {@link deferralReading}: its one call
 * site is `wrap(holdReading(…), true)`, because the badge IS the deferral
 * columns' content and a "pushed back before this state" chip beside it would
 * state the same fact twice.
 */
function holdReading(
  deferral: ContinuationDeferral | null,
  action: string | undefined
): RowStatus<ContinuationKind> | null {
  if (!deferral || !isClearanceHold(deferral.rawReason)) return null;
  const veto = deferral.rawReason?.startsWith(
    `${CLEARANCE_HOLD_PREFIX}registry_veto:`
  );
  const what = veto
    ? "the agent registry vetoed its spawn"
    : "coord found no eligible device to run it on";
  const times = deferral.countKnown
    ? `${deferral.count} time${deferral.count === 1 ? "" : "s"}`
    : "an unrecorded number of times";
  return status(
    "held",
    `held ×${deferral.countKnown ? deferral.count : "?"}`,
    `this gate cleared, but its continuation${action ? ` (${action})` : ""} was not dispatched: ${what}, so coord is holding it — ${deferral.reason}. coord has stamped this hold ${times}; its hold re-drive retries a held continuation (where COORD_CONTINUATION_HOLD_REDRIVE is live) until a 7-day TTL, after which the row reads expired`
  );
}

function status(
  kind: ContinuationKind,
  label: string,
  reason?: string
): RowStatus<ContinuationKind> {
  return {
    kind,
    label,
    reason,
    attention: CONTINUATION_ATTENTION_BY_KIND[kind],
  };
}

/** The drain's expiry reason that coord's fanout still dispatches. */
const DRAIN_EXPIRY_REASON = "never_dispatched_at_clearance";

/**
 * The holders of a continuation coord says is cleared-but-HELD, or `[]`.
 *
 * Mirrors the entry condition of coord's `held_by_sibling_reading` (gates.rs)
 * as well as its list: coord promotes only a row whose stamp reading is
 * never-dispatched or the drain's `never_dispatched_at_clearance` expiry, so a
 * holder list served beside any other terminal stamp (a race between coord's
 * row read and its holder query, or a coord of another build) is ignored here
 * rather than painting an expired or consumed row amber. A non-empty answer
 * also means the continuation is still LIVE even when it carries the drain's
 * expiry stamp — callers that treat `continuation_expired_at` as "dead" must
 * consult this first.
 */
export function heldBySiblingHolders(
  g: ContinuationStatusInput
): readonly string[] {
  const holders = (g.dispatch_held_by ?? []).filter((id) => id.trim() !== "");
  if (holders.length === 0) return [];
  const stampsSayLive =
    !g.continuation_dispatched_at &&
    !g.continuation_cancelled_at &&
    !g.continuation_consumed_at &&
    !g.continuation_consumed_outcome?.trim() &&
    (!g.continuation_expired_at ||
      g.continuation_expired_reason?.trim() === DRAIN_EXPIRY_REASON);
  return stampsSayLive ? holders : [];
}

/**
 * The gate's continuation status, or `null` when the gate has no continuation
 * at all — no attached spawn and not one lifecycle stamp. `null` means "this
 * question does not arise", and the caller renders an explicit *no
 * continuation* marker for it rather than a blank cell.
 *
 * Precedence is **terminal-first, then explained-before-unexplained**:
 *
 * 0. `held_by_sibling` — coord says the gate cleared and names the open
 *    same-class siblings its fanout is waiting on. coord derives that list
 *    only for a cleared, undispatched, uncancelled, unconsumed row, and the
 *    one expiry it admits (the drain's `never_dispatched_at_clearance`) is
 *    still dispatched by the fanout — so a non-empty list outranks the
 *    `expired` stamp, exactly as coord's own `held_by_sibling_reading` does.
 * 1. `expired`, then `cancelled` — coord or somebody ended it; nothing after
 *    that stamp can be the current state. Expiry outranks cancellation because
 *    coord accepts a cancel on an already-expired row, and the expiry is the
 *    one of the two it raised an alert for.
 * 2. the consumed OUTCOME, on its marker word.
 * 3. consumed with no outcome → `consumed_silent`.
 * 4. dispatched and unconsumed → a DEFERRAL if one was stamped *for this
 *    dispatch* (it explains the silence and names a reason), else age decides
 *    `dispatched` vs `dispatch_stalled`. Reporting a deferred row as "not
 *    picked up" would manufacture a mystery out of a row that already told us
 *    why — but a deferral OLDER than the dispatch belongs to a previous cycle
 *    (coord re-stamps `dispatched_at` and never clears the deferral columns),
 *    so it is reported as history and the dispatch age decides the state.
 * 5. attached but nothing dispatched → `held` when coord stamped a
 *    `coord_hold.` reason (the gate cleared and the fanout found no eligible
 *    device, or the registry vetoed the spawn), else `inert` when coord says
 *    clearing dispatches nothing, else `armed`.
 *
 * `now` is injectable for deterministic tests; defaults to `Date.now()`.
 */
export function deriveContinuationStatus(
  g: ContinuationStatusInput,
  now: number = Date.now()
): ContinuationStatus | null {
  const deferral = readDeferral(g);
  const rawOutcome = g.continuation_consumed_outcome?.trim() || null;
  const attached = Boolean(g.continuation_spawn);
  const touched =
    attached ||
    Boolean(
      g.continuation_dispatched_at ||
      g.continuation_consumed_at ||
      g.continuation_cancelled_at ||
      g.continuation_expired_at
    ) ||
    deferral !== null;
  if (!touched) return null;

  const outcome = rawOutcome ? splitOutcome(rawOutcome) : null;
  const outcomeDetail = outcome?.detail ?? null;
  const wrap = (
    s: RowStatus<ContinuationKind>,
    deferralRendered = false
  ): ContinuationStatus => ({
    status: s,
    deferral,
    outcomeDetail,
    rawOutcome,
    deferralRendered,
  });

  // 0 — cleared but HELD by open same-class siblings on its anchor. coord's
  // `held_by_sibling_reading` (gates.rs) is the authority; this mirrors it so
  // the console never says "will fire when this gate's anchor clears" about a
  // gate that has already cleared (finding 94841f88), nor "it will never
  // dispatch" about a drain-expired row the fanout still dispatches.
  const holders = heldBySiblingHolders(g);
  if (holders.length > 0) {
    const drained = Boolean(g.continuation_expired_at);
    const lead = drained
      ? "this gate cleared and the never-actioned drain stamped the continuation expired, but it is still dispatchable and is"
      : "this gate cleared, but its continuation is";
    const inertNote =
      g.continuation_will_dispatch === false
        ? "; coord reports that its action dispatches nothing even then"
        : "";
    return wrap(
      status(
        "held_by_sibling",
        "held by sibling",
        `${lead} held by ${holders.length} open same-class gate(s) on its anchor [${holders.join(", ")}] — coord's all-gates-cleared fanout dispatches it only once they leave open${inertNote}`
      )
    );
  }

  // 1 — terminal, EXPIRY FIRST.
  //
  // The two are not mutually exclusive on the wire. coord's cancel writer
  // (`gates.rs`) guards only on `continuation_consumed_at IS NULL` and
  // `continuation_cancelled_at IS NULL` — it has no `continuation_expired_at
  // IS NULL` clause — so a cancel landing on an already-expired row is
  // accepted and both stamps sit on it.
  //
  // Expiry therefore wins. coord stamps `continuation_expired_at` only after
  // its stall watcher has given up and raised a durable alert; a later
  // cancellation adds a fact but retracts nothing, and ordering `cancelled`
  // first turned an alerted `ttl_7d_elapsed` red row into a calm grey
  // `cancelled` with attention `none` — a downgrade of the loudest thing coord
  // had to say about the row. The cancellation is not dropped: it is named in
  // the reason and carried verbatim in the panel's `raw` slot.
  //
  // `GateActions` separately stops OFFERING the cancel on an expired row, so
  // the console no longer invites the transition. That guard and this ordering
  // close different holes — one stops the console proposing it, the other
  // stops any other door's cancel from erasing the expiry here.
  if (g.continuation_expired_at) {
    const why = g.continuation_expired_reason?.trim();
    const alsoCancelled = g.continuation_cancelled_at
      ? " (a cancellation was recorded afterwards, which does not undo the expiry)"
      : "";
    return wrap(
      status(
        "expired",
        "expired",
        why
          ? `coord expired this continuation (${why}) — it will never dispatch${alsoCancelled}`
          : `coord expired this continuation — it will never dispatch${alsoCancelled}`
      )
    );
  }
  if (g.continuation_cancelled_at) {
    const why = g.continuation_cancel_reason?.trim();
    return wrap(
      status(
        "cancelled",
        "cancelled",
        why
          ? `the continuation was cancelled — ${why}`
          : "the continuation was cancelled before it ran; no reason was recorded"
      )
    );
  }

  // 2 — the outcome the runner or the continuation session recorded.
  if (outcome) {
    const detailTail = outcomeDetail ? ` — ${outcomeDetail}` : "";
    switch (outcome.marker) {
      case "spawn_failed":
        return wrap(
          status(
            "spawn_failed",
            "spawn failed",
            `the runner consumed this continuation and no session opened${detailTail}`
          )
        );
      case "work_abandoned":
        return wrap(
          status(
            "work_abandoned",
            "work abandoned",
            `the continuation session gave up on the work${detailTail}`
          )
        );
      case "work_unreported":
        return wrap(
          status(
            "work_unreported",
            "work unreported",
            `the continuation session ended without reporting what it did${detailTail} — whether the work happened is unknown`
          )
        );
      case "work_completed":
        return wrap(
          status(
            "work_completed",
            "work completed",
            "the continuation session reported that it finished the work"
          )
        );
      case "spawned":
        return wrap(
          status(
            "spawned",
            "spawned — outcome unknown",
            "a session started and never reported whether the work happened; only a later work_completed/work_abandoned answers that"
          )
        );
      default:
        return wrap(
          status(
            "unknown",
            "unreadable outcome",
            `coord recorded the outcome "${rawOutcome}", which this build has no reading for`
          )
        );
    }
  }

  // 3 — claimed, and never spoke again.
  if (g.continuation_consumed_at) {
    return wrap(
      status(
        "consumed_silent",
        "consumed — no outcome",
        "a runner claimed this continuation and never recorded what came of it; whether a session opened is unknown"
      )
    );
  }

  // 4 — out for delivery.
  if (g.continuation_dispatched_at) {
    const dispatchedMs = new Date(g.continuation_dispatched_at).getTime();

    // The deferral columns get first refusal, and the helper is where every
    // deferral reading lives. `true` here is the ONLY place
    // `deferralRendered` is set — the helper is module-level so it cannot
    // reach `wrap` and cannot forget.
    const fromDeferral = deferralReading(deferral, dispatchedMs, now);
    if (fromDeferral) return wrap(fromDeferral, true);

    if (Number.isNaN(dispatchedMs)) {
      // Reached only with NO deferral to fall back on, because the helper
      // above already used the deferral's own evidence when there was any —
      // including the count, which needs no timestamp at all. Before that
      // ordering, a corrupt dispatch stamp beside `deferred_count: 58` read
      // amber `unknown` where it had previously read red `deferral_stuck`,
      // and dropped out of the needs-attention count and filter: ignorance
      // about *when* erasing a judgement that never depended on it.
      //
      // With nothing but this stamp, though, both readings below are gone —
      // they are age tests and there is no readable age. The retired
      // summarizer fell through to the CALM one, a positive claim
      // ("waiting for a runner to claim it") whose only evidence is an
      // unparseable string.
      return wrap(
        status(
          "unknown",
          "dispatch time unreadable",
          `coord recorded the dispatch time as "${g.continuation_dispatched_at}", which this build cannot read, and no deferral was recorded either — how long this has been out is unknown`
        )
      );
    }

    // Either no deferral was ever stamped, or the one on the row belongs to an
    // earlier dispatch cycle. Say which, rather than implying there are none.
    const reDispatched = deferral != null;
    return wrap(
      now - dispatchedMs >= DISPATCH_STALE_MS
        ? status(
            "dispatch_stalled",
            "not picked up",
            reDispatched
              ? "coord re-dispatched this continuation and no runner has claimed it since; the deferrals on this row are from an earlier dispatch"
              : "coord dispatched this continuation and no runner has claimed it, with no deferral recorded to explain why"
          )
        : status(
            "dispatched",
            "dispatched",
            reDispatched
              ? "coord has re-dispatched this continuation and is waiting for a runner to claim it; the deferrals on this row are from an earlier dispatch"
              : "coord has emitted this continuation and is waiting for a runner to claim it"
          )
    );
  }

  // 5 — attached, nothing in flight yet. A clearance HOLD first: the gate has
  // already cleared, so "will fire when this gate's anchor clears" would be
  // false about it.
  const fromHold = holdReading(
    deferral,
    g.continuation_action?.trim() || undefined
  );
  if (fromHold) return wrap(fromHold, true);
  if (g.continuation_will_dispatch === false) {
    const action = g.continuation_action?.trim();
    return wrap(
      status(
        "inert",
        "no dispatch",
        `a continuation is attached${action ? ` (${action})` : ""} but coord reports that clearing this gate dispatches nothing`
      )
    );
  }
  const action = g.continuation_action?.trim();
  return wrap(
    status(
      "armed",
      "armed",
      `a continuation is attached${action ? ` (${action})` : ""} and will fire when this gate's anchor clears`
    )
  );
}
