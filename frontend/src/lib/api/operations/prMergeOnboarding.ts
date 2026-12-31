/**
 * `/operations/pr-merge/onboarding/*` and `/operations/coord/devices/pair-start`:
 * connecting a GitHub org (connect-state mint, claim, App config, the keyed
 * pending-installation read), the connected-accounts list with its enroll,
 * restore and un-enroll writes, the per-repo tenant bindings (list, bind, unbind), the
 * onboarding doctor, and the merge-orchestration wizard
 * (device pairing, preconditions, the async repo audit, accept).
 *
 * Part of the typed `/operations` client (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`,
 * D2 + D5, Phase 7 batch 2). Every function calls `httpClient.fetch` on the
 * RELATIVE `OPERATIONS_BASE` (same-origin, D6) with its URL inline, states its
 * retry policy, and returns the PARSED body through `readJson`. A non-2xx
 * rejects with `<METHOD> <url> failed: <status> - <body>`: a caller that words
 * its own error reads the status and body back with `httpStatusOf` /
 * `httpBodyOf` (`components/admin/coord/httpStatus.ts`).
 *
 * The wire types are hand-written and each names the handler it mirrors in
 * `backend/app/api/v1/endpoints/operations/__init__.py`, which proxies coord's
 * `pr_merge::onboarding_routes` / `coord/onboarding/*` routes verbatim.
 *
 * The core `pr-merge` reads (`GET /pr-merge/repos`, …) live in `prMerge.ts`.
 *
 * A shared `request(path)` helper underneath would make every call site a
 * wrapper-of-a-wrapper, which `route-walker.test.ts` cannot resolve.
 */

import type { HttpOptions } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { OPERATIONS_BASE, readJson } from "./base";

// ----------------------------------------------------------------------------
// GitHub App config + connect (connect-state mint, claim, pending install)
// ----------------------------------------------------------------------------

/**
 * Coord's app-config envelope (`GET /coord/onboarding/github-app`), proxied by
 * `get_pr_merge_onboarding_github_app`.
 */
export interface GithubAppConfig {
  app_slug: string;
  client_id: string | null;
  oauth_configured: boolean;
}

/**
 * Coord's envelope for `GET /coord/onboarding/pending-installations`, passed
 * through verbatim by `get_pr_merge_onboarding_pending_installation`.
 */
export interface PendingInstallationResponse {
  /** `true` = seen and unclaimed; `false` = claimed or never seen; `null` = UNKNOWN. */
  pending: boolean | null;
  installation_id: number | null;
  account_login: string | null;
  account_type: string | null;
  repo_count: number | null;
  received_at: string | null;
  claimed_at: string | null;
  /** Set on the UNKNOWN arm: `"pending_installations_table_absent"`. */
  reason?: string;
}

/** Exactly one key — the same rule coord and the proxy enforce (400 otherwise). */
export type PendingInstallationKey =
  | { installation_id: number }
  | { account_login: string };

/**
 * The body of `POST /pr-merge/onboarding/connect-state`
 * (`post_pr_merge_onboarding_connect_state`). The target keys are OMITTED when
 * unknown, never sent empty — see `mintConnectState`.
 */
export interface ConnectStateMintBody {
  flow: string;
  target_login?: string;
  target_installation_id?: number;
}

/**
 * The connect-state mint's envelope. Coord's key is `connect_state`; `token`
 * is the alias the web side still accepts. Both optional: the caller rejects a
 * body carrying neither.
 */
export interface ConnectStateMintResponse {
  connect_state?: unknown;
  token?: unknown;
}

/**
 * The body of `POST /pr-merge/onboarding/claim`
 * (`post_pr_merge_onboarding_claim`): the OAuth code, exactly one target, the
 * server-minted connect state, and `bind_only` on the clone-picker flow.
 */
export type ClaimBody = {
  code: string;
  connect_state: string;
  bind_only?: true;
} & ({ installation_id: number } | { account_login: string });

/**
 * Coord's claim success envelope (frozen contract, coord PR #901), passed
 * through by `post_pr_merge_onboarding_claim`.
 *
 * **Only `account_login` is rendered** (the onboarding-status page). The rest
 * of this interface is a record of the wire shape, kept so a future reader can
 * see what the response carries without re-reading coord — it is deliberately
 * not a to-do list of fields to surface. The `enrolled` comment used to claim
 * the shape was "rendered generically"; nothing rendered it, and the checklist
 * reports enrolment from its own poll rather than from this envelope.
 */
export interface ClaimResponse {
  ok: boolean;
  account_login: string;
  installation_id: number;
  tenant_id: string;
  /** Coord-owned shape (count or flag). Not read — see the note above. */
  enrolled?: unknown;
}

/**
 * `GET /pr-merge/onboarding/github-app` — `get_pr_merge_onboarding_github_app`.
 */
export async function fetchGithubAppConfig(): Promise<GithubAppConfig> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/github-app`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<GithubAppConfig>(res, `GET ${url}`);
}

/**
 * `GET /pr-merge/onboarding/pending-installation` —
 * `get_pr_merge_onboarding_pending_installation`. Keyed, never listed: exactly
 * one of `installation_id` / `account_login`, under coord's own param name.
 *
 * Rejects on a non-2xx so a caller folds transport failure into the UNKNOWN
 * arm — a 502 from coord is "couldn't check", not "not installed".
 */
export async function fetchPendingInstallation(
  key: PendingInstallationKey
): Promise<PendingInstallationResponse> {
  const params = new URLSearchParams(
    "installation_id" in key
      ? { installation_id: String(key.installation_id) }
      : { account_login: key.account_login }
  );
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/pending-installation?${params.toString()}`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<PendingInstallationResponse>(res, `GET ${url}`);
}

/**
 * `POST /pr-merge/onboarding/connect-state` —
 * `post_pr_merge_onboarding_connect_state`. Each mint allocates a single-use
 * row, so it is never re-sent: `idempotent: false` and `maxRetries: 0` (a
 * silent retry would leak rows and mask a genuine coord outage). A 2xx whose
 * body does not parse resolves `null`; the caller treats that as "no token".
 */
export async function mintConnectStateToken(
  body: ConnectStateMintBody
): Promise<ConnectStateMintResponse | null> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/connect-state`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
    maxRetries: 0,
  });
  return readJson<ConnectStateMintResponse>(res, `POST ${url}`, {
    unparseable: "null",
  });
}

/**
 * `POST /pr-merge/onboarding/claim` — `post_pr_merge_onboarding_claim`. Spends
 * a single-use OAuth code, so never re-sent on a 5xx (`idempotent: false`).
 * Resolves `null` for a 2xx whose body does not parse: the claim landed. A
 * rejection carries coord's error body for `httpBodyOf`.
 */
export async function claimInstallation(
  body: ClaimBody
): Promise<ClaimResponse | null> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/claim`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<ClaimResponse>(res, `POST ${url}`, { unparseable: "null" });
}

// ----------------------------------------------------------------------------
// Connected accounts — list, enroll, restore
// (coord-owned contract `GET /coord/onboarding/github-accounts`)
// ----------------------------------------------------------------------------

/**
 * The tier that decided a repo's resolved merge posture, in coord's own
 * arm order (the onboarding doctor's): the tenant-wide pause dominates, then
 * the explicit per-repo pin, then an explicit `auto_merge_enabled = false`,
 * else the enabled default.
 */
export type MergePosture =
  | "default"
  | "pinned_on"
  | "pinned_off"
  | "tenant_paused"
  | "auto_merge_off";

/**
 * One repo row of a connected account. `repos` may be []. Fields marked
 * "older coord" are absent/null on a coord that predates plan 2026-09-05
 * P2/P3, and every reader tolerates that.
 */
export interface AccountRepo {
  repo: string;
  /**
   * `"enrolled"` — a live `tenant_repos` row. `"unenrolled"` — only the
   * un-enrollment tombstone remains; the installation enroll skips this repo
   * until it is restored. Absent on an older coord, which lists enrolled rows
   * only, so absent reads as enrolled.
   */
  state?: "enrolled" | "unenrolled";
  /**
   * The RAW per-repo enablement pin: `true`/`false` = explicitly pinned,
   * `null` = inheriting the enabled default. NOT the resolved verdict — the
   * tenant-wide `merge_paused` pause dominates it and is not folded in here;
   * `merge_enabled_resolved` is. Replaced `rollout_state` when plan
   * `2026-07-29-retire-merge-rollout-tristate-and-fix-the-dead-kill-switch`
   * Phase 5 dropped that column.
   */
  merge_enabled: boolean | null;
  /**
   * The RESOLVED verdict, computed coord-side by `resolve_merge_enabled`
   * (pause → pin → default) AND-ed with the tenant's `auto_merge_enabled` —
   * the same conjunction the doctor and `EffectiveProfile::merge_permitted`
   * apply. `null` on an un-enrolled row or an older coord.
   */
  merge_enabled_resolved?: boolean | null;
  /** The tier that decided `merge_enabled_resolved`. `null` = older coord. */
  merge_posture?: MergePosture | null;
  profile_source: string | null;
  /** Tombstone fields — set only when `state === "unenrolled"`. */
  unenrolled_at?: string | null;
  unenrolled_by?: string | null;
  unenroll_reason?: string | null;
}

export interface ConnectedAccount {
  account_login: string;
  account_type: string;
  installation_id: number;
  repos: AccountRepo[];
}

/**
 * A repo of one of the active tenant's orgs that a per-repo binding governs
 * from ANOTHER tenant (plan
 * `2026-10-17-per-repo-tenant-binding-overrides-the-org-tenant`, D8). The
 * org's row reads "bound to <bound_tenant_slug>" and offers no Re-enroll.
 */
export interface BoundAwayRepo {
  repo: string;
  bound_tenant_id: string;
  bound_tenant_slug: string;
}

/**
 * `get_pr_merge_onboarding_accounts`'s body. `bound_away` is ABSENT on a coord
 * that predates the binding plan's Phase 5 — absent means "not reported",
 * never "none", so a reader renders nothing new for it. A coord that has the
 * field but could not read the bindings omits it and sends `bindings_error`
 * instead (coord#3518 `ConnectedOrgsSummary`): the bound-away repos are then
 * UNKNOWN, and a reader must say so — a bound repo's `tenant_repos` row has
 * moved to the other tenant, so it is missing from `accounts` too. (Repos
 * bound TO the active tenant are read from the bindings list door, not here.)
 */
export interface AccountsResponse {
  accounts: ConnectedAccount[];
  bound_away?: BoundAwayRepo[];
  bindings_error?: string;
}

/**
 * The enroll / restore spawn acknowledgement (`202`). Coord returns no repo
 * list; the caller re-reads the accounts list. No caller reads the body.
 */
export interface EnrollSpawned {
  enrolled?: string;
}

/**
 * `GET /pr-merge/onboarding/accounts` — `get_pr_merge_onboarding_accounts`.
 * `options` carries the caller's retry budget: the post-enroll poll passes
 * `COORD_DASHBOARD_POLL_OPTIONS` (one request; the next tick is the retry).
 */
export async function fetchOnboardingAccounts(
  options: HttpOptions = {}
): Promise<AccountsResponse> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/accounts`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<AccountsResponse>(res, `GET ${url}`);
}

/**
 * `POST /pr-merge/onboarding/installations/{installation_id}/enroll` —
 * `post_pr_merge_onboarding_enroll`. Spawns an off-connection enroll, so it is
 * never re-sent (`idempotent: false`, `maxRetries: 0`): a re-click is the
 * operator's call, not the client's. Resolves `null` for a 2xx whose body does
 * not parse.
 */
export async function enrollInstallation(
  installationId: number
): Promise<EnrollSpawned | null> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/installations/${installationId}/enroll`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    idempotent: false,
    maxRetries: 0,
  });
  return readJson<EnrollSpawned>(res, `POST ${url}`, { unparseable: "null" });
}

/**
 * `POST /pr-merge/onboarding/repos/{repo:path}/restore` —
 * `post_pr_merge_onboarding_restore_repo`. `repo` is `owner/name` and the
 * route's `:path` converter takes the slash, so it is NOT percent-encoded.
 * Never re-sent (`idempotent: false`, `maxRetries: 0`); resolves `null` for a
 * 2xx whose body does not parse.
 */
export async function restoreRepo(repo: string): Promise<EnrollSpawned | null> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/repos/${repo}/restore`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    idempotent: false,
    maxRetries: 0,
  });
  return readJson<EnrollSpawned>(res, `POST ${url}`, { unparseable: "null" });
}

/**
 * Coord's 404 from the un-enroll door (`delete_pr_merge_onboarding_repo`,
 * passed through verbatim): nothing of the active tenant's was removed.
 * `tombstoned` says whether coord recorded an un-enrollment anyway and `note`
 * says what that means for the tenant. Both are read defensively — their
 * meaning moves with coord (plan
 * `2026-11-08-coord-keeps-governing-repos-a-narrowed-installation-dropped`
 * Phase 7 answers `tombstoned: false` for a tenant that does not govern the
 * repo), so an absent field is "not reported", never `false`.
 */
export interface UnenrollNotFoundBody {
  error?: string;
  tombstoned?: boolean;
  note?: string;
}

/**
 * {@link unenrollRepo}'s refusal of a blank tenant, thrown before any request
 * is built, so nothing was sent. It is its own class so the card can say
 * exactly that, instead of reading a rejection with no HTTP status as a write
 * that may have landed.
 */
export class UnpinnedTenantError extends Error {
  constructor(repo: string) {
    super(
      `unenrollRepo(${repo}): a blank tenant is no pin, so nothing was sent. HttpClient fills an empty X-Qontinui-Active-Tenant from the stored selection, and fetch trims a whitespace one to an empty header, which the web backend reads as no selection, so the write would land in the operator's home tenant.`
    );
    this.name = "UnpinnedTenantError";
  }
}

/**
 * `DELETE /pr-merge/onboarding/repos/{repo:path}?reason=` —
 * `delete_pr_merge_onboarding_repo`. Stops coord governing `repo` in the
 * tenant `tenantId` and sends `reason` for the un-enrollment tombstone. `repo`
 * is `owner/name` and the route's `:path` converter takes the slash, so it is
 * NOT percent-encoded (as for {@link restoreRepo}); the reason is, in the query.
 *
 * The tenant is PINNED and required: `tenantId` — the project the consent
 * dialog named — goes out as an explicit `X-Qontinui-Active-Tenant`, which
 * `HttpClient` keeps as given instead of reading the browser's stored
 * selection at send time (again on a replay after a token refresh). So a
 * project switch in another tab cannot move the write into a project this
 * page does not show. There is no unpinned form: a blank `tenantId` is
 * refused with {@link UnpinnedTenantError} before any request is built,
 * because a blank tenant is no pin. `HttpClient` fills an empty one from the
 * stored selection, and `fetch` trims a whitespace one to an empty header,
 * which the web backend reads as no selection, so the write would land in the
 * operator's home tenant (the 2026-11-08 cleanup's own failure). The dialog
 * refuses earlier, while no project is selected (`StopGoverningDialog`). So
 * this write is never sent without a tenant.
 *
 * Never re-sent (`idempotent: false`, `maxRetries: 0`): a removal that timed
 * out may have landed, and only a re-read can say. Coord's success is a
 * bodiless `204`, so there is nothing to parse (`unparseable: "null"`): the
 * 2xx is the fact. A refusal rejects with the body for `httpBodyOf` — the
 * 404's {@link UnenrollNotFoundBody} included.
 */
export async function unenrollRepo(
  repo: string,
  reason: string,
  tenantId: string
): Promise<void> {
  if (!tenantId.trim()) throw new UnpinnedTenantError(repo);
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/repos/${repo}?reason=${encodeURIComponent(reason)}`;
  const res = await httpClient.fetch(url, {
    method: "DELETE",
    idempotent: false,
    maxRetries: 0,
    headers: { "X-Qontinui-Active-Tenant": tenantId },
  });
  await readJson<unknown>(res, `DELETE ${url}`, { unparseable: "null" });
}

// ----------------------------------------------------------------------------
// Per-repo tenant bindings — list, bind, unbind
// (coord-owned contract `GET/POST/DELETE /coord/onboarding/repo-bindings`,
// plan `2026-10-17-per-repo-tenant-binding-overrides-the-org-tenant` Phase 7)
// ----------------------------------------------------------------------------

/**
 * One binding as coord lists it. `repo` is coord's lowercased key.
 * `caller_side` says which party the ACTIVE tenant is: `"bound"` — the repo is
 * bound to this tenant; `"org"` — this tenant owns the repo's org and the repo
 * is bound away from it.
 */
export interface RepoTenantBinding {
  repo: string;
  tenant_id: string;
  tenant_slug: string;
  org_tenant_id: string | null;
  org_tenant_slug: string | null;
  bound_by: string;
  reason: string;
  decision_ref: string | null;
  created_at: string;
  updated_at: string;
  caller_side: "bound" | "org";
}

/** `get_pr_merge_onboarding_repo_bindings`'s 200 body. */
export interface RepoBindingsResponse {
  bindings: RepoTenantBinding[];
  measured_at: string;
}

/** `post_pr_merge_onboarding_repo_binding`'s body (coord `BindRequest`). */
export interface RepoBindRequest {
  repo: string;
  target_tenant: string;
  reason: string;
  decision_ref?: string;
}

/** `delete_pr_merge_onboarding_repo_binding`'s body (coord `UnbindRequest`). */
export interface RepoUnbindRequest {
  repo: string;
  reason: string;
}

/**
 * The bind / unbind answer (qontinui-coord#3522 `BindingOutcome`). `repo` is
 * coord's lowercased key; `from_tenant` governed the repo before the call and
 * `to_tenant` governs it after. A bind answers `governed_by: "binding"` and
 * `binding_written`; an unbind answers `governed_by: "org"` (`to_tenant` is the
 * org's tenant) and `binding_deleted`. A repeated bind is `idempotent: true`
 * with nothing written, no audit rows and `notified: false`.
 * `tombstone_cleared`: a target-tenant un-enrollment tombstone was cleared;
 * `enrollment_spawned`: the per-repo enrollment steps were started for the
 * target, which the move left with no profile.
 */
export interface RepoBindingResult {
  repo: string;
  from_tenant: string;
  to_tenant: string;
  governed_by: "binding" | "org";
  moved: { tenant_repos: number; profile: number; canonical: number };
  binding_written: boolean;
  binding_deleted: boolean;
  tombstone_cleared: boolean;
  audit_ids: string[];
  notified: boolean;
  idempotent: boolean;
  enrollment_spawned: boolean;
  /**
   * The onboarding doctor's `tenant_pin` row for the tenant that governs after
   * the call: whether the committed `.qontinui/config.yml` pins that tenant.
   * Absent from a coord that predates it, which says nothing about the file.
   */
  tenant_pin?: DoctorCheck;
}

/**
 * A refusal body from the bind door, passed through verbatim by the web proxy:
 * always `{error, message}` from coord's core, plus the extras its code
 * carries (qontinui-coord#3522 `BindingError::body`). The operator layer in
 * front of the core answers `{error, hint}` or `{error, required, held}`
 * shapes, so every field past `error` is optional here and read defensively.
 */
export interface RepoBindingRefusalBody {
  error: string;
  message?: string;
  /** `not_admin_in_both_tenants`: which party's admin check failed. */
  failed_side?: "governing" | "target";
  /** `not_admin_in_both_tenants`: that tenant, or `null` when withheld. */
  failed_tenant?: string | null;
  /** `in_flight_merge_proposals`. */
  proposal_ids?: string[];
  /** `org_unbound`: the GitHub org, and the remedy coord names for it. */
  org?: string;
  remedy?: string;
  /** `schema_settling` (bind only; also the `Retry-After` header). */
  retry_after_secs?: number;
  /** `schema_settling`: `null` when coord could not read its census. */
  live_replicas?: number | null;
  not_ready_replicas?: number | null;
  /** `tenant_not_found`. */
  tenant_id?: string;
  /** `binding_not_found`. */
  repo?: string;
  /** `migration_pending`: the missing `coord.*` object. */
  missing?: string;
  /**
   * `repo_binding_write_failed` from the failure arm before the COMMIT, which
   * rolled back: coord's positive "nothing was written" marker. Always the
   * JSON `true` when present, never sent with any other code; its absence on
   * that code, or any value but `true`, is read as an unknown outcome.
   */
  rolled_back?: boolean;
  /** `operator_principal_required` and the device refusals. */
  hint?: string;
  /** The operator `admin` role gate. */
  required?: string;
  held?: string[];
}

/**
 * `GET /pr-merge/onboarding/repo-bindings` —
 * `get_pr_merge_onboarding_repo_bindings`. Lists the bindings where the
 * active tenant is the bound tenant or the org's tenant. `[]` is a MEASURED
 * empty set; a failed read is a rejection (never an empty list) carrying
 * coord's typed error body ({@link RepoBindingRefusalBody}) for `httpBodyOf`.
 * A `503` is not retried: coord answers it deliberately (`migration_pending`,
 * `coord_db_unavailable`), so a retry chain only delays the UNKNOWN it ends in.
 */
export async function fetchRepoTenantBindings(
  options: HttpOptions = {}
): Promise<RepoBindingsResponse> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/repo-bindings`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
    noRetryStatuses: [...new Set([...(options.noRetryStatuses ?? []), 503])],
  });
  return readJson<RepoBindingsResponse>(res, `GET ${url}`);
}

/**
 * `POST /pr-merge/onboarding/repo-bindings` —
 * `post_pr_merge_onboarding_repo_binding`. Moves a repo's governance and
 * writes audit rows plus an operator notification, so it is never re-sent
 * (`idempotent: false`, `maxRetries: 0`). The 2xx is the fact that matters —
 * the change landed — so a 2xx whose body does not parse resolves `null`
 * rather than rejecting (a rejection would render a landed bind as failed).
 */
export async function bindRepoTenant(
  body: RepoBindRequest
): Promise<RepoBindingResult | null> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/repo-bindings`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
    maxRetries: 0,
  });
  return readJson<RepoBindingResult>(res, `POST ${url}`, {
    unparseable: "null",
  });
}

/**
 * `DELETE /pr-merge/onboarding/repo-bindings` —
 * `delete_pr_merge_onboarding_repo_binding`. Returns the repo to its org's
 * tenant; never re-sent (`idempotent: false`, `maxRetries: 0`); resolves
 * `null` for a 2xx whose body does not parse, as {@link bindRepoTenant}.
 */
export async function unbindRepoTenant(
  body: RepoUnbindRequest
): Promise<RepoBindingResult | null> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/repo-bindings`;
  const res = await httpClient.fetch(url, {
    method: "DELETE",
    body: JSON.stringify(body),
    idempotent: false,
    maxRetries: 0,
  });
  return readJson<RepoBindingResult>(res, `DELETE ${url}`, {
    unparseable: "null",
  });
}

// ----------------------------------------------------------------------------
// Onboarding doctor — FROZEN contract with coord's onboarding doctor (P4)
// ----------------------------------------------------------------------------

export type DoctorStatus = "pass" | "warn" | "fail" | "skip";

export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorStatus;
  detail: string;
  /** Coord omits the key when a row has nothing to suggest. */
  remediation?: string | null;
}

export interface DoctorSummary {
  pass: number;
  warn: number;
  fail: number;
  skip: number;
  ready_to_land: boolean;
}

/** `get_pr_merge_onboarding_doctor`'s body. */
export interface DoctorResponse {
  repo: string;
  checks: DoctorCheck[];
  summary: DoctorSummary;
}

/**
 * `GET /pr-merge/onboarding/doctor?repo=` — `get_pr_merge_onboarding_doctor`.
 * `repo` rides in the query, so it IS percent-encoded.
 */
export async function fetchOnboardingDoctor(
  repo: string
): Promise<DoctorResponse> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/doctor?repo=${encodeURIComponent(repo)}`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<DoctorResponse>(res, `GET ${url}`);
}

// ----------------------------------------------------------------------------
// Merge-orchestration wizard (mirrors coord's pr_merge::onboarding_routes)
// ----------------------------------------------------------------------------

/**
 * A device the calling USER has paired to a DIFFERENT tenant. Coord computes
 * this from the forwarded X-Qontinui-User-Id header (plan
 * 2026-07-02-multi-tenant-device-pairing-reconsideration Phase 1b; the entry
 * may repeat per binding once coord reads coord.tenant_devices). Older
 * coord omits the field entirely — the poll site normalizes missing → [].
 */
export interface PairedElsewhereDevice {
  hostname: string;
  name: string | null;
  last_seen_at: string | null;
}

/** `get_pr_merge_onboarding_precondition`'s body. */
export interface PreconditionStatus {
  paired: boolean;
  claude_code_available: boolean;
  ready: boolean;
  // Pairing is ADDITIVE m:n (plan
  // 2026-07-02-session-scoped-multi-tenant-device-binding Phase 3/9):
  // non-empty means these devices also serve OTHER tenants — purely
  // informational, pairing here adds a binding and leaves the existing
  // ones untouched. Optional so the wizard degrades against older coord.
  paired_elsewhere?: PairedElsewhereDevice[];
}

/** The body of `POST /coord/devices/pair-start` (`post_coord_devices_pair_start`). */
export interface PairStartBody {
  callback_url: string;
  device_hostname: string;
  web_pair_url: string;
}

/** `post_coord_devices_pair_start`'s body. */
export interface PairStartResponse {
  state: string;
  redirect_url: string;
  expires_in: number;
}

export interface EscalatePathEntry {
  path: string;
  reason: string;
  memory_citation: string | null;
}

/** The auditor's STARTER_PROFILE, as coord stores and echoes it. */
export interface StarterProfile {
  framework_signals?: string[];
  escalate_paths?: (string | EscalatePathEntry)[];
  line_budget?: number;
  line_budget_rationale?: string;
  min_green_dwell_secs?: number;
  confidence_threshold?: number;
  auto_merge_enabled_for?: string[];
  tag_push_on_version_bump?: boolean;
  rulebook_addendum?: string;
  audit_confidence?: number;
  audit_notes?: string;
}

export interface AuditResponse {
  agent_id: string;
  repo: string;
  starter_profile: StarterProfile;
  audit_confidence: number | null;
  // Legacy synchronous-path field. The async status response no longer
  // carries it (the latency is a process-local Instant in coord, lost across
  // the stateless poll), so it's optional and the cards guard its render.
  audit_latency_secs?: number;
}

/**
 * `post_pr_merge_onboarding_audit`'s body: the primary path is a `202`
 * `{agent_id, repo, status:"running"}`; a legacy coord answered a synchronous
 * `200` carrying the profile.
 */
export type AuditDispatchBody = Partial<AuditResponse> & {
  agent_id?: string;
  status?: string;
};

/**
 * The audit dispatch's answer WITH its status: the caller tells the legacy
 * synchronous `200` from the async `202` by the status code, not the body.
 */
export interface AuditDispatch {
  httpStatus: number;
  body: AuditDispatchBody;
}

/**
 * `get_pr_merge_onboarding_audit_status`'s body — coord's stateless status
 * wrapper over `poll_starter_profile_once`.
 */
export interface AuditStatusResponse {
  status: "running" | "ready" | "failed";
  agent_id: string;
  starter_profile?: StarterProfile;
  audit_confidence?: number;
  error?: string;
}

/** The body of `POST /pr-merge/onboarding/accept`. */
export interface AcceptBody {
  repo: string;
  profile: StarterProfile;
  /** Sent ONLY when the operator left a value — coord refuses an absent one. */
  github_remote?: string;
}

/**
 * Per-step provisioning outcomes, e.g.
 * `{registry: "inserted", bare_init: "created", hook: "refreshed",
 * mirror_seed: "seeded", reconcile: "ok"}`. Values are human-readable; a
 * failed step reads `"failed: <reason>"`. Keys are open-ended (coord may add
 * steps), so this is a plain string map rather than a closed shape.
 */
export type ProvisioningSteps = Record<string, string>;

/**
 * What accept did about the repo's CI pool spec. `code` / `detail` come only
 * with `skipped`; the accept itself succeeded in every case.
 */
export interface CiPoolSpec {
  outcome: string;
  id?: string;
  code?: string;
  detail?: string;
}

/**
 * `post_pr_merge_onboarding_accept`'s body. `provisioning` /
 * `worktree_allocation` are optional: an older coord returns the pre-parity
 * envelope with neither, which the wizard renders as UNKNOWN.
 */
export interface AcceptResponse {
  repo: string;
  profile_version?: number;
  profile_source?: string;
  updated_at?: string;
  provisioning?: ProvisioningSteps;
  worktree_allocation?: string;
  ci_pool_spec?: CiPoolSpec;
}

/**
 * `POST /coord/devices/pair-start` — `post_coord_devices_pair_start`. Each call
 * mints a fresh pair code, so it is not re-sent on a 5xx (`idempotent: false`).
 */
export async function startDevicePairing(
  body: PairStartBody
): Promise<PairStartResponse> {
  const url = `${OPERATIONS_BASE}/coord/devices/pair-start`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<PairStartResponse>(res, `POST ${url}`);
}

/**
 * `GET /pr-merge/onboarding/precondition-status` —
 * `get_pr_merge_onboarding_precondition`. `options` carries the poll's retry
 * budget (`COORD_DASHBOARD_POLL_OPTIONS`).
 */
export async function fetchPreconditionStatus(
  options: HttpOptions = {}
): Promise<PreconditionStatus> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/precondition-status`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<PreconditionStatus>(res, `GET ${url}`);
}

/**
 * `POST /pr-merge/onboarding/audit` — `post_pr_merge_onboarding_audit`.
 * Dispatches an auditor agent, so it is not re-sent on a 5xx
 * (`idempotent: false`). Resolves the status alongside the parsed body.
 */
export async function dispatchRepoAudit(repo: string): Promise<AuditDispatch> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/audit`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({ repo }),
    idempotent: false,
  });
  const body = await readJson<AuditDispatchBody>(res, `POST ${url}`);
  return { httpStatus: res.status, body };
}

/**
 * `GET /pr-merge/onboarding/audit-status?agent_id=` —
 * `get_pr_merge_onboarding_audit_status`. `options` carries the poll's retry
 * budget (`COORD_DASHBOARD_POLL_OPTIONS`).
 */
export async function fetchAuditStatus(
  agentId: string,
  options: HttpOptions = {}
): Promise<AuditStatusResponse> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/audit-status?agent_id=${encodeURIComponent(
    agentId
  )}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<AuditStatusResponse>(res, `GET ${url}`);
}

/**
 * `POST /pr-merge/onboarding/accept` — `post_pr_merge_onboarding_accept`.
 * Registers and provisions the repo, so it is not re-sent on a 5xx
 * (`idempotent: false`).
 */
export async function acceptStarterProfile(
  body: AcceptBody
): Promise<AcceptResponse> {
  const url = `${OPERATIONS_BASE}/pr-merge/onboarding/accept`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<AcceptResponse>(res, `POST ${url}`);
}
