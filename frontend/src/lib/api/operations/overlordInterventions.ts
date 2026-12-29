/**
 * The overlord intervention ledger and the operator's labels on it: the two
 * admin routes qontinui-web serves over coord's
 * `/coord/overlord/interventions` (`backend/app/api/v1/endpoints/overlord_labels.py`).
 *
 * Plan `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5: `/admin/coord/overlord` reads the ledger through the GET and labels
 * through the POST (the Phase 2b route the bare `/overlord/label` form also
 * uses). Both routes are gated on `require_coord_tenant_admin_target`, so
 * they are NOT under `OPERATIONS_BASE` (the tenant-member `/operations`
 * proxy). Each
 * URL is written inline in the function that fetches it, which is how the
 * route walker (`route-walker.test.ts`) reads it.
 *
 * A non-2xx rejects with `<METHOD> <url> failed: <status> - <body>`
 * (`readJson`). A 4xx carries coord's own detail. A 502/503/504 carries
 * `{error, message}`, and a POST that failed in transport adds
 * `write_may_have_landed`. `operationsErrorMessage` renders the message.
 *
 * The list body is returned UNPARSED (`unknown`): the page's `readLedgerPage`
 * is the one validator of the wire shape, so a coord that drifts reads as
 * UNKNOWN there rather than being cast here. The types below are the wire
 * contract that validator narrows to.
 */

import { httpClient } from "@/services/service-factory";
import { readJson } from "./base";

/** coord's stop classes. C, D and F survive only on legacy rows. */
export type StopClass = "A" | "B" | "C" | "D" | "E" | "F" | "U";

/** What the overlord did (live) or would have done (shadow). */
export type InterventionVerb =
  | "leave"
  | "nudge"
  | "handoff-prompt"
  | "gate-register-nudge"
  | "escalate"
  | "finish+close"
  | "spawn"
  | "redirect";

export type InterventionMode = "shadow" | "live";

/** The classes an operator label may carry. No `U`: the operator read the stop. */
export type OperatorClassLabel = "A" | "B" | "E";

/** `class` grades the stop's class; `false_finish` says an executed finish was wrong. */
export type LabelKind = "class" | "false_finish";

/** One `coord.overlord_interventions` row, as coord serves it. */
export interface OverlordInterventionRow {
  id: string;
  intervention_id: string;
  supersedes: string | null;
  session_id: string | null;
  claude_code_session_id: string | null;
  observed_at: string | null;
  recorded_at: string | null;
  stop_class: string | null;
  strike: number | null;
  /** Usually clause-id strings. */
  catalog_hits: unknown[];
  /** Free-form; `null` when coord sent something other than an object. */
  evidence: Record<string, unknown> | null;
  /** Always served; a row without it is not coord's shape. */
  verb: string;
  /** Always served; a row without it is not coord's shape. */
  mode: string;
  outcome: string | null;
  /** `A` | `B` | `E`, or a legacy `C` / `D` / `F`; `null` when unlabelled. */
  operator_label: string | null;
  /** `class` | `false_finish`; `null` when the row carries no label. */
  label_kind: string | null;
  label_source: string | null;
  recorded_by_user_id: string | null;
  recorded_by_agent_id: string | null;
  /** The typed executed flag; `null` on a pre-2b row (read `evidence.executed`). */
  executed: boolean | null;
  legacy_class: boolean | null;
  mapped_class: string | null;
  /**
   * `operator_label` in today's A/B/E vocabulary, mapped by coord: a legacy
   * `C` is `B`, a legacy `F` is `A`. `null` is UNKNOWN (a legacy `D`, or no
   * label): never guessed, and left out of every agreement count.
   */
  mapped_operator_label: string | null;
}

/** One chain: its NEWEST row flattened, plus the chain itself, oldest first. */
export interface OverlordInterventionEntry extends OverlordInterventionRow {
  /** The chain's rows oldest first, the newest included; at most 50. */
  history: OverlordInterventionRow[];
  history_len: number | null;
  history_truncated: boolean;
}

/** coord's `GET /coord/overlord/interventions` page. */
export interface OverlordInterventionsPage {
  interventions: OverlordInterventionEntry[];
  /** Chains whose NEWEST row matches the filters. */
  total_matching: number;
  /** More chains match than this page holds. */
  truncated: boolean;
  limit: number | null;
  offset: number | null;
}

/** The read's filters. Each applies to a chain's NEWEST row. */
export interface OverlordInterventionsQuery {
  session_id?: string;
  claude_code_session_id?: string;
  stop_class?: StopClass;
  verb?: InterventionVerb;
  mode?: InterventionMode;
  /** `true`: the newest row carries no label. */
  unlabelled?: boolean;
  /** coord's default is 50 and its cap 200. */
  limit?: number;
  offset?: number;
}

/**
 * The label POST's body. `class` requires `operator_label`; `false_finish`
 * takes `A` or `B` (the class the session should have had) or none, and
 * refuses `E`; `note` is accepted only with `false_finish`, at most 500
 * characters. `session_id` is the chain's coord session (the entry's own
 * `session_id`) and `claude_code_session_id` its Claude Code session: a hint
 * that narrows web's lookup of the chain's newest row, never forwarded to
 * coord. At most one is sent: `session_id` when the chain has one, else
 * `claude_code_session_id`. Coord sets `label_source` and
 * `recorded_by_user_id` itself, so neither is ever sent.
 */
export interface OverlordLabelBody {
  intervention_id: string;
  label_kind: LabelKind;
  operator_label?: OperatorClassLabel;
  note?: string;
  session_id?: string;
  claude_code_session_id?: string;
}

/** The query keys, in the order they are written into the URL. */
const QUERY_KEYS = [
  "session_id",
  "claude_code_session_id",
  "stop_class",
  "verb",
  "mode",
  "unlabelled",
  "limit",
  "offset",
] as const satisfies readonly (keyof OverlordInterventionsQuery)[];

/**
 * `GET /api/v1/admin/coord/overlord/interventions` — one page of chains,
 * newest observation first. `URLSearchParams` encodes `finish+close` as
 * `finish%2Bclose`, so the `+` is never read as a space.
 */
export async function listOverlordInterventions(
  query: OverlordInterventionsQuery
): Promise<unknown> {
  const params = new URLSearchParams();
  for (const key of QUERY_KEYS) {
    const value = query[key];
    if (value !== undefined) params.set(key, String(value));
  }
  const url = `/api/v1/admin/coord/overlord/interventions?${params.toString()}`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `POST /api/v1/admin/coord/overlord/labels` — append the operator's label to
 * an intervention's chain; resolves to coord's new row. With a `note`, the row
 * also carries `note_stored`, and on `false` `note_refused: {error, field}`:
 * coord refused the note's evidence, and the label landed without it. Not
 * idempotent: a retry appends a second row, so a transport failure is never
 * retried here.
 */
export async function postOverlordLabel(
  body: OverlordLabelBody
): Promise<unknown> {
  const url = "/api/v1/admin/coord/overlord/labels";
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<unknown>(res, `POST ${url}`);
}
