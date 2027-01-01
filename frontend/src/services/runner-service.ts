import type { Runner } from "@qontinui/shared-types";
import type {
  DeviceConnection,
  DeviceConnectionFilters,
  DeviceConnectionHistory,
  DispatchPayload,
  DispatchResult,
  RegisteredDevice,
} from "@/types/runner";
import { HttpClient } from "./http-client";
import { deviceApiErrorMessage } from "@/lib/api/device-error";

/**
 * A device row as it arrives off the wire. The web's own fields may be absent
 * (a web backend that predates them) as well as `null`.
 */
type DeviceRow = Runner &
  Partial<
    Pick<RegisteredDevice, "tenant_bindings" | "last_primary_connection">
  >;

/**
 * Normalize a wire row into a {@link RegisteredDevice}: an absent or
 * non-array `tenant_bindings` is UNKNOWN (`null`), never an empty set, and an
 * absent `last_primary_connection` is `null`.
 */
function toRegisteredDevice(row: DeviceRow): RegisteredDevice {
  return {
    ...row,
    tenant_bindings: Array.isArray(row.tenant_bindings)
      ? row.tenant_bindings
      : null,
    last_primary_connection: row.last_primary_connection ?? null,
  };
}

/**
 * Check a session-history body before anything renders it. A body of another
 * shape is an error naming what was missing, so the tab shows its own error
 * state rather than throwing mid-render.
 */
function parseConnectionHistory(body: unknown): DeviceConnectionHistory {
  const { connections, total } = (body ?? {}) as Record<string, unknown>;
  const rowsAreObjects =
    Array.isArray(connections) &&
    connections.every((row) => typeof row === "object" && row !== null);
  const missing = [
    ...(rowsAreObjects ? [] : ["connections"]),
    ...(typeof total === "number" ? [] : ["total"]),
  ];
  if (missing.length > 0) {
    throw new Error(
      `The session history response is missing: ${missing.join(", ")}.`
    );
  }
  return {
    connections: connections as DeviceConnection[],
    total: total as number,
  };
}

/**
 * RunnerService — wraps the unified `/api/v1/devices` endpoint surface.
 *
 * Backed by the canonical {@link Runner} entity. Replaces the legacy
 * connection-tracking flow that hit `/runners/connections/*`.
 */
export class RunnerService {
  private httpClient: HttpClient;
  private baseUrl: string;

  constructor(httpClient: HttpClient) {
    this.httpClient = httpClient;
    this.baseUrl = "/api/v1";
  }

  /**
   * List runners. Optionally filter by derived status (comma-separated
   * list, e.g. `"healthy,degraded,starting"`).
   */
  async getRunners(status?: string): Promise<RegisteredDevice[]> {
    const url = status
      ? `${this.baseUrl}/devices?status=${encodeURIComponent(status)}`
      : `${this.baseUrl}/devices`;
    const response = await this.httpClient.fetch(url);

    if (!response.ok) {
      throw new Error("Failed to fetch runners");
    }

    const rows: DeviceRow[] = await response.json();
    return rows.map(toRegisteredDevice);
  }

  async deleteRunner(runnerId: string): Promise<void> {
    const response = await this.httpClient.fetch(
      `${this.baseUrl}/devices/${runnerId}`,
      { method: "DELETE" }
    );

    if (!response.ok) {
      const body: unknown = await response.json().catch(() => ({}));
      throw new Error(
        deviceApiErrorMessage(body, "Failed to deregister runner")
      );
    }
  }

  /**
   * Dispatch a workflow to a runner. Returns 503 if the runner is not
   * WebSocket-connected.
   */
  async dispatchToRunner(
    runnerId: string,
    body: DispatchPayload
  ): Promise<DispatchResult> {
    const response = await this.httpClient.fetch(
      `${this.baseUrl}/devices/${runnerId}/dispatch`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    );

    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ detail: "Failed to dispatch workflow" }));
      throw new Error(error.detail || "Failed to dispatch workflow");
    }

    return response.json();
  }

  /** Fetch one page of the device-connection audit log, newest first. */
  async getSessionHistory(
    filters: DeviceConnectionFilters = {}
  ): Promise<DeviceConnectionHistory> {
    const params = new URLSearchParams();
    if (filters.limit !== undefined) params.set("limit", String(filters.limit));
    if (filters.offset !== undefined)
      params.set("offset", String(filters.offset));
    if (filters.device_id) params.set("device_id", filters.device_id);

    const url = `${this.baseUrl}/devices/connections${
      params.toString() ? `?${params.toString()}` : ""
    }`;
    const response = await this.httpClient.fetch(url);

    if (!response.ok) {
      throw new Error("Failed to fetch session history");
    }

    return parseConnectionHistory(await response.json());
  }
}
