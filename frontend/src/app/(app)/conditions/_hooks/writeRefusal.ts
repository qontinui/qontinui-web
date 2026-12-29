/**
 * What a refused condition write says to the user (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14, step 8).
 *
 * Coord refuses two kinds of write that are answers, not faults:
 * - `403` from its role layer, `{"error":"insufficient role","required":…,"held":[…]}`
 *   (`rbac::require_role`), or from the web backend's tenant gate
 *   (`detail: "tenant_not_resolved"`);
 * - `409 group_is_ingested`, `{"error":"group_is_ingested","detail":…}`: the
 *   group's checks are its source's definitions.
 *
 * Either is shown as its reason, in text, never as a generic "Failed to …".
 * The body is unwrapped the way `runFailure.ts` unwraps it: coord's object may
 * be the body itself or a JSON string inside the envelope's `message` /
 * `detail`.
 */

import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** The objects a refusal body may carry its reason in, outermost first. */
function candidates(body: string): Record<string, unknown>[] {
  const outer = asRecord(parseJson(body));
  if (!outer) return [];
  const out = [outer];
  for (const key of ["message", "detail"] as const) {
    const inner = outer[key];
    const rec =
      typeof inner === "string" ? asRecord(parseJson(inner)) : asRecord(inner);
    if (rec) out.push(rec);
  }
  return out;
}

/** The innermost object's own words for why it refused. */
function reasonOf(body: string | null): string | null {
  if (body === null) return null;
  const found = candidates(body);
  const innermost = found[found.length - 1];
  // A body that is not JSON (an HTML page from a proxy in front of coord) is
  // not a reason anyone wrote for this refusal.
  if (!innermost) return null;
  const error = str(innermost.error);
  const required = innermost.required;
  const requiredText = Array.isArray(required)
    ? required.filter((r) => typeof r === "string").join(" or ")
    : str(required);
  if (error === "insufficient role") {
    return requiredText
      ? `your role does not allow this (it needs ${requiredText})`
      : "your role does not allow this";
  }
  // `detail` may be the envelope's own string; prefer it only when it is
  // words, not the JSON the candidates above already unwrapped.
  const detail = str(innermost.detail);
  const detailIsJson = detail !== null && asRecord(parseJson(detail)) !== null;
  return (
    (detailIsJson ? null : detail) ??
    str(innermost.hint) ??
    str(innermost.message) ??
    error
  );
}

/**
 * The toast text for a failed condition write: a 403 or a 409 names its
 * reason; anything else is the error's own message, else `fallback`.
 */
export function describeWriteFailure(err: unknown, fallback: string): string {
  const status = httpStatusOf(err);
  if (status === 403) {
    const reason = reasonOf(httpBodyOf(err));
    return reason
      ? `Not allowed: ${reason}.`
      : "Not allowed: the server refused this change without saying why.";
  }
  if (status === 409) {
    const body = httpBodyOf(err);
    const isIngested =
      body !== null &&
      candidates(body).some((c) => c.error === "group_is_ingested");
    const reason = reasonOf(body);
    if (isIngested) {
      return reason
        ? `Read-only: ${reason}.`
        : "Read-only: this group's checks come from its registered source.";
    }
    if (reason) return `${fallback}: ${reason}`;
  }
  return err instanceof Error ? err.message : fallback;
}
