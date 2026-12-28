/**
 * Which device needs someone, in what order, and what to do about it.
 *
 * Pure functions over what the server served, so the `/runners` list, its
 * tally and its tests read one rule. Nothing here fetches or renders.
 */

import type { Attention } from "@/components/console/attention";
import { isReachable } from "@/lib/runners/reachability";
import type { RegisteredDevice } from "@/types/runner";
import type { CredentialView, DevicePosture } from "./deviceCredentialPosture";
import {
  DEVICE_ATTENTION_BY_STATUS,
  deviceStatusKind,
  type DeviceStatusKind,
} from "./registeredDeviceStatus";

const DAY_MS = 86_400_000;

/** A never-seen device younger than this may still be mid-setup. */
export const NEWLY_REGISTERED_MS = DAY_MS;

// ---------------------------------------------------------------------------
// Rows and their order
// ---------------------------------------------------------------------------

/** One device with everything the order and the row are decided from. */
export interface DeviceEntry {
  device: RegisteredDevice;
  posture: DevicePosture;
  /** Every credential fact the row and its panel state. */
  view: CredentialView;
  status: DeviceStatusKind;
  /** An unreachable row whose hostname a newer, reachable row also carries. */
  olderRegistration: boolean;
  /** Never seen, and registered within the last day. */
  newlyRegistered: boolean;
  /** Another listed device has the same name. */
  duplicateName: boolean;
}

const nameKey = (d: RegisteredDevice) => d.name.trim().toLowerCase();
const hostKey = (d: RegisteredDevice) => d.hostname?.trim().toLowerCase() || "";

export function buildDeviceEntries(
  devices: readonly RegisteredDevice[],
  postureOf: (device: RegisteredDevice) => DevicePosture,
  viewOf: (device: RegisteredDevice, posture: DevicePosture) => CredentialView,
  now: number
): DeviceEntry[] {
  const names = new Map<string, number>();
  /** hostname → when its newest reachable row was registered. */
  const newestReachable = new Map<string, number>();
  for (const d of devices) {
    names.set(nameKey(d), (names.get(nameKey(d)) ?? 0) + 1);
    const created = Date.parse(d.createdAt);
    const host = hostKey(d);
    if (host && isReachable(d) && Number.isFinite(created))
      newestReachable.set(
        host,
        Math.max(created, newestReachable.get(host) ?? -Infinity)
      );
  }
  return devices.map((device) => {
    const status = deviceStatusKind(device);
    const posture = postureOf(device);
    const created = Date.parse(device.createdAt);
    return {
      device,
      posture,
      view: viewOf(device, posture),
      status,
      olderRegistration:
        (status === "offline" || status === "never_seen") &&
        created < (newestReachable.get(hostKey(device)) ?? -Infinity),
      // An unreadable date cannot show the row is old enough to clear out.
      newlyRegistered:
        status === "never_seen" && !(now - created >= NEWLY_REGISTERED_MS),
      duplicateName: (names.get(nameKey(device)) ?? 0) > 1,
    };
  });
}

/**
 * The collapsed group: never seen, or replaced by a newer registration. A
 * never-seen row registered within the last day may still be mid-setup, so it
 * is not in the group and cannot be bulk-removed.
 */
export function isLeftover(entry: DeviceEntry): boolean {
  return (
    !entry.newlyRegistered &&
    (entry.olderRegistration || entry.status === "never_seen")
  );
}

function attentionRank(entry: DeviceEntry): number {
  if (entry.status === "errored") return 0;
  if (entry.status === "degraded") return 1;
  if (isLeftover(entry)) return 7;
  if (entry.view.needsAuthentication || entry.view.warning !== null) return 2;
  switch (entry.status) {
    case "offline":
    case "never_seen":
      return 3;
    case "unknown":
      return 4;
    case "starting":
      return 5;
    default:
      return 6;
  }
}

/** When the row last showed a sign of life; its registration if it never did. */
function lastSign({ device }: DeviceEntry): number {
  const ms = Date.parse(device.lastHeartbeat ?? device.createdAt);
  return Number.isFinite(ms) ? ms : -Infinity;
}

/**
 * The one order of the list: Errored; Degraded; credential attention; Offline
 * by most recently seen; Unknown; Starting; Healthy; Never seen. Ties fall to
 * the most recent sign of life for Offline, then name, then id, so a poll that
 * changes nothing moves nothing.
 */
export function orderDevices(entries: readonly DeviceEntry[]): DeviceEntry[] {
  return entries
    .map((entry) => ({ entry, rank: attentionRank(entry) }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.rank === 3
          ? Math.sign(lastSign(b.entry) - lastSign(a.entry)) || 0
          : 0) ||
        a.entry.device.name.localeCompare(b.entry.device.name) ||
        a.entry.device.id.localeCompare(b.entry.device.id)
    )
    .map(({ entry }) => entry);
}

// ---------------------------------------------------------------------------
// What is wrong, and the next step
// ---------------------------------------------------------------------------

export interface ErroredReason {
  text: string;
  /** When the runner reported it, or null when no reason was served. */
  at: string | null;
}

/** Why an Errored device is errored, as served. Null for any other status. */
export function erroredReason(entry: DeviceEntry): ErroredReason | null {
  if (entry.status !== "errored") return null;
  const { uiError, recentCrash } = entry.device;
  if (uiError)
    return {
      text: uiError.message || "UI error with no message",
      at: uiError.reportedAt || null,
    };
  if (recentCrash)
    return {
      text: recentCrash.panicMessage
        ? `crashed: ${recentCrash.panicMessage}`
        : "crashed, with no message recorded",
      at: recentCrash.reportedAt || null,
    };
  return { text: "reason unknown", at: null };
}

export type NextStep =
  | { kind: "self"; text: "reconnects by itself" }
  | { kind: "you"; text: string }
  | { kind: "unknown"; text: "next step unknown" };

const SELF: NextStep = { kind: "self", text: "reconnects by itself" };
const UNKNOWN: NextStep = { kind: "unknown", text: "next step unknown" };
const you = (step: string): NextStep => ({
  kind: "you",
  text: `needs you: ${step}`,
});

/**
 * One line for a row that wants something, or null for a row that does not.
 *
 * ASSUMPTION, recorded with the page's spec: the served state is mapped to a
 * step by what the runner is known to do, not by a field that says so.
 *
 * - Errored: restart the runner. The backend serves a connected device as
 *   healthy, so an errored one is not connected and a fresh start clears the
 *   error or crash it last reported. With neither served the step is unknown.
 * - Offline: only starting the runner brings it back.
 * - Degraded without a socket: the runner redials on its own.
 * - A credential that needs a person: Authenticate, unless an authorization is
 *   already waiting. The runner collects that by itself once its own credential
 *   stops working; until then there is nothing to do.
 * - A key close to expiry should have renewed already, so why it has not is
 *   unknown.
 */
export function nextStep(entry: DeviceEntry): NextStep | null {
  const { device, status, view } = entry;
  const host = device.hostname || device.name || "its computer";
  const authenticate = view.needsAuthentication && view.pending === null;

  switch (status) {
    case "errored":
      return device.uiError || device.recentCrash
        ? you(`Restart the Qontinui Runner on ${host}`)
        : UNKNOWN;
    case "offline":
      return you(
        `Start the Qontinui Runner on ${host}${authenticate ? ", then authenticate it here" : ""}`
      );
    case "never_seen":
      return you(`Start the Qontinui Runner on ${host} and sign in`);
    case "unknown":
      return UNKNOWN;
    default:
      if (authenticate) return you("Authenticate this runner");
      if (status === "degraded") return device.wsConnected ? UNKNOWN : SELF;
      if (view.needsAuthentication) return view.stillWorks ? null : SELF;
      return view.warning ? UNKNOWN : null;
  }
}

/**
 * The row's left edge: the status's own attention, raised to `author` when a
 * connected device's credential needs a person.
 */
export function rowAttention(
  entry: DeviceEntry,
  step: NextStep | null
): Attention {
  return isReachable(entry.device) && step?.kind === "you"
    ? "author"
    : DEVICE_ATTENTION_BY_STATUS[entry.status];
}
