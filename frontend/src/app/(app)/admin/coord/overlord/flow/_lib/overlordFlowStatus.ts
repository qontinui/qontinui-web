/**
 * Pure derivations for `/admin/coord/overlord/flow` (style guide R8: no
 * derivation inline in JSX).
 *
 * Plan `2026-10-23-the-overlord-keeps-no-record-of-session-flow-so-its-development-runs-on-anecdote`
 * Phase 4. The page renders coord's `GET /coord/overlord/flow` answer; every
 * number on it is coord's, and this module only narrows the wire shape, words
 * it, and decides what is not known. Coord calls a round a "pass", a message a
 * "nudge" and a state a "verdict", and so do the names here that follow its
 * answer. The page does not.
 *
 * ## Three states per number, never two
 *
 * - a **number** — coord measured it;
 * - **`null`** — coord ANSWERED and said "not measurable" (a median over no
 *   closed session, a rate over no nudge, a share over an empty pass). It reads
 *   "not known" with the reason — never a `0`, which would claim a measurement;
 * - **`undefined`** — the field did not arrive (a coord build that predates
 *   it, a drifted shape) or the read failed. It reads "not known" and no more,
 *   because the reason is not known either (style guide R6, *"a read can
 *   SUCCEED and not carry the number"*).
 */

import type { HealthBadge, HealthStripLevel } from "@/components/console";
import type { ActivityHours } from "@/lib/api/operations/overlordActivity";
import type {
  FlowLastIntervention,
  FlowUnchangedSession,
} from "@/lib/api/operations/overlordFlow";
import { sessionName, shortId } from "../../_lib/lineWords";
import { WINDOW_WORDS } from "../../_lib/stateLine";
import { NOT_KNOWN, counted } from "../../_lib/words";
import { atTime } from "../../_shared/atTime";
import { ACTIVITY_PAGE } from "../../_shared/links";
import { stateCounts } from "./tabWords";

/**
 * How many consecutive FULL passes a session must hold the same verdict and
 * reasons across to count as unchanged. Sent explicitly (it is coord's
 * default too) so the page's "can unchanged be seen at all?" gate is about
 * the threshold coord actually applied, not a default that could move.
 */
export const UNCHANGED_MIN_PASSES = 3;

/** The query string asked of the proxy for a window. */
export function flowQuery(hours: ActivityHours): string {
  const qs = new URLSearchParams();
  qs.set("window_hours", String(hours));
  qs.set("unchanged_min_passes", String(UNCHANGED_MIN_PASSES));
  // Adds `groups` beside the same blocks, so the per-version comparison reads
  // the page's one payload rather than a second fetch of the same window.
  qs.set("group_by", "overlord_version");
  return qs.toString();
}

/**
 * Why an EMPTY unchanged list does not mean that no session stayed the same, or
 * `null` when it does.
 *
 * Unchanged is decided per `(device_id, runner_port)` over consecutive FULL
 * passes (filtered passes never count), so the question is per runner: a
 * runner that ran fewer than the applied threshold cannot have produced an
 * unchanged row, however many full passes the tenant ran in total — two
 * runners with 2 full passes each total 4 and still could not see one. So
 * the answer is confirmed ONLY from coord's served `full_passes_by_runner`,
 * non-empty, with every entry at or above `params.unchanged_min_passes` (the
 * {@link UNCHANGED_MIN_PASSES} this page sends when `params` is absent).
 * Absent, unreadable or empty per-runner counts are never confirmation, and
 * the tenant-wide `full_passes_considered` is never consulted for it.
 *
 * The health strip's green and the list's empty sentence both read this one
 * answer, so they cannot disagree.
 */
export function unchangedGap(
  view: FlowView,
  hours: ActivityHours
): string | null {
  const { runnerPasses: runners, unchangedMinPasses: least } = view;
  // A capped (or possibly capped) read, or one that did not say how many
  // passes it covered, can have missed the stuck session: never confirmation.
  if (view.truncated !== false) {
    return view.truncated
      ? "Not all rounds could be read."
      : "It is not known whether all rounds were read.";
  }
  // An empty list stands for "nothing is stuck" only if it is the whole list.
  if (view.unchangedTruncated !== false) {
    return view.unchangedTruncated
      ? "The list was cut short."
      : "It is not known whether the list is complete.";
  }
  if (view.passesConsidered === undefined) {
    return "It is not known how many rounds were read.";
  }
  if (!runners) return "It is not known how many rounds each runner had.";
  if (runners.length === 0) {
    return `No runner had a round in the last ${WINDOW_WORDS[hours]}.`;
  }
  const short = runners.filter((r) => r.fullPasses < least).length;
  return short > 0
    ? `${short} of ${counted(runners.length, "runner", "runners")} had fewer than ${least} rounds over all open tabs.`
    : null;
}

/** Why no session is listed. Only the last arm says that there is none. */
export function emptyListWords(
  view: FlowView | null,
  /** The newest read failed; `view` is then the one before it. */
  failed: boolean,
  hours: ActivityHours
): { id: string; words: string } {
  if (view === null) {
    return {
      id: "unknown",
      words: "Not known: the records could not be read.",
    };
  }
  if (view.unchanged === null) {
    return { id: "absent", words: "Not known: this list could not be read." };
  }
  const stale = failed
    ? " The last refresh failed, so this may no longer hold."
    : "";
  if (view.passesConsidered === 0) {
    return {
      id: "no-pass",
      words: `No round in the last ${WINDOW_WORDS[hours]}, so nothing can be said.${stale}`,
    };
  }
  const gap = unchangedGap(view, hours);
  if (gap !== null) {
    return {
      id: "not-confirmed",
      words: `None is listed, but that does not mean that there is none. ${gap}${stale}`,
    };
  }
  return {
    id: failed ? "stale-empty" : "empty",
    words: `No session has stayed the same in the last ${view.unchangedMinPasses} rounds.${stale}`,
  };
}

// ---------------------------------------------------------------------------
// Narrowing the wire shape
// ---------------------------------------------------------------------------

/** A measured number, coord's explicit `null`, or `undefined` (unknown). */
export type Metric = number | null | undefined;

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A finite number stays; an explicit `null` stays; anything else is unknown. */
function metric(v: unknown): Metric {
  if (v === null) return null;
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** A count is never "not measurable", so a `null` count is unknown too. */
export function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/**
 * The latest pass's UNKNOWN share as the page holds it. `share` is a
 * {@link Metric}: coord's explicit `null` is an empty pass, while a share that
 * did not arrive or is not a number is unknown.
 */
export interface LatestUnknownShare {
  passId: string;
  startedAt: string;
  rows: number;
  unknownRows: number;
  share: Metric;
}

/** A pass's scope and mode as SENT; a value this build does not know is `null`. */
export type PassScope = "full" | "filtered" | null;
export type PassMode = "report" | "act" | null;

/** One pass of coord's `verdict_series`, narrowed. */
export interface VerdictPass {
  passId: string;
  startedAt: string;
  scope: PassScope;
  mode: PassMode;
  histogram: Record<string, number>;
}

/** One closed session, narrowed. The list's order is newest close first. */
export interface ClosedSession {
  key: string;
  deviceId: string | null;
  runnerPort: number | null;
  firstStoppedAt: string;
  /** `null` = not served; never read as "did not recover". */
  stopEpisodeStartedAt: string | null;
  closedAt: string;
  secs: number;
  /** `triage` or `absent` today; the word is coord's, so it stays open. */
  closedBy: string;
}

/**
 * Coord's closed sessions. When `truncated`, it kept those that first stopped
 * most recently, so one that stopped long ago and closed just now can be cut.
 */
export interface ClosedSessions {
  sessions: ClosedSession[];
  /** `undefined` = coord did not say whether it cut the list. */
  truncated: boolean | undefined;
}

/** One overlord version's numbers, narrowed. */
export interface VersionGroup {
  /**
   * coord's digest over the group's recorded versions; `null` = coord says the
   * version is unknown (none recorded, or an entry its runner had read missed).
   */
  version: string | null;
  /**
   * The versions the digest is over, file or `runner_git_sha` → sha. `null` on
   * the unknown group; `undefined` = not served, or could not be read.
   */
  versions: Record<string, string> | null | undefined;
  passes: number | undefined;
  censusPasses: number | undefined;
  closed: number | undefined;
  medianSecs: Metric;
  p90Secs: Metric;
  nudged: number | undefined;
  progressRate: Metric;
  finishRate: Metric;
  /** `undefined` = the list did not arrive, or an entry could not be read. */
  unchanged: number | undefined;
  /** `undefined` = coord did not say whether it cut this version's list. */
  unchangedTruncated: boolean | undefined;
  latestUnknownShare: Metric;
}

/** One runner's full-pass count, narrowed. */
export interface RunnerPasses {
  deviceId: string | null;
  runnerPort: number;
  passes: number;
  fullPasses: number;
  latestFullPassAt: string | null;
}

export interface FlowView {
  since: string | null;
  until: string | null;
  /** `undefined` = coord did not say whether the read was capped. */
  truncated: boolean | undefined;
  passesConsidered: number | undefined;
  fullPassesConsidered: number | undefined;
  /**
   * Full passes with stored rows and no failed run: the only ones coord reads
   * absence and unchanged runs from.
   */
  censusPassesConsidered: number | undefined;
  /**
   * coord's `full_passes_by_runner`. `undefined` = not served (an older
   * coord); `null` = served but unreadable (not a list, or any entry
   * malformed — a partial list could hide the short runner).
   */
  runnerPasses: RunnerPasses[] | null | undefined;
  /** The threshold coord applied (`params`), else the one this page sent. */
  unchangedMinPasses: number;
  timeToClose: {
    count: number | undefined;
    medianSecs: Metric;
    p90Secs: Metric;
    byTriage: number | undefined;
    byAbsent: number | undefined;
    /** Missing across a runner restart (a build change, or the same build restarted) or an unknown runner: not in `count`. */
    absentUnproven: number | undefined;
  };
  nudge: {
    nudged: number | undefined;
    progressed: number | undefined;
    finished: number | undefined;
    progressRate: Metric;
    finishRate: Metric;
    /** Went missing across a runner restart (a build change, or the same build restarted) or an unknown runner: not in `finishRate`. */
    finishUnproven: number | undefined;
    unmeasured: number | undefined;
    pending: number | undefined;
  };
  /** `null` = the list did not arrive (unknown), `[]` = coord found none. */
  unchanged: FlowUnchangedSession[] | null;
  /** `undefined` = coord did not say whether it cut the list. */
  unchangedTruncated: boolean | undefined;
  /** `null` = the list did not arrive or could not be read — unknown. */
  closed: ClosedSessions | null;
  /** Oldest version first; `null` = the groups did not arrive or are unreadable. */
  groups: VersionGroup[] | null;
  /**
   * The most recent pass's UNKNOWN share. `null` = coord sent an empty list
   * (no pass in the window); `undefined` = the list is absent, or any of
   * its entries could not be read — unknown, not "no pass".
   */
  latestUnknown: LatestUnknownShare | null | undefined;
  /** Oldest first; `null` = the series did not arrive or could not be read. */
  series: VerdictPass[] | null;
  /** `undefined` = coord did not say whether it cut the series. */
  seriesTruncated: boolean | undefined;
}

/**
 * `closed_by` is a map over the kinds that occurred. A kind ABSENT from it is
 * a zero only when the present kinds already add up to `count` — otherwise
 * the map is incomplete and the missing kind is unknown, not none.
 */
function closedBy(
  raw: unknown,
  total: number | undefined
): { byTriage: number | undefined; byAbsent: number | undefined } {
  if (!isObj(raw)) return { byTriage: undefined, byAbsent: undefined };
  const triage = count(raw.triage);
  const absent = count(raw.absent);
  const complete =
    total !== undefined && (triage ?? 0) + (absent ?? 0) === total;
  // Zero-fill only a kind that is ABSENT from the map. A kind that is
  // present but unreadable (`null`, a string) is unknown, never a zero.
  const fill = (key: "triage" | "absent", v: number | undefined) =>
    v ?? (complete && !(key in raw) ? 0 : undefined);
  return {
    byTriage: fill("triage", triage),
    byAbsent: fill("absent", absent),
  };
}

/**
 * Coord's unchanged list, or `null` (UNKNOWN) when it is absent OR any entry
 * cannot be read. Dropping an unreadable entry would shrink the list, and an
 * empty list is what the strip's green and the list's all-clear stand on — a
 * partial list could hide the one stuck session (the same rule
 * {@link runnerPassesOf} applies to the per-runner counts).
 */
function unchangedOf(raw: unknown): FlowUnchangedSession[] | null {
  if (!Array.isArray(raw)) return null;
  const rows: FlowUnchangedSession[] = [];
  for (const r of raw) {
    if (!isObj(r)) return null;
    const key = str(r.key);
    const terminalId = str(r.terminal_id);
    const verdict = str(r.verdict);
    const passes = count(r.consecutive_full_passes);
    if (!key || !terminalId || !verdict || passes === undefined) return null;
    // An absent or unreadable reason list is not "no reason codes".
    if (
      !Array.isArray(r.reason_codes) ||
      !r.reason_codes.every((c) => typeof c === "string")
    ) {
      return null;
    }
    const reasonCodes = r.reason_codes as string[];
    rows.push({
      key,
      device_id: str(r.device_id),
      runner_port: count(r.runner_port),
      claude_session_id: str(r.claude_session_id),
      terminal_id: terminalId,
      session_name: str(r.session_name),
      verdict,
      reason_codes: reasonCodes,
      consecutive_full_passes: passes,
      first_seen_at: str(r.first_seen_at) ?? "",
      last_seen_at: str(r.last_seen_at) ?? "",
      last_intervention: parseLastIntervention(r.last_intervention),
    });
  }
  return rows;
}

/**
 * A session's `last_intervention` as sent. `null` is an answer (none recorded);
 * an absent field or one missing its identifying words is no answer, so it comes
 * back `undefined` and the row says nothing rather than "not judged".
 */
function parseLastIntervention(
  raw: unknown
): FlowLastIntervention | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "object" || raw === undefined) return undefined;
  const r = raw as Record<string, unknown>;
  const id = str(r.intervention_id);
  const stopClass = str(r.stop_class);
  const verb = str(r.verb);
  const mode = str(r.mode);
  const observedAt = str(r.observed_at);
  if (!id || !stopClass || !verb || !mode || !observedAt) return undefined;
  return {
    intervention_id: id,
    stop_class: stopClass,
    verb,
    mode,
    executed: typeof r.executed === "boolean" ? r.executed : null,
    outcome: str(r.outcome),
    observed_at: observedAt,
  };
}

function flag(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

/**
 * A list's length as a count, or as a floor when coord cut the list or did
 * not say it kept all of it (`cut`). A floor of 0 says nothing.
 */
export function countWords(n: number, cut: boolean): string {
  if (!cut) return String(n);
  return n === 0 ? NOT_KNOWN : `at least ${n}`;
}

/** A timestamp that can be ordered and worded, else `null`. */
export function time(v: unknown): string | null {
  const s = str(v);
  return s && Number.isFinite(Date.parse(s)) ? s : null;
}

/**
 * Coord's closed sessions, newest close first, or `null` (UNKNOWN) when the
 * list is absent OR any entry cannot be read: dropping one would make the list
 * disagree with the tile's count without a word.
 */
function closedOf(raw: unknown, truncated: unknown): ClosedSessions | null {
  if (!Array.isArray(raw)) return null;
  const sessions: ClosedSession[] = [];
  for (const c of raw) {
    if (!isObj(c)) return null;
    const key = str(c.key);
    const firstStoppedAt = time(c.first_stopped_at);
    const closedAt = time(c.closed_at);
    const secs = count(c.secs);
    const closedBy = str(c.closed_by);
    if (
      !key ||
      !firstStoppedAt ||
      !closedAt ||
      secs === undefined ||
      !closedBy ||
      // Absent is "not served"; a value that cannot be read is not that.
      (c.stop_episode_started_at !== undefined &&
        c.stop_episode_started_at !== null &&
        !time(c.stop_episode_started_at))
    ) {
      return null;
    }
    sessions.push({
      key,
      deviceId: str(c.device_id),
      runnerPort: count(c.runner_port) ?? null,
      firstStoppedAt,
      stopEpisodeStartedAt: time(c.stop_episode_started_at),
      closedAt,
      secs,
      closedBy,
    });
  }
  sessions.sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
  return { sessions, truncated: flag(truncated) };
}

/**
 * Coord's per-version groups, or `null` (UNKNOWN) when absent or any group
 * cannot be read: a missing group would drop a version from the comparison.
 * `overlord_version` must be PRESENT — its `null` is coord saying the version
 * is unknown (none recorded, or an entry its runner had read missed), which an
 * absent key is not.
 */
function groupsOf(raw: unknown): VersionGroup[] | null {
  if (!Array.isArray(raw)) return null;
  const groups: VersionGroup[] = [];
  for (const g of raw) {
    if (!isObj(g)) return null;
    const version = g.overlord_version;
    if (version !== null && (typeof version !== "string" || version === "")) {
      return null;
    }
    const ttc = isObj(g.time_to_close) ? g.time_to_close : {};
    const nudge = isObj(g.nudge) ? g.nudge : {};
    const latest = latestUnknownOf(g.unknown_share);
    const unchanged = unchangedOf(g.unchanged);
    groups.push({
      version,
      versions: versionsOf(g.overlord_versions),
      passes: count(g.passes_considered),
      censusPasses: count(g.census_passes_considered),
      closed: count(ttc.count),
      medianSecs: metric(ttc.median_secs),
      p90Secs: metric(ttc.p90_secs),
      nudged: count(nudge.nudged),
      progressRate: metric(nudge.progress_rate),
      finishRate: metric(nudge.finish_rate),
      unchanged: unchanged?.length,
      unchangedTruncated: flag(g.unchanged_truncated),
      latestUnknownShare: latest === null ? null : latest?.share,
    });
  }
  return groups;
}

/**
 * A group's `overlord_versions` map. `null` is coord's own (the unknown group);
 * `undefined` = absent, or any entry is not a non-empty string, since a dropped
 * entry would hide the very difference the map is there to show.
 */
function versionsOf(raw: unknown): Record<string, string> | null | undefined {
  if (raw === null) return null;
  if (!isObj(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string" || v === "") return undefined;
    out[k] = v;
  }
  return out;
}

/** What the overlord is made of, by the names under which a pass records it. */
const PARTS = new Map([
  ["triage-sessions.py", "the round itself"],
  ["nudge-stopped-sessions.py", "how it finds stopped sessions"],
  ["close-finished-sessions.py", "how it closes finished sessions"],
  ["next-move.md", "/next-move"],
  ["runner-layout.py", "the arrangement of the tabs"],
  ["runner_git_sha", "the runner"],
  ["qontinui-claude-config", "the repository that holds it"],
]);

/**
 * What differs between a version group and the nearest OLDER group with a
 * readable map, in words: the entries whose sha changed, plus any entry only one
 * side recorded (an entry one map lacks was not read there, so it MAY differ).
 * `null` = nothing to compare against: the first known group, an unknown
 * group, or a map not served.
 */
export function versionChanges(
  groups: VersionGroup[],
  index: number
): string[] | null {
  const cur = groups[index]?.versions;
  if (!cur) return null;
  for (let i = index - 1; i >= 0; i--) {
    const prev = groups[i]?.versions;
    if (!prev) continue;
    const keys = new Set([...Object.keys(prev), ...Object.keys(cur)]);
    const changed = [...keys].filter((k) => prev[k] !== cur[k]);
    const known = [...PARTS].flatMap(([key, words]) =>
      changed.includes(key) ? [words] : []
    );
    return known.length < changed.length ? [...known, "other parts"] : known;
  }
  return null;
}

/** `full` / `filtered` as sent; anything else is unknown, never a default. */
export function scopeOf(v: unknown): PassScope {
  return v === "full" || v === "filtered" ? v : null;
}

/** `report` / `act` as sent; anything else is unknown, never a default. */
export function modeOf(v: unknown): PassMode {
  return v === "report" || v === "act" ? v : null;
}

/**
 * The per-pass verdict series, or `null` (UNKNOWN) when it is absent OR any
 * pass or any count in it cannot be read. Dropping a pass would shorten the
 * chart without a word, and dropping a count would draw a measured-empty bar
 * where the truth is "could not be read".
 */
function seriesOf(raw: unknown): VerdictPass[] | null {
  if (!Array.isArray(raw)) return null;
  const passes: VerdictPass[] = [];
  for (const p of raw) {
    if (!isObj(p)) return null;
    const passId = str(p.pass_id);
    const startedAt = str(p.started_at);
    if (
      !passId ||
      !startedAt ||
      !Number.isFinite(Date.parse(startedAt)) ||
      !isObj(p.histogram)
    ) {
      return null;
    }
    const histogram: Record<string, number> = {};
    for (const [verdict, n] of Object.entries(p.histogram)) {
      if (typeof n !== "number" || !Number.isFinite(n)) return null;
      histogram[verdict] = n;
    }
    passes.push({
      passId,
      startedAt,
      scope: scopeOf(p.scope),
      mode: modeOf(p.mode),
      histogram,
    });
  }
  return passes.sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)
  );
}

function latestUnknownOf(raw: unknown): LatestUnknownShare | null | undefined {
  if (!Array.isArray(raw)) return undefined;
  // An EMPTY list is coord saying "no pass in this window".
  if (raw.length === 0) return null;
  // Any unreadable entry makes "the latest pass" unknown: its started_at may
  // be the newest, so skipping it could report an older pass as the latest.
  let latest: LatestUnknownShare | undefined;
  for (const s of raw) {
    if (!isObj(s)) return undefined;
    const passId = str(s.pass_id);
    const startedAt = str(s.started_at);
    const rows = count(s.rows);
    const unknownRows = count(s.unknown_rows);
    if (
      !passId ||
      !startedAt ||
      // An unparseable time cannot be ordered, so "latest" is unknown.
      !Number.isFinite(Date.parse(startedAt)) ||
      rows === undefined ||
      unknownRows === undefined
    ) {
      return undefined;
    }
    const entry: LatestUnknownShare = {
      passId,
      startedAt,
      rows,
      unknownRows,
      // Kept a Metric: an absent or non-number share stays UNKNOWN.
      share: metric(s.share),
    };
    if (!latest || Date.parse(startedAt) > Date.parse(latest.startedAt)) {
      latest = entry;
    }
  }
  return latest;
}

function runnerPassesOf(raw: unknown): RunnerPasses[] | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const runners: RunnerPasses[] = [];
  for (const r of raw) {
    if (!isObj(r)) return null;
    const port = count(r.runner_port);
    const passes = count(r.passes);
    const full = count(r.full_passes);
    if (port === undefined || passes === undefined || full === undefined) {
      return null;
    }
    runners.push({
      deviceId: str(r.device_id),
      runnerPort: port,
      passes,
      fullPasses: full,
      latestFullPassAt: str(r.latest_full_pass_at),
    });
  }
  return runners;
}

/** `params.unchanged_min_passes` when coord served a usable one. */
function appliedMinPasses(raw: unknown): number {
  const n = isObj(raw) ? count(raw.unchanged_min_passes) : undefined;
  return n !== undefined && Number.isInteger(n) && n >= 1
    ? n
    : UNCHANGED_MIN_PASSES;
}

/**
 * Narrow coord's answer. `null` when the body is not a flow answer at all —
 * the page treats that as a failed read (UNKNOWN), never as an empty window.
 */
export function readFlowBody(body: unknown): FlowView | null {
  if (!isObj(body) || body.ok !== true) return null;
  const ttc = isObj(body.time_to_close) ? body.time_to_close : {};
  const nudge = isObj(body.nudge) ? body.nudge : {};
  const window = isObj(body.window) ? body.window : {};
  const ttcCount = count(ttc.count);
  return {
    since: str(window.since),
    until: str(window.until),
    truncated: typeof body.truncated === "boolean" ? body.truncated : undefined,
    passesConsidered: count(body.passes_considered),
    fullPassesConsidered: count(body.full_passes_considered),
    censusPassesConsidered: count(body.census_passes_considered),
    runnerPasses: runnerPassesOf(body.full_passes_by_runner),
    unchangedMinPasses: appliedMinPasses(body.params),
    timeToClose: {
      count: ttcCount,
      medianSecs: metric(ttc.median_secs),
      p90Secs: metric(ttc.p90_secs),
      ...closedBy(ttc.closed_by, ttcCount),
      absentUnproven: count(ttc.absent_unproven),
    },
    nudge: {
      nudged: count(nudge.nudged),
      progressed: count(nudge.progressed),
      finished: count(nudge.finished),
      progressRate: metric(nudge.progress_rate),
      finishRate: metric(nudge.finish_rate),
      finishUnproven: count(nudge.finish_unproven),
      unmeasured: count(nudge.unmeasured_progress),
      pending: count(nudge.pending),
    },
    unchanged: unchangedOf(body.unchanged),
    unchangedTruncated: flag(body.unchanged_truncated),
    closed: closedOf(ttc.sessions, ttc.sessions_truncated),
    groups: groupsOf(body.groups),
    latestUnknown: latestUnknownOf(body.unknown_share),
    series: seriesOf(body.verdict_series),
    seriesTruncated: flag(body.verdict_series_truncated),
  };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** `5400` → "1 hour and 30 minutes": its two largest units. */
export function durationWords(secs: number): string {
  const minutes = Math.floor(secs / 60);
  if (minutes < 1) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const units: Array<[number, string]> =
    days > 0
      ? [
          [days, "day"],
          [hours % 24, "hour"],
        ]
      : [
          [hours, "hour"],
          [minutes % 60, "minute"],
        ];
  return units
    .filter(([n]) => n > 0)
    .map(([n, unit]) => counted(n, unit, `${unit}s`))
    .join(" and ");
}

/** `0.4` → `40%`, rounded to a whole percent, kept off 0%/100% unless exact. */
export function percentWords(fraction: number): string {
  if (fraction <= 0) return "0%";
  if (fraction >= 1) return "100%";
  const pct = Math.round(fraction * 100);
  if (pct === 0) return "less than 1%";
  if (pct === 100) return "more than 99%";
  return `${pct}%`;
}

/** A metric in words; `why` is the reason for coord's `null`, if there is one. */
export function metricWords(
  m: Metric,
  format: (n: number) => string,
  why: string | null
): string {
  if (typeof m === "number") return format(m);
  return m === null && why ? `${NOT_KNOWN}: ${why}` : NOT_KNOWN;
}

/**
 * Why a nudge rate is `null`, which is not always "no nudge". `progress_rate`
 * is `null` when no nudge had a progress measurement, however many were sent,
 * and a delivered nudge coord has not seen an effect of yet is `pending`, which
 * `nudged` excludes. `finish_rate` is `null` over sent nudges when every one of
 * those sessions was lost across a runner restart.
 */
export function messageGap(
  nudge: Pick<FlowView["nudge"], "nudged" | "pending">,
  rate: "progress" | "finish"
): string | null {
  if (nudge.nudged !== undefined && nudge.nudged > 0) {
    return rate === "progress"
      ? "no later round measured it"
      : "the tabs are gone after a restart";
  }
  if (nudge.pending !== undefined && nudge.pending > 0) {
    return "no round has looked again yet";
  }
  return nudge.nudged === 0 && nudge.pending === 0
    ? "no message was sent"
    : null;
}

// ---------------------------------------------------------------------------
// The health strip (R1) — derived from the one read on the page
// ---------------------------------------------------------------------------

export interface FlowHealth {
  level: HealthStripLevel;
  headline: string;
  /** One whole sentence; `null` when the headline says it all. */
  detail: string | null;
  badges: HealthBadge[];
}

function flowBadges(view: FlowView): HealthBadge[] {
  const { unchanged, unchangedTruncated } = view;
  const same =
    unchanged && countWords(unchanged.length, unchangedTruncated !== false);
  return [
    {
      key: "passes",
      label: `rounds ${view.passesConsidered ?? NOT_KNOWN}`,
      title: "All rounds in this time.",
      "data-testid": "overlord-flow-badge-passes",
    },
    {
      key: "full",
      label: `over all open tabs ${view.fullPassesConsidered ?? NOT_KNOWN}`,
      title: "Rounds that set out to look at every open tab.",
      "data-testid": "overlord-flow-badge-full",
    },
    {
      key: "census",
      label: `complete ${view.censusPassesConsidered ?? NOT_KNOWN}`,
      title:
        "Rounds over all open tabs that ran to their end. Only these show what stayed the same and what is gone.",
      "data-testid": "overlord-flow-badge-census",
    },
    {
      key: "unchanged",
      label: `unchanged ${same ?? NOT_KNOWN}`,
      tone: unchanged && unchanged.length > 0 ? "waiting" : "default",
      title: `Sessions that each of the last ${view.unchangedMinPasses} rounds found in the same state, for the same reasons.`,
      "data-testid": "overlord-flow-badge-unchanged",
    },
  ];
}

/**
 * The strip's verdict.
 *
 * - **Not known first**: a failed read before any answer.
 * - **Reading** while nothing has answered.
 * - **Stale**: a refresh failed after a good read — the numbers stay, the dot
 *   is never green, and the headline says so (style guide R6).
 * - **Amber** for an empty window (nothing was measured — not an all-clear),
 *   a truncated read, or any session that stayed the same; the overlord, not
 *   the operator, is what clears those, so none of them is red (R3).
 * - **Green** only for a measured window with no such session.
 */
export function deriveFlowHealth({
  view,
  error,
  hours,
  now,
}: {
  view: FlowView | null;
  /** Why the newest read failed; `view` is then the one before it. */
  error: string | null;
  hours: ActivityHours;
  now: number;
}): FlowHealth {
  if (view === null) {
    return {
      level: "amber",
      headline:
        error === null
          ? "Reading the records…"
          : "Not known: the records could not be read.",
      detail: error,
      badges: [],
    };
  }
  const say = (
    level: HealthStripLevel,
    headline: string,
    detail: string | null
  ): FlowHealth => ({ level, headline, detail, badges: flowBadges(view) });
  const span = `the last ${WINDOW_WORDS[hours]}`;
  const rounds = `the last ${view.unchangedMinPasses} rounds`;

  if (error !== null) {
    const then = view.until ? atTime(view.until, now) : "before";
    return say(
      "amber",
      `The last refresh failed: this is how it stood ${then}.`,
      error
    );
  }
  if (view.passesConsidered === 0) {
    return say(
      "amber",
      `No round in ${span}.`,
      "So nothing is known about the open tabs."
    );
  }
  if (view.passesConsidered === undefined || view.unchanged === null) {
    return say("amber", "Some of the records could not be read.", null);
  }
  if (view.truncated !== false) {
    return view.truncated
      ? say(
          "amber",
          "Only the newest rounds could be read.",
          `There were too many in ${span}. Every number here covers only the newest.`
        )
      : say(
          "amber",
          "It is not known whether all rounds were read.",
          "Every number here may cover only some of them."
        );
  }
  const same = view.unchanged.length;
  if (same > 0) {
    const some = counted(same, "session has", "sessions have");
    return say(
      "amber",
      `${view.unchangedTruncated === false ? "" : "At least "}${some} stayed the same in ${rounds}.`,
      `Each round found ${same === 1 ? "it" : "them"} in the same state, for the same reasons.`
    );
  }
  const gap = unchangedGap(view, hours);
  if (gap !== null) {
    return say(
      "amber",
      "It is not known whether a session has stayed the same.",
      gap
    );
  }
  return say(
    "green",
    `No session has stayed the same in ${rounds}.`,
    `${counted(view.passesConsidered, "round", "rounds")} in ${span}.`
  );
}

// ---------------------------------------------------------------------------
// The verdict histogram series
// ---------------------------------------------------------------------------

/**
 * The verdicts that get their own categorical slot, in slot order. The
 * verdict vocabulary is open (contract §2), so every other verdict folds into
 * "other", and has its own words in the tooltip and the table. A slot follows
 * the VERDICT, never its rank, so a window that drops one never repaints the
 * rest.
 */
export const CHARTED_VERDICTS = ["BUSY", "STOPPED", "FINISHED"] as const;
export const OTHER_SERIES = "other";
export const UNKNOWN_SERIES = "UNKNOWN";

/** The stack, bottom segment first. */
export const STACK_ORDER: readonly string[] = [
  ...CHARTED_VERDICTS,
  OTHER_SERIES,
  UNKNOWN_SERIES,
];

export interface HistogramPoint {
  passId: string;
  startedAt: string;
  scope: PassScope;
  mode: PassMode;
  total: number;
  /** One key per charted series, plus `other` and `UNKNOWN`. */
  counts: Record<string, number>;
  /** The topmost NON-ZERO segment of this bar (the one whose top is rounded). */
  topSeries: string | null;
  /** The full histogram in words, largest first, for the tooltip and the table. */
  breakdown: Array<[string, number]>;
}

/** Fold each pass's histogram into the charted series. Oldest first. */
export function histogramPoints(series: VerdictPass[]): HistogramPoint[] {
  const charted = new Set<string>(CHARTED_VERDICTS);
  return series.map((p) => {
    const counts: Record<string, number> = {
      [OTHER_SERIES]: 0,
      [UNKNOWN_SERIES]: 0,
    };
    for (const v of CHARTED_VERDICTS) counts[v] = 0;
    let total = 0;
    for (const [verdict, n] of Object.entries(p.histogram)) {
      total += n;
      const bucket =
        charted.has(verdict) || verdict === UNKNOWN_SERIES
          ? verdict
          : OTHER_SERIES;
      counts[bucket] = (counts[bucket] ?? 0) + n;
    }
    const topSeries =
      [...STACK_ORDER].reverse().find((k) => (counts[k] ?? 0) > 0) ?? null;
    return {
      passId: p.passId,
      startedAt: p.startedAt,
      scope: p.scope,
      mode: p.mode,
      total,
      counts,
      topSeries,
      breakdown: stateCounts(p.histogram),
    };
  });
}

/** How many passes in a series were filtered, and how many sent an unknown scope. */
export function scopeCounts(points: HistogramPoint[]): {
  filtered: number;
  unknown: number;
} {
  return {
    filtered: points.filter((p) => p.scope === "filtered").length,
    unknown: points.filter((p) => p.scope === null).length,
  };
}

/** Which tabs a round looked at. */
export function scopeWords(scope: PassScope): string {
  if (scope === null) return "not known which tabs";
  return scope === "full" ? "all open tabs" : "some of the tabs";
}

/** Whether a round could change something, or wrote down only what it saw. */
export function modeWords(mode: PassMode): string {
  if (mode === null) return "not known whether it acted";
  return mode === "act" ? "acted" : "only looked";
}

/** The transparent gap between stacked segments, in px. */
export const SEGMENT_GAP_PX = 2;

/**
 * Where to draw one stacked segment. A segment below the bar's top gives up
 * up to {@link SEGMENT_GAP_PX} of its own top edge as a transparent gap, but
 * never shrinks below 1px — a thin segment (one terminal on a tall scale)
 * stays visible rather than vanishing into the gap. A segment already under
 * 1px is drawn as it is, never inflated. The top segment is never inset, so
 * the bar's total height stays true.
 */
export function insetSegment(
  y: number,
  height: number,
  isTop: boolean
): { y: number; height: number } {
  if (isTop || !(height > 1)) return { y, height: Math.max(0, height) };
  const drawn = Math.max(1, height - SEGMENT_GAP_PX);
  return { y: y + (height - drawn), height: drawn };
}

/**
 * Coord breaks ties on `runner_port`, so one session can hold a row per runner.
 * `key` alone would give those two rows one React key and one expanded state.
 */
export function unchangedRowKey(row: FlowUnchangedSession): string {
  return `${row.key}@${row.device_id ?? ""}:${row.runner_port ?? ""}`;
}

/** Coord closes a session at most once per runner. */
export function closedRowKey(row: ClosedSession): string {
  return `${row.key}@${row.deviceId ?? ""}:${row.runnerPort ?? ""}`;
}

/**
 * What a row calls its session: its name, else the start of its id, and the tab
 * where no session is known.
 */
export function rowName(
  name: string | null,
  sessionId: string | null,
  terminalId: string | null
): string {
  return sessionId === null && name === null && terminalId !== null
    ? `Tab ${shortId(terminalId)}`
    : sessionName({ id: sessionId, coord_id: null, title: name });
}

/** Coord's `key` names a Claude session, or `terminal:<id>` when none was proven. */
export function closedIds(key: string): {
  sessionId: string | null;
  terminalId: string | null;
} {
  const tab = key.startsWith("terminal:");
  return {
    sessionId: tab ? null : key,
    terminalId: tab ? key.slice("terminal:".length) : null,
  };
}

/**
 * Coord capped the passes it read (`truncated`), keeping the newest. Everything
 * derived from them is over that subset, whatever a list's own cut flag says.
 */
export const CAPPED_READ_NOTE =
  "There were too many rounds to read them all. This covers only the newest.";

/** Said when the tile's count and the list beside it cannot both be whole. */
export function closedCountMismatch(
  closed: ClosedSessions,
  total: number | undefined
): string | null {
  if (closed.truncated !== false || total === closed.sessions.length) {
    return null;
  }
  return total === undefined
    ? "It is not known whether these are all of them."
    : `${counted(total, "session was", "sessions were")} closed, but ${closed.sessions.length} are listed here: some may be missing.`;
}

/** How a stopped session came to be closed; `null` for a way this page does not know. */
export function closedByWords(closedBy: string): string | null {
  if (closedBy === "triage") return "closed by a round";
  return closedBy === "absent" ? "gone in a later round" : null;
}

/**
 * A version group's digest, short enough for a table cell. Coord's `null` holds
 * the passes that recorded no version or missed a part of it.
 */
export function groupVersionWords(version: string | null): string {
  return version === null ? NOT_KNOWN : version.slice(0, 10);
}

/**
 * When a closed session last began stopping, if that is not its first stop. Any
 * other verdict in between resets it (UNKNOWN or LIMITED as much as real work,
 * and the wire does not say which), so the session MAY not have been stopped for
 * all of `secs`; an unread screen proves nothing. `null` when the times agree, or
 * it was not served.
 */
export function laterStopAt(row: ClosedSession): string | null {
  const episode = row.stopEpisodeStartedAt;
  if (!episode) return null;
  return Date.parse(episode) === Date.parse(row.firstStoppedAt)
    ? null
    : episode;
}

/**
 * The Activity page, opened at the session's last `/next-move` judgment, where
 * the operator says whether it was right — or `null` when there is no judgment:
 * none recorded (`null`), a coord predating the join (`undefined`), or no proven
 * session id to have joined on (the same rule `lastLookWords` applies).
 */
export function judgmentHref(row: FlowUnchangedSession): string | null {
  const last = row.last_intervention;
  if (!last || !row.claude_session_id) return null;
  const address = new URLSearchParams({
    decision: last.intervention_id,
    session: row.claude_session_id,
  });
  return `${ACTIVITY_PAGE}?${address}`;
}
