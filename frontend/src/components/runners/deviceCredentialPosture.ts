/**
 * Pure joins for the `/runners` Devices tab's credential panel.
 *
 * Plan `2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-from-qontinui-web`
 * Phase 1. The posture VOCABULARY and its one rule — a missing, stale or
 * pruned report is UNKNOWN, never "authenticated" — live in
 * `components/operations/coordCredentialStatus.ts`; this module only finds the
 * right coord `device_status` row for a device and hands it to that resolver.
 * It never renders or decides a posture itself, so there is one posture
 * renderer, not two.
 */

import {
  reportedCoordCredential,
  resolveCoordCredential,
  type CoordCredentialStatus,
} from "@/components/operations/coordCredentialStatus";
import { normalizeDeviceId } from "@/components/operations/deviceStatusRows";
import type { DeviceStatus } from "@/components/operations/types";
import type { UseDeviceStatusStreamResult } from "@/components/operations/useDeviceStatusStream";
import type { DeviceCredentialOverviewRow } from "@/lib/api/device_credentials";
import type { RegisteredDevice } from "@/types/runner";

export { normalizeDeviceId };

/**
 * The coord `device_status` row that belongs to THIS device, or undefined.
 *
 * Joined on the device id alone: registrations that share a hostname (a
 * re-paired box, several runners on one computer) each have their own report,
 * and none may borrow another's.
 */
export function findDeviceStatusRow(
  byDeviceId: ReadonlyMap<string, DeviceStatus>,
  deviceId: string
): DeviceStatus | undefined {
  return byDeviceId.get(normalizeDeviceId(deviceId));
}

/**
 * Why a device's posture reads the way it does.
 *
 * - `reported`: coord holds a report from this device.
 * - `other_tenant`: coord's status read covers the active tenant only, and
 *   this device is not bound to it, so no answer could name it.
 * - `loading`: no fleet read has settled yet.
 * - `failed`: the last fleet read failed, so an absent row proves nothing.
 * - `none`: the read succeeded and coord holds no report. Coord drops a report
 *   after an hour, so this is what an offline device normally reads.
 */
export type PostureSource =
  | "reported"
  | "other_tenant"
  | "loading"
  | "failed"
  | "none";

/** What the row says when there is no report to date. */
export const POSTURE_SOURCE_TEXT: Record<
  Exclude<PostureSource, "reported">,
  string
> = {
  other_tenant: "posture not readable from this tenant",
  loading: "loading posture…",
  failed: "posture read failed",
  none: "no posture report on record",
};

/** A device's posture plus when coord last heard its report. */
export interface DevicePosture {
  credential: CoordCredentialStatus;
  /** The matched status row's `updated_at`, or null when there is no row. */
  lastObserved: string | null;
  source: PostureSource;
}

/** The parts of the status stream a posture is resolved from. */
export type PostureStream = Pick<
  UseDeviceStatusStreamResult,
  "byDeviceId" | "error" | "everSeeded"
>;

function postureSource(
  row: DeviceStatus | undefined,
  stream: PostureStream,
  bindings: RegisteredDevice["tenant_bindings"],
  activeTenantId: string | null
): PostureSource {
  if (row) return "reported";
  // `null` bindings are UNKNOWN, so they exclude nothing.
  if (
    activeTenantId !== null &&
    bindings !== null &&
    !bindings.some((b) => b.tenant_id === activeTenantId)
  )
    return "other_tenant";
  if (stream.error !== null) return "failed";
  return stream.everSeeded ? "none" : "loading";
}

/**
 * Resolve a device's credential posture through the shared resolver.
 *
 * No row ⇒ the resolver's `unknown`, with `source` saying why there is none. A
 * row past its staleness bound ⇒ `unknown` too. Only a fresh runner-published
 * bag can say `live`.
 */
export function resolveDevicePosture(
  stream: PostureStream,
  device: Pick<RegisteredDevice, "id" | "tenant_bindings">,
  activeTenantId: string | null,
  now: number
): DevicePosture {
  const row = findDeviceStatusRow(stream.byDeviceId, device.id);
  const credential = resolveCoordCredential({
    ...reportedCoordCredential(row),
    now,
  });
  return {
    credential,
    lastObserved: row?.updated_at ?? null,
    source: postureSource(row, stream, device.tenant_bindings, activeTenantId),
  };
}

/** Index the overview by normalized device id. */
export function indexCredentialOverview(
  rows: readonly DeviceCredentialOverviewRow[]
): Map<string, DeviceCredentialOverviewRow> {
  const map = new Map<string, DeviceCredentialOverviewRow>();
  for (const row of rows) map.set(normalizeDeviceId(row.device_id), row);
  return map;
}

/**
 * The Authenticate button is offered for every runner that is not `live`, and
 * for every device carrying the device-scoped deny: a revoked runner can still
 * read `live` for the rest of its current token's life (up to ~4h), and
 * Authenticate is the only thing that lifts the deny. Likewise for a device
 * whose machine key alone is revoked.
 */
export function canAuthenticate(
  posture: CoordCredentialStatus,
  overview?: DeviceCredentialOverviewRow
): boolean {
  return (
    posture.kind !== "live" ||
    isCredentialRevoked(overview) ||
    // A key revoked by the legacy per-key path leaves the device deny unset,
    // yet `/mint` refuses it and only Authenticate re-arms it.
    (overview?.machine_key.revoked_at !== null &&
      overview?.machine_key.revoked_at !== undefined)
  );
}

/** The device-scoped deny (`credential_revoked_at`) is set. */
export function isCredentialRevoked(
  overview: DeviceCredentialOverviewRow | undefined
): boolean {
  return (
    overview?.credential_revoked_at !== null &&
    overview?.credential_revoked_at !== undefined
  );
}

/** A machine key is held and not revoked — the only case Revoke withdraws one. */
export function holdsActiveMachineKey(
  overview: DeviceCredentialOverviewRow | undefined
): boolean {
  return (
    overview !== undefined &&
    overview.machine_key.present &&
    overview.machine_key.revoked_at === null
  );
}

/**
 * The held machine key is past its expiry. Renewal slides the expiry forward,
 * so a key that got here was not renewed and can no longer be used to renew.
 */
export function isMachineKeyExpired(
  overview: DeviceCredentialOverviewRow | undefined,
  now: number
): boolean {
  if (!overview || !holdsActiveMachineKey(overview)) return false;
  const { expires_at } = overview.machine_key;
  return expires_at !== null && Date.parse(expires_at) <= now;
}

/**
 * A pending authorization is shown only while it has not lapsed. An
 * unparseable timestamp is treated as still pending — the server said one
 * exists, and hiding it would hide the only record of the click.
 */
export function isPendingLive(
  pending: { expires_at: string } | null | undefined,
  now: number
): boolean {
  if (!pending) return false;
  const ms = Date.parse(pending.expires_at);
  return !Number.isFinite(ms) || ms > now;
}

/** How the credential-overview read for the whole list went. */
export type OverviewState = "loading" | "error" | "ok";

/** An Authenticate click's own record, with the state it was made against. */
export interface RecordedAuthorization {
  expires_at: string;
  overview: DeviceCredentialOverviewRow | undefined;
  kind: CoordCredentialStatus["kind"];
}

const DAY_MS = 86_400_000;

/** A key this close to its expiry is worth a warning. */
export const KEY_EXPIRING_WITHIN_MS = 7 * DAY_MS;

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

/** What is wrong with a key coord's last successful read described. */
function keyWarning(
  overview: DeviceCredentialOverviewRow | undefined,
  authorizedSince: boolean,
  now: number
): KeyWarning | null {
  // Authorizing lifts a revocation the overview may still show.
  if (!authorizedSince) {
    if (isCredentialRevoked(overview))
      return { kind: "revoked", text: "credentials revoked" };
    if (overview?.machine_key.revoked_at)
      return { kind: "revoked", text: "key revoked" };
  }
  if (isMachineKeyExpired(overview, now))
    return { kind: "expired", text: "key expired" };
  if (!holdsActiveMachineKey(overview)) return null;
  const ms = Date.parse(overview?.machine_key.expires_at ?? "");
  if (!Number.isFinite(ms) || ms - now > KEY_EXPIRING_WITHIN_MS) return null;
  const days = Math.floor((ms - now) / DAY_MS);
  return {
    kind: "soon",
    text: days < 1 ? "key expires within 24h" : `key expires in ${days}d`,
  };
}

/** What a device's credential controls and lines say right now. */
export interface CredentialView {
  keyHeld: boolean;
  keyExpired: boolean;
  revoked: boolean;
  offerAuthenticate: boolean;
  offerRevoke: boolean;
  /** An authorization waiting for the runner, or null. */
  pending: { expires_at: string } | null;
  /** An authorization that expired unused, or null. */
  lapsed: { expires_at: string } | null;
  /** The runner's current credential can still be used. */
  stillWorks: boolean;
  /** What is wrong with the key. Null also when the key state is unknown. */
  warning: KeyWarning | null;
  /** The credential is measured as unusable, or can no longer be renewed. */
  needsAuthentication: boolean;
}

/** One rule for the row and its expanded panel, so they cannot disagree. */
export function credentialView(
  { credential }: DevicePosture,
  overview: DeviceCredentialOverviewRow | undefined,
  overviewState: OverviewState,
  authorized: RecordedAuthorization | null,
  now: number
): CredentialView {
  const keyExpired = isMachineKeyExpired(overview, now);
  // The click's record only bridges the gap until the overview or the posture
  // changes; from then on the server's says whether the authorization is still
  // waiting. A failed read leaves the last overview in place, and its
  // authorization may have been spent since, so it says nothing about that.
  const unredeemed =
    overviewState === "ok" ? (overview?.pending_redeem ?? null) : null;
  const sinceOverview =
    authorized && authorized.overview === overview ? authorized : null;
  const clicked =
    sinceOverview?.kind === credential.kind ? sinceOverview : null;
  const waiting = clicked ?? unredeemed;
  const pending = isPendingLive(waiting, now) ? waiting : null;
  // Authorizing lifts a revocation, so the click outranks the overview it was
  // made against. A posture change does not bring the revocation back.
  const revoked = isCredentialRevoked(overview) && !sinceOverview;
  // A failed read keeps the last overview, which may no longer be true.
  const warning =
    overviewState === "ok"
      ? keyWarning(overview, sinceOverview !== null, now)
      : null;
  return {
    warning,
    needsAuthentication:
      POSTURES_NEEDING_A_PERSON.has(credential.kind) ||
      (warning !== null && warning.kind !== "soon"),
    keyHeld: holdsActiveMachineKey(overview),
    keyExpired,
    revoked,
    // An expired key says "authenticate it again", so the button must be there
    // even while the runner's current token still reads `live`.
    offerAuthenticate: canAuthenticate(credential, overview) || keyExpired,
    // Offered with or without a machine key: the deny is what stops renewal, so
    // a device with no key still has something to revoke. With no overview row
    // the deny's state is unknown, so nothing is offered.
    offerRevoke: overview !== undefined && !revoked,
    pending,
    // Only the server knows whether an authorization was used before it
    // expired. A revoke cancels it by expiring it, and the revoked line says so.
    lapsed:
      unredeemed !== null &&
      !revoked &&
      !isPendingLive(unredeemed, now) &&
      pending === null &&
      credential.kind !== "live"
        ? unredeemed
        : null,
    // The runner asks for a new credential only when its own cannot be used.
    stillWorks: credential.kind === "live" || credential.kind === "expiring",
  };
}
