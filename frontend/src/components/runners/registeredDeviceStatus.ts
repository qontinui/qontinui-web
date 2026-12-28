/**
 * A registered device's status: its kinds, who must act on each, its badge
 * palette, and the tally the `/runners` tabs show.
 */

import type { AttentionMap } from "@/components/console/attention";
import {
  AUTHOR_RED,
  INERT,
  UNKNOWN_AMBER,
  WAITING_AMBER,
  type RowStatus,
  type StatusPalette,
} from "@/components/console/statusRow";
import type { RegisteredDevice } from "@/types/runner";

/** The tally tabs less "All". Together they partition the devices. */
export const DEVICE_STATUS_KINDS = [
  "errored",
  "degraded",
  "offline",
  "never_seen",
  "starting",
  "healthy",
  "unknown",
] as const;

export type DeviceStatusKind = (typeof DEVICE_STATUS_KINDS)[number];

export const DEVICE_STATUS_LABEL: Record<DeviceStatusKind, string> = {
  errored: "Errored",
  degraded: "Degraded",
  offline: "Offline",
  never_seen: "Never seen",
  starting: "Starting",
  healthy: "Healthy",
  unknown: "Unknown",
};

/**
 * Who must act on each status (style guide §4.2).
 *
 * - `errored`: **author.** The runner reported a failure it did not clear.
 * - `degraded`: **waiting.** Reachable with something missing.
 * - `offline`, `never_seen`: **none.** A switched-off laptop is not an alarm;
 *   the row's next step says how to bring it back.
 * - `unknown`: **waiting**, the ignorance floor. Never calm.
 */
export const DEVICE_ATTENTION_BY_STATUS: AttentionMap<DeviceStatusKind> = {
  errored: "author",
  degraded: "waiting",
  offline: "none",
  never_seen: "none",
  starting: "none",
  healthy: "none",
  unknown: "waiting",
};

export const DEVICE_STATUS_PALETTE: StatusPalette<DeviceStatusKind> = {
  badgeClass: {
    errored: AUTHOR_RED,
    degraded: WAITING_AMBER,
    offline: INERT,
    never_seen: INERT,
    starting: INERT,
    healthy: INERT,
    unknown: UNKNOWN_AMBER,
  },
  authorGlyphKinds: new Set<DeviceStatusKind>(["errored"]),
  doneGlyphKinds: new Set<DeviceStatusKind>(["healthy"]),
};

export function deviceStatusKind(
  device: Pick<RegisteredDevice, "derivedStatus" | "lastHeartbeat">
): DeviceStatusKind {
  if (device.derivedStatus === "offline")
    return device.lastHeartbeat ? "offline" : "never_seen";
  // A status this build has no name for is unknown, never a blank badge.
  return (DEVICE_STATUS_KINDS as readonly string[]).includes(
    device.derivedStatus
  )
    ? device.derivedStatus
    : "unknown";
}

export function deviceRowStatus(
  kind: DeviceStatusKind
): RowStatus<DeviceStatusKind> {
  return {
    kind,
    label: DEVICE_STATUS_LABEL[kind],
    attention: DEVICE_ATTENTION_BY_STATUS[kind],
  };
}

/** Registrations per status. The values sum to `devices.length`. */
export function tallyDevices(
  devices: readonly Pick<RegisteredDevice, "derivedStatus" | "lastHeartbeat">[]
): Record<DeviceStatusKind, number> {
  const tally = Object.fromEntries(
    DEVICE_STATUS_KINDS.map((kind) => [kind, 0])
  ) as Record<DeviceStatusKind, number>;
  for (const device of devices) tally[deviceStatusKind(device)] += 1;
  return tally;
}
