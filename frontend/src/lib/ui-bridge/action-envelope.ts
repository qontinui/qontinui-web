/**
 * How a UI Bridge element action's answer is read.
 *
 * A refused or failed action (a covered target, a missing element) still
 * answers HTTP 200, so the envelope says whether it happened. Only
 * `success: true` counts as done, and a `success: false` nested under `data`
 * is a failure too.
 */

interface ActionEnvelope {
  success?: unknown;
  code?: unknown;
  errorCode?: unknown;
  error?: unknown;
  message?: unknown;
  data?: unknown;
}

function asEnvelope(value: unknown): ActionEnvelope | null {
  return typeof value === "object" && value !== null ? value : null;
}

/** Why the action is not done, or null when the answer says it is. */
export function actionFailureReason(answer: unknown): string | null {
  const outer = asEnvelope(answer);
  const nested = asEnvelope(outer?.data);
  if (outer?.success === true && nested?.success !== false) return null;
  // The outer envelope names the reason unless it claims success itself or
  // carries none. An app route's own refusal puts its text in `message`.
  const sources = outer?.success === true ? [nested] : [outer, nested];
  const code = firstText(sources, "code", "errorCode");
  const text = firstText(sources, "error", "message");
  if (!code) return text ?? "the answer carries no success and no reason";
  if (!text) return code;
  // The runner's refusals already open their `error` with the code.
  return text.startsWith(`${code}: `) ? text : `${code}: ${text}`;
}

/**
 * The reason when an answer says `success: false`, outright or under `data`,
 * else null. For a call whose answer need not carry `success` at all, such as
 * a navigation or a discovery.
 */
export function explicitRefusalReason(answer: unknown): string | null {
  const outer = asEnvelope(answer);
  const refused =
    outer?.success === false || asEnvelope(outer?.data)?.success === false;
  return refused ? actionFailureReason(answer) : null;
}

function firstText(
  sources: (ActionEnvelope | null)[],
  ...keys: (keyof ActionEnvelope)[]
): string | undefined {
  for (const source of sources) {
    for (const key of keys) {
      const value = source?.[key];
      if (typeof value === "string" && value !== "") return value;
    }
  }
  return undefined;
}
