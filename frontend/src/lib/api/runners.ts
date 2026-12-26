/**
 * Devices API — wraps the unified `/api/v1/devices` endpoint surface.
 *
 * Backed by the canonical `Device` entity (single source of truth, see
 * `qontinui-schemas/rust/src/device.rs`). Replaces the legacy
 * `runner_connections` and split `ServerRunner`/`RunnerConnection` shapes.
 * The TS surface still typed against the existing `Runner` type alias from
 * `@qontinui/shared-types@0.3.0`; Phase 7 publishes the renamed `Device`
 * type and consumers retype in that PR.
 */

import type { Runner } from "@qontinui/shared-types";
import { httpClient } from "@/services/service-factory";
import { ApiConfig } from "@/services/api-config";
import { deviceApiErrorMessage } from "@/lib/api/device-error";
import type { DispatchPayload, DispatchResult } from "@/types/runner";

const API = `${ApiConfig.API_BASE_URL}/api/v1`;

async function handleResponse<T>(
  response: Response,
  fallback: string
): Promise<T> {
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => ({}));
    throw new Error(deviceApiErrorMessage(body, fallback));
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json();
}

/**
 * List runners owned by the current user. Optionally filter by derived
 * status (comma-separated list, e.g. `"healthy,degraded"`).
 */
export async function listRunners(status?: string): Promise<Runner[]> {
  const url = status
    ? `${API}/devices?status=${encodeURIComponent(status)}`
    : `${API}/devices`;
  const response = await httpClient.fetch(url);
  return handleResponse<Runner[]>(response, "Failed to list runners");
}

/** Get details for a single runner by UUID. */
export async function getRunner(runnerId: string): Promise<Runner> {
  const response = await httpClient.fetch(`${API}/devices/${runnerId}`);
  return handleResponse<Runner>(response, "Failed to load runner");
}

/** Deregister a runner. Closes its WebSocket and removes it from the fleet. */
export async function deleteRunner(runnerId: string): Promise<void> {
  const response = await httpClient.fetch(`${API}/devices/${runnerId}`, {
    method: "DELETE",
  });
  await handleResponse<void>(response, "Failed to deregister runner");
}

/**
 * Dispatch a workflow to a specific runner. The runner must be
 * WebSocket-connected — returns 503 otherwise.
 */
export async function dispatchToRunner(
  runnerId: string,
  body: DispatchPayload
): Promise<DispatchResult> {
  const response = await httpClient.fetch(
    `${API}/devices/${runnerId}/dispatch`,
    {
      method: "POST",
      body: JSON.stringify(body),
    }
  );
  return handleResponse<DispatchResult>(
    response,
    "Failed to dispatch workflow"
  );
}
