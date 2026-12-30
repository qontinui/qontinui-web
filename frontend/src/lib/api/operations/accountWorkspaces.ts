/**
 * `/operations/coord/me/tenant-consents` — which workspaces may use the
 * signed-in user's own computers.
 *
 * Plan `2026-11-07-pair-a-runner-once-to-the-account-and-reach-every-tenant`
 * Phase 3. The backend proxy (`account_workspaces.py`) acts as the caller and
 * nobody else: no function here takes a user.
 *
 * A read that fails, or answers something other than the documented shape,
 * REJECTS. Nothing here turns "we do not know" into an empty list.
 */

import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { httpClient } from "@/services/service-factory";
import { OPERATIONS_BASE, readJson } from "./base";

/** One of the caller's computers, as it stands in one workspace. */
export interface AccountWorkspaceDevice {
  device_id: string;
  name: string;
  /** Signed in to the caller's account now; one that once was stays listed. */
  paired: boolean;
  bound: boolean;
  /** The workspace can reach it: bound, or homed there and not cut off. */
  connected: boolean;
  unbound_reason:
    | "operator_unbind"
    | "owner_declined"
    | "owner_withdrew"
    | (string & {})
    | null;
  /** The caller's choice allows this computer to connect. */
  bindable: boolean;
  /** The computer's own switch for connecting without being asked. */
  autobind: "account" | "off" | (string & {});
}

export type AccountWorkspaceState =
  | "live"
  | "awaiting_acceptance"
  | "withdrawn"
  | "lapsed"
  | "membership_start_unknown"
  /** No longer a member; listed until withdrawn with nothing connected. */
  | "membership_ended"
  | (string & {});

export interface AccountWorkspace {
  tenant_id: string;
  slug: string;
  display_name: string | null;
  state: AccountWorkspaceState;
  accepted_at: string | null;
  accepted_via: string | null;
  withdrawn_at: string | null;
  devices: AccountWorkspaceDevice[];
}

export interface AccountWorkspaceWrite {
  tenant_id: string;
  state: AccountWorkspaceState;
  accepted_at: string | null;
  accepted_via: string | null;
  withdrawn_at: string | null;
  /** Withdraw: the computers this call disconnected. */
  unbound_device_ids: string[];
  /** Withdraw: computers still listed there, having no other workspace. */
  still_home_device_ids: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isDevice(value: unknown): value is AccountWorkspaceDevice {
  return (
    isRecord(value) &&
    typeof value.device_id === "string" &&
    typeof value.name === "string" &&
    typeof value.paired === "boolean" &&
    typeof value.bound === "boolean" &&
    typeof value.connected === "boolean" &&
    (value.unbound_reason === null ||
      typeof value.unbound_reason === "string") &&
    typeof value.bindable === "boolean" &&
    typeof value.autobind === "string"
  );
}

function isWorkspace(value: unknown): value is AccountWorkspace {
  return (
    isRecord(value) &&
    typeof value.tenant_id === "string" &&
    typeof value.slug === "string" &&
    (value.display_name === null || typeof value.display_name === "string") &&
    typeof value.state === "string" &&
    isTextOrNull(value.accepted_at) &&
    isTextOrNull(value.withdrawn_at) &&
    Array.isArray(value.devices) &&
    value.devices.every(isDevice)
  );
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

/** `GET /coord/me/tenant-consents` */
export async function fetchAccountWorkspaces(): Promise<AccountWorkspace[]> {
  const url = `${OPERATIONS_BASE}/coord/me/tenant-consents`;
  // One retry, not the default chain: the reader waits on this, and the page
  // has its own "Try again".
  const res = await httpClient.fetch(url, { maxRetries: 1 });
  const body = await readJson<unknown>(res, `GET ${url}`);
  if (
    !isRecord(body) ||
    !Array.isArray(body.tenants) ||
    !body.tenants.every(isWorkspace)
  ) {
    throw new Error("malformed account workspaces payload");
  }
  return body.tenants;
}

/**
 * `PUT /coord/me/tenant-consents/{tenant_id}` — `true` lets the workspace use
 * all of the caller's computers, `false` stops it.
 *
 * Sent once: `maxRetries: 0` and `idempotent: false` stop every 429 and 5xx
 * re-issue. A repeated withdraw would find nothing left to disconnect and
 * report an empty list. The one replay left is after a 401 token refresh, and
 * a 401 always means nothing was written.
 */
export async function setAccountWorkspaceUse(
  tenantId: string,
  accepted: boolean
): Promise<AccountWorkspaceWrite> {
  const url = `${OPERATIONS_BASE}/coord/me/tenant-consents/${encodeURIComponent(tenantId)}`;
  const res = await httpClient.fetch(url, {
    method: "PUT",
    body: JSON.stringify({ accepted }),
    idempotent: false,
    maxRetries: 0,
  });
  const body = await readJson<unknown>(res, `PUT ${url}`);
  if (
    !isRecord(body) ||
    body.tenant_id !== tenantId ||
    typeof body.state !== "string" ||
    !isIdList(body.unbound_device_ids) ||
    !isIdList(body.still_home_device_ids) ||
    (accepted && body.state !== "live")
  ) {
    throw new Error("malformed account workspace write payload");
  }
  return body as unknown as AccountWorkspaceWrite;
}

/** The typed code (`error`) of a rejected call, or `null` when it has none. */
export function accountWorkspacesErrorCode(err: unknown): string | null {
  return errorField(err, "error");
}

function errorField(err: unknown, field: string): string | null {
  const text = httpBodyOf(err);
  if (text === null) return null;
  try {
    const body: unknown = JSON.parse(text);
    const value = isRecord(body) ? body[field] : null;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Whether a rejected write certainly changed nothing.
 *
 * `false` is UNKNOWN, not "it was saved": no answer arrived, or one that does
 * not say. Certain are a refusal (4xx, but not 408: a timeout in between), the
 * backend's own `outcome: not_applied`, and the service's typed
 * `account_consent_unavailable`, which it answers only before it saves. When the
 * saving itself fails it answers `account_consent_outcome_unknown` instead.
 */
export function wroteNothing(err: unknown): boolean {
  const status = httpStatusOf(err);
  if (status === null) return false;
  const outcome = errorField(err, "outcome");
  if (outcome !== null) return outcome === "not_applied";
  if (status >= 400 && status < 500) return status !== 408;
  return errorField(err, "error") === "account_consent_unavailable";
}
