/**
 * Wire types for the Plan & Prompt Library operator page.
 *
 * Mirrors `backend/app/schemas/plan_library.py` and the two fleet-policy
 * models in `backend/app/api/v1/endpoints/operations.py`. Hand-written rather
 * than generated, matching the sibling `prompt-documents/types.ts` — the
 * generated client covers a different slice of the API surface.
 *
 * Four of these encode a distinction the page must never collapse:
 *
 * * `CoordLinkState` separates a work unit that is genuinely absent
 *   (`dangling` — the soft link has no FK and MAY dangle, which is normal)
 *   from one we could not ask about (`unavailable`).
 * * `CoordPrState` does the same for PR citations. `unavailable` means the
 *   citation read did not happen — coord unreachable, the door refused, or
 *   coord itself reported it could not read the relation — so the empty list
 *   is "we could not ask", NOT "there are no PRs". (It no longer means "coord
 *   has no HTTP route for this": coord ships both citation GET doors and the
 *   backend reads them.)
 * * `CandidateLinkedPr.state` carries that SAME distinction one level down, on
 *   ONE row's merged state: `unknown` is what a `merged: false` becomes while
 *   coord's merged predicate runs degraded, and it must not be rendered as the
 *   fact "unmerged".
 * * `FleetPolicyView.resolved_scope` separates "off because nobody wrote a
 *   row" (`none`) from "off because someone turned it off".
 */

import type { BoundedReadMeta } from "@/components/admin/coord/cursorPager";

// ───────────────────────────── artifacts ─────────────────────────────

export const WORK_ARTIFACT_KINDS = [
  "investigation_prompt",
  "plan_authoring_prompt",
  "implementation_prompt",
  "investigation_report",
  "handoff",
  "plan",
  // An operator question answered by live measurement. Kept apart from
  // `investigation_report` (the `/chart` gap verdicts) so the two families
  // stay separable on the kind filter. `plan_library_04_diagnostic_refutes`.
  "diagnostic",
  // The specification family (`plan_library_11_spec_artifacts`): analyst
  // artifacts with a stable `spec_ref` and a closed per-kind status lifecycle.
  "request",
  "requirement",
  "interface_mapping",
  "story",
  "test_case",
  "doc_correction",
] as const;

export type WorkArtifactKind = (typeof WORK_ARTIFACT_KINDS)[number];

/**
 * The specification family. Mirrors `SPEC_ARTIFACT_KINDS` in
 * `backend/app/models/work_artifact.py`. A spec artifact's kind is fixed for
 * life (its `spec_ref` prefix names it) and no other artifact can be re-kinded
 * into the family — the backend answers 409 `spec_family_boundary` — so the
 * kind-correction control offers only kinds on the artifact's own side.
 */
export const SPEC_ARTIFACT_KINDS = [
  "request",
  "requirement",
  "interface_mapping",
  "story",
  "test_case",
  "doc_correction",
] as const satisfies readonly WorkArtifactKind[];

export function isSpecKind(kind: string): boolean {
  return (SPEC_ARTIFACT_KINDS as readonly string[]).includes(kind);
}

/**
 * The kinds an artifact of `kind` may be corrected to: just itself for a spec
 * artifact, every non-spec kind otherwise.
 */
export function correctableKinds(kind: string): readonly WorkArtifactKind[] {
  if (isSpecKind(kind)) return [kind as WorkArtifactKind];
  return WORK_ARTIFACT_KINDS.filter((k) => !isSpecKind(k));
}

export const KIND_LABELS: Record<WorkArtifactKind, string> = {
  investigation_prompt: "Investigation prompt",
  plan_authoring_prompt: "Plan-authoring prompt",
  implementation_prompt: "Implementation prompt",
  investigation_report: "Investigation report",
  handoff: "Handoff",
  plan: "Plan",
  diagnostic: "Diagnostic",
  request: "Request",
  requirement: "Requirement",
  interface_mapping: "Interface mapping",
  story: "Story",
  test_case: "Test case",
  doc_correction: "Doc correction",
};

/** Render an unrecognised kind as itself rather than as blank. */
export function kindLabel(kind: string): string {
  return KIND_LABELS[kind as WorkArtifactKind] ?? kind;
}

export const WORK_ARTIFACT_RELATIONS = [
  "produced_report",
  "feeds",
  "authored_plan",
  "supersedes",
  "depends_on",
  // One-ended: `to_id` is null until someone claims the surfaced work.
  "spawned_followup",
  // A measurement that FALSIFIES the target claim. Two-ended.
  "refutes",
  // Traceability (`plan_library_11_spec_artifacts`) — all two-ended.
  "derives_from",
  "refines",
  "implements",
  "verifies",
  "traces_to",
] as const;

export type WorkArtifactRelation = (typeof WORK_ARTIFACT_RELATIONS)[number];

/**
 * How current a row's `status` can be taken to be — the closed vocabulary of
 * `StatusCurrency.state` in `backend/app/schemas/plan_library.py` (plan
 * `2026-09-20-the-plan-library-serves-a-status-with-no-way-to-tell-whether-it-is-current`).
 *
 * Keyed on the FEEDER'S REF, never on `behind`: a feeder parked 1991 commits
 * behind on a ref it fetched seconds ago is `fed_in_step`. `unknown` is a
 * member and is never rendered as healthy. Pinned against the OpenAPI
 * snapshots by `types.wire.test.ts`.
 */
export const STATUS_CURRENCY_STATES = [
  "fed_in_step",
  "fed_stale_ref",
  "unfed_key",
  "asserted_once",
  "unknown",
] as const;

export type StatusCurrencyState = (typeof STATUS_CURRENCY_STATES)[number];

export const STATUS_CURRENCY_LABELS: Record<StatusCurrencyState, string> = {
  fed_in_step: "Fed, in step",
  fed_stale_ref: "Fed, stale ref",
  unfed_key: "Unfed key",
  asserted_once: "Asserted once",
  unknown: "Currency unknown",
};

export interface StatusCurrency {
  state: StatusCurrencyState;
  /** Newest reading behind the verdict (`updated_at` for `asserted_once`). */
  as_of: string | null;
  ref_sha: string | null;
  ref_age_secs: number | null;
  detail: string | null;
}

export interface WorkArtifactSummary {
  id: string;
  organization_id: string | null;
  created_by_user_id: string | null;
  kind: string;
  /** `true` when a human/agent asserted the kind and re-scans may not move it. */
  kind_locked: boolean;
  slug: string;
  /**
   * The stable, human-readable ID of a specification artifact (`REQ-0042`),
   * assigned once on create and never reused. `null` on every other kind.
   */
  spec_ref: string | null;
  title: string;
  /**
   * Opaque free text mirroring plan front-matter for most kinds; for a spec
   * kind, a member of that kind's closed lifecycle.
   */
  status: string;
  content_sha256: string;
  source_path: string | null;
  source_repo: string | null;
  /** Soft link to a coord work unit. No FK — it MAY dangle. */
  work_unit_slug: string | null;
  repos: string[];
  /**
   * Citations to served coord Intent documents (`success_metric/<name>`,
   * `domain_spec/<name>`). Soft links like `work_unit_slug` — they MAY dangle.
   */
  intent_refs: string[];
  authored_at: string | null;
  captured_by: string;
  /** The coord tenant on the writing credential; `null` when unattributed. */
  tenant_id: string | null;
  /** How `tenant_id` was established; `ambiguous` = two tenants wrote it. */
  tenant_source: string;
  current_version: number;
  created_at: string;
  updated_at: string;
  /** How far `status` can be trusted NOW. Always present on an artifact row. */
  status_currency: StatusCurrency;
}

export interface WorkArtifactVersion {
  id: string;
  document_id: string;
  version_number: number;
  content_sha256: string;
  change_description: string | null;
  created_by: string | null;
  created_at: string;
}

/**
 * A claim a correction replaced. The `corrected_*` fields name the correction
 * that had made THAT claim, so all are null on the claim first recorded.
 */
export interface ReplacedEdgeClaim {
  relation: string;
  to_id: string | null;
  note: string | null;
  corrected_at: string | null;
  corrected_by: string | null;
  corrected_reason: string | null;
}

export interface WorkArtifactEdge {
  id: string;
  from_id: string;
  /** `null` for an open `spawned_followup`: nothing owns the work yet. */
  to_id: string | null;
  relation: string;
  note: string | null;
  created_by: string | null;
  created_at: string;
  /** Direction relative to the artifact being viewed. */
  direction: "outgoing" | "incoming";
  peer_kind: string | null;
  peer_slug: string | null;
  peer_title: string | null;
  /**
   * `"corrected"` once `PUT /plan-library/edges/{id}` replaced the claim in
   * place; null for an edge as first recorded. The `corrected_*` fields are the
   * LATEST correction, `corrected_replaced` every earlier claim, oldest first.
   */
  source?: "corrected" | null;
  corrected_at?: string | null;
  corrected_by?: string | null;
  corrected_reason?: string | null;
  corrected_replaced?: ReplacedEdgeClaim[] | null;
}

export interface WorkArtifactDetail extends WorkArtifactSummary {
  body: string;
  versions: WorkArtifactVersion[];
  edges: WorkArtifactEdge[];
  /**
   * The linked coord work unit and its PR citations. ALWAYS present — it
   * defaults to `work_unit_state: "unlinked"` — so a consumer never has to
   * distinguish "the field is missing" from "there is no link".
   */
  coord: CandidateCoordLink;
}

/**
 * What the corpus a page was drawn from actually holds — UNFILTERED by the
 * page's own query, org-scoped like it. `plan_count: 0` beside an empty page
 * reads "the corpus holds no plans", which is a different sentence from "no
 * such plan" (2026-08-27-plan-corpus-read-path-is-dark, D1).
 */
export interface CorpusHealth {
  artifact_count: number;
  plan_count: number;
  /** `max(updated_at)` in scope; `null` on an EMPTY corpus, never an epoch. */
  newest_updated_at: string | null;
  /** The `/capture-health` census, from the same query and builder. */
  capture: CaptureHealthResponse;
  /**
   * `GET /plan-library/scan-roots`, from the same builder: how far each
   * feeding device's scan source is from its default branch. `state:
   * "unknown"` with no rows is "no device has reported", never "current".
   */
  scan_roots: ScanRootListResponse;
}

/**
 * `GET /api/v1/plan-library` — the all-kinds artifact list. A keyset walk,
 * newest captured first: the shared bounded-read keys describe `items`, and
 * `total` counts from THIS page's start (the whole filtered corpus on the
 * first page). Pass `next_cursor` back as `cursor` for the next page.
 */
export interface WorkArtifactListResponse extends BoundedReadMeta {
  items: WorkArtifactSummary[];
  ordering: "newest_captured_first";
  corpus_health: CorpusHealth;
}

// ─────────────────────────── capture health ───────────────────────────

export interface CaptureDoorHealth {
  captured_by: string;
  count: number;
  /** `false` = a door value this build does not recognise. Shown, not hidden. */
  known: boolean;
  first_at: string | null;
  /**
   * `max(updated_at)` — LAST TOUCHED, not last captured. A kind correction
   * bumps it without any capture having happened, so the UI must not label it
   * "last write".
   */
  last_touched_at: string | null;
}

export interface CaptureHealthResponse {
  total: number;
  doors: CaptureDoorHealth[];
  /** `max(updated_at)` across every door; `null` on an empty corpus. */
  newest_updated_at: string | null;
}

// ──────────────────── coord link (candidates read) ────────────────────

export type CoordLinkState = "linked" | "dangling" | "unavailable" | "unlinked";

export type CoordPrState = "available" | "unavailable" | "unlinked";

/**
 * Whether a candidate has a plan DOCUMENT, and where.
 *
 * `/candidates` selects from the UNION of both corpus layers, so a row may
 * exist only as a coord work unit. `present` is an `agent.work_artifacts` row
 * (and the only state with an `id` to fetch a body with); `unsynced` is a plan
 * FILE coord recorded a `source_path` for whose body was never synced;
 * `absent` is a work unit with no document anywhere.
 */
export type DocumentState = "present" | "unsynced" | "absent";

/**
 * Whether the union's work-unit arm was read at all.
 *
 * `unavailable` means `total` counts the document layer only — UNKNOWN,
 * never "coord has no work units". Distinct from `coord_available`, which
 * reports the page-wide circuit: a 4xx on the population door is coord
 * ANSWERING and leaves that flag true. `truncated` means the arm was read
 * but coord's list did not end within web's page cap: the work-unit half is
 * a LOWER BOUND and the page's bound is never `exact`.
 */
export type WorkUnitPopulationState = "included" | "truncated" | "unavailable";

export interface CandidateLinkedPr {
  repo: string | null;
  pr_number: number | null;
  state: "merged" | "unmerged" | "unknown";
  merged: boolean | null;
  branch: string | null;
  cited_at: string | null;
  sources: string[];
}

export interface CandidateCoordLink {
  work_unit_slug: string | null;
  work_unit_state: CoordLinkState;
  work_unit_status: string | null;
  work_unit_title: string | null;
  linked_prs_state: CoordPrState;
  linked_prs: CandidateLinkedPr[];
  unavailable_reason: string | null;
}

export interface PlanCandidate {
  /** `null` for a candidate that exists only as a coord work unit. */
  id: string | null;
  kind: string;
  kind_locked: boolean;
  slug: string;
  title: string;
  status: string;
  repos: string[];
  /** Empty on a work-unit-only row — there is no artifact row to read it from. */
  intent_refs: string[];
  source_repo: string | null;
  source_path: string | null;
  work_unit_slug: string | null;
  authored_at: string | null;
  created_at: string;
  last_touched: string;
  age_days: number;
  unmet_depends_on: Array<{
    id: string;
    kind: string;
    slug: string;
    title: string;
    status: string;
  }>;
  prompt_chain: Array<{
    id: string;
    kind: string;
    slug: string;
    title: string;
    relation: string;
    depth: number;
  }>;
  coord: CandidateCoordLink;
  document_state: DocumentState;
  /** `sha256(body)`; `null` on a work-unit-only row (there is no body). */
  content_sha256: string | null;
  /** `null` on a work-unit-only row — `document_state` says why. */
  status_currency: StatusCurrency | null;
}

/**
 * `GET /plan-library/candidates` — a keyset walk, oldest captured first. The
 * shared bounded-read keys describe `items`; pass `next_cursor` back as
 * `cursor`.
 */
export interface PlanCandidateResponse extends BoundedReadMeta {
  items: PlanCandidate[];
  ordering: "oldest_captured_first";
  coord_available: boolean;
  work_unit_population_state: WorkUnitPopulationState;
  work_unit_population_reason: string | null;
  /**
   * The whole corpus's health — the same block every list page carries.
   * `null` when it could not be read (report-only here): UNKNOWN, not healthy.
   */
  corpus_health: CorpusHealth | null;
  /** Why `corpus_health` is null (a `read_failed:` line); null when it was read. */
  corpus_health_unavailable_reason: string | null;
}

// ───────────────────────────── fleet policy ─────────────────────────────

/** The domain the capture toggle writes. Levels: `off` | `record`. */
export const PLAN_CAPTURE_DOMAIN = "plan_capture";

export const PLAN_CAPTURE_LEVELS = ["off", "record"] as const;
export type PlanCaptureLevel = (typeof PLAN_CAPTURE_LEVELS)[number];

/**
 * The domain gating the AGENT door for the delivery-scope citation backfill
 * write (`POST /coord/citations/backfill-delivery-scope`). Levels: `off` (the
 * agent door refuses, 403) | `dry_run` (the agent door only plans — zero
 * writes) | `live` (the agent door writes). The operator SSO door is not
 * governed by it. Plan
 * `2026-09-23-delivery-scope-backfill-write-is-operator-only-so-a-mechanical-reconcile-needs-a-human`.
 */
export const CITATION_SCOPE_BACKFILL_WRITE_DOMAIN =
  "citation_scope_backfill_write";

export const CITATION_SCOPE_BACKFILL_WRITE_LEVELS = [
  "off",
  "dry_run",
  "live",
] as const;
export type CitationScopeBackfillWriteLevel =
  (typeof CITATION_SCOPE_BACKFILL_WRITE_LEVELS)[number];

/**
 * What coord resolves for a tenant with NO row (`resolved_scope: "none"`). A
 * no-row answer naming a different level means the answering coord build
 * predates the dial — the panel says so rather than repeating this constant.
 */
export const CITATION_SCOPE_BACKFILL_WRITE_DEFAULT_LEVEL: CitationScopeBackfillWriteLevel =
  "dry_run";

// ──────────────────── model routing (per difficulty) ────────────────────

/**
 * The model families a difficulty level may route to — the
 * `claude_code_agent_tool_v1` selector vocabulary (the Claude Code Agent
 * tool's `model` enum). A family resolves to that family's LATEST model, so no
 * version is ever chosen here. Pinned against `ModelRoutingUpdate` in both
 * OpenAPI snapshots by `types.wire.test.ts`. Plan
 * `2026-10-08-operator-editable-model-family-per-plan-difficulty`.
 */
export const MODEL_FAMILIES = ["fable", "opus", "sonnet", "haiku"] as const;
export type ModelFamily = (typeof MODEL_FAMILIES)[number];

/** The levels the map covers, strongest first (the order the panel shows). */
export const MODEL_ROUTING_LEVELS = ["high", "medium", "low"] as const;
export type ModelRoutingLevel = (typeof MODEL_ROUTING_LEVELS)[number];

/** `PUT /api/v1/plan-library/model-routing` — the FULL map, every level. */
export type ModelRoutingUpdate = Record<ModelRoutingLevel, ModelFamily>;

/** `GET`/`PUT /api/v1/plan-library/model-routing` (`ModelRoutingResponse`). */
export interface ModelRoutingResponse {
  /** What `GET /plan-library`, `/candidates` and `/difficulty` serve. */
  model_selectors: Record<string, string>;
  /** Display copy derived from `model_selectors`, e.g. `Opus (latest)`. */
  model_tiers: Record<string, string>;
  model_selector_vocabulary: string;
  /** Per level: a stored row answered, or the shipped default did. */
  sources: Record<string, "stored" | "default">;
  default_selectors: Record<string, string>;
  families: { family: string; display: string }[];
  updated_at?: string | null;
  updated_by_user_id?: string | null;
  /** False for a principal with no personal organization (the NULL bucket). */
  can_edit: boolean;
}

// ──────────────────── scan sources (per-device readings) ────────────────────

/**
 * The four states a device's runner can report for the directory its
 * plan-library body sync scans. Mirrors `ScanRootState` in
 * `backend/app/schemas/plan_library_scan_roots.py`, which mirrors the runner's
 * `ScanDivergenceState`.
 *
 * Pinned, not merely mirrored: `types.wire.test.ts` compares it with the
 * `state` and `reported_state` enums in the committed OpenAPI snapshots, which
 * backend CI regenerates from the live schema and refuses to let drift. A state
 * added on the backend therefore fails a frontend test, rather than reaching
 * this console as a value nothing here was written for.
 */
export const SCAN_ROOT_STATES = [
  "measured",
  "not_scanning",
  "not_a_git_work_tree",
  "unknown",
] as const;

export type ScanRootState = (typeof SCAN_ROOT_STATES)[number];

export const SCAN_ROOT_STATE_LABELS: Record<ScanRootState, string> = {
  measured: "Measured",
  not_scanning: "Not scanning",
  not_a_git_work_tree: "Not a git work tree",
  unknown: "Unknown",
};

/** Render an unrecognised state as itself rather than as blank. */
export function scanRootStateLabel(state: string): string {
  return SCAN_ROOT_STATE_LABELS[state as ScanRootState] ?? state;
}

/**
 * One device's latest reading, as the READ route renders it.
 *
 * The distinction this type must never collapse — the same one
 * `CoordLinkState` and `CoordPrState` carry above — is `state` vs
 * `reported_state`. `state` is the backend's VERDICT, and it is the field that
 * decides WHAT MAY BE CLAIMED: it is `"unknown"` whenever the reading cannot
 * support a claim about NOW, even though the device reported `"measured"`.
 * Four rules produce that, in precedence order, each naming itself in
 * `detail`:
 *
 * * `refused:` — the device's latest contact inside `fresh_within_secs` was a
 *   REFUSED report (a 422 that stored nothing) and no fresh reading stands.
 *   The device is alive and being refused — not what a silent one looks
 *   like. Outranks every other verdict. A device refused on its FIRST report
 *   has no reading at all: every reading field below is then `null`.
 * * `observation_stale:` — nothing received from the device inside
 *   `fresh_within_secs`. A device that went quiet has established nothing.
 * * `reading_superseded:` — its latest report was observed BEFORE the stored
 *   reading (a clock step-back, or a late delivery), so the stored reading may
 *   not be what it says now.
 * * `ref_stale:` — a `measured` reading whose counts are floors and whose
 *   `behind` is 0. Zero commits behind a ref that may itself be days old is a
 *   lower bound of nothing, never "in step".
 *
 * `reported_state` / `reported_detail` keep what the device actually sent, so
 * the panel can show both without a reader mistaking one for the other.
 *
 * A SECOND question has a different answer, and conflating the two is a live
 * defect rather than a nicety: what TENSE may a claim be made in? That is
 * decided by `observation_fresh` and `last_report_applied`, NOT by `state` —
 * because `ref_stale` is a verdict of `unknown` on a row that is perfectly
 * fresh. The device reported seconds ago; what is stale is the ref it measured
 * against. A reader that took `state` as the answer to both would write "when
 * last measured" over a live device and send an operator after the wrong box.
 * `ScanSourcesPanel`'s `readingIsCurrent` is the worked example.
 */
export interface ScanRootRow {
  device_id: string;
  /** The VERDICT. Key on this, never on `reported_state`. */
  state: ScanRootState;
  detail: string | null;
  /**
   * What the device sent, verbatim. Never a verdict. `null` on a
   * refusal-only row — no reading was ever stored.
   */
  reported_state: ScanRootState | null;
  reported_detail: string | null;
  plans_dir: string | null;
  repo_root: string | null;
  source_repo: string | null;
  default_ref: string | null;
  ref_sha: string | null;
  head_sha: string | null;
  /** `null` is NOT MEASURED. Never render it as `0`. */
  behind: number | null;
  ahead: number | null;
  ref_age_secs: number | null;
  /**
   * `true` = the counts are LOWER BOUNDS ("at least N"), not exact. `null` on
   * a refusal-only row, like every reading field below it.
   */
  counts_are_floors: boolean | null;
  observed_at: string | null;
  received_at: string | null;
  last_report_applied: boolean | null;
  last_report_observed_at: string | null;
  observed_skew_secs: number | null;
  observation_age_secs: number | null;
  /** `false` on a refusal-only row: there is no reading to be fresh. */
  observation_fresh: boolean;
  /** The device's latest REFUSED report (server clock); `null` = never refused. */
  last_refused_at: string | null;
  /** `"<field>: <type>"` of that refusal, `(+N more)`. Never an input value. */
  last_refused_reason: string | null;
  /** Refused reports since the first. `null` = never refused — NOT 0. */
  refused_count: number | null;
  refused_age_secs: number | null;
  /**
   * Silent — no reading, no refused report — for more than
   * `retire_after_secs`. Only served under `?include_retired=true`.
   */
  retired: boolean;
}

/**
 * Every reporting device's latest reading.
 *
 * `state: "unknown"` is the no-rows answer and it is load-bearing: an empty
 * list is NOT "every feeder is current". A runner whose build predates the
 * report, or whose body sync is off, sends nothing at all — indistinguishable
 * here from a fleet with no drift, which is why the backend refuses to render
 * the empty case as agreement and this panel must not either.
 */
export interface ScanRootListResponse {
  state: ScanRootListState;
  detail: string | null;
  fresh_within_secs: number;
  /**
   * The retirement window (30 days). A device neither whose reading nor whose
   * refused report arrived within it is left out of `rows`, `by_source_repo`
   * and `coverage` — and counted in `retired_count`, so the exclusion is
   * never silent. Nothing is deleted.
   */
  retire_after_secs: number;
  retired_count: number;
  count: number;
  /**
   * `count > 0` with `fresh_count === 0` means no feeder has a fresh reading —
   * every feeder has gone quiet, unless a row was refused within
   * `fresh_within_secs` (`refused_age_secs`), which is alive and being refused.
   */
  fresh_count: number;
  rows: ScanRootRow[];
  /**
   * One roll-up per distinct `source_repo`, over the live rows that carry a
   * READING. A refusal-only row (no reading ever stored) and a retired row
   * feed none, so this can be empty while `rows` is not — never read that as
   * "no drift".
   */
  by_source_repo: ScanRootSourceRollup[];
  /**
   * What the corpus holds against what exists, per scan source — a SET
   * DIFFERENCE, never a ratio.
   *
   * Populated by `GET /plan-library/scan-roots` ONLY. On
   * `corpus_health.scan_roots` — the same shape, riding every
   * `GET /plan-library` page — it is deliberately empty, because an anti-join
   * over every authored stem must not be charged to a list request. So an
   * empty array is NOT "full coverage" and NOT "no scan source":
   * `coverage_detail` says which of the three reasons produced it.
   */
  coverage: PlanCoverage[];
  /** Why `coverage` is empty; `null` exactly when it is not. */
  coverage_detail: string | null;
}

/** A coverage entry's verdict. `unknown` = every number is `null`, never `0`. */
export const PLAN_COVERAGE_STATES = ["measured", "unknown"] as const;

export type PlanCoverageState = (typeof PLAN_COVERAGE_STATES)[number];

/** Which side of the difference a stem listing is. */
export const PLAN_CENSUS_SOURCES = ["ref", "work_tree"] as const;

export type PlanCensusSource = (typeof PLAN_CENSUS_SOURCES)[number];

/**
 * One side of the coverage set difference, as the scanning device enumerated
 * it.
 *
 * There are TWO, and they answer different questions: `authored_at_ref` is
 * what EXISTS at the default branch, `visible_to_scanner` is what the body
 * sync could possibly have seen in the working tree it scans. A percentage
 * over one of them read 101.8% in production, which is why the backend emits
 * no ratio at all — a presentation layer may compute one only beside both.
 */
export interface PlanCensusSide {
  source: PlanCensusSource;
  /** What `default_ref` pointed at; `null` on the `work_tree` side. */
  ref_sha: string | null;
  /** Age of that fetch, from the reading; `null` = unknown, never fresh. */
  ref_age_secs: number | null;
  /** Stems ENUMERATED. Exceeds `listed_count` exactly when `truncated`. */
  count: number;
  /** Stems SENT — what the difference was actually taken over. */
  listed_count: number;
  /** A sorted prefix: membership proves existence, absence proves nothing. */
  truncated: boolean;
  digest: string;
}

/**
 * What the corpus holds for ONE scan source, against what exists there.
 *
 * `unknown` means every number is `null` — not `0`. A key with no usable
 * census is still emitted, because an omitted key reads as "no such scan
 * source" and a zeroed one reads as "the corpus holds none of it".
 *
 * `authored_not_captured - authored_not_captured_but_invisible` is the number
 * an operator can act on: a stem missing from the scanned working tree could
 * not have been captured, so it is checkout freshness rather than a capture
 * defect.
 */
export interface PlanCoverage {
  source_repo: string | null;
  state: PlanCoverageState;
  /** `no_census:`, `census_truncated:` or `source_repo_unnamed:`. */
  detail: string | null;
  device_count: number;
  /** The device whose census these numbers came from — the freshest ref. */
  census_device_id: string | null;
  /** Other devices with a usable census; they may disagree. */
  other_census_device_ids: string[];
  /** Denominator 1 — what exists. */
  authored_at_ref: PlanCensusSide | null;
  /** Denominator 2 — what the body sync could possibly have seen. */
  visible_to_scanner: PlanCensusSide | null;
  /** Corpus `kind: 'plan'` rows under exactly this `source_repo`. */
  captured: number | null;
  both: number | null;
  authored_not_captured: number | null;
  /** NOT a coverage defect, and never subtracted from anything. */
  captured_not_authored: number | null;
  /** The attribution field: missing AND not in the tree the sync scans. */
  authored_not_captured_but_invisible: number | null;
  /** Plan rows under a DIFFERENT key or none — what a naive ratio swept in. */
  out_of_scope_artifact_count: number | null;
  missing_sample: string[];
  sample_truncated: boolean;
  /** The ROLL-UP's minimum, copied so no join is needed to read the numbers. */
  min_behind: number | null;
  min_behind_is_floor: boolean | null;
  /** The CENSUS DEVICE's own qualification. */
  observation_age_secs: number | null;
  observation_fresh: boolean | null;
  counts_are_floors: boolean | null;
  ref_sha: string | null;
}

/**
 * A roll-up's verdict. `unknown` = no device feeding this source has a
 * comparable reading, or the fewest commits behind is a floor of 0 ("at least
 * 0" establishes nothing) — `min_behind` is then `null`, never `0`. The id
 * lists of an `unknown` roll-up may still carry an order the readings
 * establish; `unknown` is about the distance, not the order.
 */
export const SCAN_ROOT_ROLLUP_STATES = ["measured", "unknown"] as const;

export type ScanRootRollupState = (typeof SCAN_ROOT_ROLLUP_STATES)[number];

/**
 * Every device feeding ONE scan source, folded to the corpus's question: how
 * far behind is its least-behind COMPARABLE feeder?
 *
 * Every claim is over the COMPARISON SET: readings that are fresh, applied and
 * carry a count — a `measured` verdict, or a 0-behind floor the verdict marks
 * `ref_stale`. A device in `unmeasured_device_ids` may be less behind than
 * anything stated. `min_behind` is a lower bound on the least-behind
 * comparable feeder's distance — NOT a ceiling on what the corpus lacks; a
 * `min_behind_is_floor: false` means exact against a ref some device had
 * fetched within six hours of its reading (the runner's definition), never
 * against the live tip.
 *
 * The four id lists PARTITION the feeders, and a device is named least-behind
 * or lagging only when the readings ORDER it: one shared `ref_sha` that is
 * fresh (the order then holds as of that ref), or stale with every device at
 * `ahead === 0`. Otherwise every comparable device is `lag_unknown_device_ids`
 * — so an empty `lagging_device_ids` is NOT ESTABLISHED, never "none lagging".
 * Placement is often empty on an active repository, where devices fetch at
 * different times.
 */
export interface ScanRootSourceRollup {
  source_repo: string | null;
  state: ScanRootRollupState;
  /**
   * Why an `unknown` roll-up is unknown; `null` on a `measured` one. The
   * backend starts it with the cause (`rollup_source` in
   * `plan_scan_root_health.py`):
   *
   * * `no_comparable_reading:` — no device has a comparable reading.
   * * `ref_stale:` — a floor of 0 where every comparable reading counted
   *   against ONE ref that is stale or of unknown age.
   * * `refs_not_shared:` — a 0 where the comparable readings name different
   *   refs, or at least one names none. The prefix does not say any ref is
   *   stale (each device may be exact against a recently fetched ref), though
   *   a row's own `detail` may; no device is named least behind or lagging.
   *
   * Displayed verbatim, never matched: unlike a row's `detail`, no rendering
   * decision keys on these prefixes.
   */
  detail: string | null;
  device_count: number;
  /** Devices with a fresh, applied reading carrying a count. */
  comparable_count: number;
  /** `null` is NOT ESTABLISHED. Never render it as `0`. */
  min_behind: number | null;
  /** `null` exactly when `min_behind` is. */
  min_behind_is_floor: boolean | null;
  /**
   * Comparable devices at the fewest commits behind, when the readings order
   * them.
   */
  least_behind_device_ids: string[];
  /**
   * Comparable devices above the fewest commits behind, when the readings
   * order them.
   */
  lagging_device_ids: string[];
  /** Comparable devices the readings do not order. */
  lag_unknown_device_ids: string[];
  /** No comparable reading; each row's `state` and `detail` say why. */
  unmeasured_device_ids: string[];
}

/**
 * The list route's top-level verdict. `unknown` is the no-rows answer.
 *
 * A const rather than an inline union for the same reason
 * [`SCAN_ROOT_STATES`] is one: a union does not exist at runtime, so no test
 * could compare it with the backend's enum.
 */
export const SCAN_ROOT_LIST_STATES = ["reported", "unknown"] as const;

export type ScanRootListState = (typeof SCAN_ROOT_LIST_STATES)[number];

/**
 * Which fields of a wire type admit `null` — as a VALUE that tsc checks
 * against the type, so that a test can compare it with the backend's schema.
 *
 * `ScanRootRow`, `ScanRootListResponse` and `ScanRootSourceRollup` are
 * hand-written mirrors of the backend's response models, and an interface
 * does not exist at runtime, so no test can compare one with anything. This
 * mapped type is the bridge. A value annotated `WireNullability<T>` must name
 * EVERY key of `T` (a missing
 * one is an error) and no other (the excess-property check), and must set each
 * to `true` exactly when the field admits `null`. An OPTIONAL field maps to
 * `never`, which no value satisfies: every field on these responses is
 * required on the wire, and `-?` would otherwise let a stray `?` through.
 *
 * `npm run type-check` holds each witness to its interface — and it only can
 * because the witnesses live HERE. That config excludes `*.test.ts`, so a
 * type-level assertion written in a test file is checked by nothing at all.
 * `types.wire.test.ts` then holds each witness to the committed OpenAPI
 * snapshots. The chain is interface = witness = snapshot = backend, each link
 * enforced by CI rather than by a reviewer noticing — for FIELD NAMES,
 * REQUIRED-NESS AND NULLABILITY, and nothing more. It does not pin base types:
 * `WireNullability<{ n: number }>` and `WireNullability<{ n: string }>` are
 * the same type. The closed vocabularies are pinned separately — the consts by
 * that test, and their use by the four verdict fields by
 * [`ScanRootVocabulariesPinned`] below.
 *
 * The witnesses are read by that test and nothing else; tree-shaking drops
 * them from every bundle.
 */
export type WireNullability<T> = {
  [K in keyof T]-?: Record<never, never> extends Pick<T, K>
    ? never
    : null extends T[K]
      ? true
      : false;
};

/** `ScanRootRow`'s nullability, as a value. See [`WireNullability`]. */
export const SCAN_ROOT_ROW_NULLABLE: WireNullability<ScanRootRow> = {
  device_id: false,
  state: false,
  detail: true,
  reported_state: true,
  reported_detail: true,
  plans_dir: true,
  repo_root: true,
  source_repo: true,
  default_ref: true,
  ref_sha: true,
  head_sha: true,
  behind: true,
  ahead: true,
  ref_age_secs: true,
  counts_are_floors: true,
  observed_at: true,
  received_at: true,
  last_report_applied: true,
  last_report_observed_at: true,
  observed_skew_secs: true,
  observation_age_secs: true,
  observation_fresh: false,
  last_refused_at: true,
  last_refused_reason: true,
  refused_count: true,
  refused_age_secs: true,
  retired: false,
};

/** `StatusCurrency`'s nullability, as a value. See [`WireNullability`]. */
export const STATUS_CURRENCY_NULLABLE: WireNullability<StatusCurrency> = {
  state: false,
  as_of: true,
  ref_sha: true,
  ref_age_secs: true,
  detail: true,
};

/** `WorkArtifactVersion`'s nullability, as a value. See [`WireNullability`]. */
export const WORK_ARTIFACT_VERSION_NULLABLE: WireNullability<WorkArtifactVersion> =
  {
    id: false,
    document_id: false,
    version_number: false,
    content_sha256: false,
    change_description: true,
    created_by: true,
    created_at: false,
  };

/** `ScanRootListResponse`'s nullability, as a value. See [`WireNullability`]. */
export const SCAN_ROOT_LIST_NULLABLE: WireNullability<ScanRootListResponse> = {
  state: false,
  detail: true,
  fresh_within_secs: false,
  retire_after_secs: false,
  retired_count: false,
  count: false,
  fresh_count: false,
  rows: false,
  by_source_repo: false,
  coverage: false,
  coverage_detail: true,
};

/** `PlanCensusSide`'s nullability, as a value. See [`WireNullability`]. */
export const PLAN_CENSUS_SIDE_NULLABLE: WireNullability<PlanCensusSide> = {
  source: false,
  ref_sha: true,
  ref_age_secs: true,
  count: false,
  listed_count: false,
  truncated: false,
  digest: false,
};

/**
 * `PlanCoverage`'s nullability, as a value. See [`WireNullability`].
 *
 * Every count here is nullable, and that is the contract, not an oversight:
 * an entry whose census could not be read establishes NOTHING, and a
 * non-nullable number is how "we cannot see what exists" becomes a `0`.
 */
export const PLAN_COVERAGE_NULLABLE: WireNullability<PlanCoverage> = {
  source_repo: true,
  state: false,
  detail: true,
  device_count: false,
  census_device_id: true,
  other_census_device_ids: false,
  authored_at_ref: true,
  visible_to_scanner: true,
  captured: true,
  both: true,
  authored_not_captured: true,
  captured_not_authored: true,
  authored_not_captured_but_invisible: true,
  out_of_scope_artifact_count: true,
  missing_sample: false,
  sample_truncated: false,
  min_behind: true,
  min_behind_is_floor: true,
  observation_age_secs: true,
  observation_fresh: true,
  counts_are_floors: true,
  ref_sha: true,
};

/** `ScanRootSourceRollup`'s nullability, as a value. See [`WireNullability`]. */
export const SCAN_ROOT_ROLLUP_NULLABLE: WireNullability<ScanRootSourceRollup> =
  {
    source_repo: true,
    state: false,
    detail: true,
    device_count: false,
    comparable_count: false,
    min_behind: true,
    min_behind_is_floor: true,
    least_behind_device_ids: false,
    lagging_device_ids: false,
    lag_unknown_device_ids: false,
    unmeasured_device_ids: false,
  };

/** `true` exactly when `A` and `B` are the same type, not merely assignable. */
type Equal<A, B> =
  (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2
    ? true
    : false;

type Expect<T extends true> = T;

/**
 * The four verdict fields carry the pinned vocabularies, not a wider
 * `string`.
 *
 * Widening one would pass every other check here: the wire test pins the
 * CONSTS, and a witness says nothing about base types. Meanwhile the panel
 * would lose exhaustiveness on the one field it keys every claim on.
 * Type-only, and exported solely so it is not an unused local;
 * `npm run type-check` is what evaluates it.
 */
export type ScanRootVocabulariesPinned = [
  Expect<Equal<ScanRootRow["state"], ScanRootState>>,
  Expect<Equal<ScanRootRow["reported_state"], ScanRootState | null>>,
  Expect<Equal<ScanRootListResponse["state"], ScanRootListState>>,
  Expect<Equal<ScanRootSourceRollup["state"], ScanRootRollupState>>,
  Expect<Equal<PlanCoverage["state"], PlanCoverageState>>,
  Expect<Equal<PlanCensusSide["source"], PlanCensusSource>>,
];
