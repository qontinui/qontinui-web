/**
 * Pure rules for the paged gates list on `/admin/coord/gates`.
 *
 * Plan `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`
 * Phase 2. The page used to load the newest 200 gates and run its search and
 * filters over those rows only, so 95% of open gates — the OLDEST, where an
 * operator decision left waiting sits — could not be seen, searched or acted
 * on. The list is now read from coord page by page, with the search and the
 * filters applied on the server. This file holds the filters, what counts as
 * coord confirming them, and the cursor; what the page may CLAIM about a read
 * is decided from them in `_components/GatesReadClaims.tsx`.
 *
 * The rules all follow one reading: a filter or a cursor counts as applied only
 * when coord ECHOES it (`filters_applied`, `cursor_applied`). An older coord or
 * an older web backend answers without the echo, and its rows are then the
 * newest page of ANY gate — which must never be presented as a filtered answer
 * (served `verification-and-evidence` `unknown-must-not-render-as-a-default`).
 */

import type {
  DevOverview,
  DevOverviewFiltersApplied,
  DevOverviewQuery,
  GateOverviewRow,
  GateVerdict,
} from "@/services/admin-dev-service";

/** Rows per request in the default views (each request also recomputes the
 *  tenant-wide counts and the rollouts, so 200 rather than coord's cap). */
export const PAGE_SIZE = 200;
/** Rows per request while walking the Needs-operator set whole. */
export const WALK_PAGE_SIZE = 500;
/** The Needs-operator walk stops here (4 requests); the set is bounded by its
 *  predicate (coord finding 280105bb, 2026-12-07: 193 open operator_approval
 *  gates addressed to the operator, 2 of them muted). */
export const WALK_CAP = 2000;
/** The cadence that waits for a fresh answer: the list poll while the backend
 *  serves a kept copy (`coord_reconnecting`), and the re-reads of a gate acted
 *  on. */
export const RECONNECT_REFRESH_MS = 5_000;
/** Debounce for the server-side search box. */
export const SEARCH_DEBOUNCE_MS = 300;
/** The longest search text the web backend accepts (`q` max_length=200 on
 *  `GET /admin-dev/overview`); a longer one is refused with a 422. */
export const SEARCH_MAX_LEN = 200;
/**
 * How long a row confirmed after an action is laid over older answers. The
 * web backend serves a cached envelope for up to 30 s, and a last-known-good
 * one (flagged reconnecting) for up to 600 s, both keyed per filter set and
 * shared by every tab of the tenant. So an answer generated more than 600 s
 * after the confirming read cannot be any cache holding the pre-action row;
 * one minute of margin covers the clock skew between the two writers.
 */
export const CONFIRMED_HORIZON_MS = 11 * 60_000;

/** The page's list views. `needs-operator` is the `needs_me` set. */
export type GatesView = "all" | "needs-operator" | "muted-approvals";

/** The fixed verdict choices of the verdict select (never derived from the
 *  loaded rows, which under the `open` default would offer only `open`). */
export const VERDICT_CHOICES: readonly GateVerdict[] = [
  "open",
  "cleared",
  "failed",
  "misconfigured",
  "withdrawn",
];
/** The verdict select's "every verdict" value (the unpaged, ranked read). */
export const VERDICT_ALL = "all";
export type VerdictChoice = GateVerdict | typeof VERDICT_ALL;

/** The filters one list read sends, besides `limit` and `cursor`. */
export interface ListFilters {
  verdict?: GateVerdict;
  audience?: "operator" | "agent";
  predicateKind?: string;
  muted?: boolean;
  q?: string;
  includeArchived?: boolean;
  wouldReap?: boolean;
}

/** The four filters of the Needs-operator set — exactly coord's `needs_me`
 *  operator-gate predicate (`needs_me.rs` `read_operator_gates`). */
export const NEEDS_OPERATOR_FILTERS: Readonly<ListFilters> = {
  verdict: "open",
  audience: "operator",
  predicateKind: "operator_approval",
  muted: false,
};

/** The same set, muted: approvals an operator silenced, still countable. */
export const MUTED_APPROVALS_FILTERS: Readonly<ListFilters> = {
  ...NEEDS_OPERATOR_FILTERS,
  muted: true,
};

/** Parse `?view=`; anything unrecognised is the default view. */
export function parseView(raw: string | null | undefined): GatesView {
  if (raw === "needs-operator" || raw === "muted-approvals") return raw;
  return "all";
}

/** Whether a view loads its whole (bounded) set, so its search runs over the
 *  loaded rows rather than on the server. */
export function isDecisionView(view: GatesView): boolean {
  return view === "needs-operator" || view === "muted-approvals";
}

/**
 * The filters a view sends. The chip views are coord's `needs_me` set (and
 * its muted twin) EXACTLY — open, unarchived, the four filters — so they
 * ignore the verdict select and the Archived and Would-reap toggles: a toggle
 * left on from the All view would otherwise empty the view (Would-reap) or
 * count archived approvals the chip does not (Archived), beside a chip that
 * says it is the same set as Home's "Needs you".
 *
 * The search text is a SERVER filter only in the All view, cut to the
 * backend's 200-character bound. The chip views load their whole set (see
 * {@link WALK_CAP}), so the table searches those loaded rows itself, with its
 * full haystack (the title and `measures` included), and typing sends no
 * request. Coord's `q` matches an approval's question (`predicate.prompt`)
 * too, but not the `measures` line of other predicate kinds.
 */
export function filtersForView(
  view: GatesView,
  opts: {
    verdict: VerdictChoice;
    q: string;
    includeArchived: boolean;
    wouldReap: boolean;
  }
): ListFilters {
  const base: ListFilters =
    view === "needs-operator"
      ? { ...NEEDS_OPERATOR_FILTERS }
      : view === "muted-approvals"
        ? { ...MUTED_APPROVALS_FILTERS }
        : opts.verdict === VERDICT_ALL
          ? {}
          : { verdict: opts.verdict };
  if (isDecisionView(view)) return base;
  const q = opts.q.trim().slice(0, SEARCH_MAX_LEN).trim();
  if (q) base.q = q;
  if (opts.includeArchived) base.includeArchived = true;
  if (opts.wouldReap) base.wouldReap = true;
  return base;
}

/** The request options for one list read of `filters`. */
export function queryFor(
  f: ListFilters,
  extra: Partial<DevOverviewQuery>
): DevOverviewQuery {
  const q: DevOverviewQuery = { ...extra };
  if (f.verdict) q.verdict = f.verdict;
  if (f.audience) q.audience = f.audience;
  if (f.predicateKind) q.predicateKind = f.predicateKind;
  if (f.muted !== undefined) q.muted = f.muted;
  if (f.q) q.q = f.q;
  if (f.includeArchived) q.includeArchived = true;
  if (f.wouldReap) q.wouldReap = true;
  return q;
}

/** A stable key for a filter set (to compare two reads' filters). */
export function filtersKey(f: ListFilters): string {
  return JSON.stringify([
    f.verdict ?? null,
    f.audience ?? null,
    f.predicateKind ?? null,
    f.muted ?? null,
    f.q ?? null,
    f.includeArchived ?? false,
    f.wouldReap ?? false,
  ]);
}

/**
 * Whether a response carries the paging keys at all (a coord with the paged
 * read). Never sufficient on its own to say a filter was applied.
 *
 * Coord writes `filters_applied` and `cursor_applied` together on every answer
 * of the paged read (`list_page.rs` `insert_paging_keys`), so those two decide
 * it. `matching_total` does NOT: coord counts it in a separate statement and
 * serves `null` when that count fails or times out, while the page, the
 * cursor and the echoes are all still good. A null total is an UNKNOWN count,
 * never version skew (which would hide "Load more" and call a filtered page
 * unfiltered).
 */
export function hasPagingKeys(o: DevOverview | null | undefined): boolean {
  return (
    o != null &&
    o.filters_applied != null &&
    typeof o.filters_applied === "object" &&
    typeof o.cursor_applied === "boolean"
  );
}

/** The matching count of a paged answer: a number, or `null` when coord could
 *  not count (its count statement failed) — UNKNOWN, never 0. */
export function matchingTotalOf(
  o: DevOverview | null | undefined
): number | null {
  return typeof o?.matching_total === "number" ? o.matching_total : null;
}

/**
 * The requested filters coord did NOT echo as applied, each as `name=value`.
 * Empty means every requested filter was honoured. A response with no
 * `filters_applied` honours nothing it was asked for.
 */
export function unappliedFilters(
  requested: ListFilters,
  o: DevOverview | null | undefined
): string[] {
  const echo: DevOverviewFiltersApplied | undefined = o?.filters_applied;
  const missing: string[] = [];
  const check = (name: string, want: unknown, got: unknown) => {
    if (want === undefined) return;
    if (echo === undefined || got !== want)
      missing.push(`${name}=${String(want)}`);
  };
  check("verdict", requested.verdict, echo?.verdict);
  check("audience", requested.audience, echo?.audience);
  check("predicate_kind", requested.predicateKind, echo?.predicate_kind);
  check("muted", requested.muted, echo?.muted);
  if (!qApplied(requested, o)) missing.push(`q=${String(requested.q)}`);
  if (requested.includeArchived) {
    if (echo === undefined || echo.archived_excluded !== false)
      missing.push("include_archived");
  }
  if (requested.wouldReap) {
    if (echo === undefined || echo.would_reap !== true)
      missing.push("would_reap");
  }
  return missing;
}

/**
 * Whether coord confirmed it applied the search text `requested` was read
 * with: no `q` was asked for, or `filters_applied.q` echoes it exactly. The
 * one rule `unappliedFilters` reports `q=` by, so the page's search scope does
 * not depend on that list's wording.
 */
export function qApplied(
  requested: ListFilters,
  o: DevOverview | null | undefined
): boolean {
  if (requested.q === undefined) return true;
  const echo = o?.filters_applied;
  return echo != null && echo.q === requested.q;
}

/** True when the response is the coord-down envelope (the hard banner owns
 *  the page then: no skew notice, no "No gates match"). */
export function isCoordDown(o: DevOverview | null | undefined): boolean {
  return o != null && o.coord_error != null && o.coord_reconnecting !== true;
}

/**
 * An RFC 3339 timestamp as `[epoch milliseconds of its whole second, the
 * fraction in nanoseconds]`, or `null` when it does not parse. Coord orders by
 * a MICROSECOND `created_at`, and `Date.parse` keeps milliseconds only, so two
 * gates created inside one millisecond would compare equal there and be
 * ordered by `gate_id` alone, against coord's order. chrono writes the fraction
 * with as many digits as it needs (0, 3, 6 or 9), so padding it to nine digits
 * gives its exact value.
 */
export function parseTimestamp(iso: string): [number, number] | null {
  const m =
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|z|[+-]\d{2}:?\d{2})?$/.exec(
      iso.trim()
    );
  if (!m) return null;
  const tz = (m[3] ?? "Z")
    .toUpperCase()
    .replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
  const secs = Date.parse(`${m[1]!.replace(" ", "T")}${tz}`);
  if (Number.isNaN(secs)) return null;
  const frac = Number((m[2] ?? "").padEnd(9, "0").slice(0, 9));
  return [secs, frac];
}

/** `(created_at, gate_id)` descending — the order coord pages in. Returns
 *  true when `next` sorts strictly AFTER `last` (an older row). */
export function sortsStrictlyAfter(
  last: GateOverviewRow,
  next: GateOverviewRow
): boolean {
  const lt = parseTimestamp(last.created_at);
  const nt = parseTimestamp(next.created_at);
  if (lt && nt) {
    if (lt[0] !== nt[0]) return nt[0] < lt[0];
    if (lt[1] !== nt[1]) return nt[1] < lt[1];
    return next.gate_id < last.gate_id;
  }
  // Unparseable timestamps: fall back to the row age (larger = older).
  if (next.age_secs !== last.age_secs) return next.age_secs > last.age_secs;
  return next.gate_id < last.gate_id;
}

/**
 * When the data in an answer was read from coord: `last_good_generated_at` for
 * a reconnecting (kept) copy, else `generated_at`. The web backend caches an
 * envelope for ~30 s and serves it unchanged, so a cached answer carries its
 * ORIGINAL time — which is what lets the page tell a cached list read that
 * predates an action from one that saw it.
 */
export function readAt(o: DevOverview): string | null {
  return o.coord_reconnecting === true
    ? (o.last_good_generated_at ?? null)
    : (o.generated_at ?? null);
}

/** `a` is strictly earlier than `b` (both RFC 3339). An unparseable time is
 *  treated as earlier: it cannot prove it saw anything. */
export function readBefore(a: string | null, b: string): boolean {
  const ta = a == null ? null : parseTimestamp(a);
  const tb = parseTimestamp(b);
  if (!ta || !tb) return true;
  return ta[0] !== tb[0] ? ta[0] < tb[0] : ta[1] < tb[1];
}

/** A gate's row as a fresh by-id read after an action returned it, and when
 *  that read was made. */
export interface ConfirmedRow {
  row: GateOverviewRow;
  at: string;
}

/**
 * Lay rows confirmed after an action over a list (or by-id) answer read at
 * `at`: a row the answer read BEFORE the confirming read is the pre-action
 * state (the backend's cache, or a poll already in flight when the operator
 * clicked), so the confirmed row stands. An answer read at or after the
 * confirmation speaks for the gate, but only for ITSELF: one caught-up answer
 * (a by-id re-read, or one list) says nothing about another read path, which
 * may still be served a cached pre-action envelope another tab wrote. So a
 * confirmation is forgotten only by time: `expired` names the confirmed gates
 * this answer was read more than {@link CONFIRMED_HORIZON_MS} after, when no
 * backend cache can still hold their pre-action row.
 */
export function overlayConfirmed(
  rows: readonly GateOverviewRow[],
  at: string | null,
  confirmed: ReadonlyMap<string, ConfirmedRow>
): { rows: GateOverviewRow[]; expired: string[] } {
  if (confirmed.size === 0) return { rows: [...rows], expired: [] };
  const out = rows.map((g) => {
    const c = confirmed.get(g.gate_id);
    return c && readBefore(at, c.at) ? c.row : g;
  });
  const ta = at == null ? null : parseTimestamp(at);
  const expired: string[] = [];
  if (ta)
    for (const [id, c] of confirmed) {
      const tc = parseTimestamp(c.at);
      if (tc && ta[0] - tc[0] > CONFIRMED_HORIZON_MS) expired.push(id);
    }
  return { rows: out, expired };
}

/** Append a page to the loaded rows, de-duplicated by `gate_id`. */
export function appendRows(
  loaded: readonly GateOverviewRow[],
  page: readonly GateOverviewRow[]
): GateOverviewRow[] {
  const seen = new Set(loaded.map((g) => g.gate_id));
  const out = [...loaded];
  for (const g of page) {
    if (seen.has(g.gate_id)) continue;
    seen.add(g.gate_id);
    out.push(g);
  }
  return out;
}

/** Replace one row (matched by id) in place, keeping its position. */
export function patchRow(
  loaded: readonly GateOverviewRow[],
  fresh: GateOverviewRow
): GateOverviewRow[] {
  return loaded.map((g) => (g.gate_id === fresh.gate_id ? fresh : g));
}

/** Whether a "Load more" answer continued from the last loaded row. A page
 *  coord says it did not start after the cursor, or whose first row does not
 *  sort strictly after the last loaded row, was not a continuation (an old
 *  backend drops the cursor and answers page 1 again). */
export function continuedFromCursor(
  loaded: readonly GateOverviewRow[],
  o: DevOverview
): boolean {
  if (o.cursor_applied !== true) return false;
  const last = loaded[loaded.length - 1];
  const first = o.gates[0];
  if (!last || !first) return true;
  return sortsStrictlyAfter(last, first);
}

/** A 400 (as `httpClient` reports its status: `failed: 400`) whose body
 *  names coord's `cursor_malformed` refusal. A `400` elsewhere in the message,
 *  such as inside the URL, is not the status. */
export function isCursorMalformed(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return /failed: 400\b/.test(msg) && msg.includes("cursor_malformed");
}

/**
 * A 504 thrown as `httpClient` reports it: a gateway in front of the web
 * backend timing the backend out. The backend's own coord timeout never
 * arrives this way: `/admin-dev/overview` turns it into the coord-down
 * envelope, whose `coord_error_status` is then 504 (see {@link readLinked}).
 */
export function isGatewayTimeout(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return /failed: 504\b/.test(msg);
}

/** A 422 from the web backend (an older backend refusing a new value). */
export function isUnprocessable(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  return /failed: 422\b/.test(msg);
}

/** Lower-case and drop hyphens, so `14B3-5D13` and `14b35d13` compare equal. */
export function normalizeId(v: string): string {
  return v.trim().toLowerCase().replace(/-/g, "");
}

/** A search text or a `?gate=` value that names a gate id (or a prefix of one
 *  long enough to look up): coord's grammar, 8 to 32 hex digits once hyphens
 *  are dropped (32 is a full id), inside the backend's 8 to 36 characters. */
export function isIdShaped(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(t)) return false;
  const digits = normalizeId(t).length;
  return digits >= 8 && digits <= 32;
}

/** The first eight characters of a gate id, as the page names a gate. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}

/** Whether `gateId` starts with `value` (case and hyphens ignored). */
export function idStartsWith(gateId: string, value: string): boolean {
  return normalizeId(gateId).startsWith(normalizeId(value));
}

/** What the by-id read for a `?gate=` link (or an id-shaped search) found. */
export type LinkedReading =
  | { kind: "loading" }
  | { kind: "found"; rows: GateOverviewRow[]; stale: boolean }
  | { kind: "not-found" }
  | { kind: "coord-unavailable" }
  | { kind: "unsupported" }
  | { kind: "timeout" }
  | { kind: "failed" }
  // The value is not id-shaped (`isIdShaped`), so no read can find it: the
  // backend or coord refuses it. Decided locally; nothing is sent.
  | { kind: "malformed" };

/**
 * Read a by-id answer. Only rows whose id starts with the value are ever
 * pinned; "not found" is said only for an answer that echoes the id, is
 * available, and is not a coord-down envelope. Everything else is UNKNOWN.
 */
export function readLinked(value: string, o: DevOverview): LinkedReading {
  const rows = o.gates.filter((g) => idStartsWith(g.gate_id, value));
  const echoed =
    o.filters_applied != null &&
    typeof o.filters_applied.gate_id === "string" &&
    normalizeId(o.filters_applied.gate_id) === normalizeId(value);
  if (rows.length > 0 && (echoed || o.coord_reconnecting === true)) {
    return { kind: "found", rows, stale: o.coord_reconnecting === true };
  }
  if (o.coord_error != null)
    return o.coord_error_status === 504
      ? { kind: "timeout" }
      : { kind: "coord-unavailable" };
  if (!echoed) {
    // An old coord answers the newest page of any verdict; a row from it is
    // pinned only when its id actually starts with the value.
    return rows.length > 0
      ? { kind: "found", rows, stale: false }
      : { kind: "unsupported" };
  }
  if (rows.length > 0) return { kind: "found", rows, stale: false };
  // Zero rows: "not found" is a claim, made only by an answer that carries
  // the paging keys and says it is available. Anything less (a partial build,
  // a proxy that strips keys) is UNKNOWN.
  if (hasPagingKeys(o) && o.available === true) return { kind: "not-found" };
  return { kind: "unsupported" };
}

/** Whether the Linked gate's last reading could not confirm it (a reconnecting
 *  answer, coord down, a timeout, a failure). The poll re-reads the Linked gate
 *  on every tick either way; this decides whether its decisions are offered. */
export function linkedNeedsReread(r: LinkedReading | null): boolean {
  if (r === null) return false;
  if (r.kind === "found") return r.stale;
  return (
    r.kind === "coord-unavailable" ||
    r.kind === "timeout" ||
    r.kind === "failed"
  );
}

/**
 * A quiet (poll) re-read of a Linked gate that is on screen. A re-read that
 * could not confirm anything (coord down, a timeout, a failure, an answer
 * that cannot look up by id) keeps the rows on screen, marked stale so their
 * decisions are withheld and the next tick retries, rather than replacing a
 * gate the operator is looking at with an error line.
 */
export function mergeQuietLinked(
  prev: LinkedReading | null,
  next: LinkedReading
): LinkedReading {
  if (
    prev?.kind === "found" &&
    (next.kind === "coord-unavailable" ||
      next.kind === "timeout" ||
      next.kind === "failed" ||
      next.kind === "unsupported")
  )
    return { ...prev, stale: true };
  return next;
}

/** Read a by-id request's failure. */
export function readLinkedError(e: unknown): LinkedReading {
  return isGatewayTimeout(e) ? { kind: "timeout" } : { kind: "failed" };
}

/** The chip's count: a number, or UNKNOWN (`null`), plus whether it was kept
 *  from a stale (reconnecting) read. */
export interface ChipCount {
  count: number | null;
  stale: boolean;
  /** ISO time the kept data was generated, when stale. */
  keptFrom?: string;
}

/** Read the Needs-operator (or muted) count from its four-filter read: the
 *  count only when coord echoed all four filters; `null` otherwise. */
export function readChipCount(
  requested: ListFilters,
  o: DevOverview | null
): ChipCount {
  if (!o || isCoordDown(o)) return { count: null, stale: false };
  if (
    unappliedFilters(requested, o).length > 0 ||
    typeof o.matching_total !== "number"
  )
    return { count: null, stale: false };
  if (o.coord_reconnecting === true)
    return {
      count: o.matching_total,
      stale: true,
      keptFrom: o.last_good_generated_at,
    };
  return { count: o.matching_total, stale: false };
}

/** Client-side narrowing for the skew fallback only: when the server did not
 *  apply a filter, the page applies it over the rows it holds and says so. */
export function clientNarrow(
  rows: readonly GateOverviewRow[],
  f: ListFilters
): GateOverviewRow[] {
  return rows.filter((g) => {
    if (f.verdict !== undefined && g.verdict !== f.verdict) return false;
    if (
      f.audience !== undefined &&
      (g.clearance_audience ?? null) !== f.audience
    )
      return false;
    if (f.predicateKind !== undefined && predicateKindOf(g) !== f.predicateKind)
      return false;
    if (f.muted !== undefined && Boolean(g.muted) !== f.muted) return false;
    return true;
  });
}

function predicateKindOf(g: GateOverviewRow): string | null {
  const p = g.predicate as unknown;
  if (p && typeof p === "object" && "kind" in p) {
    const k = (p as { kind?: unknown }).kind;
    return typeof k === "string" ? k : null;
  }
  return null;
}

/**
 * The reconnecting flag and last-good stamp of a walk after `next`: set when
 * any page so far was a kept last-good copy, stamped with the oldest kept
 * read. Stamps are ordered by `readBefore` (coord writes 0 to 9 fraction
 * digits, so text order is wrong within a second). Only a kept read's own
 * stamp counts, never a page's `generated_at` (a walk's merged envelope
 * carries the newest page's read). A kept page with no readable stamp makes
 * the walk's age unknown, since it may be the oldest: the stamp is then
 * cleared explicitly, and the page says the age is unknown. A merged envelope
 * whose flag is set and whose stamp is absent is such a page, so the unknown
 * carries through the rest of the walk.
 */
export function walkStaleness(
  sofar: Pick<
    DevOverview,
    "coord_reconnecting" | "last_good_generated_at" | "generated_at"
  >,
  next: Pick<
    DevOverview,
    "coord_reconnecting" | "last_good_generated_at" | "generated_at"
  >
): Pick<DevOverview, "coord_reconnecting" | "last_good_generated_at"> {
  const pages = [sofar, next].filter((p) => p.coord_reconnecting === true);
  if (pages.length === 0) return {};
  const stamps = pages.map((p) => p.last_good_generated_at);
  const readable = stamps.filter(
    (t): t is string => !!t && parseTimestamp(t) !== null
  );
  // Any kept page of unknown age: clear the stamp explicitly, so a spread of
  // this result over a page clears that page's own stamp too.
  return readable.length < stamps.length
    ? { coord_reconnecting: true, last_good_generated_at: undefined }
    : {
        coord_reconnecting: true,
        last_good_generated_at: readable.reduce((a, b) =>
          readBefore(b, a) ? b : a
        ),
      };
}
