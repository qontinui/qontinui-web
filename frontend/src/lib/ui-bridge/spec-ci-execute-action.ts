/**
 * The element action behind Spec CI's `executeAction`.
 *
 * It goes through the bridge's HTTP control surface on the same origin, which
 * relays it to the registered element in the relay's primary tab. That is this
 * one: the harness waits until the relay names this tab as its primary
 * (tests/spec-ci/relay-consent.ts).
 *
 * An action the page refuses or fails still answers HTTP 200: the relay reports
 * it as `success: false`, with a `code` (such as `UB-ELEM-BLOCKED` for a covered
 * target) and an `error`. So the envelope decides, not the status alone; how it
 * is read is `./action-envelope`.
 */

import { actionFailureReason } from "./action-envelope";

/** The response's JSON body, or null when it has none. */
async function readBody(resp: Response): Promise<unknown> {
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

/** Run one action on one element; throws unless the page reports it done. */
export async function executeSpecCiAction(
  elementId: string,
  action: string,
  params?: Record<string, unknown>
): Promise<void> {
  const url = `/api/ui-bridge/control/element/${encodeURIComponent(elementId)}/action`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params ? { action, params } : { action }),
    credentials: "include",
  });
  const failure = actionFailureReason(await readBody(resp));
  if (resp.ok && failure === null) return;

  throw new Error(
    `executeAction HTTP ${resp.status} (element=${elementId} action=${action}): ${
      failure ?? "the status is not a success"
    }`
  );
}
