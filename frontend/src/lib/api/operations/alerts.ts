/**
 * `/operations/alerts` — the raw `coord.alerts` rows, narrowed by kind.
 *
 * Part of the typed `/operations` client (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`,
 * Phase 7 batch 9). Same conventions as `coordMembers.ts`: `httpClient.fetch`
 * on the RELATIVE `OPERATIONS_BASE`, the URL inline, and a non-2xx rejecting
 * with `GET <url> failed: <status> - <body>`.
 *
 * Handler: `get_coord_alerts` in
 * `backend/app/api/v1/endpoints/operations/__init__.py`, a raw pass-through of
 * coord's `/coord/alerts`. The read resolves `unknown`: two coord vintages
 * answer in two shapes (`{alerts: [...]}` and a bare list), and the caller
 * (`RedMainBanner`) owns telling them apart and the row type.
 */

import type { HttpOptions } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { OPERATIONS_BASE, readJson } from "./base";

/**
 * `GET /alerts?include_resolved=false&kind=…&kind=…` (handler
 * `get_coord_alerts`) — the unresolved alerts of the given
 * `coord.alerts.kind` values, in ONE read. `kind` is repeatable and OR-ed on
 * coord's side; a kind coord does not know is reported in `unknown_kinds`,
 * never rejected, so asking for a newer kind cannot cost an older one's rows.
 * A coord that predates the `kind` filter ignores it and answers the
 * unfiltered rollup, so the caller still filters. Polled, so the caller's
 * retry budget.
 */
export async function fetchOpenAlertsOfKinds(
  kinds: readonly [string, ...string[]],
  options: HttpOptions = {}
): Promise<unknown> {
  const kindParams = kinds
    .map((kind) => `&kind=${encodeURIComponent(kind)}`)
    .join("");
  const url = `${OPERATIONS_BASE}/alerts?include_resolved=false${kindParams}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}
