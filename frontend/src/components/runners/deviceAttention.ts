/**
 * Which device needs someone, in what order, and what to do about it.
 *
 * Pure functions over what the server served, so the `/runners` list, its
 * tally and its tests read one rule. Nothing here fetches or renders.
 */

import type { Attention } from "@/components/console/attention";
import type { DeviceCredentialOverviewRow } from "@/lib/api/device_credentials";
import { isReachable } from "@/lib/runners/reachability";
import type { RegisteredDevice } from "@/types/runner";
import {
  holdsActiveMachineKey,
  isCredentialRevoked,
  isMachineKeyExpired,
  type DevicePosture,
} from "./deviceCredentialPosture";
import {
  DEVICE_ATTENTION_BY_STATUS,
  deviceStatusKind,
  type DeviceStatusKind,
} from "./registeredDeviceStatus";

const DAY_MS = 86_400_000;

/** A key this close to its expiry is worth a warning. */
export const KEY_EXPIRING_WITHIN_MS = 7 * DAY_MS;

/** A never-seen device younger than this may still be mid-setup. */
export const NEWLY_REGISTERED_MS = DAY_MS;

// ---------------------------------------------------------------------------
// Credential
// ---------------------------------------------------------------------------

const POSTURES_NEEDING_A_PERSON: ReadonlySet<string> = new Set([
  "expired",
  "absent",
  "unrefreshable",
  "dark",
]);

export interface KeyWarning {
  /** `soon` is a warning; the others stop the runner renewing. */
  kind: "revoked" | "expired" | "soon";
  text: string;
}

/** What is wrong with the device's key, from its overview row alone. */
export function keyWarning(
  overview: DeviceCredentialOverviewRow | undefined,
  now: number
): KeyWarning | null {
  if (isCredentialRevoked(overview))
    return { kind: "revoked", text: "credentials revoked" };
  if (overview?.machine_key.revoked_at)
    return { kind: "revoked", text: "key revoked" };
  if (isMachineKeyExpired(overview, now))
    return { kind: "expired", text: "key expired" };
  if (!holdsActiveMachineKey(overview)) return null;
  const ms = Date.parse(overview?.machine_key.expires_at ?? "");
  if (!Number.isFinite(ms) || ms - now > KEY_EXPIRING_WITHIN_MS) return null;
  const days = Math.floor((ms - now) / DAY_MS);
  return {
    kind: "soon",
    text: days < 1 ? "key expires today" : `key expires in ${days}d`,
  };
}

/**
 * The credential is measured as unusable, or can no longer be renewed. This is
 * when Authenticate belongs on the row itself.
 */
export function needsAuthentication(
  posture: DevicePosture,
  overview: DeviceCredentialOverviewRow | undefined,
  now: number
): boolean {
  const warning = keyWarning(overview, now);
  return (
    POSTURES_NEEDING_A_PERSON.has(posture.credential.kind) ||
    (warning !== null && warning.kind !== "soon")
  );
}

// ---------------------------------------------------------------------------
// Rows and their order
// ---------------------------------------------------------------------------

/** One device with everything the order and the row are decided from. */
export interface DeviceEntry {
  device: RegisteredDevice;
  posture: DevicePosture;
  overview: DeviceCredentialOverviewRow | undefined;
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
  overviewOf: (
    device: RegisteredDevice
  ) => DeviceCredentialOverviewRow | undefined,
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
    const created = Date.parse(device.createdAt);
    return {
      device,
      posture: postureOf(device),
      overview: overviewOf(device),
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

/** The "Never seen" group: rows that are likely leftovers. */
export function isLeftover(entry: DeviceEntry): boolean {
  return (
    entry.olderRegistration ||
    (entry.status === "never_seen" && !entry.newlyRegistered)
  );
}

function attentionRank(entry: DeviceEntry, now: number): number {
  if (entry.status === "errored") return 0;
  if (entry.status === "degraded") return 1;
  if (isLeftover(entry)) return 7;
  if (
    needsAuthentication(entry.posture, entry.overview, now) ||
    keyWarning(entry.overview, now) !== null
  )
    return 2;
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
export function orderDevices(
  entries: readonly DeviceEntry[],
  now: number
): DeviceEntry[] {
  return entries
    .map((entry) => ({ entry, rank: attentionRank(entry, now) }))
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
 *   already waiting for the runner to collect it.
 * - A key close to expiry should have renewed already, so why it has not is
 *   unknown.
 */
export function nextStep(
  entry: DeviceEntry,
  now: number,
  authorizationPending: boolean
): NextStep | null {
  const { device, status } = entry;
  const host = device.hostname || device.name || "its computer";
  const authenticate =
    needsAuthentication(entry.posture, entry.overview, now) &&
    !authorizationPending;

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
      if (needsAuthentication(entry.posture, entry.overview, now)) return SELF;
      if (status === "degraded") return device.wsConnected ? UNKNOWN : SELF;
      return keyWarning(entry.overview, now) ? UNKNOWN : null;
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
