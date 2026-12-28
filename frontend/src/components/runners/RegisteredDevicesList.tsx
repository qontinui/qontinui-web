"use client";

/**
 * RegisteredDevicesList — every device paired to the account, the ones that
 * need someone first.
 *
 * The tally above the list partitions the same rows the list renders, so a
 * count, a badge and a filter cannot disagree. `deviceAttention.ts` owns the
 * order, the reasons and the next steps; this component reads, renders and
 * sends.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download,
  KeyRound,
  Loader2,
  LogIn,
  Monitor,
  RefreshCw,
  WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { CollapsiblePanel } from "@/components/console/CollapsiblePanel";
import { FilterTabs, type FilterTab } from "@/components/console/FilterTabs";
import {
  RecordList,
  type RecordListRenderContext,
} from "@/components/console/RecordList";
import { relativeTime } from "@/components/console/time";
import { useDeviceStatusStream } from "@/components/operations/useDeviceStatusStream";
import { useOptionalTenant } from "@/contexts/tenant-context";
import {
  runnerKeys,
  useDeleteRunner,
  useRegisteredDevices,
} from "@/hooks/useRunners";
import {
  getDeviceCredentialOverview,
  type DeviceCredentialOverview,
} from "@/lib/api/device_credentials";
import type { RegisteredDevice } from "@/types/runner";
import { DeviceRow, shortDeviceId } from "./DeviceRow";
import {
  buildDeviceEntries,
  isLeftover,
  orderDevices,
  type DeviceEntry,
} from "./deviceAttention";
import {
  DEVICE_STATUS_KINDS,
  DEVICE_STATUS_LABEL,
  tallyDevices,
  type DeviceStatusKind,
} from "./registeredDeviceStatus";
import {
  credentialView,
  indexCredentialOverview,
  normalizeDeviceId,
  resolveDevicePosture,
  type OverviewState,
} from "./deviceCredentialPosture";
import { useDeviceCredentialActions } from "./useDeviceCredentialActions";

const OVERVIEW_REFETCH_MS = 30000;

/** Query key for `GET /devices/credential-overview`. */
export const CREDENTIAL_OVERVIEW_KEY = [
  ...runnerKeys.all,
  "credential-overview",
];

/**
 * The clock the posture resolver is judged against. A runner that stops
 * reporting sends no frame to re-render anything, so without this tick its
 * last `live` would never go stale on screen (same 15 s tick as devops).
 */
const POSTURE_CLOCK_MS = 15_000;

type TallyTab = "all" | DeviceStatusKind;

/** `devices` undefined means the list has never been read: every count is `–`. */
function tallyTabs(
  devices: readonly RegisteredDevice[] | undefined,
  staleNote: string | null
): FilterTab<TallyTab>[] {
  const tally = devices && tallyDevices(devices);
  return [
    {
      id: "all",
      label: "All",
      count: devices?.length ?? null,
      countNote: staleNote,
      title: "Every registration. One computer can have several.",
    },
    ...DEVICE_STATUS_KINDS.map((kind) => ({
      id: kind,
      label: DEVICE_STATUS_LABEL[kind],
      count: tally?.[kind] ?? null,
      countNote: staleNote,
      attention: kind === "errored" && (tally?.errored ?? 0) > 0,
    })),
  ];
}

const FIRST_STEPS = [
  {
    icon: Download,
    label: "Download the Runner",
    description: "Get the Qontinui Runner app for your platform.",
  },
  {
    icon: LogIn,
    label: "Open it and sign in",
    description:
      "Sign in with your Qontinui account and approve the runner. It appears here once it connects.",
  },
];

function NoDevices() {
  return (
    <div className="mx-auto max-w-lg space-y-4 py-8">
      <h2 className="text-[14px] font-semibold text-foreground">
        No Registered Devices
      </h2>
      <ol className="space-y-3">
        {FIRST_STEPS.map((step) => (
          <li key={step.label} className="flex items-start gap-3">
            <step.icon
              className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <div>
              <p className="text-[14px] text-foreground">{step.label}</p>
              <p className="text-xs text-muted-foreground">
                {step.description}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild>
          <Link href="/download">
            <Download className="mr-2 h-4 w-4" />
            Download Runner
          </Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/runners?tab=pair">
            <KeyRound className="mr-2 h-4 w-4" />
            Pair with a code
          </Link>
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Use a code for a runner on a computer that cannot open a browser.
      </p>
    </div>
  );
}

/** What happened to one device of a "Deregister selected". */
interface RemovalResult {
  id: string;
  name: string;
  /** Null when it was removed; otherwise why it was not. */
  refused: string | null;
}

const nameOf = (device: RegisteredDevice) => device.name || "Unknown Device";

function NameAndId({ name, id }: { name: string; id: string }) {
  return (
    <>
      {name} <span className="font-mono text-xs">{shortDeviceId(id)}</span>
    </>
  );
}

function RemovalResults({
  results,
  onDismiss,
}: {
  results: readonly RemovalResult[];
  onDismiss: () => void;
}) {
  return (
    <div
      className="rounded-md border border-border bg-card/30 p-3 text-xs"
      role="status"
      data-testid="devices-removal-results"
    >
      <ul className="space-y-1">
        {results.map((r) => (
          <li key={r.id}>
            <NameAndId name={r.name} id={r.id} />
            {": "}
            {r.refused === null ? (
              "removed"
            ) : (
              <span className="text-destructive">
                not removed — {r.refused}
              </span>
            )}
          </li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" className="mt-2" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}

export function RegisteredDevicesList() {
  const {
    data: devices,
    error,
    refetch,
    isRefetching,
    dataUpdatedAt,
  } = useRegisteredDevices();

  // Credential posture: coord's `GET /coord/status` stream, read exactly as
  // `/admin/coord/devops` reads it. Subscribed ONCE here and shared by rows.
  const deviceStatus = useDeviceStatusStream();
  const activeTenantId = useOptionalTenant()?.activeTenantId ?? null;
  const overviewQuery = useQuery<DeviceCredentialOverview, Error>({
    queryKey: CREDENTIAL_OVERVIEW_KEY,
    queryFn: getDeviceCredentialOverview,
    // Keeps polling after a failed read: the panel hides an authorization it
    // cannot confirm, and only a good read brings it back.
    refetchInterval: OVERVIEW_REFETCH_MS,
    refetchIntervalInBackground: false,
  });
  const overviewById = useMemo(
    () => indexCredentialOverview(overviewQuery.data?.devices ?? []),
    [overviewQuery.data]
  );
  // A read that is paused while the browser is offline has neither data nor an
  // error, and is still not a read.
  const overviewState: OverviewState = overviewQuery.error
    ? "error"
    : overviewQuery.data
      ? "ok"
      : "loading";
  const queryClient = useQueryClient();
  const credentials = useDeviceCredentialActions(() => {
    void queryClient.invalidateQueries({ queryKey: CREDENTIAL_OVERVIEW_KEY });
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), POSTURE_CLOCK_MS);
    return () => clearInterval(t);
  }, []);

  const overviewOf = (device: RegisteredDevice) =>
    overviewById.get(normalizeDeviceId(device.id));
  const buildEntries = (rows: readonly RegisteredDevice[]) =>
    buildDeviceEntries(
      rows,
      (device) =>
        resolveDevicePosture(deviceStatus, device, activeTenantId, nowMs),
      (device, posture) =>
        credentialView(
          posture,
          overviewOf(device),
          overviewState,
          credentials.actionOf(device.id).authorized,
          nowMs
        ),
      nowMs
    );

  const [tab, setTab] = useState<TallyTab>("all");
  // One open row across both groups, by device id, so a poll that re-sorts the
  // list leaves the open row open.
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const deleteOne = useDeleteRunner();
  const [deregistering, setDeregistering] = useState<RegisteredDevice | null>(
    null
  );
  const confirmDeregister = async () => {
    if (!deregistering) return;
    // A refusal is reported by the mutation's own toast.
    await deleteOne.mutateAsync(deregistering.id).catch(() => {});
    setDeregistering(null);
  };

  const deleteMany = useDeleteRunner({ toasts: false });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** The rows the open confirmation names, fixed when it opened. */
  const [removing, setRemoving] = useState<RegisteredDevice[] | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  const [removals, setRemovals] = useState<RemovalResult[]>([]);
  const confirmRemoval = async () => {
    if (!removing) return;
    setRemovingBusy(true);
    // The rows were fixed when the dialog opened. Read again, so a device that
    // came online since is not removed.
    const fresh = await refetch();
    const stillLeftover = new Set(
      buildEntries(fresh.data ?? [])
        .filter(isLeftover)
        .map((e) => e.device.id)
    );
    const results: RemovalResult[] = [];
    for (const device of removing) {
      const refused = fresh.isError
        ? "the device list could not be read again"
        : !stillLeftover.has(device.id)
          ? "it has changed since you selected it"
          : await deleteMany.mutateAsync(device.id).then(
              () => null,
              (err: unknown) =>
                err instanceof Error && err.message
                  ? err.message
                  : "request failed"
            );
      results.push({ id: device.id, name: nameOf(device), refused });
    }
    setRemovals(results);
    setSelected(new Set());
    setRemoving(null);
    setRemovingBusy(false);
  };

  // Each automatic retry of a first read clears its error. Keep showing the
  // last one until a read succeeds.
  const [lastError, setLastError] = useState<Error | null>(null);
  if (error && error !== lastError) setLastError(error);
  const failure = devices ? null : (error ?? lastError);

  const removalResults = removals.length > 0 && (
    <RemovalResults results={removals} onDismiss={() => setRemovals([])} />
  );

  const asOf = dataUpdatedAt
    ? relativeTime(new Date(dataUpdatedAt).toISOString(), { now: nowMs })
    : null;
  const stale = error !== null && devices !== undefined;

  if (failure) {
    return (
      <div className="space-y-3">
        <FilterTabs
          tabs={tallyTabs(undefined, null)}
          active={tab}
          onChange={setTab}
          testIdPrefix="devices-tally"
        />
        <div
          className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card/30 p-4"
          role="alert"
        >
          <WifiOff className="h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1 basis-48">
            <h2 className="text-[14px] font-semibold text-foreground">
              Failed to Load Devices
            </h2>
            <p className="break-words text-xs text-muted-foreground">
              {failure.message || "An unexpected error occurred."} Trying again
              automatically.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={() => refetch()}>
            <RefreshCw className="mr-2 h-4 w-4" />
            Try Again
          </Button>
        </div>
      </div>
    );
  }

  if (devices?.length === 0 && !stale)
    return (
      <div className="space-y-3">
        {removalResults}
        <NoDevices />
      </div>
    );

  const entries = orderDevices(buildEntries(devices ?? []));
  const noReportsAtAll =
    deviceStatus.everSeeded &&
    deviceStatus.error === null &&
    entries.every((e) => e.posture.source === "none");
  // A tick does not outlive its row's place in the group: a device that comes
  // back later must be ticked again.
  const removable = new Set(entries.filter(isLeftover).map((e) => e.device.id));
  if ([...selected].some((id) => !removable.has(id)))
    setSelected(new Set([...selected].filter((id) => removable.has(id))));
  const shown =
    tab === "all" ? entries : entries.filter((e) => e.status === tab);
  const leftovers = shown.filter(isLeftover);
  const current = shown.filter((e) => !isLeftover(e));
  const selectedDevices = leftovers
    .map((e) => e.device)
    .filter((d) => selected.has(d.id));

  const renderDevice = (entry: DeviceEntry, ctx: RecordListRenderContext) => {
    const { id } = entry.device;
    return (
      <DeviceRow
        entry={entry}
        overview={overviewOf(entry.device)}
        overviewState={overviewState}
        now={nowMs}
        noReportsAtAll={noReportsAtAll}
        action={credentials.actionOf(id)}
        onAuthenticate={() =>
          void credentials.authenticate(
            id,
            overviewOf(entry.device),
            entry.posture.credential.kind
          )
        }
        onRevoke={() => credentials.revoke(id)}
        onDeregister={() => setDeregistering(entry.device)}
        expanded={ctx.expanded}
        onToggle={ctx.onToggle}
      />
    );
  };

  return (
    <div className="space-y-3">
      <FilterTabs
        tabs={tallyTabs(
          devices,
          stale ? `from the last successful read, ${asOf}` : null
        )}
        active={tab}
        onChange={setTab}
        testIdPrefix="devices-tally"
      />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {asOf && <span data-testid="devices-as-of">as of {asOf}</span>}
        {stale && (
          <span className="text-amber-200" role="status">
            The last refresh failed, so these rows may be out of date. Trying
            again automatically.
          </span>
        )}
        {overviewState === "error" && (
          <span className="text-amber-200" data-testid="devices-key-unknown">
            key state unknown: the credential overview could not be read
          </span>
        )}
        {isRefetching && (
          <Loader2 className="h-3 w-3 animate-spin" aria-label="Refreshing" />
        )}
      </div>

      {removalResults}

      {(!devices || current.length > 0 || leftovers.length === 0) && (
        <RecordList
          items={current}
          itemKey={(e) => e.device.id}
          loaded={devices !== undefined}
          expandedKey={expandedKey}
          onExpandedKeyChange={setExpandedKey}
          renderRow={renderDevice}
          empty={
            <p className="py-6 text-center text-xs text-muted-foreground">
              {tab === "all"
                ? "No devices."
                : `No device is ${DEVICE_STATUS_LABEL[tab].toLowerCase()}.`}
            </p>
          }
        />
      )}

      {leftovers.length > 0 && (
        <CollapsiblePanel
          title="Never seen or replaced"
          icon={<Monitor className="h-4 w-4 text-muted-foreground" />}
          summary={
            <span className="font-mono text-xs text-muted-foreground">
              {leftovers.length}
            </span>
          }
          defaultOpen={false}
          forceOpen={current.length === 0}
          className="p-3"
          data-testid="devices-never-seen"
        >
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Registrations that never connected, or that a newer one on the
                same host seems to have replaced.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="border-destructive/50 text-destructive hover:bg-destructive/10"
                disabled={selectedDevices.length === 0}
                onClick={() => setRemoving(selectedDevices)}
                data-testid="devices-deregister-selected"
              >
                Deregister selected ({selectedDevices.length})
              </Button>
            </div>
            <RecordList
              items={leftovers}
              itemKey={(e) => e.device.id}
              expandedKey={expandedKey}
              onExpandedKeyChange={setExpandedKey}
              renderRow={(entry, ctx) => {
                const { id } = entry.device;
                return (
                  <div className="flex items-start gap-2">
                    <Checkbox
                      className="mt-3"
                      checked={selected.has(id)}
                      onCheckedChange={(checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (checked === true) next.add(id);
                          else next.delete(id);
                          return next;
                        })
                      }
                      aria-label={`Select ${nameOf(entry.device)} ${shortDeviceId(id)}`}
                    />
                    <div className="min-w-0 flex-1">
                      {renderDevice(entry, ctx)}
                    </div>
                  </div>
                );
              }}
            />
          </div>
        </CollapsiblePanel>
      )}

      <ConfirmDestructiveDialog
        open={deregistering !== null}
        onOpenChange={(open) => {
          if (!open && !deleteOne.isPending) setDeregistering(null);
        }}
        title="Deregister this device?"
        description="This closes the device's connection and removes it from your fleet. The device can register itself again by reconnecting."
        confirmLabel={deleteOne.isPending ? "Deregistering…" : "Deregister"}
        busy={deleteOne.isPending}
        cancelDisabled={deleteOne.isPending}
        onConfirm={() => void confirmDeregister()}
        testId="device-deregister-dialog"
      >
        {deregistering && (
          <p>
            {nameOf(deregistering)}{" "}
            <span className="break-all font-mono text-xs">
              {deregistering.id}
            </span>
          </p>
        )}
      </ConfirmDestructiveDialog>

      <ConfirmDestructiveDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !removingBusy) setRemoving(null);
        }}
        title={`Deregister ${removing?.length ?? 0} ${removing?.length === 1 ? "device" : "devices"}?`}
        description="Each one is removed from your fleet. A device that is still in use can register itself again by reconnecting."
        confirmLabel={removingBusy ? "Deregistering…" : "Deregister"}
        busy={removingBusy}
        cancelDisabled={removingBusy}
        onConfirm={() => void confirmRemoval()}
        testId="devices-deregister-selected-dialog"
      >
        <ul className="max-h-60 space-y-1 overflow-y-auto">
          {removing?.map((device) => (
            <li key={device.id}>
              <NameAndId name={nameOf(device)} id={device.id} />
            </li>
          ))}
        </ul>
      </ConfirmDestructiveDialog>
    </div>
  );
}
