/**
 * The element action behind Spec CI's `executeAction`.
 *
 * It goes through the bridge's HTTP control surface on the same origin, which
 * relays it to the registered element in the relay's primary tab. Only
 * signed-in specs have transitions today, and they share one page, so that is
 * this one.
 *
 * An action the page refuses or fails still answers HTTP 200: the relay reports
 * it as `success: false`, with a `code` (such as `UB-ELEM-BLOCKED` for a covered
 * target) and an `error`. So the envelope decides, not the status alone. Only
 * `success: true` counts as done. This app's own route refusals carry their
 * text in `message` instead of `error`.
 */

interface ActionEnvelope {
  success?: unknown;
  code?: unknown;
  error?: unknown;
  message?: unknown;
}

/** The response's JSON object, or null when its body is not one. */
async function readEnvelope(resp: Response): Promise<ActionEnvelope | null> {
  try {
    const body: unknown = await resp.json();
    return typeof body === "object" && body !== null ? body : null;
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
  const envelope = await readEnvelope(resp);
  if (resp.ok && envelope?.success === true) return;

  const reason = [envelope?.code, envelope?.error ?? envelope?.message]
    .filter((part) => typeof part === "string" && part !== "")
    .join(": ");
  throw new Error(
    `executeAction HTTP ${resp.status} (element=${elementId} action=${action}): ${
      reason || "the answer carries no success and no reason"
    }`
  );
}
