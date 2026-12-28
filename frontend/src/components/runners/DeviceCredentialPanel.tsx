"use client";

/**
 * DeviceCredentialPanel — one runner's credential posture and the operator's
 * two controls over it, rendered inside its `/runners` Devices-tab row.
 *
 * Plan `2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-from-qontinui-web`
 * Phases 1, 2.4 and 4.
 *
 * - **Posture** comes from coord's `GET /coord/status` stream through the one
 *   shared renderer (`StatusBadge` + `COORD_CREDENTIAL_PALETTE`, resolved by
 *   `resolveCoordCredential`). No row, a pruned row or a stale row is
 *   `credential unknown` — never authenticated.
 * - **Machine key** comes from web's own `device_machine_credentials` row via
 *   `GET /devices/credential-overview`. When that read failed or has no row
 *   for this device the key is UNKNOWN, not "none".
 * - **Authenticate** (any runner not `live`, or any device carrying the
 *   device-scoped deny or an expired key) lifts that deny immediately and records an
 *   authorization the runner picks up on its next refresher tick. The 202 proves only that the
 *   authorization was recorded, so the panel says *pending* (or *recorded*, for
 *   a runner whose credential still works), never success;
 *   success is the posture badge turning `live` once the runner reports it.
 * - **Revoke** (any device whose deny is not set, key or no key) sets the
 *   device-scoped deny and withdraws any machine key, behind a confirmation.
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Loader2, ShieldCheck, ShieldOff, KeyRound, Clock } from "lucide-react";
import { StatusBadge } from "@/components/console/statusRow";
import { absoluteTime, relativeTime } from "@/components/console/time";
import { COORD_CREDENTIAL_PALETTE } from "@/components/operations/coordCredentialStatus";
import {
  authorizeDeviceRedeem,
  revokeDeviceMachineCredential,
  type DeviceCredentialOverviewRow,
} from "@/lib/api/device_credentials";
import {
  canAuthenticate,
  holdsActiveMachineKey,
  isCredentialRevoked,
  isMachineKeyExpired,
  isPendingLive,
  POSTURE_SOURCE_TEXT,
  type DevicePosture,
} from "./deviceCredentialPosture";

/** How the credential-overview read for the whole list went. */
export type OverviewState = "loading" | "error" | "ok";

export interface DeviceCredentialPanelProps {
  deviceId: string;
  posture: DevicePosture;
  /** This device's overview row, or undefined when the read had none. */
  overview: DeviceCredentialOverviewRow | undefined;
  overviewState: OverviewState;
  now: number;
  /** The fleet read succeeded and no listed device has a report. */
  noReportsAtAll?: boolean;
  /** Called after a successful authorize or revoke so the list re-reads. */
  onChanged?: () => void;
}

/**
 * "in 12 days" / "in 5h", for a FUTURE timestamp. Callers branch on a past one
 * first: it needs its own sentence, not a different word in this one.
 */
export function untilLabel(iso: string | null, now: number): string {
  if (!iso) return "at an unknown time";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "at an unknown time";
  const diff = ms - now;
  const hours = Math.floor(diff / 3_600_000);
  if (hours >= 48) return `in ${Math.floor(hours / 24)} days`;
  if (hours >= 1) return `in ${hours}h`;
  return `in ${Math.max(1, Math.floor(diff / 60_000))}m`;
}

function MachineKeyLine({
  overview,
  overviewState,
  now,
}: {
  overview: DeviceCredentialOverviewRow | undefined;
  overviewState: OverviewState;
  now: number;
}) {
  let state: "loading" | "unknown" | "none" | "revoked" | "expired" | "held";
  let text: string;
  let title: string | undefined;
  if (overviewState === "loading") {
    state = "loading";
    text = "loading…";
  } else if (overviewState === "error" || !overview) {
    state = "unknown";
    text = "unknown";
    title =
      overviewState === "error"
        ? "The credential overview could not be read. UNKNOWN, not 'no key'."
        : "The credential overview carried no row for this device. UNKNOWN, not 'no key'.";
  } else if (!overview.machine_key.present) {
    state = "none";
    text = "none — this runner cannot renew itself";
  } else if (overview.machine_key.revoked_at) {
    state = "revoked";
    text = `revoked ${relativeTime(overview.machine_key.revoked_at, { now })}`;
    title = absoluteTime(overview.machine_key.revoked_at);
  } else if (isMachineKeyExpired(overview, now)) {
    state = "expired";
    text = `expired ${relativeTime(overview.machine_key.expires_at, { now })} — this runner cannot renew itself once its current token lapses; authenticate it again if that happens`;
    title = absoluteTime(overview.machine_key.expires_at);
  } else {
    state = "held";
    text = `held — renews automatically until revoked; current key expires ${untilLabel(
      overview.machine_key.expires_at,
      now
    )}`;
    title = absoluteTime(overview.machine_key.expires_at);
  }
  return (
    <p
      className="text-xs text-text-muted flex items-center gap-1.5"
      data-testid="device-machine-key"
      data-machine-key-state={state}
      title={title}
    >
      <KeyRound className="w-3.5 h-3.5 shrink-0" />
      <span>
        Machine key:{" "}
        <span className={state === "expired" ? "text-amber-200" : "text-white"}>
          {text}
        </span>
      </span>
    </p>
  );
}

export function DeviceCredentialPanel({
  deviceId,
  posture,
  overview,
  overviewState,
  now,
  noReportsAtAll = false,
  onChanged,
}: DeviceCredentialPanelProps) {
  const [authorizing, setAuthorizing] = useState(false);
  // The click's own record, with the state it was made against.
  const [authorized, setAuthorized] = useState<{
    expires_at: string;
    overview: DeviceCredentialOverviewRow | undefined;
    kind: DevicePosture["credential"]["kind"];
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const { credential, lastObserved, source } = posture;
  const keyHeld = holdsActiveMachineKey(overview);
  const keyExpired = isMachineKeyExpired(overview, now);
  // An expired key says "authenticate it again", so the button must be there
  // even while the runner's current token still reads `live`.
  const offerAuthenticate = canAuthenticate(credential, overview) || keyExpired;
  // The click's record only bridges the gap until the overview or the posture
  // changes; from then on the server's says whether the authorization is still waiting.
  // A failed read leaves the last overview in place, and its authorization may
  // have been spent since, so it says nothing about what is still waiting.
  const unredeemed =
    overviewState === "ok" ? (overview?.pending_redeem ?? null) : null;
  const sinceOverview =
    authorized && authorized.overview === overview ? authorized : null;
  const clicked =
    sinceOverview?.kind === credential.kind ? sinceOverview : null;
  const pending = clicked ?? unredeemed;
  // Authorizing lifts a revocation, so the click outranks the overview it was
  // made against. A posture change does not bring the revocation back.
  const revoked = isCredentialRevoked(overview) && !sinceOverview;
  // Offered with or without a machine key: the deny is what stops renewal, so a
  // device with no key still has something to revoke. With no overview row the
  // deny's state is unknown, so nothing is offered.
  const offerRevoke = overview !== undefined && !revoked;
  const showPending = isPendingLive(pending, now);
  // The runner asks for a new credential only when its own cannot be used.
  const stillWorks =
    credential.kind === "live" || credential.kind === "expiring";
  // Only the server knows whether an authorization was used before it expired.
  // A revoke cancels it by expiring it, and the revoked line says that.
  const showLapsed =
    unredeemed !== null &&
    !revoked &&
    !isPendingLive(unredeemed, now) &&
    !showPending &&
    credential.kind !== "live";

  const handleAuthenticate = async () => {
    setAuthorizing(true);
    setActionError(null);
    try {
      const res = await authorizeDeviceRedeem(deviceId);
      setAuthorized({
        expires_at: res.expires_at,
        overview,
        kind: credential.kind,
      });
      onChanged?.();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to authorize the runner."
      );
    } finally {
      setAuthorizing(false);
    }
  };

  const handleRevoke = async () => {
    setRevoking(true);
    setActionError(null);
    try {
      await revokeDeviceMachineCredential(deviceId);
      setAuthorized(null);
      setConfirmRevoke(false);
      onChanged?.();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to revoke the machine key."
      );
      setConfirmRevoke(false);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div
      className="mt-4 rounded-md border border-border-subtle p-3 space-y-2"
      data-testid="device-credential-panel"
      data-ui-bridge-id={`runners.device.${deviceId}.credential`}
      data-device-id={deviceId}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-text-muted">Credential</span>
        <span
          className="contents"
          data-testid="device-credential-posture"
          data-posture-kind={credential.kind}
          data-posture-measured={String(credential.measured)}
        >
          <StatusBadge status={credential} palette={COORD_CREDENTIAL_PALETTE} />
        </span>
        <span
          className="text-xs text-text-muted"
          data-testid="device-credential-last-observed"
          data-posture-source={source}
          title={lastObserved ? absoluteTime(lastObserved) : undefined}
        >
          {source === "reported"
            ? `last observed ${relativeTime(lastObserved, { now })}`
            : POSTURE_SOURCE_TEXT[source]}
        </span>
      </div>

      {noReportsAtAll && (
        <p
          className="text-xs text-text-muted"
          data-testid="device-credential-no-reports"
        >
          None of the listed devices has a posture report on record. Coord drops
          a report after an hour, so an offline device normally has none.
        </p>
      )}

      <MachineKeyLine
        overview={overview}
        overviewState={overviewState}
        now={now}
      />

      {revoked && overview?.credential_revoked_at && (
        <p
          className="text-xs text-red-400"
          data-testid="device-credential-revoked"
          title={absoluteTime(overview.credential_revoked_at)}
        >
          Revoked {relativeTime(overview.credential_revoked_at, { now })} — this
          runner&apos;s credentials can no longer be renewed until you
          authenticate it again.
        </p>
      )}

      {showPending && pending && (
        <p
          className="text-xs text-amber-200 flex items-center gap-1.5"
          data-testid="device-authenticate-pending"
          title={`Authorization lapses ${absoluteTime(pending.expires_at)}`}
        >
          <Clock className="w-3.5 h-3.5 shrink-0" />
          {stillWorks ? (
            <>
              Authorization recorded — any revocation on this runner is lifted
              now. The runner uses it only if its current credential stops
              working before the authorization lapses{" "}
              {untilLabel(pending.expires_at, now)}.
            </>
          ) : (
            <>
              Authorization pending — any revocation on this runner is lifted
              now; it collects its new credential at its next check-in (≤5 min).
              Not yet confirmed — the badge turns live once the runner reports
              it. Authorization lapses {untilLabel(pending.expires_at, now)}.
            </>
          )}
        </p>
      )}

      {showLapsed && unredeemed && (
        <p
          className="text-xs text-text-muted flex items-center gap-1.5"
          data-testid="device-authenticate-lapsed"
          title={absoluteTime(unredeemed.expires_at)}
        >
          <Clock className="w-3.5 h-3.5 shrink-0" />
          Authorization lapsed {relativeTime(unredeemed.expires_at, { now })}.
        </p>
      )}

      {actionError && (
        <p
          className="text-xs text-red-400"
          data-testid="device-credential-error"
        >
          {actionError}
        </p>
      )}

      {(offerAuthenticate || offerRevoke) && (
        <div className="flex flex-wrap gap-2 pt-1">
          {offerAuthenticate && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleAuthenticate}
              disabled={authorizing}
              className="border-brand-primary/50 text-brand-primary hover:bg-brand-primary/10"
              data-testid="device-authenticate-button"
              data-ui-bridge-id={`runners.device.${deviceId}.authenticate`}
            >
              {authorizing ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4 mr-2" />
              )}
              {showPending ? "Authenticate again" : "Authenticate"}
            </Button>
          )}
          {offerRevoke && (
            <Button
              variant="outline"
              size="sm"
              // Opens the confirmation only; the revoke itself is sent by the
              // dialog's DestructiveButton, which carries the synthetic-click gate.
              // eslint-disable-next-line @qontinui-web/no-unwrapped-destructive-handler
              onClick={() => setConfirmRevoke(true)}
              disabled={revoking}
              className="border-red-500/50 text-red-500 hover:bg-red-500/10"
              data-testid="device-revoke-button"
              data-ui-bridge-id={`runners.device.${deviceId}.revoke`}
            >
              <ShieldOff className="w-4 h-4 mr-2" />
              {keyHeld ? "Revoke machine key" : "Revoke credentials"}
            </Button>
          )}
        </div>
      )}

      <ConfirmDestructiveDialog
        open={confirmRevoke}
        onOpenChange={setConfirmRevoke}
        title={
          keyHeld
            ? "Revoke this runner's machine key?"
            : "Revoke this runner's credentials?"
        }
        description={
          keyExpired ? (
            <>
              This runner&apos;s machine key has expired. Revoking withdraws the
              key, and this runner&apos;s credentials can no longer be renewed
              until you authenticate it again — it goes dark once its current
              token expires.
            </>
          ) : keyHeld ? (
            <>
              This runner&apos;s machine key renews automatically until revoked.
              Revoking withdraws the key, and this runner&apos;s credentials can
              no longer be renewed until you authenticate it again — it goes
              dark once its current token expires.
            </>
          ) : (
            <>
              This runner holds no machine key. Revoking means its credentials
              can no longer be renewed until you authenticate it again — it goes
              dark once its current token expires.
            </>
          )
        }
        confirmLabel={revoking ? "Revoking…" : "Revoke"}
        busy={revoking}
        onConfirm={handleRevoke}
        testId="device-revoke-dialog"
      >
        <p>
          Device <span className="font-mono">{deviceId}</span>
        </p>
      </ConfirmDestructiveDialog>
    </div>
  );
}
