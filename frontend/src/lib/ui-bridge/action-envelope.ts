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
  // The outer envelope names the reason unless it claims success itself.
  const failed = outer?.success === true ? nested : outer;

  // An app route's own refusal carries its text in `message`, not `error`.
  const reason = [
    failed?.code ?? failed?.errorCode,
    failed?.error ?? failed?.message,
  ]
    .filter((part) => typeof part === "string" && part !== "")
    .join(": ");
  return reason || "the answer carries no success and no reason";
}
