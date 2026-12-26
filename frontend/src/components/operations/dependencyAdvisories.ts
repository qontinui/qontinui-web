/**
 * The fleet Rust advisory census — its wire shape, the validator its one
 * reader runs, and the pure per-repo derivation the Dev Ops section renders
 * (plan `2026-11-02-rust-advisories-have-no-fleet-consumer` Phase 5).
 *
 * Coord's companion route, `GET /coord/dependency-advisories` (it lands after
 * this page), is specified to serve one census row per repo:
 * the sha it audited, the advisory-DB commit it audited against, when, and a
 * `state` of `clean | vulnerable | not_applicable | unknown`. Nothing here
 * recomputes that verdict; it adds only what the census cannot know about
 * itself — how old it is NOW, and which of its advisories are still open.
 *
 * ## Honesty rules ([policy: unknown-must-not-render-as-a-default],
 * [policy: silent-empty-is-unknown])
 *
 * - A repo with no census row is absent from the body. An empty `census` is
 *   therefore "no census recorded yet" — UNKNOWN — never "clean".
 * - A row in state `unknown` has no measured advisory count: its open count
 *   is `null` (rendered `–`), never `0`, and its `reason` is shown. A failed
 *   census resolves nothing, so advisories an earlier census left open are
 *   still listed: they are counted as last-known ({@link CensusRowView}
 *   `lastKnownOpen`), never dropped and never passed off as this census's.
 * - A `clean` verdict that carries a `reason` is a qualified one (the audit
 *   read an advisory DB it could not refresh): the reason is shown and the row
 *   is raised to `waiting`. So is one that does not say which commit it
 *   audited or which advisory DB it read ({@link missingProvenance}).
 * - A census older than {@link CENSUS_STALE_AFTER_SECS} is stale: a `clean`
 *   verdict from three days ago is not a statement about today's lockfile or
 *   today's advisory DB, so the row is flagged and raised to `waiting` —
 *   unless it lists open advisories that already put it at `author`.
 * - A census whose age cannot be established (no parseable `observed_at` and
 *   no `age_secs`, or an `observed_at` more than
 *   {@link CLOCK_SKEW_ALLOWANCE_SECS} in the future) is treated as stale — an
 *   undatable reading is not fresh, and a future stamp is not "age 0".
 * - A verdict whose `advisory_count` does not fit the advisories listed with it
 *   is a contradiction too: `0 open` beside a count of 2 is not a clean repo.
 * - A verdict its own rows contradict — `clean` or `not_applicable` with an
 *   open advisory, or `vulnerable` with none — is amber and says so, never
 *   calm.
 * - The census only holds repos coord has a row for, so the list is NOT the
 *   fleet: {@link lastCensusCycle} dates the newest row, and the section says
 *   the list covers recorded repos only. No expected-repo list is invented
 *   here.
 * - The section is titled "Rust advisories", so it reads only
 *   `ecosystem === "rust"` rows ({@link rustCensusRows}), keyed
 *   `${repo}:${ecosystem}` ({@link censusRowKey}).
 */

import type { Attention } from "@/components/console";

/** The census states coord serves. */
export type CensusState = "clean" | "vulnerable" | "not_applicable" | "unknown";

/** One advisory on one repo's census. */
export interface DependencyAdvisory {
  advisory_id: string;
  package: string;
  version: string;
  /**
   * Version requirements that fix it. Empty = no fixed release exists; `null`
   * = coord sent no readable list, which is not the same claim.
   */
  patched: string[] | null;
  severity: string | null;
  /** Listed in the repo's `.cargo/audit.toml` ignore list. */
  ignored: boolean;
  first_seen_at: string | null;
  last_seen_at: string | null;
  resolved_at: string | null;
}

/** One repo's census row. */
export interface DependencyCensusRow {
  repo: string;
  ecosystem: string | null;
  sha: string | null;
  db_commit: string | null;
  state: string;
  reason: string | null;
  advisory_count: number | null;
  observed_at: string | null;
  /** Coord's age of `observed_at` as of the answer. */
  age_secs: number | null;
  advisories: DependencyAdvisory[];
}

export interface DependencyAdvisoriesPayload {
  available: boolean;
  census: DependencyCensusRow[];
  /** coord capped the census page (its `limit`): it holds more rows than sent. */
  truncated: boolean;
}

/** A census older than this (36 h) is flagged stale. */
export const CENSUS_STALE_AFTER_SECS = 36 * 3600;

/**
 * How far in the future an `observed_at` may sit before it is undatable
 * rather than clock skew between coord's writer and this browser: 5 min.
 */
export const CLOCK_SKEW_ALLOWANCE_SECS = 300;

/** The ecosystem value the census writes for a Cargo lockfile. */
export const RUST_ECOSYSTEM = "rust";

const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown): string | null => (isStr(v) ? v : null);
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function parseAdvisory(v: unknown): DependencyAdvisory | null {
  if (typeof v !== "object" || v === null) return null;
  const a = v as Record<string, unknown>;
  if (!isStr(a.advisory_id) || !isStr(a.package)) return null;
  return {
    advisory_id: a.advisory_id,
    package: a.package,
    version: isStr(a.version) ? a.version : "",
    patched:
      Array.isArray(a.patched) && a.patched.every(isStr) ? a.patched : null,
    severity: strOrNull(a.severity),
    ignored: a.ignored === true,
    first_seen_at: strOrNull(a.first_seen_at),
    last_seen_at: strOrNull(a.last_seen_at),
    resolved_at: strOrNull(a.resolved_at),
  };
}

function parseRow(v: unknown): DependencyCensusRow | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (!isStr(r.repo) || !isStr(r.state)) return null;
  // A missing list is not an empty one: reading it as `[]` would say "0 open".
  if (!Array.isArray(r.advisories)) return null;
  const advisories: DependencyAdvisory[] = [];
  for (const raw of r.advisories as unknown[]) {
    const a = parseAdvisory(raw);
    if (a === null) return null;
    advisories.push(a);
  }
  return {
    repo: r.repo,
    ecosystem: strOrNull(r.ecosystem),
    sha: strOrNull(r.sha),
    db_commit: strOrNull(r.db_commit),
    state: r.state,
    // A blank reason explains nothing: read it as none given.
    reason: isStr(r.reason) && r.reason.trim() !== "" ? r.reason : null,
    advisory_count: numOrNull(r.advisory_count),
    observed_at: strOrNull(r.observed_at),
    age_secs: numOrNull(r.age_secs),
    advisories,
  };
}

/**
 * Accept a body only when it is the census shape: `available: true` and a
 * `census` array whose every row names its repo and state. A pass-through
 * proxy forwards whatever coord says, so a body of any other shape — or one
 * that says `available: false` — is a failed read, never an empty census.
 */
export function parseDependencyAdvisoriesPayload(
  body: unknown
): DependencyAdvisoriesPayload | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b.available !== true || !Array.isArray(b.census)) return null;
  const census: DependencyCensusRow[] = [];
  for (const raw of b.census) {
    const row = parseRow(raw);
    if (row === null) return null;
    census.push(row);
  }
  return { available: true, census, truncated: b.truncated === true };
}

/**
 * How old the census is NOW, in seconds, or `null` when it cannot be dated.
 *
 * `observed_at` against the page clock first — it keeps advancing while the
 * read is failing, which is what keeps a census from looking fresh forever.
 * Otherwise coord's `age_secs` as of the answer, plus the time since the
 * answer arrived.
 */
export function censusAgeSecs(
  row: DependencyCensusRow,
  nowMs: number,
  answeredAtMs: number | null
): number | null {
  if (row.observed_at) {
    const t = Date.parse(row.observed_at);
    if (!Number.isNaN(t)) {
      const secs = (nowMs - t) / 1000;
      // A stamp past the skew allowance is a wrong clock somewhere, not a
      // fresh census: undatable, and the caller renders that as stale.
      if (secs < -CLOCK_SKEW_ALLOWANCE_SECS) return null;
      return Math.max(0, secs);
    }
  }
  if (row.age_secs !== null && answeredAtMs !== null) {
    // The same rule as observed_at: a negative age past the skew allowance
    // is a wrong clock, not a fresh census.
    if (row.age_secs < -CLOCK_SKEW_ALLOWANCE_SECS) return null;
    return Math.max(0, row.age_secs + (nowMs - answeredAtMs) / 1000);
  }
  return null;
}

/** The advisories still open: neither ignored nor resolved. */
export function openAdvisories(row: DependencyCensusRow): DependencyAdvisory[] {
  return row.advisories.filter((a) => !a.ignored && a.resolved_at === null);
}

/** Everything the section renders for one repo. */
export interface CensusRowView {
  row: DependencyCensusRow;
  state: CensusState | "unrecognised";
  /** Open (non-ignored, unresolved) advisories. */
  open: DependencyAdvisory[];
  /** `null` = not measured (state unknown / unrecognised); never `0` then. */
  openCount: number | null;
  /**
   * Open advisories left by an EARLIER census, on a row whose own census did
   * not measure any (unknown / unrecognised); `0` on every other row.
   */
  lastKnownOpen: number;
  ignoredCount: number;
  ageSecs: number | null;
  /** Older than the bound, or undatable. */
  stale: boolean;
  /**
   * `clean`, but carrying a reason that limits what the verdict covers, or not
   * saying what it audited ({@link CensusRowView.provenanceGap}).
   */
  qualified: boolean;
  /** What a `clean` verdict does not say about itself, in words. */
  provenanceGap: string | null;
  /** The verdict and the rows disagree, in words; `null` when they agree. */
  contradiction: string | null;
  attention: Attention;
}

/**
 * Whether coord's own count fits the advisories it listed. The census counts
 * each locked version apart, while a listed advisory folds the versions of one
 * package into one `version` ("1.0.0, 2.0.0"), so any count from the number of
 * rows to the number of versions they name agrees.
 */
function countFitsList(count: number, open: DependencyAdvisory[]): boolean {
  const versions = open.reduce((n, a) => n + a.version.split(", ").length, 0);
  return count >= open.length && count <= versions;
}

/** Which of the audited commit and the advisory DB version a row lacks. */
function missingProvenance(row: DependencyCensusRow): string | null {
  const missing: string[] = [];
  if (row.sha === null) missing.push("audited commit");
  if (row.db_commit === null) missing.push("advisory DB version");
  return missing.length > 0 ? `${missing.join(" and ")} not recorded` : null;
}

const KNOWN_STATES: ReadonlySet<string> = new Set([
  "clean",
  "vulnerable",
  "not_applicable",
  "unknown",
]);

/**
 * One repo's view. Attention (style guide R3): `vulnerable` with an open
 * advisory is `author` — someone must act — however old the census is, and so
 * is an unmeasured row that still holds open advisories from an earlier
 * census: a failed census resolved none of them. Otherwise an `unknown` or
 * unrecognised state, a stale or undatable census, a contradiction and a
 * `clean` that carries a reason or lacks its provenance are `waiting` — amber's "we do not know".
 * Only a fresh, unqualified `clean` or a fresh `not_applicable` is `none`.
 */
export function viewCensusRow(
  row: DependencyCensusRow,
  nowMs: number,
  answeredAtMs: number | null
): CensusRowView {
  const state = KNOWN_STATES.has(row.state)
    ? (row.state as CensusState)
    : "unrecognised";
  const open = openAdvisories(row);
  const measured = state === "clean" || state === "vulnerable";
  const ageSecs = censusAgeSecs(row, nowMs, answeredAtMs);
  const stale = ageSecs === null || ageSecs > CENSUS_STALE_AFTER_SECS;
  // A verdict its own rows contradict is not a calm state either way round:
  // `vulnerable` with nothing open, or `clean` / `not_applicable` with
  // something open. All are amber (`waiting`) — we do not know which half is
  // right.
  let contradiction: string | null = null;
  if (state === "vulnerable" && open.length === 0) {
    contradiction = "state vulnerable, but no open advisory listed";
  } else if (
    (state === "clean" || state === "not_applicable") &&
    open.length > 0
  ) {
    const name = state === "clean" ? "clean" : "not applicable";
    contradiction = `state ${name}, but ${open.length} open ${
      open.length === 1 ? "advisory" : "advisories"
    } listed`;
  }
  if (
    contradiction === null &&
    (measured || state === "not_applicable") &&
    row.advisory_count !== null &&
    !countFitsList(row.advisory_count, open)
  ) {
    contradiction = `coord counted ${row.advisory_count} open, but listed ${open.length}`;
  }
  const provenanceGap = state === "clean" ? missingProvenance(row) : null;
  const qualified =
    state === "clean" && (row.reason !== null || provenanceGap !== null);
  const lastKnownOpen =
    state === "unknown" || state === "unrecognised" ? open.length : 0;
  let attention: Attention = "none";
  if ((state === "vulnerable" && open.length > 0) || lastKnownOpen > 0) {
    attention = "author";
  } else if (
    state === "unknown" ||
    state === "unrecognised" ||
    stale ||
    contradiction !== null ||
    qualified
  ) {
    attention = "waiting";
  }
  return {
    row,
    state,
    open,
    openCount: measured ? open.length : null,
    lastKnownOpen,
    ignoredCount: row.advisories.filter((a) => a.ignored).length,
    ageSecs,
    stale,
    qualified,
    provenanceGap,
    contradiction,
    attention,
  };
}

/** The rows a "Rust advisories" surface reads: `ecosystem === "rust"` only. */
export function rustCensusRows(
  census: DependencyCensusRow[]
): DependencyCensusRow[] {
  return census.filter((row) => row.ecosystem === RUST_ECOSYSTEM);
}

/** The census rows a Rust surface leaves out, so it can say that it did. */
export interface OtherEcosystemRows {
  count: number;
  /** Distinct, sorted. A row that names no ecosystem reads `unknown`. */
  ecosystems: string[];
}

/** Counts what {@link rustCensusRows} drops, and names the ecosystems. */
export function otherEcosystemRows(
  census: DependencyCensusRow[]
): OtherEcosystemRows {
  const others = census.filter((row) => row.ecosystem !== RUST_ECOSYSTEM);
  return {
    count: others.length,
    ecosystems: [
      ...new Set(others.map((row) => row.ecosystem || "unknown")),
    ].sort(),
  };
}

/** A row's identity: coord keys the census by (repo, ecosystem). */
export function censusRowKey(row: DependencyCensusRow): string {
  return `${row.repo}:${row.ecosystem ?? ""}`;
}

/** When the newest census row was observed, and whether that is stale. */
export interface CensusCycle {
  /** Age of the newest datable row; `null` when no row can be dated. */
  ageSecs: number | null;
  /** Older than the bound, or no datable row at all. */
  stale: boolean;
}

/**
 * The census cycle's age: the youngest datable row (the newest `observed_at`).
 * Rows only exist for repos coord holds a census for, so this is the one
 * fleet-level freshness signal the body carries — a whole census that stopped
 * running shows here even when every row it left reads `clean`.
 */
export function lastCensusCycle(views: CensusRowView[]): CensusCycle {
  let newest: number | null = null;
  for (const v of views) {
    if (v.ageSecs !== null && (newest === null || v.ageSecs < newest)) {
      newest = v.ageSecs;
    }
  }
  return {
    ageSecs: newest,
    stale: newest === null || newest > CENSUS_STALE_AFTER_SECS,
  };
}

/** Sort order: who must act first, then the unknown, then the calm; by repo. */
export function sortCensusViews(views: CensusRowView[]): CensusRowView[] {
  const rank: Record<Attention, number> = { author: 0, waiting: 1, none: 2 };
  return [...views].sort(
    (a, b) =>
      rank[a.attention] - rank[b.attention] ||
      a.row.repo.localeCompare(b.row.repo)
  );
}

/** First 7 characters of a sha-like value, or `null`. */
export function shortSha(value: string | null): string | null {
  return value ? value.slice(0, 7) : null;
}
