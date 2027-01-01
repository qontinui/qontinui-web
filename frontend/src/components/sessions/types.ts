// ============================================================================
// Sessions panel — wire types
//
// Mirrors `qontinui-coord/src/sessions.rs` (Phase 1 SHIPPED 2026-05-22).
// The web backend `/api/v1/operations/sessions*` endpoints transparently
// proxy these payloads — no shape change between coord and the browser.
// ============================================================================

/** `coord.sessions.session_kind` enum. snake_case wire form. */
export type SessionKind =
  | "terminal_shell"
  | "terminal_claude"
  | "agentic"
  | "workflow"
  | "automation"
  | "debug";

/**
 * `coord.sessions.state` enum — the LIVENESS axis. snake_case wire form.
 *
 * `expected` is a real member and was missing here until plan
 * `2026-09-01-session-finished-marker-and-unfinished-resume` Phase 4: coord's
 * `SessionState::parse` has accepted it since the `coord_sessions_expected_state`
 * migration (a dispatched continuation's durable child row, created before the
 * session starts), and the sibling `components/operations/types.ts` already
 * documents `active | expected | …`.
 *
 * The drift failed SILENTLY, which is why it is called out rather than quietly
 * fixed: {@link SessionRow.state} is typed `SessionState | string`, so an
 * `"expected"` off the wire was never a type error — it flowed through
 * untyped and lost every `===` the UI does against this union.
 */
export type SessionState =
  | "active"
  | "expected"
  | "pending_resolution"
  | "stale"
  | "closed";

/**
 * Typed session intent stored verbatim in `coord.sessions.intent` (JSONB).
 * Mirrors `qontinui-coord/src/sessions.rs::Intent`.
 */
export interface SessionIntent {
  purpose: string;
  repo?: string;
  branch?: string;
  declared_paths?: string[];
  share_output?: boolean;
  redact_secrets?: boolean | null;
}

/**
 * Tool-grain activity fields on `coord.sessions` — plan
 * `2026-08-11-coord-hook-sourced-agent-status` (alembic
 * `coord_sessions_tool_activity`, Phase 1).
 *
 * Every field is optional AND nullable, and that is the contract, not
 * laziness: the columns are inert until the Phase 3 hook writes them, and a
 * coord build that predates the migration omits the keys entirely. A consumer
 * must therefore render `undefined` and `null` identically (as "unknown"), and
 * must never treat an absent field as "no activity".
 *
 * Mixed into every session-shaped wire type rather than re-declared per
 * surface, so the fleet board, the sessions panel and any future consumer
 * cannot drift on the shape.
 */
export interface SessionToolActivity {
  /** The tool the harness is running right now (`Bash`, `Edit`, `Task`, …).
   *  Free text — the harness's tool vocabulary is not coord's to freeze. */
  tool_name?: string | null;
  /** A DIGEST of the tool input, never the input itself (plan §3.2). Useful
   *  only for "is this the same call repeating?" — it is not human-readable
   *  and must never be presented as if it described the work. */
  tool_input_digest?: string | null;
  /** Which model is driving the session. Free text; model ids churn. */
  model?: string | null;
  /** RFC 3339. When the session entered its CURRENT status — deliberately
   *  distinct from the progress clock, so a tool ping refreshes liveness
   *  WITHOUT resetting how long the session has been in this state. This is
   *  what makes "stuck for 40 minutes" expressible. */
  state_started_at?: string | null;
}

/**
 * Common row shape returned by `POST`, `PATCH`, `GET /sessions`.
 * Matches `qontinui-coord/src/sessions.rs::SessionRow`.
 */
export interface SessionRow extends SessionToolActivity {
  id: string;
  tenant_id: string;
  device_id: string;
  session_kind: SessionKind | string;
  intent: SessionIntent | Record<string, unknown>;
  state: SessionState | string;
  started_at: string | null;
  last_heartbeat_at: string | null;
  closed_at: string | null;
  parent_session_id: string | null;
  repo: string | null;
  branch: string | null;
  /**
   * The bridge to the OTHER coord id space —
   * `coord.agent_sessions.id`, i.e. the `claude --session-id` uuid.
   *
   * Optional AND nullable, and the two mean different things that a consumer
   * must render identically as unknown: `null` is coord saying this session
   * has no Claude session id at all (a shell, a workflow — so no
   * `agent_sessions` row CAN exist), while ABSENT is a coord that did not
   * serve the key. Neither is a transcript that is missing.
   *
   * Deliberately NOT a foreign key on coord's side, and NOT unique — the
   * column carries only a non-unique partial index, so anything joining on it
   * must bound the fan-out the way `operations.py`'s consolidated arm does.
   */
  claude_code_session_id?: string | null;
  /**
   * Which AI CLI hosts this session — `"claude"`, `"codex"`, … Mirrors
   * `coord.sessions.provider` (Phase 6 of the session-restore redesign),
   * propagated from the runner's `TerminalSessionRecord.provider`. `null` when
   * the provider is unknown (legacy rows, plain shells before a CLI launches,
   * or a coord that predates the field).
   */
  provider: string | null;
  /**
   * `coord.sessions.session_status` — the WORK axis, ORTHOGONAL to
   * {@link SessionRow.state}. Vocabulary:
   * `working | blocked | stalled | waiting_human | finished`, with `finished`
   * terminal. A row can be `state=active, session_status=finished` (declared
   * done, not yet exited) or `state=closed` with no work status at all (died
   * mid-task).
   *
   * Optional AND nullable, and the two are the SAME claim — coord serializes
   * it with `skip_serializing_if = "Option::is_none"`, so an absent key means
   * *never reported* (or a coord deployed ahead of the migration), never "not
   * finished". `components/sessions/sessionConsoleStatus.ts`'s
   * `isSessionFinished` is the one place that reading is encoded.
   *
   * NOTE — the same key exists on `components/operations/types.ts`'s
   * `StalledSession` carrying stall CLASSIFICATION. Different type, different
   * meaning. Do not "unify" them.
   */
  session_status?: string | null;
}

/** Wire shape from `GET /api/v1/operations/sessions`. */
export interface SessionListResponse {
  count: number;
  scope: string;
  sessions: SessionRow[];
}

/**
 * One row from `coord.session_events`. Returned by the SSE replay step
 * and live-tail.
 */
export interface SessionEventRow {
  id: number;
  session_id: string;
  seq: number;
  event_kind: string;
  payload: Record<string, unknown>;
  occurred_at: string;
}

/**
 * One PTY output chunk — Phase 8 of
 * `2026-05-23-coord-native-sessions-phase-7-10.md`.
 *
 * Shared shape across the warm/cold history fetch
 * (`GET /sessions/:id/output`) and the live-tail `output_chunk` SSE
 * frames (`GET /sessions/:id/events`). Mirrors
 * `qontinui-coord/src/sessions.rs::OutputChunk`.
 *
 * `chunk_offset` is the runner-side monotonic byte counter for the
 * session — a stable FIFO key (`PRIMARY KEY (session_id, chunk_offset)`
 * coord-side) and the de-dupe key the dashboard uses to reconcile the
 * bootstrap history with the live tail. `payload_b64` decodes to raw
 * PTY bytes (already redacted runner-side when the session opted in).
 */
export interface OutputChunk {
  chunk_offset: number;
  payload_b64: string;
  /**
   * Which output stream the chunk belongs to — `"pty"` (terminal bytes)
   * or `"transcript"` (AI conversation JSONL). Plan
   * `2026-07-09-runner-session-history-cloud-sync` Phase 2 adds the
   * discriminator; absent/null on chunks from a pre-`stream` coord,
   * which are always PTY output.
   */
  stream?: OutputStream | string | null;
}

/**
 * Output stream selector for `GET /sessions/:id/output?stream=…` and the
 * `stream` field on output chunks. `pty` is the wire default.
 */
export type OutputStream = "pty" | "transcript";

/**
 * Normalize a chunk's `stream` field: chunks written before the `stream`
 * column existed (or by a coord that predates it) are PTY output.
 */
export function chunkStream(chunk: OutputChunk): OutputStream | string {
  return chunk.stream ?? "pty";
}

/**
 * Wire shape from `GET /api/v1/operations/sessions/:id/output`.
 * Matches the coord response envelope in
 * `qontinui-coord/src/sessions.rs::get_output`.
 */
export interface OutputHistoryResponse {
  session_id: string;
  tier: "warm" | "cold" | string;
  chunks: OutputChunk[];
  count: number;
}

/**
 * Live-tail `output_chunk` frame body, as published on the JetStream
 * session-output subject and surfaced via the `/events` SSE stream's
 * `event: live` frames. Carries the same `chunk_offset` + `payload_b64`
 * as a history `OutputChunk`, plus routing identifiers. NOT a
 * `SessionEventRow` (no `seq` / `occurred_at`) — output chunks live in
 * `coord.session_output`, not `coord.session_events`, so they never
 * appear in the events replay. See
 * `qontinui-coord/src/sessions.rs::post_output`.
 */
export interface OutputChunkFrame extends OutputChunk {
  event_kind: "output_chunk";
  session_id: string;
  tenant_id?: string;
  device_id?: string;
}

// ---- Restore capability (cross-machine resume) ---------------------------

/**
 * `restore_tier` vocabulary on a `restore-record` event payload — plan
 * `2026-07-09-runner-session-history-cloud-sync` Phase 4 (mirrors the
 * runner restore registry's capability tiers). `full` resumes the AI
 * conversation via the provider's authoritative session id;
 * `terminal_only` restores terminal + cwd + launch command but starts a
 * fresh conversation.
 */
export type RestoreTier = "full" | "terminal_only";

/**
 * Payload of a `coord.session_events` row with
 * `event_kind='restore-record'` — the runner's mirror of one
 * restore-registry record. All fields optional/defensive: the emitter is
 * shipping in parallel and older events may predate a field.
 */
export interface RestoreRecordPayload {
  provider?: string | null;
  authoritative_session_id?: string | null;
  cwd?: string | null;
  launch_command?: string | null;
  restore_tier?: RestoreTier | string | null;
  machine_id?: string | null;
  [key: string]: unknown;
}

/**
 * Wire shape from `GET /api/v1/operations/sessions/:id/restore-record`.
 * The backend reduces coord's events replay to the highest-seq
 * `restore-record` + `handoff_request` rows; either is null when the
 * session has none in the replay window.
 */
export interface SessionRestoreRecordResponse {
  session_id: string;
  restore_record: SessionEventRow | null;
  handoff_request: SessionEventRow | null;
}

/** How a registered repo's coord mirror stands (`mirror_status` in the backend). */
export type MirrorStatus =
  | "synced"
  | "drifting"
  | "stale"
  | "error"
  | "deleted"
  | "unknown";

/**
 * Why a repo is the caller tenant's: its registry entry carries the tenant, or
 * it carries none and the tenant owns the repo.
 */
export type OwnerSource = "registration" | "tenant_repos";

/** The part of coord's `mirror_state` bag the backend passes on. */
export interface MirrorState {
  drift?: boolean;
  error?: string | null;
  repo_deleted?: boolean;
  coord_main_sha?: string | null;
  github_main_sha?: string | null;
  github_fetched_at?: string | null;
  main_relation?: string | null;
  fetch_error?: string | null;
}

/**
 * A registered canonical repo from `GET /api/v1/operations/repos`.
 *
 * This interface is the wire contract: a backend test and
 * `registeredRepos.wire.test.ts` both read it as text, so keep each property on
 * its own line. `mirror_state` and `owner_source` admit any string because a
 * newer backend may send a value this build does not know.
 */
export interface RegisteredRepo {
  repo: string;
  mirror_state: MirrorStatus | (string & {});
  mirror: MirrorState | null;
  last_reconciled_at: string | null;
  created_at: string | null;
  owner_source: OwnerSource | (string & {});
}

/** Wire shape from `GET /api/v1/operations/repos`. */
export interface RegisteredReposResponse {
  repos: RegisteredRepo[];
}

/** Wire shape from `GET /api/v1/operations/tenants`. */
export interface TenantListResponse {
  /**
   * `roles` is the caller's roles IN THAT tenant (coord's per-tenant
   * `tenants[].roles`, never a union). Optional because a web backend that
   * predates plan `2026-09-17-tenant-rename` Phase C does not send it —
   * absent means UNKNOWN, and a control gated on it must stay hidden.
   */
  tenants: { id: string; slug: string; name: string; roles?: string[] }[];
  active_tenant_id: string;
}

/**
 * Body for `POST /api/v1/operations/tenants` — the user-typed Project name.
 *
 * Only the display name is sent: coord derives the slug and REJECTS a name
 * that does not slugify rather than mangling it, so nothing here may
 * pre-slugify the operator's input.
 */
export interface TenantCreateRequest {
  display_name: string;
}

/**
 * Success body from `POST /api/v1/operations/tenants` — coord's answer,
 * forwarded verbatim by the web proxy.
 */
export interface TenantCreateResponse {
  tenant_id: string;
  slug: string;
  display_name: string;
}

/**
 * Body for `PATCH /api/v1/operations/tenants/{tenant_id}` — a partial rename
 * (plan `2026-09-17-tenant-rename`). Send only the fields that CHANGED: an
 * absent field is left alone, and a display-name-only rename never pays
 * coord's slug validation. The slug is canonical-or-refused — coord never
 * slugifies it on the caller's behalf.
 */
export interface TenantRenameRequest {
  display_name?: string;
  slug?: string;
}

/** What the web backend did with the tenant's `<old-slug>-home` Cognito group
 *  after a slug change (D5). Never a delete. */
export type HomeGroupMigrationStatus =
  | "migrated"
  // Some members copied, then the backend's budget ran out — nothing
  // failed, the group is simply incomplete and `members_copied` says how far
  // it got.
  | "partial"
  | "requires_superuser"
  | "target_exists"
  /** Coord already maps `<new>-home`; creating it would grant those roles. */
  | "target_mapped"
  | "absent"
  | "failed";

export interface HomeGroupMigration {
  status: HomeGroupMigrationStatus;
  detail: string;
  old_group?: string;
  new_group?: string;
  members_copied?: number;
  /** True when this rename created `new_group` — including on `failed`, where
   *  a partially populated group now exists in the shared pool. */
  new_group_created?: boolean;
}

/**
 * Success body from `PATCH /api/v1/operations/tenants/{tenant_id}` — coord's
 * answer forwarded verbatim, plus `home_group_migration` whenever coord named a
 * `home_group_to_migrate` (i.e. on a slug change).
 */
export interface TenantRenameResponse {
  tenant_id: string;
  slug: string;
  display_name: string | null;
  /** Optional on the wire as far as this client is concerned: every reader
   *  treats its absence as "the previous slug is unknown". */
  previous?: { slug: string; display_name: string | null };
  changed: boolean;
  group_mappings_moved: number;
  home_group_to_migrate: string | null;
  home_group_migration?: HomeGroupMigration;
}

/** A single claim from `coord.claims`. */
export interface SessionClaim {
  id: string;
  kind: string;
  resource_key: string;
  machine_id: string;
  tenant_id?: string;
  acquired_at: string;
  expires_at: string | null;
  metadata?: Record<string, unknown>;
}

/** Wire shape from `GET /api/v1/operations/sessions/:id/claims`. */
export interface SessionClaimsResponse {
  claims: SessionClaim[];
  count: number;
}

/** A single agent_status row from `coord.agent_status`. */
export interface AgentStatus {
  id: string;
  device_id: string;
  tenant_id: string;
  status_text: string | null;
  blocked_on: string | null;
  intent_globs: string[] | null;
  correlation_topic: string | null;
  updated_at: string;
  expires_at: string | null;
}

/** Wire shape from `GET /api/v1/operations/sessions/:id/agent-status`. */
export interface AgentStatusResponse {
  agents: AgentStatus[];
  count: number;
}

/**
 * Lineage action kind — one row of the UNION ALL timeline coord builds
 * across `agent_worktrees` / `claims_audit` / `build_events` /
 * `merge_proposals`. This was mirrored from
 * `components/admin/agent-sessions/AgentSessionsDashboard.tsx`, which
 * `2026-08-26-sessions-console-consolidation` Phase 3 deleted; this is now
 * the only declaration.
 */
export type LineageActionKind =
  | "agent_worktree"
  | "claim_event"
  | "build_event"
  | "merge_proposal";

/** One row of the coord agent-session lineage timeline. */
export interface LineageAction {
  kind: LineageActionKind;
  handle: string;
  occurred_at: string | null;
}

/** Wire shape from `GET /api/v1/operations/sessions/:id/lineage`. */
export interface LineageResponse {
  session_id: string;
  actions: LineageAction[];
}

/**
 * Heartbeat-staleness buckets per plan §D13.
 *
 * - fresh:  last_heartbeat_at < 45s   → green
 * - stale:  45s ≤ ... < 180s          → yellow ("missed 3 hb")
 * - dead:   ≥ 180s                    → red    ("auto-close pending")
 *
 * `unknown` covers sessions with no heartbeat yet — usually
 * sub-second-old new rows.
 */
export type HeartbeatHealth = "fresh" | "stale" | "dead" | "unknown";

export function classifyHeartbeat(
  lastHeartbeatAt: string | null
): HeartbeatHealth {
  if (!lastHeartbeatAt) return "unknown";
  const ageMs = Date.now() - new Date(lastHeartbeatAt).getTime();
  if (Number.isNaN(ageMs) || ageMs < 0) return "fresh";
  if (ageMs < 45_000) return "fresh";
  if (ageMs < 180_000) return "stale";
  return "dead";
}
