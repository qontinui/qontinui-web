/**
 * `/operations/gates/*` — the coord gate proxies: the gate list, and the
 * operator verbs on one gate (approve, reject, reopen, mute, unmute, snooze,
 * force-clear, continuation-cancel, change audience).
 *
 * Part of the typed `/operations` client (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`,
 * D5, Phase 7 batch 1). These replace the `gate*Url` builders that lived in
 * `components/operations/utils.ts` until this batch deleted them (their
 * caller was `admin/coord/gates/_components/GateActions.tsx`) and the bare
 * `fetch` gate calls of
 * `components/admin/agent-claims/AgentClaimsDashboard.tsx`. Every
 * function calls `httpClient.fetch` on the RELATIVE `OPERATIONS_BASE` (D6)
 * with its URL inline and states its retry policy; a non-2xx rejects through
 * `readJson` with `<METHOD> <url> failed: <status> - <body>`, which a caller
 * reads back with `httpStatusOf` / `httpBodyOf`.
 *
 * The writes resolve `null` for a 2xx whose body does not parse: no caller
 * reads coord's answer (they refetch the list instead — coord is the source
 * of truth), and the 2xx is the fact that the verb landed.
 *
 * **Retry.** Every write is `idempotent: false`, which is what these POST /
 * PATCH calls already were by method: a 5xx is never re-sent. Several are
 * not free to repeat — approve and force-clear fire an armed continuation,
 * reopen clones the gate into a new one — and the rest are kept on the same
 * footing rather than widened, because this move is not the change that
 * re-decides them. A 429 (nothing committed) still retries.
 *
 * Handlers mirrored (`backend/app/api/v1/endpoints/operations/__init__.py`):
 * `get_gates_list`, `approve_gate`, `reject_gate`, `reopen_gate`, `mute_gate`, `unmute_gate`, `snooze_gate`, `force_clear_gate`,
 * `continuation_cancel_gate` and `set_gate_audience`. None declares a
 * `response_model`.
 */

import type { HttpOptions } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { OPERATIONS_BASE, readJson } from "./base";

/** One gate row of `GET /gates/list` — coord's `/coord/gates` row, raw. */
export interface GateListEntry {
  gate_id: string;
  claim_kind: string | null;
  resource_key: string | null;
  plan_id: string | null;
  phase_name: string | null;
  predicate: Record<string, unknown>;
  verdict: "open" | "cleared" | "failed";
  verdict_reason: string | null;
  registered_by: string | null;
  created_at: string;
  evaluated_at: string | null;
  cleared_at: string | null;
  /** Who may clear it: "operator" or "agent". */
  clearance_audience?: string | null;
  /** Coord does not check a muted gate. */
  muted?: boolean;
  snoozed_until?: string | null;
  /** Put away by retention, some time after it ended. */
  archived_at?: string | null;
  work_unit_id?: string | null;
  work_unit_slug?: string | null;
  /** What follows when it clears, and how far that got. */
  continuation_will_dispatch?: boolean | null;
  continuation_action?: string | null;
  continuation_spawn?: unknown;
  continuation_state?: string | null;
  continuation_dispatched_at?: string | null;
  continuation_consumed_at?: string | null;
  continuation_consumed_outcome?: string | null;
  continuation_deferred_reason?: string | null;
  continuation_deferred_at?: string | null;
  continuation_deferred_count?: number | null;
  continuation_expired_reason?: string | null;
  /** The open gates a cleared one still waits for before its session starts. */
  dispatch_held_by?: string[] | null;
  /** The gates it came from, and the one that took its place. */
  lineage?: { direction: string; replacement_gate_id?: string | null }[] | null;
}

/**
 * `GET /gates/list` — `get_gates_list`, a raw passthrough of coord's
 * `/coord/gates`: a bare array, or `{gates: [...]}` with the bound fields.
 * Both are accepted because no build pins which one this coord answers.
 *
 * The bound fields say how much of the matching set `gates` is: `shown` rows
 * (`count` is the older name), out of `total` when coord counted it exactly
 * (`null` otherwise), and whether more matched than were returned
 * (`truncated`). Every one may be absent on an older coord.
 */
export type GatesListResponse =
  | GateListEntry[]
  | {
      gates?: GateListEntry[];
      count?: number | null;
      shown?: number | null;
      total?: number | null;
      truncated?: boolean | null;
    };

/** The filters `GET /gates/list` forwards to coord. */
export interface GatesListQuery {
  verdict?: string;
  claimKind?: string;
  resourceKey?: string;
  limit?: number;
  offset?: number;
  /** Only the gates of this plan, by its name. */
  workUnitSlug?: string;
  /** Also those that retention has put away. */
  includeArchived?: boolean;
}

/**
 * A `/gates/list` answer read once: its rows, how many it holds (`shown`),
 * the exact matching total when coord sent one (else `null`), and whether
 * more matched than were returned (`null` when the answer does not say — a
 * bare array, or an envelope without `truncated`).
 */
export interface GatesListEnvelope {
  rows: GateListEntry[];
  shown: number;
  total: number | null;
  truncated: boolean | null;
}

export function gatesListEnvelope(body: GatesListResponse): GatesListEnvelope {
  if (Array.isArray(body))
    return { rows: body, shown: body.length, total: null, truncated: null };
  const rows = Array.isArray(body.gates) ? body.gates : [];
  const shown =
    typeof body.shown === "number"
      ? body.shown
      : typeof body.count === "number"
        ? body.count
        : rows.length;
  return {
    rows,
    shown,
    total: typeof body.total === "number" ? body.total : null,
    truncated: typeof body.truncated === "boolean" ? body.truncated : null,
  };
}

/** Who an `operator_approval` gate's clearance is addressed to. */
export type GateAudience = "operator" | "agent";

/** Body of `POST /gates/{gate_id}/continuation-cancel`. */
export interface GateContinuationCancelBody {
  cancelled_by: string;
  reason: string;
}

/**
 * `GET /gates/list` — the active tenant's gates; with no `query`, coord's
 * default page (the newest 100 of any verdict).
 */
export async function fetchGatesList(
  options: HttpOptions = {},
  query: GatesListQuery = {}
): Promise<GatesListResponse> {
  const params = new URLSearchParams();
  if (query.verdict !== undefined) params.set("verdict", query.verdict);
  if (query.claimKind !== undefined) params.set("claim_kind", query.claimKind);
  if (query.resourceKey !== undefined)
    params.set("resource_key", query.resourceKey);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.offset !== undefined) params.set("offset", String(query.offset));
  if (query.workUnitSlug !== undefined)
    params.set("work_unit_slug", query.workUnitSlug);
  if (query.includeArchived !== undefined)
    params.set("include_archived", String(query.includeArchived));
  const qs = params.toString();
  const url = `${OPERATIONS_BASE}/gates/list${qs ? `?${qs}` : ""}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<GatesListResponse>(res, `GET ${url}`);
}

/** `POST /gates/{gate_id}/approve` — clear an open `operator_approval` gate. */
export async function approveGate(gateId: string): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/approve`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({}),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/**
 * `POST /gates/{gate_id}/reject` — mark an open `operator_approval` gate
 * failed. `body.reason` is optional and travels in the JSON body, which
 * `reject_gate` reads (its `GateRejectRequest`) and forwards to coord when
 * non-empty; an empty body `{}` rejects without a reason.
 */
export async function rejectGate(
  gateId: string,
  body: { reason?: string } = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/reject`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/** `POST /gates/{gate_id}/reopen` — clone a cleared/failed gate into a new open one. */
export async function reopenGate(gateId: string): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/reopen`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({}),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/** `POST /gates/{gate_id}/mute` — the reversible quiet toggle, on. */
export async function muteGate(gateId: string): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/mute`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({}),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/** `POST /gates/{gate_id}/unmute` — the reversible quiet toggle, off. */
export async function unmuteGate(gateId: string): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/unmute`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({}),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/** `POST /gates/{gate_id}/snooze` — quiet the gate until `until` (RFC 3339). */
export async function snoozeGate(
  gateId: string,
  until: string
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/snooze`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({ until }),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/**
 * `POST /gates/{gate_id}/force-clear` — clear a gate regardless of its
 * predicate (DESTRUCTIVE). `reason` is required by coord.
 */
export async function forceClearGate(
  gateId: string,
  reason: string
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/force-clear`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify({ reason }),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/**
 * `POST /gates/{gate_id}/continuation-cancel` — cancel the gate's armed or
 * dispatched continuation so clearing it no longer spawns the follow-up.
 */
export async function cancelGateContinuation(
  gateId: string,
  body: GateContinuationCancelBody
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/continuation-cancel`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`, { unparseable: "null" });
}

/** `PATCH /gates/{gate_id}/audience` — re-classify the gate's clearance audience. */
export async function setGateAudience(
  gateId: string,
  audience: GateAudience
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/gates/${encodeURIComponent(gateId)}/audience`;
  const res = await httpClient.fetch(url, {
    method: "PATCH",
    body: JSON.stringify({ audience }),
    idempotent: false,
  });
  return readJson<unknown>(res, `PATCH ${url}`, { unparseable: "null" });
}

/**
 * Body of `POST /gates/decision` — `DecisionGateRequest`. There is no
 * `gate_class` here on purpose: the backend fixes it (coord would otherwise
 * derive `security-surface`, which the project Overview hides).
 */
export interface DecisionGateBody {
  work_unit_slug: string;
  phase_name: string;
  prompt: string;
  clearance_audience: GateAudience;
}

/**
 * Response of `POST /gates/decision` (backend `NotifyWhenGreenResponse`).
 *
 * A 200 is not "armed": coord evaluates the predicate once at registration and
 * reports it as `initial_verdict`, and only `open` is a gate waiting for a
 * decision. `null` / absent means coord reported no verdict (UNKNOWN, never
 * defaulted to `open`). `warnings` carries coord's advisory notes verbatim,
 * including the one saying a requested class was not stored.
 */
export interface DecisionGateOutcome {
  gate_id: string;
  warnings?: string[];
  initial_verdict?: string | null;
  initial_verdict_reason?: string | null;
}

/** `POST /gates/decision` — register an `operator_approval` gate on a work unit's phase. */
export async function registerDecisionGate(
  body: DecisionGateBody
): Promise<DecisionGateOutcome> {
  const url = `${OPERATIONS_BASE}/gates/decision`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<DecisionGateOutcome>(res, `POST ${url}`);
}
