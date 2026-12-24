/**
 * `GET /api/v1/plan-library/divergent` — two copies of one plan that do not
 * agree, derived.
 *
 * Plan `2026-09-20-the-operator-plans-page-reads-the-wrong-store` Phase 4b.
 * The route has existed, schema'd and tested, with **zero frontend
 * consumers**; `/admin/coord/plans` already renders a `coord-plan-divergent`
 * marker when a stem's `variant_count > 1` and, until this surface, that
 * marker had nowhere to go.
 *
 * ## Two forks, reported side by side — and they are NOT the same failure
 *
 * | | grouped by | what disagrees |
 * |---|---|---|
 * | `groups` | `(kind, slug)` | `content_sha256` — the same document captured from two checkouts that drifted apart |
 * | `kind_forks` | `(slug, source_repo)` | `kind` — the class the kind-lock fix prevents |
 *
 * Grouping by `(kind, slug)` structurally **cannot see** a kind fork, whose
 * whole distinguishing feature is that the kinds differ. That is why the route
 * reports them separately, and why this module keeps them separate rather than
 * flattening both into one list with a discriminator nobody reads.
 *
 * ## A third list: rows two tenants both wrote
 *
 * `contested_tenants` is neither of the two above. The identity index is unique
 * per `(organization, kind, slug, source_repo)`, so two coord tenants' copies
 * of one stem cannot sit side by side — they overwrite each other on ONE row,
 * which the upsert stamps `tenant_source = "ambiguous"`. It is rendered apart
 * because there are no variants to compare, and an empty list is only a clean
 * read once `tenant_unattributed_count` is 0 (plan
 * `2026-09-22-the-plan-corpus-has-no-tenant-axis-...` Phase 3).
 *
 * ## The page presents the fork. It does not resolve it.
 *
 * The parent plan's own framing — *"the fork is surfaced, not declared
 * away"* — is load-bearing here. Declaring an authority does not merge
 * divergent stems: they are genuinely different documents and the disposition
 * is a **content judgement**, so it stays the operator's call. Nothing in this
 * module ranks variants, picks a winner, or calls one "current". The one
 * ordering claim it makes is temporal (newest `updated_at` first, within a
 * group) and it is labelled as that and nothing more.
 *
 * `resolvable` is the ONE exception, and it is the route's own field, carried
 * verbatim: exactly one `kind_locked` variant means the scanner can
 * unambiguously prefer that row and the fork heals itself. That is a statement
 * about the scanner's behaviour, not a recommendation about which copy is
 * right.
 *
 * ## Computed LIVE
 *
 * The route recomputes on every read; there is no stored list. So an empty
 * answer is a measurement taken NOW, and a failed read is UNKNOWN — the same
 * distinction the rest of this plan turns on. Never cache a fork list into a
 * document: a stale reconciliation list is the same defect class as the fork
 * it is meant to close.
 */

import {
  AUTHOR_RED,
  INERT,
  UNKNOWN_AMBER,
  type Attention,
  type AttentionMap,
  type RowStatus,
  type StatusPalette,
} from "@/components/console";

// ---------------------------------------------------------------------------
// The wire shape. Mirrors `backend/app/schemas/plan_library.py`
// (`DivergentResponse`, `DivergentGroup`, `KindForkGroup`, `DivergentVariant`).
// ---------------------------------------------------------------------------

export interface DivergentVariant {
  id: string;
  kind: string;
  kind_locked: boolean;
  content_sha256: string;
  source_repo?: string | null;
  source_path?: string | null;
  title: string;
  status: string;
  current_version: number;
  updated_at: string;
  /**
   * Which capture door wrote this copy — `runner_scan` / `agent` /
   * `operator` on the artifact row. Optional on the wire: a backend that does
   * not serve it on `/divergent` variants omits it, and an absent value is
   * UNKNOWN. It is never defaulted, and above all never inferred to be
   * `runner_scan` (see `orphanVariantIds`).
   */
  captured_by?: string | null;
}

/** Same `(kind, slug)`, different `content_sha256`. */
export interface DivergentGroup {
  kind: string;
  slug: string;
  variant_count: number;
  variants: DivergentVariant[];
}

/** Same `(slug, source_repo)`, different `kind`. */
export interface KindForkGroup {
  slug: string;
  source_repo?: string | null;
  /**
   * Which kind family forked. Kinds are counted within one family, so a key
   * forked in BOTH is two groups sharing `(slug, source_repo)`. Absent on a
   * backend that predates the field.
   */
  family?: "spec" | "plan";
  kinds: string[];
  variant_count: number;
  /** Exactly one variant is `kind_locked` — the scanner can heal it itself. */
  resolvable: boolean;
  variants: DivergentVariant[];
}

/** One row two coord tenants both wrote. */
export interface ContestedTenantRow {
  id: string;
  kind: string;
  slug: string;
  source_repo?: string | null;
  /**
   * The last tenant a write ASSERTED (an unattributed write keeps it), not an
   * answer to whose the row is.
   */
  tenant_id?: string | null;
  tenant_source: string;
  updated_at: string;
}

export interface DivergentResponse {
  groups?: DivergentGroup[];
  total?: number;
  kind_forks?: KindForkGroup[];
  kind_fork_total?: number;
  contested_tenants?: ContestedTenantRow[];
  contested_tenant_total?: number;
  /** Rows no write has attributed to a tenant, so none could have contested. */
  tenant_unattributed_count?: number;
}

// ---------------------------------------------------------------------------
// The palette (R3/R4). Registered in `components/console/consoleSurfaces.ts`.
// ---------------------------------------------------------------------------

/**
 * Four kinds, and the attention each carries.
 *
 * `tenant_contest` is RED as well: no write clears the flag, so only a person
 * ever will — although no control for doing it exists yet.
 *
 * `content` and `kind_operator` are RED for the same reason
 * `planReconciliationStatus`'s `disagree` is: two writers of one fact hold
 * different values and **nothing but a human reconciles them**. The scan-safe
 * upsert refuses to pick a winner (it 409s), so no machine is going to clear
 * these.
 *
 * `kind_self_healing` is AMBER — waiting, and genuinely so: one
 * `kind_locked` variant means the scanner will prefer that row on its next
 * pass and the fork resolves with nobody acting.
 */
export const FORK_ATTENTION_BY_KIND = {
  content: "author",
  kind_operator: "author",
  kind_self_healing: "waiting",
  tenant_contest: "author",
} satisfies AttentionMap<ForkKind>;

export type ForkKind =
  | "content"
  | "kind_operator"
  | "kind_self_healing"
  | "tenant_contest";

export const FORK_KIND_CLASS: Record<ForkKind, string> = {
  content: AUTHOR_RED,
  kind_operator: AUTHOR_RED,
  kind_self_healing: UNKNOWN_AMBER,
  tenant_contest: AUTHOR_RED,
};

export const FORK_AUTHOR_GLYPH_KINDS: ReadonlySet<ForkKind> = new Set<ForkKind>(
  ["content", "kind_operator", "tenant_contest"]
);

export const FORK_PALETTE: StatusPalette<ForkKind> = {
  badgeClass: FORK_KIND_CLASS,
  authorGlyphKinds: FORK_AUTHOR_GLYPH_KINDS,
};

/** The calm badge for a variant's own `status` word — not an R3 claim. */
export const VARIANT_STATUS_CLASS = INERT;

// ---------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------

/**
 * A content fork's badge. Always `content`: there is no self-healing arm for
 * a digest disagreement, because no rule in the product picks a winner.
 */
export function describeContentFork(
  group: DivergentGroup
): RowStatus<ForkKind> {
  return {
    kind: "content",
    label: `${group.variant_count} copies disagree`,
    reason:
      "Same kind and slug, different content digests — one document captured " +
      "from checkouts that have drifted apart. Which copy is the plan is a " +
      "content judgement, so nothing resolves this but a person reading both.",
    attention: FORK_ATTENTION_BY_KIND.content,
  };
}

/**
 * The list key for a kind-fork group. `(slug, source_repo)` alone is not
 * unique: one key forked in both families is served as two groups.
 */
export function kindForkKey(group: KindForkGroup): string {
  return `${group.slug}:${group.source_repo ?? "no-repo"}:${group.family ?? "no-family"}`;
}

/**
 * A kind fork's badge, split on the route's own `resolvable`.
 *
 * `resolvable` is forwarded, never recomputed here: it is
 * `sum(kind_locked) == 1` over the variants the route selected, and
 * re-deriving it from a payload this page may have filtered would be a second
 * spelling of one rule.
 */
export function describeKindFork(group: KindForkGroup): RowStatus<ForkKind> {
  if (group.resolvable) {
    return {
      kind: "kind_self_healing",
      label: "scanner will heal",
      reason:
        "Exactly one copy has its kind locked, so the scanner can " +
        "unambiguously prefer that row on its next pass. Nobody has to act — " +
        "but until it runs, the fork is real and both kinds are addressable.",
      attention: FORK_ATTENTION_BY_KIND.kind_self_healing,
    };
  }
  return {
    kind: "kind_operator",
    label: "operator must pick",
    reason:
      "The copies disagree on kind and the scanner cannot tell which is " +
      "right (either none is locked, or more than one is), so the scan-safe " +
      "upsert refuses to resolve it — it 409s rather than pick a winner. " +
      "A person settles it with PATCH /plan-library/{id}/kind.",
    attention: FORK_ATTENTION_BY_KIND.kind_operator,
  };
}

/** The badge for a row two tenants both wrote. */
export function describeTenantContest(): RowStatus<ForkKind> {
  return {
    kind: "tenant_contest",
    label: "two tenants wrote this",
    reason:
      "More than one coord tenant has pushed this (kind, slug, source repo), " +
      "so they share one row and each push overwrites the last. The copies " +
      "may have matched byte for byte. No write clears the flag and no " +
      "control settles it yet.",
    attention: FORK_ATTENTION_BY_KIND.tenant_contest,
  };
}

/** A digest, short enough to compare by eye, long enough to be a key. */
export function shortDigest(sha: string | null | undefined): string {
  const value = sha ?? "";
  return value.length > 12 ? value.slice(0, 12) : value || "no digest";
}

/**
 * A variant's provenance, spelled the way the scanner writes `source_repo`
 * (`<repo>/<dir relative to the repo root>`), with the path beneath it.
 *
 * An absent repo is stated rather than blanked: a hand-`POST`ed row carries
 * none, and an empty cell reads as "same as the others".
 */
export function variantOrigin(variant: DivergentVariant): string {
  const repo = variant.source_repo ?? null;
  const path = variant.source_path ?? null;
  if (repo === null && path === null) return "no source recorded";
  if (repo === null) return `${path} (no source repo recorded)`;
  return path ? `${repo}/${path}` : repo;
}

// ---------------------------------------------------------------------------
// The orphan marker (plan
// `2026-09-19-plan-library-cannot-answer-what-to-work-on-next` Phase 8)
// ---------------------------------------------------------------------------

/** The marker's exact words — the page and its tests share one spelling. */
export const ORPHAN_MARKER =
  "orphan — no scan source; the scanner will never update this copy";

/** The hover explanation behind the marker. Says what it is NOT, too. */
export const ORPHAN_MARKER_DETAIL =
  "This copy records no source_repo, and the scanner addresses a row by " +
  "(kind, slug, source_repo) — so a re-scan lands on the scanner's own copy " +
  "beside it, never on this one. That is a fact about provenance, not a " +
  "verdict on which copy is the plan: this copy may still hold the content " +
  "you want, and which one is the plan stays your call.";

/**
 * The ids of variants that are scan ORPHANS within one fork group.
 *
 * A variant is marked only when every input is SERVED, never when one is
 * absent:
 *
 * - its own `source_repo` is an explicit `null` — an omitted field is
 *   unstated, not null;
 * - its own `captured_by` is a served value other than `runner_scan` — a
 *   scanner-written row with no repo is still addressed by the scanner's own
 *   identity, so "will never update this copy" would be false for it, and an
 *   absent `captured_by` leaves that UNKNOWN;
 * - ANOTHER variant in the same group states `captured_by: "runner_scan"` —
 *   the proof that the scanner is writing this slug somewhere else. An absent
 *   `captured_by` on a sibling is never read as `runner_scan`.
 *
 * Any missing input marks nothing: the absence of a marker is "not shown to
 * be an orphan", never "shown not to be one". And the marker picks no winner
 * — the scanner's copy is not thereby the plan.
 */
export function orphanVariantIds(
  variants: readonly DivergentVariant[]
): ReadonlySet<string> {
  const scanned = variants.filter((v) => v.captured_by === "runner_scan");
  const orphans = new Set<string>();
  for (const v of variants) {
    if (v.source_repo !== null) continue;
    if (typeof v.captured_by !== "string") continue;
    if (v.captured_by === "runner_scan") continue;
    if (scanned.some((s) => s.id !== v.id)) orphans.add(v.id);
  }
  return orphans;
}

/**
 * Variants newest-touched first.
 *
 * This is a TEMPORAL ordering and nothing else. It is not a ranking, and the
 * first row is not "the current one": `updated_at` is last TOUCHED, so a kind
 * correction moves a copy to the top without anybody editing it.
 */
export function orderVariants(
  variants: readonly DivergentVariant[]
): DivergentVariant[] {
  return [...variants].sort((a, b) => {
    const at = Date.parse(a.updated_at ?? "");
    const bt = Date.parse(b.updated_at ?? "");
    if (Number.isNaN(at) && Number.isNaN(bt)) return 0;
    if (Number.isNaN(at)) return 1;
    if (Number.isNaN(bt)) return -1;
    return bt - at;
  });
}

export const VARIANT_ORDER_CAVEAT =
  "Newest touched first — a temporal ordering, not a ranking. updated_at is " +
  "last TOUCHED, so a kind correction lifts a copy to the top with no edit " +
  "behind it, and the top row is not 'the' plan.";

// ---------------------------------------------------------------------------
// The whole read
// ---------------------------------------------------------------------------

export interface ForkCensus {
  groups: DivergentGroup[];
  kindForks: KindForkGroup[];
  /** The route's own `total`; `null` when unserved — UNKNOWN, never a length. */
  contentTotal: number | null;
  kindForkTotal: number | null;
  /**
   * The response carried no `groups` / `kind_forks` LIST at all.
   *
   * The `?? []` below keeps the renderers simple, and these two flags are what
   * stops that default being read as a measurement: both fields are optional
   * on the wire for this module's own stated reason — *"an older backend that
   * omits one must read UNKNOWN, never false"* — and the totals beside them
   * have always honoured it. An absent list collapsed to a measured empty is
   * the same `?? 0` defect, one type over: `kind_fork_total: 3` with no
   * `kind_forks` promised the scanner would heal three forks nobody saw, and
   * `total: 4` with no `groups` printed "no two copies disagree" under a
   * header reading `(4)`.
   */
  groupsUnstated: boolean;
  kindForksUnstated: boolean;
  contested: ContestedTenantRow[];
  /** `null` when unserved — UNKNOWN, never the list's length. */
  contestedTotal: number | null;
  contestedUnstated: boolean;
  unattributedTotal: number | null;
  /** Both lists empty AND both totals zero — a measured "no fork". */
  measuredClean: boolean;
}

export function deriveForkCensus(res: DivergentResponse | null): ForkCensus {
  const groups = res?.groups ?? [];
  const kindForks = res?.kind_forks ?? [];
  const contentTotal = typeof res?.total === "number" ? res.total : null;
  const kindForkTotal =
    typeof res?.kind_fork_total === "number" ? res.kind_fork_total : null;
  return {
    groups,
    kindForks,
    contentTotal,
    kindForkTotal,
    contested: res?.contested_tenants ?? [],
    contestedTotal:
      typeof res?.contested_tenant_total === "number"
        ? res.contested_tenant_total
        : null,
    contestedUnstated: res !== null && !Array.isArray(res.contested_tenants),
    unattributedTotal:
      typeof res?.tenant_unattributed_count === "number"
        ? res.tenant_unattributed_count
        : null,
    groupsUnstated: res !== null && !Array.isArray(res.groups),
    kindForksUnstated: res !== null && !Array.isArray(res.kind_forks),
    measuredClean:
      res !== null &&
      groups.length === 0 &&
      kindForks.length === 0 &&
      contentTotal === 0 &&
      kindForkTotal === 0,
  };
}

export interface ForkHealth {
  level: "green" | "amber" | "red";
  headline: string;
  detail?: string;
  badges: {
    key: string;
    label: string;
    tone: "default" | "muted" | "attention";
    title?: string;
  }[];
}

const DASH = "–";

/**
 * The strip. R6 throughout: an unfetched or unserved count is `–`, never `0`,
 * because "no fork" and "we did not look" are the two readings this whole
 * plan exists to keep apart.
 *
 * **A missing total does not make the forks go away.** The verdict is taken
 * from the ROWS when the route served no count — a strip reading "No fork in
 * what this read returned" above a list rendering that fork contradicts its
 * own page, and it is the same `?? 0` collapse this module's `measuredClean`
 * already refuses. The count stays a dash; only the presence claim is
 * answered from the list.
 */
export function deriveForkHealth(
  census: ForkCensus | null,
  loaded: boolean,
  readFailed: boolean
): ForkHealth {
  const dashes = [
    { key: "content", label: `content forks ${DASH}`, tone: "muted" as const },
    { key: "kind", label: `kind forks ${DASH}`, tone: "muted" as const },
    {
      key: "tenant",
      label: `tenant contests ${DASH}`,
      tone: "muted" as const,
    },
  ];
  if (!loaded || census === null) {
    return readFailed
      ? {
          level: "amber",
          headline: "Could not read the fork list — unknown, not clean",
          detail:
            "This route computes the forks live, so a failed read is the " +
            "absence of a measurement, never a measured zero.",
          badges: dashes,
        }
      : {
          level: "amber",
          headline: "Reading the fork list…",
          detail: "counts appear once the route answers",
          badges: dashes,
        };
  }

  const content = census.contentTotal;
  const kind = census.kindForkTotal;
  const operatorForks = census.kindForks.filter((f) => !f.resolvable).length;
  // NOT `(content ?? 0) > 0`. An unserved `total` is UNKNOWN, and collapsing
  // it to a measured zero made the strip say "No fork in what this read
  // returned" while the list underneath rendered the forks the same response
  // carried. The ROWS are the fact that survives a missing total, so the
  // presence question is answered from them; `measuredClean` at the top of
  // this module is the counterpart and was already right.
  // `true` / `false` / `null`, and `null` is a THIRD answer: neither a count
  // nor a list was served, so whether a fork is there is UNKNOWN. Reading the
  // absent list as an empty one is the mirror of the `?? 0` above.
  const contentForksPresent: boolean | null =
    content !== null
      ? content > 0
      : census.groupsUnstated
        ? null
        : census.groups.length > 0;
  const kindForksPresent: boolean | null =
    kind !== null
      ? kind > 0
      : census.kindForksUnstated
        ? null
        : census.kindForks.length > 0;
  // "The scanner can heal every one of them" is a claim about `resolvable` on
  // rows this read actually returned. With `kind_fork_total: 3` and no
  // `kind_forks`, `operatorForks` is 0 because the list is empty, not because
  // every fork is self-healing — so the promise is withdrawn rather than made
  // from an unserved list.
  const kindHealClaimable =
    kindForksPresent === true && !census.kindForksUnstated;
  const forkListUnstated = census.groupsUnstated || census.kindForksUnstated;
  const forksNeedPerson = contentForksPresent === true || operatorForks > 0;
  const contested = census.contestedTotal;
  const contestsPresent = (contested ?? 0) > 0 || census.contested.length > 0;
  const needsPerson = forksNeedPerson || contestsPresent;
  // An empty contested list is a measured zero only when the route served the
  // list, its total, and a zero unattributed count.
  const tenantUnmeasured =
    !contestsPresent &&
    (census.contestedUnstated ||
      contested === null ||
      census.unattributedTotal !== 0);
  // A count the route did not serve stays a dash on the badge either way —
  // the strip may say a fork is THERE without inventing how many.
  const totalsUnserved =
    (content === null && census.groups.length > 0) ||
    (kind === null && census.kindForks.length > 0);

  return {
    // GREEN is reserved for a measured clean read that also refreshed. A
    // failed refresh, or a read whose totals the route never served, is a
    // statement about our knowledge — the same reading `deriveCandidateHealth`
    // and `deriveFollowupHealth` now take.
    level: needsPerson
      ? "red"
      : kindForksPresent === true ||
          forkListUnstated ||
          tenantUnmeasured ||
          readFailed ||
          !census.measuredClean
        ? "amber"
        : "green",
    headline: forksNeedPerson
      ? "Copies of a plan disagree, and only a person can settle it"
      : contestsPresent
        ? "Two tenants have written the same plan row"
        : kindHealClaimable
          ? "Kind forks only — the scanner can heal every one of them"
          : forkListUnstated
            ? "The route served no fork list — unknown, not clean"
            : census.measuredClean
              ? tenantUnmeasured
                ? "No copy disagrees — tenant contests are not fully measured"
                : "No copy of any plan disagrees with another"
              : "No fork in what this read returned",
    // An unserved LIST and an unserved TOTAL are different gaps, and one
    // response carries both when a served `groups` has no `total` beside an
    // absent `kind_forks`. So the two readings COMPOSE rather than shadow each
    // other — a cascade would have deleted whichever one lost.
    detail: readFailed
      ? "Last refresh failed — these counts are stale."
      : [
          forkListUnstated
            ? "This response carried no list for one of the two fork kinds, " +
              "so what it holds is UNKNOWN — an absent list is not a measured " +
              "empty, and a count beside it describes rows this page never saw."
            : null,
          totalsUnserved
            ? "The route served no total for a list it did return, so the " +
              "forks below are real and their count is UNKNOWN — the badge " +
              "is a dash, not a zero."
            : null,
          census.contestedUnstated
            ? "This response carried no contested_tenants list, so whether " +
              "two tenants share a row is unknown."
            : census.unattributedTotal !== null && census.unattributedTotal > 0
              ? `${census.unattributedTotal} rows have no tenant attributed, ` +
                "so no contest on them could have been detected."
              : null,
          !forkListUnstated &&
          !totalsUnserved &&
          !tenantUnmeasured &&
          census.measuredClean
            ? "Measured now: the route recomputes on every read, so this is " +
              "a fresh zero rather than a cached one."
            : null,
        ]
          .filter((s): s is string => s !== null)
          .join(" ") || undefined,
    badges: [
      {
        key: "content",
        label: `content forks ${content ?? DASH}`,
        tone: contentForksPresent === true ? "attention" : "muted",
        title:
          "Same kind and slug, different content digests. Nothing but a " +
          "person reconciles these." +
          (content === null
            ? " The route served no total for this read, so the count is unknown."
            : "") +
          (census.groupsUnstated
            ? " The route served no groups list either, so these rows were never seen."
            : ""),
      },
      {
        key: "kind",
        label: `kind forks ${kind ?? DASH}`,
        tone: operatorForks > 0 ? "attention" : "muted",
        title:
          (census.kindForksUnstated
            ? "The route served no kind_forks list for this read, so how many " +
              "need an operator and how many heal themselves is unknown."
            : `${operatorForks} of them need an operator to pick; the rest have ` +
              "exactly one locked kind and heal on the scanner's next pass.") +
          (kind === null
            ? " The route served no total for this read, so the count is unknown."
            : ""),
      },
      {
        key: "tenant",
        label: `tenant contests ${contested ?? DASH}`,
        tone: contestsPresent ? "attention" : "muted",
        title: "Rows more than one coord tenant has written.",
      },
    ],
  };
}

/** Re-exported so the page and its tests share one spelling. */
export type { Attention };
