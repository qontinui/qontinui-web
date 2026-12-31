"use client";

import { useState, useCallback, useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Server,
  HeartPulse,
  Play,
  Terminal,
  RefreshCw,
  WifiOff,
  Cog,
  HardDrive,
  AlertTriangle,
} from "lucide-react";
import { MachineCard } from "./MachineCard";
import { DeviceStatusTile } from "./DeviceStatusTile";
import { TaskRunCard } from "./TaskRunCard";
import type { UseDeviceStatusStreamResult } from "./useDeviceStatusStream";
import { useSymbolClaimsStream } from "./useSymbolClaimsStream";
import { coordDeviceHostKey } from "./coordCredentialStatus";
import { formatBytes, POLL_INTERVAL_MS, relativeTime } from "./utils";
import { statusOnlyErrorText } from "@/lib/api/operations/base";
import { CollapsiblePanel, INERT } from "@/components/console";
import { cn } from "@/lib/utils";
import { SectionCaption, usePresentationMode } from "@/components/presentation";
import {
  DEVOPS_SOURCES,
  deviceStatusReadAsOf,
  latestInstant,
} from "./devOpsHeadline";
import { FAILURE_SENTENCE_WITHHELD } from "./presentedFailure";
import {
  anyVolumeReported,
  resolveMachineVolumes,
  tightestVolume,
  volumesReliabilityWarning,
  type VolumesFetch,
} from "./fleetVolumes";
import { useFleetVolumes } from "./useFleetVolumes";
import { volumeByteSeverity } from "./volumeGrade";
import { useSingleFlightPoll } from "./useSingleFlightPoll";
import { isCiRunnerDevice } from "./useFleetHealth";
import {
  fetchFleetStatus,
  fetchFleetTasks,
  type FleetHealthDevice,
} from "@/lib/api/operations/coordFleet";
import type { UseFleetHealthResult } from "./useFleetHealth";
import { resolveCiCapacity, type DevenvMachinesRead } from "./ciCapacity";
import {
  resolveMachineMaintenance,
  type MachinesRead,
} from "./maintenanceWindow";
import { resolveDeviceDrain } from "./fleetDrain";
import type { UseFleetDrainResult } from "./useFleetDrain";
import {
  describeMirrorFreshness,
  mergeCiRunners,
  type CiRunnerMirrorRead,
} from "./ciRunnerMirror";
import type {
  CiRunnerInfo,
  CiRunnersByHost,
  DeviceStatus,
  FleetStatus,
  AggregatedTaskRuns,
  MachineGroup,
  MachineVolumes,
  RunnerTaskRun,
  SymbolClaim,
} from "./types";

/** What the overview says for a runner `GET /fleet/tasks` declined to dial. */
const COLOCATED_TASKS_ADMIN_ONLY =
  "Tasks at this server's own address are limited to platform administrators.";

/** Stable empty identities — see the `useMemo` in `FleetOverview`. */
const EMPTY_DEVICES: FleetHealthDevice[] = [];
const EMPTY_FLEET: FleetStatus = {
  runners: [],
  claude_sessions: {},
  total_runners: 0,
  total_healthy: 0,
  total_running_tasks: 0,
  total_claude_sessions: 0,
};

// ============================================================================
// Helper: build machine groups from fleet status
// ============================================================================

function buildMachineGroups(
  fleet: FleetStatus,
  deviceStatusByHost: Map<string, DeviceStatus>,
  symbolClaimsByMachine: Map<string, SymbolClaim[]>,
  volumesFetch: VolumesFetch,
  /**
   * Coord's `/operations/fleet/health` devices.
   *
   * Always an array now: the mount that built this list WITHOUT the coord read
   * (the pipeline page) is gone as of Phase 4 of
   * `2026-08-25-coord-console-intent-and-devops-sections`, so every group ends
   * up with a `coordHealth` — `{matched: true, …}` or `{matched: false}`. An
   * EMPTY array is still a read that happened and found nothing, which is why
   * it is not the same as the old `null`.
   */
  coordDevices: FleetHealthDevice[],
  /**
   * The per-host CI facts, ALREADY MERGED by the caller.
   *
   * Merged rather than derived here so there is exactly one merged map per
   * render: the stat row counts off the same object the cards are built from,
   * and two `mergeCiRunners` calls would be two chances for the `CI Runners
   * x/y` badge and the rows beneath it to disagree.
   *
   * It matters that this is merged at all — the GitHub fleet's rows are
   * structurally invisible to `GET /operations/fleet` (coord's registrar writes
   * them with no `user_id` and no `capability_user_paired`, and the device read
   * requires both), so `fleet.ci_runners` alone is empty for exactly the hosts
   * an operator came here to look at. See `ciRunnerMirror.ts`.
   */
  ciRunners: CiRunnersByHost,
  /**
   * The fleet-health body's `runner_reports_scrape_up`, stamped onto every
   * matched row so a `null` runner report can be told apart from coord's own
   * read failing. `undefined` = a coord predating the flag.
   */
  runnerReportsScrapeUp: boolean | undefined
): MachineGroup[] {
  const byHost = new Map<string, MachineGroup>();
  const displayNames: Record<string, string> =
    fleet.machine_display_names ?? {};

  // The symbol-claims map is keyed by machine_id (UUID); the MachineGroup
  // is keyed by hostname. Symbol claims arrive from coord BEFORE the
  // matching device_status row (the supervisor's symbol_watcher daemon
  // is independent of the agent's /coord/status writer), so we
  // pre-resolve hostname → machine_id via device_status to look up
  // claims by hostname.
  const resolveClaims = (activity: DeviceStatus | undefined): SymbolClaim[] => {
    if (!activity) return [];
    return symbolClaimsByMachine.get(activity.device_id) ?? [];
  };

  // Same-device only. A `device-registry` row is keyed by the paired device's
  // OWN hostname, so this is the device reporting on itself. A `coord-mirror`
  // row is keyed `gh-runner-<name>@<repo>`, which never equals a workstation's
  // hostname — the machine ↔ GitHub-runner pairing this lookup used to be
  // mistaken for comes from the DECLARED `machine_ci_hosts` join instead
  // (`resolveMachineMaintenance` → `linkedCiHosts`, plan
  // `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place` §D2).
  const resolveCiRunner = (hostname: string): CiRunnerInfo | undefined => {
    const info = ciRunners[hostname];
    return info?.source === "coord-mirror" ? undefined : info;
  };

  const resolveVolumes = (
    hostname: string,
    activity: DeviceStatus | undefined,
    fallbackDeviceId?: string
  ): MachineVolumes =>
    resolveMachineVolumes(hostname, activity, volumesFetch, fallbackDeviceId);

  for (const runner of fleet.runners) {
    const hostname = runner.hostname ?? "unknown";
    let group = byHost.get(hostname);
    if (!group) {
      const activity = deviceStatusByHost.get(hostname);
      group = {
        hostname,
        displayName: displayNames[hostname],
        runners: [],
        claudeSessions: fleet.claude_sessions[hostname] ?? [],
        currentActivity: activity,
        currentlyEditing: resolveClaims(activity),
        ciRunner: resolveCiRunner(hostname),
        volumes: resolveVolumes(hostname, activity),
      };
      byHost.set(hostname, group);
    }
    group.runners.push(runner);
  }

  // Also add hostnames that only have Claude sessions (no runner)
  for (const [hostname, sessions] of Object.entries(fleet.claude_sessions)) {
    if (!byHost.has(hostname)) {
      const activity = deviceStatusByHost.get(hostname);
      byHost.set(hostname, {
        hostname,
        displayName: displayNames[hostname],
        runners: [],
        claudeSessions: sessions,
        currentActivity: activity,
        currentlyEditing: resolveClaims(activity),
        ciRunner: resolveCiRunner(hostname),
        volumes: resolveVolumes(hostname, activity),
      });
    }
  }

  // ...and any hostnames that ONLY appear in device_status (an agent
  // posted to /coord/status from a machine that's not running a runner
  // and has no CC session detected). Surface them so the operator
  // sees the device-status row in context rather than hidden inside
  // the bottom-of-page DeviceStatusTile alone.
  for (const [hostname, currentActivity] of deviceStatusByHost.entries()) {
    if (!byHost.has(hostname)) {
      byHost.set(hostname, {
        hostname,
        displayName: displayNames[hostname],
        runners: [],
        claudeSessions: [],
        currentActivity,
        currentlyEditing: resolveClaims(currentActivity),
        ciRunner: resolveCiRunner(hostname),
        volumes: resolveVolumes(hostname, currentActivity),
      });
    }
  }

  // ...and any host that is PURELY CI infrastructure. The backend excludes
  // CI-runner devices from `fleet.runners` (that is the categorisation), so a
  // dedicated CI host reaches this point with no group at all. These are live
  // infrastructure, not clutter: they must stay in the fleet, just in their own
  // category rather than padding the workstation list. Any host that already
  // has a group keeps it and is NOT reclassified.
  //
  // For MIRROR rows the "already has a group" case is unreachable rather than
  // merely rare: `ci_runner_registrar::hostname_for` mints a synthetic
  // `gh-runner-<name>`, which never equals a machine's hostname. So a physical
  // CI host appears TWICE by design — once as its workstation card, once as the
  // GitHub registration it hosts — and those are genuinely two coord devices
  // with two different capability sets. Do not "fix" that by joining on
  // hostname; the two rows answer different questions.
  for (const hostname of Object.keys(ciRunners)) {
    if (!byHost.has(hostname)) {
      const activity = deviceStatusByHost.get(hostname);
      byHost.set(hostname, {
        hostname,
        displayName: displayNames[hostname],
        runners: [],
        claudeSessions: [],
        currentActivity: activity,
        currentlyEditing: resolveClaims(activity),
        ciRunner: ciRunners[hostname],
        isCiInfrastructure: true,
        // The runner inventory has no row for this host — it reached the list
        // through the CI mirror alone. Saying so is what keeps the card footer
        // on "runners: unknown · CC sessions: unknown" instead of the measured
        // "0 of 0 healthy · 0 CC sessions" an exclusion is not. Before the
        // mirror existed these hosts arrived through the `coordDevices` loop
        // below, which sets the same flag; the mirror now claims them first, so
        // it has to set it too or Phase 2 silently converts an unknown into a
        // zero.
        coordHealthOnly: true,
        // CI hosts get REAL disk telemetry, not an exemption. A dedicated CI
        // box is exactly the machine whose disk fills with build artifacts —
        // resolving this to a placeholder would blind the one category that
        // most needs watching.
        // The mirror row's own `device_id` is the fallback key. Without it a
        // `gh-runner-*` row resolves volumes by a SYNTHETIC hostname, misses,
        // and renders "no coord device row in view" for a device coord plainly
        // has — directly under the comment above promising real telemetry.
        volumes: resolveVolumes(
          hostname,
          activity,
          ciRunners[hostname]?.deviceId
        ),
      });
    }
  }

  // ...and coord's own device list, when this mount was given it. This is the
  // MERGE the Dev Ops Overview exists for: one row per machine carrying both
  // coord's `DeviceState` and the runner/session/CI facts, rather than two
  // lists with two notions of "healthy" on one page.
  //
  // A coord device that matches no group does NOT vanish — it becomes a row
  // whose runner-side facts are UNKNOWN (`coordHealthOnly`). A group that
  // matches no coord device gets `{matched: false}`, which renders `unknown`
  // too, and says why.
  for (const device of coordDevices) {
    // The one spelling of this join key — the strip's credential rollup
    // (`summarizeCoordCredentials`) resolves each device's heartbeat bag
    // through the same function, so the strip and these rows agree for every
    // device keyed the same way. Two coord devices sharing a hostname fold
    // onto one row here (last writer wins), but the rollup counts both; each
    // side reads a stream report only when its `device_id` matches.
    const hostname = coordDeviceHostKey(device);
    const group = byHost.get(hostname);
    const join = {
      matched: true as const,
      device_id: device.device_id,
      state: device.state,
      // Coord's own hostname, carried through rather than re-derived from the
      // group key: the group may be keyed on the device id (when coord serves
      // no hostname), and the card's title is an operator alias. Anything that
      // names this device to an operator needs coord's identity, not either.
      hostname: device.hostname,
      // Coord's credential verdict for this device, carried through rather
      // than dropped (plan
      // `2026-09-12-runner-loads-with-an-expired-coord-credential-and-tells-nobody`
      // Phase 5). `undefined` here is UNKNOWN and renders as such — it is NOT
      // normalised to `{dark: false}`, which would be this join inventing a
      // measurement coord never made.
      credential_dark: device.credential_dark,
      // Coord's runner-database verdict (plan
      // `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord`
      // Phase 6), verbatim for the same reason: `undefined`/`null` is
      // UNKNOWN, never `ok`.
      runner_database: device.runner_database,
      // The runner's own reports (plan
      // `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
      // Phase 5), carried through verbatim for the same reason as
      // `credential_dark`: `undefined`/`null` is UNKNOWN, and normalising it
      // to `[]` here would be this join inventing a measurement.
      wedge_incidents: device.wedge_incidents,
      capability: device.capability,
      runner_reports: device.runner_reports,
      runner_reports_scrape_up: runnerReportsScrapeUp,
      // Per-lane freshness, carried through verbatim for the same reason:
      // `null` (read failed) and `undefined` (coord predates the field) are
      // UNKNOWN, and normalising either to `[]` would be this join inventing
      // a "no stale lanes" measurement.
      stale_lanes: device.stale_lanes,
      sample_stale_after_secs: device.sample_stale_after_secs,
      ciRunner: isCiRunnerDevice(device),
      // Carried so the row can name `not_listed` and age `ci_unrefreshed`
      // (`deviceRowStateLabel`); absent stays absent, never invented.
      ci_runner_status: device.ci_runner_status,
      last_seen_at: device.last_seen_at,
    };
    if (group) {
      group.coordHealth = join;
      continue;
    }
    const activity = deviceStatusByHost.get(hostname);
    byHost.set(hostname, {
      hostname,
      displayName: displayNames[hostname],
      runners: [],
      claudeSessions: [],
      currentActivity: activity,
      currentlyEditing: resolveClaims(activity),
      ciRunner: resolveCiRunner(hostname),
      volumes: resolveVolumes(hostname, activity, device.device_id),
      coordHealth: join,
      coordHealthOnly: true,
      // Coord's own capability read classifies a row nothing else claimed: a
      // CI-runner registration stays CI infrastructure even when the mirror
      // poll that usually claims it first is loading or has failed. A group
      // some other source already built keeps its category — a workstation
      // that also hosts a runner is still a workstation.
      ...(join.ciRunner ? { isCiInfrastructure: true } : {}),
    });
  }
  for (const group of byHost.values()) {
    if (!group.coordHealth) group.coordHealth = { matched: false };
  }

  // Sort: healthy machines first, then alphabetically
  return Array.from(byHost.values()).sort((a, b) => {
    const aHealthy = a.runners.some((r) => r.derivedStatus === "healthy")
      ? 0
      : 1;
    const bHealthy = b.runners.some((r) => r.derivedStatus === "healthy")
      ? 0
      : 1;
    if (aHealthy !== bHealthy) return aHealthy - bHealthy;
    return a.hostname.localeCompare(b.hostname);
  });
}

// ============================================================================
// Stat badge component
// ============================================================================

/**
 * A runner-inventory count, or `unknown` when the inventory has not been read.
 *
 * These badges used to read `fleet?.total_runners ?? 0`, which rendered an
 * unread (or failed) inventory as "Runners 0 · Healthy 0" — UNKNOWN wearing a
 * zero, the one thing a fleet page must never show (plan
 * `2026-10-23-console-presentation-spaces` Phase 7: "UNKNOWN never zero on
 * every figure"). A failed latest read KEEPS the last inventory, so this is
 * `unknown` only while nothing has been read at all; the "partial error" badge
 * beside the row already says a retained one may be stale.
 */
function inventoryCount(
  fleet: FleetStatus | null,
  pick: (f: FleetStatus) => number
): number | string {
  return fleet ? pick(fleet) : "unknown";
}

function StatBadge({
  icon: Icon,
  label,
  value,
  variant = "outline",
}: {
  icon: React.ElementType;
  label: string;
  value: number | string;
  variant?: "outline" | "default" | "success" | "warning" | "destructive";
}) {
  return (
    <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-muted/30">
      <Icon className="h-4 w-4 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">{label}</span>
      <Badge variant={variant} className="ml-auto text-xs">
        {value}
      </Badge>
    </div>
  );
}

// ============================================================================
// Main FleetOverview
// ============================================================================

export interface FleetOverviewProps {
  /**
   * Coord's device-liveness read (`useFleetHealth`).
   *
   * REQUIRED since Phase 4 of
   * `2026-08-25-coord-console-intent-and-devops-sections`, which deleted the
   * pipeline page's mount — the only caller that ever omitted it. This list IS
   * the machine list: coord's `DeviceState` is merged onto each row, the
   * per-device cross-links ride along, and a coord device that appears in no
   * runner inventory gets a row of its own rather than disappearing. That is
   * why the Dev Ops Overview has exactly ONE machine list and no separate
   * health card.
   *
   * Do not make this optional again to serve a second mount. The optional arm
   * was a SECOND definition of "healthy" rendered beside this one, and two
   * notions of healthy on one console is a correctness defect, not a layout
   * preference.
   */
  health: UseFleetHealthResult;
  /**
   * The devenv machine roster (`useDevenvMachines`), supplied by the Dev Ops
   * Overview so each row can resolve its CI-capacity join and mount the shared
   * `CiNodeConfigPanel` behind a collapsed disclosure.
   *
   * This component neither reads it nor caches it: the page owns the one read
   * and this passes the resolved join down. Required for the same reason
   * `health` is — the mount that omitted it is gone, and a row that resolves
   * the join from nothing would be reporting on a read nobody made.
   */
  ciMachines: DevenvMachinesRead;
  /**
   * Coord's machines and their maintenance windows (`useFleetMachines`) —
   * plan `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place`
   * §D7. Each card shows its maintenance badge and links to the one page that
   * changes it; the declared machine ↔ CI-host join also tells a workstation
   * card which GitHub runner it hosts.
   *
   * Owned by the page and passed down, exactly like `health` and
   * `ciMachines`: one read for the whole list, never one per card, so every
   * row on the page agrees about what is paused.
   *
   * Required, and deliberately not optional. An optional arm would let a mount
   * render machine rows carrying no maintenance state at all, which at a
   * glance is indistinguishable from a fleet with nothing paused — and "this
   * machine is taking no new work" is exactly the fact a reader needs before
   * concluding that an idle-looking row is a healthy one.
   */
  machines: MachinesRead;
  /**
   * Coord's raw drain read (`useFleetDrain`). A drain set OUTSIDE any
   * maintenance window — an agent's `coord_fleet_drain`, a legacy row — is a
   * real hold the machines read does not describe, so a card with no window
   * but an active drain reads "Drained (outside a window)", and a card whose
   * drain read failed reads UNKNOWN rather than in service. Read-only here;
   * the Machine Maintenance page is where it is released. `asOfMs` dates the
   * presentation lens's provenance chip.
   */
  drain: UseFleetDrainResult;
  /**
   * The live `coord.device_status` stream (`useDeviceStatusStream`) — each
   * machine's current activity and the runner's own `details` bag, including
   * its `coord_credential` report.
   *
   * Owned by the page and passed down, exactly like `health`, `ciMachines` and
   * `machines`. The hook opens a REST seed and a WebSocket PER CALL, so the page
   * holds the one subscription and hands it to every consumer: this list, the
   * `DeviceStatusTile` inside it, and the health strip's credential rollup,
   * which must see the same bag these rows resolve against or the strip and
   * the rows disagree about which machines are measured.
   *
   * Required, and deliberately not optional: a mount that called the hook here
   * again would be a second socket on the same page, and one that passed
   * nothing would render every row's activity and credential report as absent.
   */
  deviceStatus: UseDeviceStatusStreamResult;
  /**
   * The page's ticking clock (epoch ms), handed to each row's credential
   * resolution. A runner report goes stale by time alone, so the rows must
   * re-resolve on a tick rather than only when a read lands — and on the SAME
   * clock as the strip's rollup, or the two could disagree for up to a tick.
   * Required for the same reason `deviceStatus` is.
   */
  nowMs: number;
  /**
   * Coord's CI-runner mirror (`useCiRunnerMirror`), supplied by the Dev Ops
   * Overview — plan `2026-08-20-fleet-page-runner-enable-disable-switch`
   * Phase 2.
   *
   * Required, like the others: a mount that omitted it would render the
   * GitHub fleet's hosts with no labels at all, which reads as "this host
   * advertises nothing" rather than as "nobody looked". This component neither
   * reads nor caches it; the page owns the one poll.
   */
  ciRunnerMirror: CiRunnerMirrorRead;
}

export function FleetOverview({
  health,
  ciMachines,
  machines,
  drain,
  deviceStatus,
  nowMs,
  ciRunnerMirror,
}: FleetOverviewProps) {
  const [fleet, setFleet] = useState<FleetStatus | null>(null);
  const [tasks, setTasks] = useState<AggregatedTaskRuns | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  // When the runner inventory last ANSWERED. `lastUpdated` is the refresh
  // loop's clock — it is stamped even when the inventory read failed — so it
  // cannot date the inventory itself; the presentation chip reads this.
  const [inventoryAsOf, setInventoryAsOf] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Disk telemetry is its own 30 s, single-flight, no-retry poll now — see
  // `useFleetVolumes` for why it left this component's 5 s loop.
  const volumes = useFleetVolumes();

  // `/fleet` and `/fleet/tasks` are web-local reads (the runner registry and
  // the in-process beacon), not coord proxies, so they keep `httpClient`'s
  // default retries. The loop is still single-flight: a tick that finds the
  // previous refresh outstanding is skipped rather than stacked on top of it.
  const fetchData = useCallback(async (isCurrent: () => boolean) => {
    try {
      const [fleetRes, tasksRes] = await Promise.allSettled([
        fetchFleetStatus(),
        fetchFleetTasks(),
      ]);

      // A 2xx whose body does not parse is not "unreachable": it fails the
      // whole refresh with its own message, as it did when this component
      // parsed the Response itself — tasks are skipped and `lastUpdated` is
      // not stamped. The same holds for `/fleet/tasks` below.
      if (
        fleetRes.status === "rejected" &&
        fleetRes.reason instanceof SyntaxError
      ) {
        throw fleetRes.reason;
      }

      if (fleetRes.status === "fulfilled") {
        if (!isCurrent()) return;
        setFleet(fleetRes.value);
        setInventoryAsOf(Date.now());
        setError(null);
      } else {
        if (!isCurrent()) return;
        // A non-2xx reads `HTTP <status>`, as it always has; a transport
        // failure is its own message.
        const reason = statusOnlyErrorText(
          fleetRes.reason,
          String(fleetRes.reason)
        );
        setError(`Operations API unreachable: ${reason}`);
      }

      if (
        tasksRes.status === "rejected" &&
        tasksRes.reason instanceof SyntaxError
      ) {
        throw tasksRes.reason;
      }

      if (tasksRes.status === "fulfilled") {
        if (!isCurrent()) return;
        setTasks(tasksRes.value);
      } else {
        if (!isCurrent()) return;
        // Tasks endpoint failing is non-critical
        setTasks({ task_runs: [], total: 0 });
      }

      setLastUpdated(new Date());
    } catch (err) {
      if (!isCurrent()) return;
      const message =
        err instanceof Error ? err.message : "Failed to reach operations API";
      setError(message);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  // Initial fetch + polling
  const { refresh: refreshFleet } = useSingleFlightPoll(
    fetchData,
    POLL_INTERVAL_MS
  );

  const symbolClaims = useSymbolClaimsStream();

  // Stable identity: `?? []` would allocate a fresh array every render and
  // defeat the memo below.
  const coordDevices = health.data?.devices ?? EMPTY_DEVICES;
  const runnerReportsScrapeUp = health.data?.runner_reports_scrape_up;

  // The mirror WINS for status and labels where both carry a host: it is the
  // copy derived from GitHub's own listing, and the routing verdict has to be
  // computed from that one. A mirror read that has not answered contributes
  // nothing and removes nothing. Computed ONCE, here, and handed to both the
  // row builder and the stat row.
  const mergedCiRunners = useMemo(
    () => mergeCiRunners(fleet?.ci_runners ?? {}, ciRunnerMirror),
    [fleet, ciRunnerMirror]
  );

  const machineGroups = useMemo(
    () =>
      fleet
        ? buildMachineGroups(
            fleet,
            deviceStatus.byHostname,
            symbolClaims.byMachine,
            volumes,
            coordDevices,
            mergedCiRunners,
            runnerReportsScrapeUp
          )
        : // The runner-inventory read failed or has not landed, but coord's
          // device list may have. Those machines still exist — render them
          // with their runner-side facts UNKNOWN rather than showing nothing,
          // which would read as an empty fleet.
          buildMachineGroups(
            EMPTY_FLEET,
            deviceStatus.byHostname,
            symbolClaims.byMachine,
            volumes,
            coordDevices,
            mergedCiRunners,
            runnerReportsScrapeUp
          ),
    [
      fleet,
      deviceStatus.byHostname,
      symbolClaims.byMachine,
      volumes,
      coordDevices,
      mergedCiRunners,
      runnerReportsScrapeUp,
    ]
  );

  // Counted off the MERGED map the cards are built from, not off
  // `fleet.ci_runners` — which is empty for the GitHub fleet, and was the
  // reason the `CI Runners x/y` stat read `0/0` beside three live hosts.
  //
  // `idle`/`busy` explicitly, never `!== "offline"`. With `unknown` now a real
  // status, the negative form would count a runner nobody has heard from as
  // active — a wrong number in the direction that hides a problem.
  const activeCiRunners = useMemo(
    () =>
      Object.values(mergedCiRunners).filter(
        (ci) => ci.status === "idle" || ci.status === "busy"
      ).length,
    [mergedCiRunners]
  );

  const totalCiRunners = useMemo(
    () => Object.keys(mergedCiRunners).length,
    [mergedCiRunners]
  );

  /**
   * Fleet-level headline: the TIGHTEST volume anywhere in the fleet — the
   * number that actually predicts the next "0 bytes free" incident. Never
   * renders `0 B` and never renders green without a reading behind it.
   *
   * The no-number cases are LABELLED DIFFERENTLY, because this badge is the
   * first thing an operator looks at and they are different facts: "not read"
   * (the fleet-volumes read did not answer — says nothing about any disk) vs
   * "none reported" (the read answered, and no device has telemetry yet) vs
   * "unknown" (rows were reported, and none is a writable disk whose space
   * could be graded).
   * Collapsing both into "unknown" is the same conflation the parse layer was
   * fixed for.
   */
  const worstFreeVolume = useMemo(() => tightestVolume(volumes), [volumes]);
  const worstSeverity = worstFreeVolume
    ? volumeByteSeverity(worstFreeVolume)
    : null;
  const volumesRead = volumes.state === "ok";
  /**
   * Set when the response was only PARTLY readable. The rows that were dropped
   * named no device, so they cannot be attributed to a machine — which means
   * the "no telemetry" labels on the cards below are unreliable for this
   * refresh, and the page has to say so where the operator will see it rather
   * than silently under-reporting.
   */
  const volumesWarning = volumesReliabilityWarning(volumes);

  const runningTasks: RunnerTaskRun[] = useMemo(
    () =>
      (tasks?.task_runs ?? []).filter((t) => {
        const s = t.status.toLowerCase();
        return s === "running" || s === "in_progress";
      }),
    [tasks]
  );

  // The as-of of the two reads whose bodies date their ROWS, not themselves:
  // the newest disk measurement coord holds, and the device-status read
  // (`deviceStatusReadAsOf`). UNKNOWN (null) while a read has not answered or
  // dates nothing.
  const diskAsOf = useMemo(
    () =>
      volumes.state === "ok"
        ? latestInstant(
            [...volumes.byDevice.values()].flatMap((entry) =>
              entry.volumes.map((v) => v.observed_at)
            )
          )
        : null,
    [volumes]
  );
  const deviceStatusAsOf = deviceStatusReadAsOf(deviceStatus);

  // The presentation lens (plan `2026-10-23-console-presentation-spaces`
  // Phase 7). The section caption states the source and as-of of EVERY read
  // whose numbers this list shows — the runner inventory, coord's device
  // health, the CI-runner mirror, the disk telemetry, the drain states and the
  // device-status reports — and renders in every branch below, so an outsider
  // is told what this list is even while it loads or has failed. Nothing here
  // renders for the operator.
  const { presenting } = usePresentationMode();
  const caption = (
    <SectionCaption
      id="dev-ops.machines"
      sources={[
        { source: DEVOPS_SOURCES.runnerInventory, asOf: inventoryAsOf },
        { source: DEVOPS_SOURCES.fleetHealth, asOf: health.asOfMs },
        {
          source: DEVOPS_SOURCES.ciRunnerMirror,
          asOf: ciRunnerMirror.state === "ok" ? ciRunnerMirror.asOf : null,
        },
        { source: DEVOPS_SOURCES.diskTelemetry, asOf: diskAsOf },
        {
          source: DEVOPS_SOURCES.drainState,
          // Only an answered read is dated: an unknown one is UNKNOWN as of
          // nothing, whatever the last good read was.
          asOf: drain.read.state === "ok" ? drain.asOfMs : null,
        },
        { source: DEVOPS_SOURCES.deviceStatus, asOf: deviceStatusAsOf },
      ]}
    />
  );

  // ---- Loading state ----
  if (loading) {
    return (
      <>
        {caption}
        <div className="space-y-6 p-6">
          <div className="flex items-center gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-40 rounded-lg" />
            ))}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-48 rounded-xl" />
            ))}
          </div>
        </div>
      </>
    );
  }

  // ---- Error / empty state ----
  // Fleet API unreachable. The device-status stream is a separate request
  // path (the coord proxy + WS bridge), so it may still have data — render
  // the tile alongside the fleet-error notice rather than short-circuiting
  // it out.
  if (error && !fleet && coordDevices.length === 0) {
    return (
      <TooltipProvider delayDuration={200}>
        {caption}
        <div className="space-y-6">
          <div className="flex flex-col items-center justify-center gap-4 py-12 text-muted-foreground">
            <WifiOff className="h-12 w-12 opacity-40" />
            <p className="text-lg font-medium">Backend Unreachable</p>
            {/* The request's own text, and the operator's next step, are not
                for an outsider: they read that the inventory could not be
                read (D3.3). */}
            <p className="text-sm max-w-md text-center">
              {presenting ? FAILURE_SENTENCE_WITHHELD : error}
            </p>
            {!presenting && (
              <p className="text-xs">
                Make sure the backend is running at{" "}
                <code className="bg-muted px-1 rounded">localhost:8000</code>{" "}
                and the operations endpoints are deployed.
              </p>
            )}
          </div>
          <DeviceStatusTile stream={deviceStatus} />
        </div>
      </TooltipProvider>
    );
  }

  // Empty means there is genuinely no machine to draw. This used to key off
  // `total_runners`/`total_claude_sessions` alone, which hid device-status-only
  // and CI-only hosts behind a "No runners online" panel even though the list
  // had rows for them — and would now hide coord's own devices the same way.
  const isEmpty = machineGroups.length === 0;

  return (
    <TooltipProvider delayDuration={200}>
      {caption}
      <CollapsiblePanel
        data-testid="coord-devops-machines"
        storageKey="devops:machines"
        icon={<Server className="h-4 w-4" />}
        // Merged, this is not "an overview of the fleet" beside a second
        // machine list — it IS the machine list, so it is named for what its
        // rows are.
        title="Machines"
        summary={
          <Badge variant="outline" className="text-[10px]">
            {machineGroups.length}
          </Badge>
        }
      >
        <div className="space-y-6">
          {/* A PARTLY readable fleet-volumes response. This sits ABOVE the
              cards, not in a footnote, because it changes how the cards below
              must be read: the skipped rows named no device, so any machine
              shown without telemetry may in fact have reported. */}
          {volumesWarning && (
            <div
              className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 px-3 py-2"
              role="status"
              data-operations-volumes-partial
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-500" />
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-500">
                  Disk telemetry only partly readable
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {volumesWarning}
                </p>
              </div>
            </div>
          )}

          {/* The coord health read's own failure. Reported next to the rows it
              affects rather than swallowed: with the read down, every row's
              coord state below is the LAST one seen, not a current one. */}
          {health.error && (
            <div
              className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 px-3 py-2"
              role="status"
              data-testid="coord-devops-health-error"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-500" />
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-500">
                  Coord fleet-health read failed
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {health.error} -- the coord state on each row below is the
                  last one read, not a current one, and a machine coord has
                  learned about since may be missing entirely.
                </p>
              </div>
            </div>
          )}

          {/* The CI-runner label mirror's own provenance and age — plan
              `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 2,
              §5 Q2. Stated ABOVE the rows rather than in a footnote, because
              it changes what the label chips below mean: they are the set
              coord's ~60s registrar poll last mirrored from GitHub, not a live
              read of GitHub, and a page that implies otherwise will one day
              tell an operator a delabelled host is fine. When the read failed,
              the same line says the label state is UNKNOWN — never that a host
              advertises nothing. In presentation mode the section caption's
              CI-runner-mirror chip states the same read's as-of instead, and
              this operator sentence (coord's window constant, its row-count
              faults) is not rendered. */}
          {!presenting && (
            <p
              className="text-xs text-muted-foreground"
              data-testid="ci-runner-mirror-freshness"
              data-ci-runner-mirror={ciRunnerMirror.state}
            >
              {describeMirrorFreshness(ciRunnerMirror)}
            </p>
          )}

          {/* Machine cards grid */}
          {isEmpty ? (
            <div
              className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-3"
              data-testid="coord-devops-machines-empty"
            >
              <Server className="h-10 w-10 opacity-30" />
              <p className="text-sm font-medium">No runners online</p>
              {/* Where to go to connect one is the operator's next step, not
                  something an outsider can act on. */}
              {!presenting && (
                <p className="text-xs max-w-sm text-center">
                  Connect a runner via Settings → Backend Connection, or launch
                  a Claude Code session on any machine to see it here.
                </p>
              )}
            </div>
          ) : (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                Machines
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {machineGroups.map((group) => (
                  <MachineCard
                    key={group.hostname}
                    machine={group}
                    nowMs={nowMs}
                    onRenamed={refreshFleet}
                    // The maintenance join, resolved here from the page's ONE
                    // machines read. A row that names no machine (no matched
                    // coord device, not a CI registration) gets none, rather
                    // than a badge claiming it is in service.
                    maintenance={
                      resolveMachineMaintenance(
                        machines,
                        {
                          deviceId: group.coordHealth?.matched
                            ? group.coordHealth.device_id
                            : undefined,
                          hostname: group.hostname,
                        },
                        mergedCiRunners,
                        nowMs,
                        group.coordHealth?.matched
                          ? resolveDeviceDrain(
                              drain.read,
                              group.coordHealth.device_id,
                              nowMs
                            )
                          : null
                      ) ?? undefined
                    }
                    // The join is resolved here, per row, from the page's one
                    // read — never fetched per card. A row coord's health read
                    // does not name has no `device_id` to match on, and says
                    // so rather than claiming no machine is linked.
                    ciCapacity={
                      ciMachines
                        ? resolveCiCapacity(
                            ciMachines,
                            group.coordHealth?.matched
                              ? group.coordHealth.device_id
                              : undefined
                          )
                        : undefined
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {/* Device status broadcast (qontinui-coord Phase 6 Item 3) */}
          <DeviceStatusTile stream={deviceStatus} />

          {/* Summary stats row */}
          <div className="flex flex-wrap items-center gap-3">
            <StatBadge
              icon={Server}
              label="Runners"
              value={inventoryCount(fleet, (f) => f.total_runners)}
            />
            <StatBadge
              icon={HeartPulse}
              label="Healthy"
              value={inventoryCount(fleet, (f) => f.total_healthy)}
              // No inventory is neither healthy nor short: outline, never the
              // green a fleet with every runner healthy earns.
              variant={
                fleet === null
                  ? "outline"
                  : fleet.total_healthy < fleet.total_runners
                    ? "warning"
                    : "success"
              }
            />
            <StatBadge
              icon={Play}
              label="Running Tasks"
              value={inventoryCount(fleet, (f) => f.total_running_tasks)}
            />
            <StatBadge
              icon={Terminal}
              label="CC Sessions"
              value={inventoryCount(fleet, (f) => f.total_claude_sessions)}
            />
            {totalCiRunners > 0 && (
              <StatBadge
                icon={Cog}
                label="CI Runners"
                value={`${activeCiRunners}/${totalCiRunners}`}
                variant={activeCiRunners > 0 ? "success" : "outline"}
              />
            )}
            <StatBadge
              icon={HardDrive}
              label="Tightest volume"
              value={
                worstFreeVolume
                  ? // The mount names a path someone chose; an outsider gets
                    // the figure without it (D3.3, as `VolumeRows` does).
                    presenting
                    ? `${formatBytes(worstFreeVolume.free_bytes)} free`
                    : `${formatBytes(worstFreeVolume.free_bytes)} free (${worstFreeVolume.volume})`
                  : !volumesRead
                    ? "not read"
                    : volumesWarning
                      ? "partial read"
                      : anyVolumeReported(volumes)
                        ? "unknown"
                        : "none reported"
              }
              variant={
                worstSeverity === "critical"
                  ? "destructive"
                  : worstSeverity === "warn"
                    ? "warning"
                    : worstSeverity === "ok"
                      ? "success"
                      : "outline"
              }
            />

            {/* Refresh indicator. `lastUpdated` is the refresh loop's own
                clock: it is stamped when the inventory read FAILED too, so
                it dates nothing an outsider reads (style guide §3.11, "A read
                is dated only by its answers"). Presentation mode drops it;
                the section caption's runner-inventory chip states that read's
                as-of instead. */}
            <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
              {!presenting && (
                <>
                  <RefreshCw
                    className="h-3 w-3 animate-spin"
                    style={{ animationDuration: "3s" }}
                  />
                  <span>
                    Updated{" "}
                    {lastUpdated
                      ? relativeTime(lastUpdated.toISOString())
                      : "--"}
                  </span>
                </>
              )}
              {error && (
                <Badge variant="destructive" className="text-[10px]">
                  partial error
                </Badge>
              )}
            </div>
          </div>

          {(tasks?.withheld_co_located ?? 0) > 0 && (
            <div
              role="status"
              className={cn("rounded-md border px-3 py-2 text-sm", INERT)}
              data-testid="fleet-tasks-withheld"
              data-ui-bridge-id="fleet-tasks-withheld"
            >
              <p className="font-medium text-foreground">
                {COLOCATED_TASKS_ADMIN_ONLY}
              </p>
              <p className="text-xs mt-1">
                {tasks?.withheld_co_located === 1
                  ? "1 runner beacon under your hosts gives this server's own address, so its tasks were not read."
                  : `${tasks?.withheld_co_located} runner beacons under your hosts give this server's own address, so their tasks were not read.`}{" "}
                The Running Tasks count is what the beacons report.
              </p>
            </div>
          )}

          {/* Active workflows */}
          {runningTasks.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                Active Workflows ({runningTasks.length})
              </h2>
              <div className="space-y-3">
                {runningTasks.map((task) => (
                  <TaskRunCard
                    key={`${task.runner_id}-${task.id}`}
                    task={task}
                  />
                ))}
              </div>
            </div>
          )}

          {/* All tasks (including completed/non-running) */}
          {tasks && tasks.task_runs.length > runningTasks.length && (
            <div>
              <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                All Task Runs ({tasks.total})
              </h2>
              <div className="space-y-3">
                {tasks.task_runs
                  .filter((t) => {
                    const s = t.status.toLowerCase();
                    return s !== "running" && s !== "in_progress";
                  })
                  .map((task) => (
                    <TaskRunCard
                      key={`${task.runner_id}-${task.id}`}
                      task={task}
                    />
                  ))}
              </div>
            </div>
          )}
        </div>
      </CollapsiblePanel>
    </TooltipProvider>
  );
}
