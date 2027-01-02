/**
 * dossierStatus — everything `/admin/coord/dossiers` DERIVES, as pure
 * functions, plus R3's audited severity table for the surface.
 *
 * Named `*Status.ts` so `attention.test.ts` discovers its attention table, and
 * registered in `components/console/consoleSurfaces.ts`.
 *
 * ## The state is the LIVE one, not the record's
 *
 * A dossier lists its fix plans with a free-text status written by whoever last
 * rewrote it, and it lags the plan. coord joins each plan to its work unit and
 * serves `remediation_state`, the live roll-up. The tabs and the badge use
 * that; the older note is shown in the opened row beside the live status.
 *
 * ## UNKNOWN is never "none"
 *
 * `remediation_state: "unknown"` means coord could not resolve a plan the
 * dossier names. It is amber and has its own tab, never folded into "no fix
 * planned", which is where new work is picked from. A missing readiness, count
 * or date says it is unknown, never a default or a zero.
 */

import type { Attention } from "@/components/console/attention";
import type { HealthStripProps } from "@/components/console/HealthStrip";
import type { RowStatus, StatusPalette } from "@/components/console/statusRow";
import { INERT, UNKNOWN_AMBER } from "@/components/console/statusRow";
import type { DossierSort } from "@/lib/api/operations/coordDossiers";

/** One ledger remediation, as coord serves it. */
export interface DossierRemediation {
  plan?: string | null;
  ledger_status?: string | null;
  /** The work unit's live `status`; `null` = no work unit in this tenant. */
  live_status?: string | null;
  held?: boolean | null;
}

/** One dossier head, as the proxy forwards it (`DossierSummary`). */
export interface CoordDossierRow {
  finding_id: string;
  slug?: string | null;
  title?: string | null;
  readiness?: string | null;
  recurrence_count?: number | null;
  first_seen?: string | null;
  last_seen?: string | null;
  updated_at?: string | null;
  remediations?: DossierRemediation[] | null;
  remediation_state?: string | null;
  has_open_remediation?: boolean | null;
  scope?: string | null;
}

/** Why the proxy degraded (`unavailable_kind`). */
export type DossiersUnavailableKind =
  | "not_deployed"
  | "unreachable"
  | "unprovisioned";

/** coord's envelope, defensively: nothing in it is assumed present. */
export interface DossiersResponse {
  available?: boolean;
  count?: number;
  dossiers?: CoordDossierRow[];
  facets?: {
    readiness?: Record<string, number> | null;
    remediation_state?: Record<string, number> | null;
  } | null;
  truncated?: boolean | null;
  bound_kind?: string | null;
  next_cursor?: string | null;
  total?: number | null;
  shown?: number | null;
  limit?: number | null;
  unavailable?: string;
  unavailable_kind?: DossiersUnavailableKind;
}

/**
 * The roll-up vocabulary (`REMEDIATION_STATES`), in coord's order, plus
 * `unrecognised` for a value newer than this frontend.
 */
export const REMEDIATION_STATES = [
  "none",
  "draft",
  "vetted",
  "in_progress",
  "shipped",
  "closed",
  "unknown",
] as const;

export type ServedRemediationState = (typeof REMEDIATION_STATES)[number];
export type RemediationKind = ServedRemediationState | "unrecognised";

/**
 * The audited kind → attention table (R3). TOTAL over {@link RemediationKind}:
 *
 * | kind | attention | why |
 * |---|---|---|
 * | `none` | `none` | No remediation plan yet. That is where new work comes from, but it is a reader's fact, not a demand on the operator: `/pvi` picks it up. |
 * | `draft` | `none` | A plan exists and is being written. |
 * | `vetted` | `none` | A plan exists and is ready to implement. |
 * | `in_progress` | `none` | A plan is being implemented. |
 * | `shipped` | `none` | The remediation shipped. |
 * | `closed` | `none` | The remediation was closed. |
 * | `unknown` | `waiting` | coord could not resolve a plan the ledger names, so whether work is in flight is unknown. R3's floor for not knowing is amber. |
 * | `unrecognised` | `waiting` | A state newer than this frontend: unknown to us, so amber for the same reason. |
 *
 * There is deliberately no `author` row: nothing on this reader is a demand.
 */
export const DOSSIER_ATTENTION_BY_REMEDIATION: Record<
  RemediationKind,
  Attention
> = {
  none: "none",
  draft: "none",
  vetted: "none",
  in_progress: "none",
  shipped: "none",
  closed: "none",
  unknown: "waiting",
  unrecognised: "waiting",
};

export const DOSSIER_REMEDIATION_CLASS: Record<RemediationKind, string> = {
  // "Nothing planned yet" stands out from the planned states without
  // borrowing a warning colour: it is the row an operator scans for.
  none: "bg-sky-500/10 text-sky-200 border-sky-500/25",
  draft: INERT,
  vetted: INERT,
  in_progress: "bg-violet-500/10 text-violet-200 border-violet-500/25",
  shipped: "bg-emerald-500/10 text-emerald-200 border-emerald-500/25",
  closed: "bg-transparent text-muted-foreground border-border border-dashed",
  unknown: UNKNOWN_AMBER,
  unrecognised: UNKNOWN_AMBER,
};

/** Red ⇔ `✕`: exactly the `author` kinds. There are none. */
export const DOSSIER_AUTHOR_GLYPH_REMEDIATIONS: ReadonlySet<RemediationKind> =
  new Set(
    (Object.keys(DOSSIER_ATTENTION_BY_REMEDIATION) as RemediationKind[]).filter(
      (k) => DOSSIER_ATTENTION_BY_REMEDIATION[k] === "author"
    )
  );

export const DOSSIER_STATUS_PALETTE: StatusPalette<RemediationKind> = {
  badgeClass: DOSSIER_REMEDIATION_CLASS,
  authorGlyphKinds: DOSSIER_AUTHOR_GLYPH_REMEDIATIONS,
};

const REMEDIATION_LABEL: Record<RemediationKind, string> = {
  none: "no fix planned",
  draft: "plan drafted",
  vetted: "plan ready to build",
  in_progress: "fix in progress",
  shipped: "fix shipped",
  closed: "fix dropped",
  unknown: "fix not known",
  unrecognised: "fix not known",
};

const REMEDIATION_REASON: Record<RemediationKind, string> = {
  none: "No fix plan is recorded for this problem.",
  draft: "A fix plan is written but not checked yet.",
  vetted: "A fix plan is checked and not started.",
  in_progress: "A fix plan is being carried out.",
  shipped: "Every recorded fix plan is finished, and at least one shipped.",
  closed: "Every recorded fix plan was dropped or replaced.",
  unknown: "The state of a recorded fix could not be read, so a fix may exist.",
  unrecognised:
    "coord gave a state this page does not know, so a fix may exist.",
};

export function remediationKindOf(
  value: string | null | undefined
): RemediationKind {
  return (REMEDIATION_STATES as readonly string[]).includes(value ?? "")
    ? (value as ServedRemediationState)
    : "unrecognised";
}

/** Does any of the plans read `blocked` right now? */
function hasBlockedPlan(row: Pick<CoordDossierRow, "remediations">): boolean {
  return remediationsOf(row).some(
    (r) => (r.live_status ?? "").trim().toLowerCase() === "blocked"
  );
}

export function remediationsOf(
  row: Pick<CoordDossierRow, "remediations">
): DossierRemediation[] {
  return Array.isArray(row.remediations) ? row.remediations : [];
}

/**
 * The row's status badge: the LIVE state, in words. coord has no roll-up word
 * for a blocked plan yet and answers `unknown`; the plan's own status says it.
 */
export function deriveDossierStatus(
  row: Pick<CoordDossierRow, "remediation_state" | "remediations">
): RowStatus<RemediationKind> {
  const kind = remediationKindOf(row.remediation_state);
  const words = (kind === "unknown" ? unknownFixWords(row) : null) ?? {
    label: REMEDIATION_LABEL[kind],
    reason: REMEDIATION_REASON[kind],
  };
  return { kind, ...words, attention: DOSSIER_ATTENTION_BY_REMEDIATION[kind] };
}

/** A more exact word than "not known", where the plans themselves give one. */
function unknownFixWords(
  row: Pick<CoordDossierRow, "remediations">
): { label: string; reason: string } | null {
  if (hasBlockedPlan(row))
    return {
      label: "fix plan blocked",
      reason: "A recorded fix plan is blocked.",
    };
  // coord also answers `unknown` for an entry that only says what is left.
  const plans = remediationsOf(row).map(fixPlan);
  const unread = plans.filter((p) => !isFinished(p));
  return unread.length > 0 && unread.every((p) => p.unplanned)
    ? {
        label: "part not planned",
        reason: "Part of the fix is written down and has no plan yet.",
      }
    : null;
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export type DossierTabId =
  | "none"
  | "planned"
  | "fixing"
  | "shipped"
  | "unknown"
  | "dropped"
  | "all";

export interface DossierTab {
  id: DossierTabId;
  label: string;
  title: string;
  /** The states the tab asks coord for. Empty = every state. */
  states: readonly ServedRemediationState[];
  /** The order the tab opens in. */
  sort: DossierSort;
}

/** The operator's groups, the one nobody works on first. */
export const DOSSIER_TABS: readonly DossierTab[] = [
  {
    id: "none",
    label: "No fix planned",
    title: REMEDIATION_REASON.none,
    states: ["none"],
    sort: "recurrence_count",
  },
  {
    id: "planned",
    label: "Fix planned",
    title: "A fix plan is written and not started.",
    states: ["draft", "vetted"],
    sort: "recurrence_count",
  },
  {
    id: "fixing",
    label: "Fix in progress",
    title: REMEDIATION_REASON.in_progress,
    states: ["in_progress"],
    sort: "recurrence_count",
  },
  {
    id: "shipped",
    label: "Fix shipped",
    title:
      "A fix shipped. Whether the problem stopped is not recorded: compare when it was last seen.",
    states: ["shipped"],
    sort: "last_seen",
  },
  {
    id: "unknown",
    label: "Fix not known",
    title: REMEDIATION_REASON.unknown,
    states: ["unknown"],
    sort: "recurrence_count",
  },
  {
    id: "dropped",
    label: "Fix dropped",
    title: REMEDIATION_REASON.closed,
    states: ["closed"],
    sort: "recurrence_count",
  },
  {
    id: "all",
    label: "All",
    title: "Every recurring problem.",
    states: [],
    sort: "recurrence_count",
  },
];

export function dossierTab(id: DossierTabId): DossierTab {
  return DOSSIER_TABS.find((t) => t.id === id) ?? DOSSIER_TABS[0]!;
}

type Facet = Record<string, number> | null | undefined;

/** How many problems a tab holds; `null` when coord did not count them. */
export function tabCount(facet: Facet, tab: DossierTab): number | null {
  if (!facet || typeof facet !== "object") return null;
  const states = tab.states.length > 0 ? tab.states : REMEDIATION_STATES;
  let sum = 0;
  for (const s of states) {
    const n = facet[s];
    if (typeof n !== "number") return null;
    sum += n;
  }
  return sum;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** What the sessions wrote about a problem, in the operator's words. */
const READINESS_WORDS: Record<string, string> = {
  ready_for_pvi: "ready to fix",
  accumulating: "still collecting evidence",
  in_remediation: "being fixed",
  pvi_in_flight: "being fixed",
  fix_in_flight: "being fixed",
  remediation_in_flight: "being fixed",
  remediated_pending_verification: "fixed, not checked yet",
  remediated: "fixed",
};

/** A readiness value, in words. `null`/blank is UNKNOWN, never a default. */
export function readinessLabel(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (v === "" || v === "none") return "not stated";
  const key = v.toLowerCase().replace(/[\s-]+/g, "_");
  return READINESS_WORDS[key] ?? v.replace(/_/g, " ");
}

/** One filter chip: a word, and every stored spelling that means it. */
export interface ReadinessOption {
  label: string;
  values: string[];
  /** `null` = not counted. */
  count: number | null;
}

/**
 * The stage filter: the values coord counted for this query, one chip per
 * word, most first. A SELECTED value is always kept, even when coord no longer
 * lists it.
 */
export function readinessOptions(
  facet: Facet,
  selected: readonly string[]
): ReadinessOption[] {
  const byLabel = new Map<string, ReadinessOption>();
  const add = (value: string, count: number | null) => {
    const label = readinessLabel(value);
    const had = byLabel.get(label);
    if (!had) byLabel.set(label, { label, values: [value], count });
    else if (!had.values.includes(value)) {
      had.values.push(value);
      had.count =
        had.count === null || count === null ? null : had.count + count;
    }
  };
  for (const [value, n] of Object.entries(facet ?? {})) {
    if (typeof n === "number") add(value, n);
  }
  for (const value of selected) add(value, facet ? 0 : null);
  return [...byLabel.values()].sort(
    (a, b) => (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label)
  );
}

/**
 * A dossier's title is `DOSSIER <slug> (HEAD …) — <what is wrong>`. The name is
 * the slug in words; the rest is the sentence.
 */
export function dossierName(row: Pick<CoordDossierRow, "slug" | "title">): {
  name: string;
  sentence: string | null;
} {
  const slug = (row.slug ?? "").trim();
  const title = (row.title ?? "").trim();
  if (slug === "") return { name: title || "Untitled problem", sentence: null };
  let rest = title.replace(/^DOSSIER\s+/i, "");
  if (rest.toLowerCase().startsWith(slug.toLowerCase())) {
    rest = rest
      .slice(slug.length)
      .replace(/^\s*\(HEAD[^)]*\)/i, "")
      .replace(/^[\s—–:-]+/, "");
  }
  const words = slug.replace(/[-_]+/g, " ").trim() || slug;
  return {
    name: words.charAt(0).toUpperCase() + words.slice(1),
    sentence: rest.trim() || null,
  };
}

/** `seen 704 times`: the tag at the front says what the number counts. */
export function countMark(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `seen ${value} ${value === 1 ? "time" : "times"}`
    : "count unknown";
}

/** The count in a sentence. `null` is UNKNOWN, never `0`. */
export function countSentence(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value))
    return "How often it happened is not recorded";
  return `Counted ${value} ${value === 1 ? "time" : "times"}, by hand`;
}

const DAY_MS = 86_400_000;

function dayMs(date: string | null | undefined): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec((date ?? "").trim());
  const ms = m ? Date.parse(`${m[1]}T00:00:00Z`) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** `27 Dec 2026` for a served day, or null. */
export function dayText(date: string | null | undefined): string | null {
  const ms = dayMs(date);
  return ms === null
    ? null
    : new Date(ms).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
}

/** When a problem was last seen: coord serves a day, so this counts days. */
export function seenAgo(
  date: string | null | undefined,
  now: number = Date.now()
): string {
  const ms = dayMs(date);
  if (ms === null) return "date unknown";
  const days = Math.floor(now / DAY_MS) - ms / DAY_MS;
  if (days <= 0) return "seen today";
  return days === 1 ? "seen yesterday" : `seen ${days}d ago`;
}

/** The first day inside a window of `days`, as coord's `YYYY-MM-DD`. */
export function daysBack(days: number, now: number = Date.now()): string {
  return new Date(now - days * DAY_MS).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Fix plans
// ---------------------------------------------------------------------------

/**
 * The work-unit slug a plan string names — coord's own normalisation (strip any
 * directory, then a trailing `.md`), so `plans/<stem>.md` links to the unit
 * coord resolved.
 */
export function planStem(plan: string | null | undefined): string {
  return (plan ?? "").trim().replace(/^.*\//, "").replace(/\.md$/, "");
}

/** Where a fix plan stands, for the opened row. */
export interface FixPlan {
  text: string;
  /** Its page, when coord holds a work unit for it. */
  href: string | null;
  /** A plan was never written: the record only says what is left to do. */
  unplanned: boolean;
  /** coord's live status, verbatim; "" = the unit has none; null = no unit. */
  live: string | null;
  /** What the record itself says, which may be older. */
  note: string | null;
  held: boolean;
}

export function fixPlan(r: DossierRemediation): FixPlan {
  const raw = (r.plan ?? "").trim();
  const stem = planStem(raw);
  // "" is a unit with no status, not a missing unit.
  const live = typeof r.live_status === "string" ? r.live_status.trim() : null;
  // Only on the record's own word: any other name coord could not find may be
  // a plan that exists.
  const unplanned = live === null && /^UNPLANNED\b/i.test(raw);
  return {
    text:
      raw === ""
        ? "A plan without a name"
        : unplanned
          ? raw.replace(/^UNPLANNED\s*[—–:-]*\s*/i, "")
          : live === null
            ? raw
            : stem,
    href:
      stem === "" || live === null
        ? null
        : `/admin/coord/work-units/${encodeURIComponent(stem)}`,
    unplanned,
    live,
    note: (r.ledger_status ?? "").trim() || null,
    held: r.held === true,
  };
}

/** The words that end a plan, in coord's own roll-up. */
export function isFinished(p: FixPlan): boolean {
  return ["shipped", "superseded", "obsolete"].includes(p.live ?? "");
}

const OPEN_RANK = ["in_progress", "vetted", "ready", "draft", "blocked"];

/** The plan to open first: the furthest along that is not finished. */
export function openPlan(plans: readonly FixPlan[]): FixPlan | null {
  const rank = (p: FixPlan) => OPEN_RANK.indexOf((p.live ?? "").toLowerCase());
  return (
    plans
      .filter((p) => p.href !== null && rank(p) >= 0)
      .sort((a, b) => rank(a) - rank(b))[0] ?? null
  );
}

// ---------------------------------------------------------------------------
// The line on top
// ---------------------------------------------------------------------------

function problems(n: number): string {
  return `${n} recurring problem${n === 1 ? "" : "s"}`;
}

/**
 * The headline. A count nobody read is never a zero, and every shape of
 * not-knowing is amber. So is a problem that keeps coming back while nobody
 * plans a fix: it stands still. A search result is information only.
 * `counts` are over the whole window, not the search.
 */
export function deriveDossiersHeadline(input: {
  failed: boolean;
  /** Are there rows of an earlier good read on screen? */
  held: boolean;
  unavailable: boolean;
  loaded: boolean;
  /** `remediation_state` counts of the window, or null when not counted. */
  counts: Facet;
  /** The window in days, or null for every date. */
  days: number | null;
  /** Set while a search or a filter is in force: how many match it. */
  narrowed?: { count: number | null } | null;
}): { level: HealthStripProps["level"]; headline: string } {
  if (input.unavailable || (input.failed && !input.held)) {
    return { level: "amber", headline: "Recurring problems could not be read" };
  }
  if (input.failed) {
    return {
      level: "amber",
      headline: "The last refresh failed. This may be out of date.",
    };
  }
  if (!input.loaded && !input.counts) {
    return { level: "neutral", headline: "Reading the recurring problems…" };
  }
  if (input.narrowed) {
    const n = input.narrowed.count;
    return n === null
      ? { level: "amber", headline: "How many problems match is not known" }
      : {
          level: "neutral",
          headline: `${problems(n)} ${n === 1 ? "matches" : "match"}`,
        };
  }
  const none = tabCount(input.counts, dossierTab("none"));
  if (none === null) {
    return {
      level: "amber",
      headline: "How many problems have no fix is not known",
    };
  }
  const seen =
    input.days === null ? "" : ` seen in the last ${input.days} days`;
  const unread = tabCount(input.counts, dossierTab("unknown")) ?? 0;
  if (none === 0 && unread > 0) {
    return {
      level: "amber",
      headline: `Whether ${problems(unread)}${seen} ${unread === 1 ? "has" : "have"} a fix is not known`,
    };
  }
  const dropped = tabCount(input.counts, dossierTab("dropped")) ?? 0;
  return {
    level: none > 0 ? "amber" : dropped > 0 ? "neutral" : "green",
    headline:
      tabCount(input.counts, dossierTab("all")) === 0
        ? `No recurring problem was${seen || " recorded"}`
        : none === 0
          ? `Every recurring problem${seen} has a fix recorded${dropped > 0 ? `, ${dropped} of them dropped` : ""}`
          : `${problems(none)}${seen} ${none === 1 ? "has" : "have"} no fix planned`,
  };
}
