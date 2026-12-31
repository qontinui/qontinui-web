/**
 * Workflow Dispatch API
 *
 * Dispatches a workflow to a specific runner. Backed by the unified
 * `POST /api/v1/devices/{runner_id}/dispatch` endpoint (Phase 2 of the
 * unified-runner architecture). Returns the `run_id` so the caller
 * can follow along in the run detail view.
 */

import type { DispatchRequest } from "@/types/server-runner";
import type { DispatchResult } from "@/types/runner";
import { deviceApiErrorMessage } from "@/lib/api/device-error";
import { inActiveTenant } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { ApiConfig } from "@/services/api-config";

/** Thrown when the dispatch backend returns a known error status. */
export class DispatchError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
    this.name = "DispatchError";
  }
}

/**
 * POST a workflow to a runner via the unified dispatch endpoint.
 *
 * @param runnerId UUID of the target runner. Pass an explicit ID; the
 *   backend no longer supports `target=auto` at the dispatch endpoint —
 *   callers should pick a healthy runner client-side and dispatch to its
 *   ID directly.
 *
 * Error status semantics:
 *   - 404: workflow or runner not found / not owned
 *   - 503: coord does not confirm the runner for this work (drained, offline,
 *     a role that takes none, or coord could not be asked), or it is not
 *     WebSocket-connected. The message says which.
 *   - 502 / 504: coord could not be asked who owns the runner; nothing was
 *     sent. This says nothing about the runner.
 */
export async function dispatchWorkflow(
  runnerId: string,
  data: DispatchRequest
): Promise<DispatchResult> {
  const response = await httpClient.fetch(
    `${ApiConfig.API_BASE_URL}/api/v1/devices/${runnerId}/dispatch`,
    {
      method: "POST",
      body: JSON.stringify(data),
      ...inActiveTenant(),
    }
  );

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => ({}));
    throw new DispatchError(
      deviceApiErrorMessage(body, "Failed to dispatch workflow"),
      response.status
    );
  }

  return response.json();
}
