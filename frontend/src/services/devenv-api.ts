// ============================================================================
// devenv digital-twin API client
//
// Typed fetch wrappers for the `/api/v1/devenv` surface (applications,
// machines, environments, drift). Mirrors the pydantic schemas in
// `backend/app/schemas/devenv.py`.
//
// Requests go through the shared `httpClient`, so they carry the
// `Authorization: Bearer` token in prod's remote/Bearer-only auth mode (a raw
// cookie-only fetch sends NO credential the remote backend accepts → a
// permanent 401, which on a one-shot page load looks like an empty tenant).
// `httpClient` also brings the 401-refresh / session-expiry handling and the
// 429/5xx retry every other authed service already relies on.
// ============================================================================

import { ApiConfig } from "@/services/api-config";
import type { HttpOptions } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";

/** Base URL for the devenv surface. */
export const DEVENV_API = `${ApiConfig.API_BASE_URL}/api/v1/devenv`;

/** Drift poll cadence (ms) — matches the fleet/dev-action 10s cadence. */
export const DRIFT_POLL_MS = 10_000;

// ---------------------------------------------------------------------------
// Severity / status literals
// ---------------------------------------------------------------------------

export type Severity = "info" | "warning" | "critical";

/**
 * How one key differs between the canonical capture and a target capture.
 * Mirrors the backend's `DeltaStatusT` (`app/schemas/devenv.py`).
 *
 * - `added`   — present on the target, absent from canonical.
 * - `removed` — present on canonical, MEASURED-AND-ABSENT on the target.
 * - `changed` — present on both with different values.
 * - `unknown` — the capturing box could not measure the key at all (its probe
 *   exceeded the capture budget). Not a difference that was observed: one side
 *   declined to claim it measured the key. Reported so the gap stays visible,
 *   always at `info` severity, and never counted as drift or as something to
 *   apply — "we could not measure this" is not "you are missing this".
 * - `unverified` — both sides reported the key, but comparing them proves
 *   nothing. Either the value itself says the fact was never measured
 *   (`python_installed_probe` carrying a failure reason instead of `measured`),
 *   or the two captures are not comparable at all (their
 *   `python_installed_env_kind` / `..._scope_kind` / `..._interpreter`
 *   markers disagree, so the digests were taken over different environments). The OPPOSITE verdict to
 *   `unknown` despite the family resemblance: this one DOES break `in_sync`,
 *   because two boxes that both failed to measure agree on every installed key
 *   and would otherwise be reported clean on the strength of two identical
 *   notes saying nobody looked. It equally must not read as drift — an
 *   incomparable digest pair is not evidence the machines differ. Never an
 *   apply action either way: there is nothing to reconcile toward.
 */
export type DeltaStatus =
  | "added"
  | "removed"
  | "changed"
  | "unknown"
  | "unverified";

// ---------------------------------------------------------------------------
// Applications
// ---------------------------------------------------------------------------

export interface Application {
  id: string;
  /** The resource owner — sharing/unsharing is owner-only. */
  owner_user_id: string;
  /** Org this application is shared with, or null when personal. */
  organization_id: string | null;
  name: string;
  slug: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApplicationCreate {
  name: string;
  slug: string;
  description?: string | null;
  /** Share with an org from birth (caller must hold an edit role there). */
  organization_id?: string | null;
}

export interface ApplicationUpdate {
  name?: string;
  slug?: string;
  description?: string | null;
  /** Set = share with that org; explicit null = revert to personal. */
  organization_id?: string | null;
}

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

export interface Machine {
  id: string;
  name: string;
  hostname: string | null;
  description: string | null;
  key_prefix: string | null;
  enrolled: boolean;
  last_seen_at: string | null;
  revoked: boolean;
  /** Environment this machine is explicitly bound to, or null when unbound. */
  environment_id: string | null;
  /**
   * Bridge to coord's device registry (`coord.devices.device_id`), or null
   * when unbridged. Soft pointer — set at agent enroll or by the
   * unambiguous-hostname backfill. Optional: older backends omit it.
   */
  coord_device_id?: string | null;
  /**
   * How the row came to exist: an operator registering it by hand
   * (`manual`), an operator dispatching an enroll to a paired box
   * (`dispatched`), or the connect-time engine enrolling it on its own
   * (`auto`).
   *
   * `null` means UNKNOWN — the row predates the column, or an older backend
   * omits the field. Render that as NO badge. It must NEVER be shown as
   * `manual`: that would invent provenance the database never observed.
   */
  enrollment_origin?: "manual" | "dispatched" | "auto" | null;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Auto-enrollment policy
// ---------------------------------------------------------------------------

/**
 * The owner's connect-time auto-enrollment policy, plus what it actually
 * resolves to right now.
 *
 * `configured: false` means NO row exists — which reads as ENABLED, not
 * disabled (the server's default). The flag only distinguishes "the owner
 * chose this" from "the owner has never opened this surface".
 *
 * `effective_environment_id` is the environment a new box would really join.
 * Null with `environment_count > 1` is the ambiguous state: the engine skips
 * every new machine and only logs. That combination is not a healthy "on" and
 * the UI must say so — it is the whole reason this shape carries more than the
 * two stored columns.
 */
export interface AutoEnrollPolicy {
  enabled: boolean;
  /**
   * The DEPLOYMENT's auto-enrollment flag, not the owner's. Ships false and is
   * turned on tenant by tenant, so during the whole rollout window the engine
   * refuses before reading anything while `enabled` still (truthfully) says the
   * owner wants it on. Dominates every other field when rendering status.
   */
  globally_enabled: boolean;
  target_environment_id: string | null;
  configured: boolean;
  effective_environment_id: string | null;
  environment_count: number;
  updated_at: string | null;
}

/** Whole-row write — never a patch, so a client cannot half-state a policy. */
export interface AutoEnrollPolicyUpdate {
  enabled: boolean;
  target_environment_id: string | null;
}

/** Machine create/regenerate-enrollment response: includes the ONE-TIME code. */
export interface MachineCreated extends Machine {
  enrollment_code: string;
  enrollment_expires_at: string;
}

export interface MachineCreate {
  name: string;
  hostname?: string | null;
  description?: string | null;
  environment_id?: string | null;
}

export interface MachineUpdate {
  name?: string;
  hostname?: string | null;
  description?: string | null;
  environment_id?: string | null;
}

// ---------------------------------------------------------------------------
// CI-node configuration (per machine)
//
// Mirrors the runner's Rust `CiNodeSettings`
// (qontinui-runner/src-tauri/src/settings.rs). THAT STRUCT IS THE AUTHORITY
// for the shape; this is the editor's view of it. When it gains a field, add
// it here and to the backend's `CiNodeConfig` in the same PR.
// ---------------------------------------------------------------------------

/** The `CiNodeSettings` fields this surface edits. */
export interface CiNodeConfig {
  /** Master opt-in. Enabling lets coord run repo-declared commands here. */
  enabled: boolean;
  /**
   * Concurrent CI builds this device admits (and advertises as its budget).
   *
   * `null` means "use the host's suggested capacity": the runner derives the
   * number from the machine's own cores and memory (qontinui-runner#1684).
   * qontinui.io does not know the host's hardware, so it never invents a
   * number; a number here is an explicit owner override.
   */
  max_concurrent_builds: number | null;
  /**
   * Repos this device may build. Empty means NOTHING is runnable even when
   * `enabled` — allowlisting is a deliberate act. There is deliberately no
   * wildcard entry; the server rejects one.
   */
  repo_allowlist: string[];
  /** Free disk (GiB) required on the runner's volume to START a build. */
  min_free_disk_gb: number;
  /**
   * "Let CI steps use this machine's Claude accounts" — the device-scope
   * off-switch for CI model calls (plan
   * `2026-10-13-ci-node-runs-model-dependent-eval-steps` D6).
   *
   * `null` (or absent, from a backend predating the field) means the latest
   * save from qontinui.io did not set it: the save does not send it, and the
   * runner keeps its own value — on unless changed on the machine. Only an
   * explicit `true` / `false` travels, so saving other settings can neither
   * re-enable a machine switched off on the machine itself nor disable a
   * fresh one.
   */
  model_access?: boolean | null;
  /**
   * "Let CI dispatches converge this machine's toolchains" — the device's
   * canonical-convergence GRANT (plan
   * `2026-11-28-a-coord-relayed-ci-node-directive-revokes-the-canonical-convergence-grant`
   * Phase 3). With it, a dispatch whose repository manifest declares a
   * `[canonical]` block may move this machine's global toolchains
   * (rustup/volta/pyenv) toward the canonical versions; without it such a
   * dispatch is refused with the drift named. The runner ships it off.
   *
   * Same shape as `model_access`: `null` (or absent, from a backend predating
   * the field) means the latest save from qontinui.io did not set it (it never
   * did, or the owner chose to leave it as set on the machine), the save does
   * not send it,
   * and a runner carrying that plan's Phase 1 KEEPS the grant it holds (an
   * older runner reads the missing key as a revoke). qontinui.io cannot read
   * that value back, so `null` is never drawn as granted or revoked. Only an
   * explicit `true` (grant) / `false` (revoke) travels.
   */
  canonical_converge?: boolean | null;
}

/**
 * How reachable the paired coord device is, as far as coord will say.
 *
 * `unknown` is NOT a synonym for `offline`: "we could not ask coord" and "the
 * device is not connected" are different claims and the UI must not merge them.
 */
export type CiNodeReachability = "unlinked" | "offline" | "online" | "unknown";

/**
 * A machine's DESIRED CI-node config plus how far it has travelled.
 *
 * qontinui.io has NO read-back channel for the runner's settings file, and the
 * runner sends no acknowledgement for settings. So `requested` is what was
 * asked for, `dispatched_at` is when coord accepted it for delivery, and
 * neither is evidence that the runner applied it. Render them as such.
 */
export interface CiNodeConfigState {
  machine_id: string;
  coord_device_id: string | null;
  requested: CiNodeConfig;
  /** False when this surface has never saved a config for the machine. */
  configured: boolean;
  requested_at: string | null;
  /** When coord last ACCEPTED the directive. Handed off, never confirmed. */
  dispatched_at: string | null;
  reachability: CiNodeReachability;
  /**
   * True when the machine's dispatch role closes the `ci` lane, so the role —
   * not this config — decides that CI is off. `null`/absent is UNKNOWN (never
   * "open"). Populated on a read only.
   */
  role_closes_ci_lane?: boolean | null;
  /**
   * Outcome of THIS request's dispatch. Always null on a read: a GET attempts
   * nothing, so it must never be mistakable for a push. A read still carries
   * the LAST save's recorded verdict in `dispatch_status` / `dispatch_error` /
   * `dispatch_detail` below.
   */
  dispatched: boolean | null;
  /**
   * The three `dispatch_*` fields are, on a PUT, this request's own dispatch
   * outcome; on a read, the verdict recorded for the save at `requested_at`
   * (cleared by the next save). All three null on a read is ambiguous on its
   * own (delivered, coord never answered, nothing paired, or a row older than
   * the record): compare `requested_at` with `dispatched_at` to tell a
   * delivery from a save not sent since.
   *
   * The HTTP status coord answered the dispatch with, or null when there was no
   * answer to have (nothing paired, or coord unreachable). This is what tells
   * a refusal the user can fix (400 — a value in this form) apart from one they
   * cannot (404 — the machine is not registered to their account).
   */
  dispatch_status: number | null;
  /**
   * coord's machine-readable refusal code (`repo_allowlist_wildcard`,
   * `device_not_found_in_tenant`, …). Null when coord sent no code or never
   * answered. Key refusal CLASS off this and `dispatch_status`, never off the
   * prose in `dispatch_detail`.
   */
  dispatch_error: string | null;
  /** The human sentence — coord's own `message` when it sent one. */
  dispatch_detail: string | null;
  /**
   * Every consent-relay code this answer produced, in field order
   * (`model_access` first), so the panel can name EVERY consent or grant
   * choice that did not arrive as chosen. `dispatch_error` is its first entry.
   * Null (or absent, from a backend predating the field) otherwise.
   */
  consent_relay_errors?: string[] | null;
}

/**
 * The runner's OWN defaults, copied from its `Default for CiNodeSettings`.
 * A machine nobody has configured must render as the posture the runner
 * actually ships with — off, with an empty allowlist, capacity derived from
 * the host — never a friendlier one, and never a number qontinui.io invented.
 * The consent and grant fields (`model_access`, `canonical_converge`) are
 * `null` instead — "not set here" — because the machine's own value cannot be
 * read back and must not be guessed.
 */
export const CI_NODE_DEFAULTS: CiNodeConfig = {
  enabled: false,
  max_concurrent_builds: null,
  repo_allowlist: [],
  min_free_disk_gb: 20,
  model_access: null,
  canonical_converge: null,
};

export function getCiNodeConfig(machineId: string): Promise<CiNodeConfigState> {
  return request<CiNodeConfigState>(
    `/machines/${encodeURIComponent(machineId)}/ci-node`
  );
}

/** Save the desired config AND ask coord to deliver it to the paired runner. */
export function setCiNodeConfig(
  machineId: string,
  config: CiNodeConfig
): Promise<CiNodeConfigState> {
  return request<CiNodeConfigState>(
    `/machines/${encodeURIComponent(machineId)}/ci-node`,
    { method: "PUT", body: JSON.stringify(config) }
  );
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

export interface Environment {
  id: string;
  /** The resource owner — sharing/unsharing is owner-only. */
  owner_user_id: string;
  /** Org this environment is shared with, or null when personal. */
  organization_id: string | null;
  name: string;
  description: string | null;
  application_id: string | null;
  canonical_machine_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface EnvironmentCreate {
  name: string;
  description?: string | null;
  application_id?: string | null;
  /** Share with an org from birth (caller must hold an edit role there). */
  organization_id?: string | null;
}

export interface EnvironmentUpdate {
  name?: string;
  description?: string | null;
  application_id?: string | null;
  /** Set = share with that org; explicit null = revert to personal. */
  organization_id?: string | null;
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

export interface KeyDelta {
  key: string;
  status: DeltaStatus;
  expected: string | null;
  actual: string | null;
  severity: Severity;
  /**
   * Whether this key is read from the repo the capturing binary was built
   * from rather than from the machine (`runner_crate_version`, `node_dep_*`).
   * Reported at `info` and never counted as drift — it converges by pulling
   * the repo, never by an apply.
   *
   * Optional: the frontend and the backend deploy independently, so a
   * frontend released ahead of the backend must tolerate its absence.
   */
  derived?: boolean;
  /**
   * Whether this key is a MEASUREMENT that no apply action can set
   * (`python_installed_*`: a package count, a sha256 over the installed
   * distributions, the probe that produced them).
   *
   * Not a softer `derived`: this IS the box's state, so a difference here is
   * real drift at full severity and it does count against `in_sync`. It is only
   * excluded from the remediation plan, because "set python_installed_digest to
   * sha256:abc…" is not an instruction anyone can carry out — the box converges
   * by installing packages and the digest follows.
   *
   * Optional for the same deploy-skew reason as {@link KeyDelta.derived}.
   */
  observation_only?: boolean;
}

export interface SectionDrift {
  section: string;
  deltas: KeyDelta[];
  severity: Severity;
  /**
   * Whether this section's capture reflects the capturing process rather than
   * the box (`env_contract`), so its deltas may be process-scope artifacts.
   * Labelled, never suppressed — a genuinely missing value looks identical
   * server-side. Optional for the same deploy-skew reason as {@link KeyDelta.derived}.
   */
  process_scoped?: boolean;
}

export interface MachineDriftReport {
  machine_id: string | null;
  machine_name: string | null;
  sections: SectionDrift[];
  severity: Severity;
  in_sync: boolean;
  schema_version_mismatch: boolean;
  expected_schema_version: number | null;
  actual_schema_version: number | null;
  has_config: boolean;
}

export interface EnvironmentDrift {
  environment_id: string;
  canonical_machine_id: string | null;
  canonical_machine_name: string | null;
  reports: MachineDriftReport[];
  severity: Severity;
  in_sync: boolean;
}

// ---------------------------------------------------------------------------
// Config history (P2 — drift over time)
// ---------------------------------------------------------------------------

/**
 * One capture in a machine's config-history timeline (newest-first).
 * Metadata only — the backend deliberately omits the config body; content is
 * reachable through the diff endpoint as a drift report.
 */
export interface ConfigHistoryEntry {
  id: string;
  captured_at: string;
  schema_version: number;
  source: string;
  content_hash: string;
}

/**
 * SELF-drift between two captures of the SAME machine over time. Same shape
 * as `MachineDriftReport` (the `from` capture fills the expected slot, `to`
 * the actual), extended with the identity of the two compared captures.
 */
export interface ConfigHistoryDiff extends MachineDriftReport {
  from_id: string;
  to_id: string;
  from_captured_at: string;
  to_captured_at: string;
}

// ---------------------------------------------------------------------------
// Canonical-designation audit trail
// ---------------------------------------------------------------------------

/**
 * One audited canonical-designation change ("who made this machine canonical,
 * and when"), newest-first in a list.
 *
 * **Every display name is nullable BY DESIGN, not as an edge case.**
 * `from_machine_id`/`to_machine_id` are deliberately soft refs (NOT foreign
 * keys) so the audit trail outlives machine deletion, and `changed_by_user_id`
 * is an FK with `ON DELETE SET NULL`. The server resolves the names with LEFT
 * joins, so a deleted machine or user yields `null` here while the id may
 * still be present. Renderers MUST fall back gracefully (see
 * `CanonicalHistoryPanel`) — a null name is never an error state.
 */
export interface CanonicalChange {
  id: string;
  environment_id: string;
  from_machine_id: string | null;
  to_machine_id: string | null;
  changed_by_user_id: string | null;
  tenant_id: string | null;
  note: string | null;
  changed_at: string;
  /** Resolved from `auth.users.email`; null when the user row is gone. */
  changed_by_email: string | null;
  /** Resolved from `devenv.machines.name`; null when the machine is gone. */
  from_machine_name: string | null;
  /** Resolved from `devenv.machines.name`; null when the machine is gone. */
  to_machine_name: string | null;
}

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

/**
 * Error raised by the devenv client. Carries the HTTP status, the backend's
 * sentence as `message`, and a machine-readable `code` when the body names one
 * (see {@link parseError} for the shapes read).
 */
export class DevenvApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "DevenvApiError";
    this.status = status;
    this.code = code;
  }
}

interface ErrorBody {
  /** Bare FastAPI: the `HTTPException` detail, verbatim. */
  detail?:
    | string
    | { code?: string; message?: string }
    | { code?: string; message?: string }[];
  /** Served envelope: the sentence, always present. */
  message?: unknown;
  /** Served envelope: a dict detail's `code`, spread to the top level. */
  code?: unknown;
  /** Served envelope: a typed refusal (`refusal_error`), nested. */
  refusal?: { discriminator?: unknown } | null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/**
 * Read a devenv error body into a {@link DevenvApiError}.
 *
 * Two shapes reach this client. What the deployed backend serves is
 * `app.middleware.error_handler`'s envelope: `{error, message, timestamp,
 * path}`, with a dict detail's other fields (`code`, …) spread beside them and
 * a typed refusal nested under `refusal` (whose `discriminator` is the
 * specific reason). It has no `detail` key of its own, so a reader of `detail`
 * alone shows every served refusal as `Request failed (<status>)`. The bare
 * FastAPI shape, `{detail: …}`, is what an app without that handler answers,
 * and is still read. When both are present the envelope wins: a `detail`
 * there is only a spread field.
 */
async function parseError(res: Response): Promise<DevenvApiError> {
  let message = `Request failed (${res.status})`;
  let code: string | null = null;
  try {
    const body = (await res.json()) as ErrorBody;
    const detail = body.detail;
    if (typeof detail === "string") {
      message = detail;
    } else if (Array.isArray(detail)) {
      const first = detail[0];
      if (first?.message) message = first.message;
      if (first?.code) code = first.code;
    } else if (detail && typeof detail === "object") {
      if (detail.message) message = detail.message;
      if (detail.code) code = detail.code ?? null;
    }
    message = nonEmptyString(body.message) ?? message;
    code =
      nonEmptyString(body.code) ??
      nonEmptyString(body.refusal?.discriminator) ??
      code;
  } catch {
    // Non-JSON body (or not an object) — keep the status-based default.
  }
  return new DevenvApiError(res.status, message, code);
}

async function request<T>(path: string, init?: HttpOptions): Promise<T> {
  // `httpClient.fetch` attaches the Bearer token (+ credentials, CSRF, and the
  // 401-refresh / 429-5xx retry). We keep the raw Response so the error body
  // (read by `parseError` into DevenvApiError) is preserved rather than
  // swallowed by httpClient's throw-on-non-ok helpers.
  const res = await httpClient.fetch(`${DEVENV_API}${path}`, {
    cache: "no-store",
    ...init,
  });
  if (!res.ok) {
    throw await parseError(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Applications
// ---------------------------------------------------------------------------

export function listApplications(): Promise<Application[]> {
  return request<Application[]>("/applications");
}

export function getApplication(id: string): Promise<Application> {
  return request<Application>(`/applications/${encodeURIComponent(id)}`);
}

export function createApplication(
  payload: ApplicationCreate
): Promise<Application> {
  return request<Application>("/applications", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateApplication(
  id: string,
  payload: ApplicationUpdate
): Promise<Application> {
  return request<Application>(`/applications/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    // Safe to re-issue: `update_application` assigns exclude_unset fields, no delta.
    idempotent: true,
  });
}

export function deleteApplication(id: string): Promise<void> {
  return request<void>(`/applications/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

export function listMachines(): Promise<Machine[]> {
  return request<Machine[]>("/machines");
}

export function getMachine(id: string): Promise<Machine> {
  return request<Machine>(`/machines/${encodeURIComponent(id)}`);
}

export function createMachine(payload: MachineCreate): Promise<MachineCreated> {
  return request<MachineCreated>("/machines", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** Create a machine + dispatch an enroll directive to a paired coord device. */
export interface DispatchEnrollRequest extends MachineCreate {
  /** The paired coord device (runner) to dispatch the enroll directive to. */
  target_device_id: string;
}

/**
 * Result of a dispatched enroll. `machine` always carries the created machine +
 * its one-time code (so the UI can fall back to the copy-paste command when the
 * runner is offline / the dispatch did not land). `dispatched` is true when
 * coord accepted the directive.
 */
export interface DispatchEnrollResponse {
  machine: MachineCreated;
  dispatched: boolean;
  detail: string | null;
}

export function dispatchEnroll(
  payload: DispatchEnrollRequest
): Promise<DispatchEnrollResponse> {
  return request<DispatchEnrollResponse>("/machines/dispatch-enroll", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateMachine(
  id: string,
  payload: MachineUpdate
): Promise<Machine> {
  return request<Machine>(`/machines/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    // Safe to re-issue: `update_machine` assigns exclude_unset fields, no delta.
    idempotent: true,
  });
}

export function deleteMachine(id: string): Promise<void> {
  return request<void>(`/machines/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function regenerateEnrollment(id: string): Promise<MachineCreated> {
  return request<MachineCreated>(
    `/machines/${encodeURIComponent(id)}/regenerate-enrollment`,
    { method: "POST" }
  );
}

export function revokeMachine(id: string): Promise<Machine> {
  return request<Machine>(`/machines/${encodeURIComponent(id)}/revoke`, {
    method: "POST",
  });
}

/**
 * Bind a machine to an environment (or unbind it with `environmentId: null`).
 * Mirrors `PUT /machines/{id}/environment` — the explicit P1 binding that
 * enrollment honors when several environments exist.
 */
export function setMachineEnvironment(
  id: string,
  environmentId: string | null
): Promise<Machine> {
  return request<Machine>(`/machines/${encodeURIComponent(id)}/environment`, {
    method: "PUT",
    body: JSON.stringify({ environment_id: environmentId }),
  });
}

// ---------------------------------------------------------------------------
// Auto-enrollment policy
// ---------------------------------------------------------------------------

/** Read the owner's auto-enrollment policy. Never creates the row. */
export function getAutoEnrollPolicy(): Promise<AutoEnrollPolicy> {
  return request<AutoEnrollPolicy>("/auto-enroll-policy");
}

/**
 * Set the owner's auto-enrollment policy. A `target_environment_id` the caller
 * does not own is a 404 — the server refuses to store a target that would
 * never resolve.
 */
export function setAutoEnrollPolicy(
  payload: AutoEnrollPolicyUpdate
): Promise<AutoEnrollPolicy> {
  return request<AutoEnrollPolicy>("/auto-enroll-policy", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

export function listEnvironments(): Promise<Environment[]> {
  return request<Environment[]>("/environments");
}

export function getEnvironment(id: string): Promise<Environment> {
  return request<Environment>(`/environments/${encodeURIComponent(id)}`);
}

export function createEnvironment(
  payload: EnvironmentCreate
): Promise<Environment> {
  return request<Environment>("/environments", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateEnvironment(
  id: string,
  payload: EnvironmentUpdate
): Promise<Environment> {
  return request<Environment>(`/environments/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
    // Safe to re-issue: `update_environment` assigns exclude_unset fields, no delta.
    idempotent: true,
  });
}

export function deleteEnvironment(id: string): Promise<void> {
  return request<void>(`/environments/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** Longest note the API accepts (`SetCanonicalRequest.note`, max_length=500). */
export const CANONICAL_NOTE_MAX_LEN = 500;

/**
 * Designate a machine as canonical, optionally recording WHY.
 *
 * `note` is stored on the audit row and rendered by `CanonicalHistoryPanel`.
 * A blank note is sent as `null`, never `""` — the server validator enforces
 * the same rule, so "has a note" stays a truthiness check for every reader.
 */
export function setCanonicalMachine(
  environmentId: string,
  machineId: string,
  note?: string | null
): Promise<Environment> {
  return request<Environment>(
    `/environments/${encodeURIComponent(environmentId)}/canonical`,
    {
      method: "PUT",
      body: JSON.stringify({
        machine_id: machineId,
        note: note?.trim() || null,
      }),
    }
  );
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

export function getEnvironmentDrift(
  environmentId: string
): Promise<EnvironmentDrift> {
  return request<EnvironmentDrift>(
    `/environments/${encodeURIComponent(environmentId)}/drift`
  );
}

export function getMachineDrift(
  environmentId: string,
  machineId: string
): Promise<MachineDriftReport> {
  return request<MachineDriftReport>(
    `/environments/${encodeURIComponent(
      environmentId
    )}/drift/${encodeURIComponent(machineId)}`
  );
}

// ---------------------------------------------------------------------------
// Config history
// ---------------------------------------------------------------------------

/** A machine's capture timeline for an environment, newest first (metadata only). */
export function getConfigHistory(
  environmentId: string,
  machineId: string,
  limit = 50,
  offset = 0
): Promise<ConfigHistoryEntry[]> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return request<ConfigHistoryEntry[]>(
    `/environments/${encodeURIComponent(
      environmentId
    )}/machines/${encodeURIComponent(machineId)}/config-history?${params}`
  );
}

/** Diff two captures of the same machine (what changed going from → to). */
export function getConfigHistoryDiff(
  environmentId: string,
  machineId: string,
  fromId: string,
  toId: string
): Promise<ConfigHistoryDiff> {
  const params = new URLSearchParams({ from_id: fromId, to_id: toId });
  return request<ConfigHistoryDiff>(
    `/environments/${encodeURIComponent(
      environmentId
    )}/machines/${encodeURIComponent(machineId)}/config-history/diff?${params}`
  );
}

// ---------------------------------------------------------------------------
// Canonical-designation audit trail
// ---------------------------------------------------------------------------

/**
 * Rows per canonical-history page. Shared with the panel (and its test) so the
 * "a full page means older rows exist" inference can never be made against a
 * page size the request did not actually use.
 */
export const CANONICAL_HISTORY_PAGE_SIZE = 50;

/**
 * One page of the environment's canonical-designation changes, newest first.
 *
 * An EMPTY first page is the correct, expected state until the next
 * designation — the audit only records changes made after the audit log
 * shipped. Callers must render an explicit empty state, never an error.
 *
 * Paged like `getConfigHistory`: a full page means older changes may exist,
 * fetched by advancing `offset`.
 */
export function getCanonicalHistory(
  environmentId: string,
  limit = CANONICAL_HISTORY_PAGE_SIZE,
  offset = 0
): Promise<CanonicalChange[]> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return request<CanonicalChange[]>(
    `/environments/${encodeURIComponent(
      environmentId
    )}/canonical-history?${params}`
  );
}
