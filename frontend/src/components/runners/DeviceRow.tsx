"use client";

import { Monitor, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RecordDetail } from "@/components/console/RecordDetail";
import { RecordRow } from "@/components/console/RecordRow";
import { RowTime, StatusBadge } from "@/components/console/statusRow";
import { absoluteTime, relativeTime } from "@/components/console/time";
import type { DeviceCredentialOverviewRow } from "@/lib/api/device_credentials";
import type { RegisteredDevice } from "@/types/runner";
import {
  AuthenticateButton,
  DeviceCredentialPanel,
} from "./DeviceCredentialPanel";
import {
  erroredReason,
  nextStep,
  rowAttention,
  type DeviceEntry,
} from "./deviceAttention";
import {
  DEVICE_STATUS_PALETTE,
  deviceRowStatus,
} from "./registeredDeviceStatus";
import type { OverviewState } from "./deviceCredentialPosture";
import { describeTenantBindings } from "./tenantBindings";
import type { CredentialAction } from "./useDeviceCredentialActions";

/** The part of a device id that tells two registrations apart. */
export function shortDeviceId(id: string): string {
  return id.slice(0, 8);
}

const CHIP_CLASS = "text-[11px] font-normal text-muted-foreground";

/**
 * The tenants a device is paired to, one chip per binding. The binding set
 * is tri-state and each state gets its own chip — UNKNOWN is never rendered
 * as "none", and neither is ever rendered as nothing.
 */
function TenantBindingChips({
  bindings,
}: {
  bindings: RegisteredDevice["tenant_bindings"];
}) {
  const summary = describeTenantBindings(bindings);
  return (
    <span
      className="flex flex-wrap items-center gap-1"
      data-testid="tenant-bindings"
      data-bindings-kind={summary.kind}
    >
      <span className="sr-only">Tenants</span>
      {summary.kind === "unknown" && (
        <Badge
          variant="outline"
          className={CHIP_CLASS}
          title="Coord did not report this device's tenant bindings"
          data-testid="tenant-bindings-unknown"
        >
          bindings unknown
        </Badge>
      )}
      {summary.kind === "none" && (
        <Badge
          variant="outline"
          className={CHIP_CLASS}
          title="Coord reports zero tenant bindings for this device"
          data-testid="tenant-bindings-none"
        >
          no tenant bindings
        </Badge>
      )}
      {summary.chips.map((chip) => (
        <Badge
          key={chip.key}
          variant="outline"
          className={`${CHIP_CLASS} font-mono`}
          title={chip.title}
          data-testid="tenant-binding-chip"
        >
          {chip.label}
        </Badge>
      ))}
    </span>
  );
}

export interface DeviceRowProps {
  entry: DeviceEntry;
  overview: DeviceCredentialOverviewRow | undefined;
  overviewState: OverviewState;
  now: number;
  noReportsAtAll: boolean;
  action: CredentialAction;
  onAuthenticate: () => void;
  onRevoke: () => Promise<void>;
  onDeregister: () => void;
  expanded: boolean;
  onToggle: () => void;
}

/**
 * One device: a console row, and under it the line that says what is wrong and
 * what to do. That line sits outside the row's button because it wraps on a
 * narrow screen, where the row's own reason slot is hidden, and because it can
 * carry the Authenticate button. Expanding moves it into the detail.
 */
export function DeviceRow({
  entry,
  overview,
  overviewState,
  now,
  noReportsAtAll,
  action,
  onAuthenticate,
  onRevoke,
  onDeregister,
  expanded,
  onToggle,
}: DeviceRowProps) {
  const { device, posture, view, status } = entry;
  const pending = view.pending !== null;
  const step = nextStep(entry);
  const reason = erroredReason(entry);
  const { warning } = view;
  const name = device.name || "Unknown Device";
  const deviceLabel = `${name} ${shortDeviceId(device.id)}`;
  const place = [
    device.hostname &&
      `${device.hostname}${device.port ? `:${device.port}` : ""}`,
    device.os &&
      `${device.os}${device.osVersion ? ` ${device.osVersion}` : ""}`,
  ].filter(Boolean);

  const facts = (
    <div
      className={
        expanded
          ? "flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
          : "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-xs text-muted-foreground"
      }
      data-testid="device-facts"
    >
      {/* The row drops its own time when it is too narrow to hold it. */}
      <span className="@min-[28rem]/device:hidden">
        {device.lastHeartbeat
          ? `seen ${relativeTime(device.lastHeartbeat, { now })}`
          : "never seen"}
      </span>
      {step && (
        <span
          className="text-foreground"
          data-testid="device-next-step"
          data-next-step={step.kind}
        >
          {step.text}
        </span>
      )}
      {reason && (
        <span
          className={`min-w-0 break-words text-destructive ${expanded ? "" : "line-clamp-2"}`}
          title={reason.text}
          data-testid="device-error-reason"
        >
          {reason.text}
          {reason.at && (
            <span title={absoluteTime(reason.at)}>
              {" "}
              ({relativeTime(reason.at, { now, absent: "time unknown" })})
            </span>
          )}
        </span>
      )}
      {warning && (
        <span
          className={
            warning.kind === "soon" ? "text-amber-200" : "text-destructive"
          }
          data-testid="device-key-warning"
        >
          {warning.text}
        </span>
      )}
      {!expanded && pending && <span>authorization recorded</span>}
      {!expanded && action.error && (
        <span className="text-destructive" data-testid="device-row-error">
          {action.error}
        </span>
      )}
      {entry.olderRegistration && (
        <Badge
          variant="outline"
          className={CHIP_CLASS}
          title="A newer registration on the same host is online. This one may be left over from before the computer was paired again."
          data-testid="device-older-registration"
        >
          older registration?
        </Badge>
      )}
      {place.length > 0 && (
        <span className="min-w-0 break-words font-mono text-[11px]">
          {place.join(" · ")}
        </span>
      )}
      <TenantBindingChips bindings={device.tenant_bindings} />
      {!expanded && view.needsAuthentication && (
        <AuthenticateButton
          deviceId={device.id}
          deviceLabel={deviceLabel}
          authorizing={action.authorizing}
          again={pending}
          onClick={onAuthenticate}
        />
      )}
    </div>
  );

  return (
    <div
      className="@container/device min-w-0"
      data-testid="device-row"
      data-device-id={device.id}
      data-device-status={status}
    >
      <RecordRow
        identity={
          entry.duplicateName ? (
            <span data-testid="device-short-id">
              {shortDeviceId(device.id)}
            </span>
          ) : (
            <Monitor className="h-3 w-3" aria-hidden />
          )
        }
        label={<span title={name}>{name}</span>}
        status={
          <StatusBadge
            status={deviceRowStatus(status)}
            palette={DEVICE_STATUS_PALETTE}
          />
        }
        time={
          <RowTime
            at={device.lastHeartbeat}
            verb="Last seen"
            absent={{
              label: "never",
              title: `Never seen. Registered ${absoluteTime(device.createdAt)}`,
            }}
            className="hidden @min-[28rem]/device:inline"
          />
        }
        attention={rowAttention(entry, step)}
        expanded={expanded}
        onToggle={onToggle}
      >
        <RecordDetail
          why={facts}
          problems={
            <DeviceCredentialPanel
              deviceId={device.id}
              deviceLabel={deviceLabel}
              posture={posture}
              overview={overview}
              overviewState={overviewState}
              now={now}
              noReportsAtAll={noReportsAtAll}
              view={view}
              action={action}
              onAuthenticate={onAuthenticate}
              onRevoke={onRevoke}
            />
          }
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={onDeregister}
              className="border-destructive/50 text-destructive hover:bg-destructive/10"
              data-testid="device-deregister-button"
              data-ui-bridge-id={`runners.device.${device.id}.deregister`}
            >
              <XCircle className="w-4 h-4 mr-2" />
              Deregister
            </Button>
          }
          raw={
            <p className="break-all font-mono text-[11px] text-muted-foreground">
              Device ID: <span data-testid="device-id">{device.id}</span>
              {device.ipAddress ? ` · IP ${device.ipAddress}` : ""}
            </p>
          }
        />
      </RecordRow>
      {!expanded && facts}
    </div>
  );
}
