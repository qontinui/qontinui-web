/**
 * The overlord's intervention ledger and the operator's verdicts in it: the two
 * routes qontinui-web serves over coord's `/coord/overlord/interventions`
 * (`backend/app/api/v1/endpoints/overlord_labels.py`). `/admin/coord/overlord`
 * reads the full record of one session through the GET, which is open to every
 * member of the project, and answers "Right" and "Wrong" through the POST, which is
 * for administrators.
 *
 * Each URL is written inline in the function that fetches it, which is how the route
 * walker (`route-walker.test.ts`) reads it.
 *
 * A non-2xx rejects with `<METHOD> <url> failed: <status> - <body>`
 * (`readJson`). A 4xx carries coord's own detail. A 502/503/504 carries
 * `{error, message}`, and a POST that failed in transport adds
 * `write_may_have_landed`.
 *
 * Both answers are returned UNPARSED (`unknown`): `decisionRecord.ts` and
 * `verdictWrite.ts` beside the page are the readers of their shape, so a coord
 * that drifts reads as "not known" there rather than being cast here.
 */

import { pinned, type TenantPin } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { readJson } from "./base";

/** The answers a verdict may name. No `U`: the operator could read the session. */
export type OperatorClassLabel = "A" | "B" | "E";

/** `class` names the right answer; `false_finish` says an executed finish was wrong. */
export type LabelKind = "class" | "false_finish";

/** The looks at one session, by either of its two ids. */
export interface OverlordInterventionsQuery {
  session_id?: string;
  claude_code_session_id?: string;
  /** coord's default is 50 and its cap 200. */
  limit?: number;
}

/**
 * The label POST's body. `class` requires `operator_label`; `false_finish`
 * takes `A` or `B` (the answer the session should have had) or none, and
 * refuses `E`. `note` holds the operator's words, at most 2,000 characters.
 * `session_id` and `claude_code_session_id` are a hint that narrows web's
 * lookup of the decision's newest row, never forwarded to coord; at most one is
 * sent. Coord sets `label_source` and `recorded_by_user_id` itself, so neither
 * is ever sent.
 */
export interface OverlordLabelBody {
  intervention_id: string;
  label_kind: LabelKind;
  operator_label?: OperatorClassLabel;
  note?: string;
  session_id?: string;
  claude_code_session_id?: string;
  /**
   * The verdict on the page when the person answered; null for none. Another one
   * that was given meanwhile is not replaced then.
   */
  seen_verdict?: {
    false_finish: boolean;
    right_answer: OperatorClassLabel | null;
    comment: string | null;
  } | null;
  /** Why the overlord's own answer is stored without agreeing with it. */
  meaning?: "settled" | "taken_back";
}

/** The query keys, in the order they are written into the URL. */
const QUERY_KEYS = [
  "session_id",
  "claude_code_session_id",
  "limit",
] as const satisfies readonly (keyof OverlordInterventionsQuery)[];

/**
 * `GET /api/v1/admin/coord/overlord/interventions` — the decisions about a
 * session, newest observation first. Each is its newest row flattened, with the
 * rows before it under `history`, oldest first.
 */
export async function listOverlordInterventions(
  query: OverlordInterventionsQuery,
  pin?: TenantPin
): Promise<unknown> {
  const params = new URLSearchParams();
  for (const key of QUERY_KEYS) {
    const value = query[key];
    if (value !== undefined) params.set(key, String(value));
  }
  const url = `/api/v1/admin/coord/overlord/interventions?${params.toString()}`;
  const res = await httpClient.fetch(url, {
    method: "GET",
    idempotent: true,
    ...pinned(pin),
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `POST /api/v1/admin/coord/overlord/labels` — append the operator's verdict to
 * a decision; resolves to coord's new row. With a `note`, the row also carries
 * `note_stored`, and on `false` `note_refused: {error, field}`: coord refused the
 * words, and the verdict landed without them. Not idempotent: a retry appends a
 * second row, so a transport failure is never retried here.
 */
export async function postOverlordLabel(
  body: OverlordLabelBody,
  pin?: TenantPin
): Promise<unknown> {
  const url = "/api/v1/admin/coord/overlord/labels";
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
    ...pinned(pin),
  });
  return readJson<unknown>(res, `POST ${url}`);
}
