/**
 * Runner-related types.
 *
 * The canonical {@link Runner} entity comes from `@qontinui/shared-types`
 * — see `qontinui-schemas/rust/src/runner.rs`. This module only carries
 * web-specific request/response shapes that aren't part of the canonical
 * runner entity (e.g. session-history paging, dispatch payloads).
 */

import type { Runner } from "@qontinui/shared-types";
export type { Runner };

// =============================================================================
// Tenant bindings (which tenants a device is paired to)
// =============================================================================

/**
 * One tenant a device is paired to, as coord reports it via the web
 * backend's `GET /api/v1/devices` (`DeviceTenantBinding` in
 * `backend/app/schemas/device.py`).
 */
export interface DeviceTenantBinding {
  /** Tenant identifier (UUID as a string). */
  tenant_id: string;
  /** Tenant slug when coord resolved one; `null` otherwise. */
  tenant_slug: string | null;
  /** RFC 3339 timestamp of the binding's last activity; `null` when coord holds none. */
  last_active_at: string | null;
}

/**
 * The latest connection of a device's primary runner, open or closed
 * (`DevicePrimaryConnection` in `backend/app/schemas/device.py`).
 */
export interface DevicePrimaryConnection {
  /**
   * Version the runner reported when it connected; `null` when no usable
   * version is recorded, which says nothing about how old the runner is.
   */
  runner_version: string | null;
  /** When the runner was last seen on this connection (ISO 8601). */
  last_seen_at: string;
  /** True while this connection is the device's live one. */
  connected: boolean;
}

/**
 * A device row as the web backend serves it: the canonical {@link Runner}
 * entity plus its tenant bindings and its latest primary connection.
 *
 * `tenant_bindings` is TRI-STATE and every consumer must keep it so:
 * - `null` — UNKNOWN. Coord (or an older web backend) did not report
 *   bindings. Never render as "no tenants".
 * - `[]` — coord measured ZERO bindings.
 * - a non-empty array — the tenants the device is paired to.
 *
 * `last_primary_connection` is `null` when no primary runner has ever
 * connected, or when the web backend predates the field.
 */
export type RegisteredDevice = Runner & {
  tenant_bindings: DeviceTenantBinding[] | null;
  last_primary_connection: DevicePrimaryConnection | null;
};

// =============================================================================
// Session history (audit log of WS connections per device)
// =============================================================================

/** The filters `GET /api/v1/devices/connections` accepts. */
export interface DeviceConnectionFilters {
  device_id?: string;
  limit?: number;
  offset?: number;
}

/** `DeviceConnectionResponse` in `backend/app/schemas/device.py`. */
export interface DeviceConnection {
  id: number;
  device_id: string;
  user_id: string;
  connected_at: string;
  disconnected_at: string | null;
  duration_seconds: number | null;
  ip_address: string | null;
  project_id: string | null;
  session_id: string | null;
}

/** `DeviceConnectionHistoryResponse`; `total` counts every page. */
export interface DeviceConnectionHistory {
  connections: DeviceConnection[];
  total: number;
}

// =============================================================================
// Workflow dispatch
// =============================================================================

export interface DispatchPayload {
  workflow_id: string;
  payload?: Record<string, unknown>;
}

export interface DispatchResult {
  execution_id: string;
  runner_id: string;
  runner_name: string;
  dispatched_at: string;
  task_run_id: string;
}
