"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Monitor,
  Laptop,
  Terminal,
  Cpu,
  Circle,
  Pencil,
  Loader2,
  HardDrive,
  HelpCircle,
} from "lucide-react";
import type { Runner } from "@qontinui/shared-types";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import { renameMachine } from "@/lib/api/operations/coordFleet";
import {
  formatBytes,
  percentFree,
  readingAgeMs,
  relativeTime,
  VOLUME_STALE_AFTER_MS,
} from "./utils";
import {
  gradeVolume,
  isTempVolume,
  severityBarClass,
  severityTextClass,
} from "./volumeGrade";
import { VolumeInodeLine } from "./VolumeInodeLine";
import { StatusBadge } from "@/components/console";
import {
  MachineName,
  OperatorOnly,
  usePresentationMode,
  type MachineIdentity,
} from "@/components/presentation";
import {
  COORD_CREDENTIAL_PALETTE,
  coordCredentialPostureReason,
  reportedCoordCredential,
  reportedCoordCredentialFor,
  resolveCoordCredential,
} from "./coordCredentialStatus";
import { CiRunnerBadge } from "./CiRunnerBadge";
import {
  LANE_FRESHNESS_PALETTE,
  laneName,
  resolveLaneFreshness,
} from "./laneFreshnessStatus";
import { resolveRunnerReports } from "./runnerReportStatus";
import { RunnerReportsSection } from "./RunnerReportsSection";
import {
  DeviceCrossLinks,
  deviceRowStateLabel,
  deviceStateBadgeVariant,
} from "./FleetHealthSummary";
import { CiCapacityDisclosure } from "./CiCapacityDisclosure";
import type { CiCapacityJoin } from "./ciCapacity";
import type {
  MachineMaintenanceView,
  MaintenanceBadge,
} from "./maintenanceWindow";
import type { MachineGroup, MachineVolumes, VolumeReading } from "./types";

/**
 * What a coord drain of a GitHub Actions runner registration does and does
 * not do. Exported so the test asserts the rendered sentence rather than a
 * copy.
 */
export const CI_RUNNER_DRAIN_SCOPE =
  "GitHub Actions runner: a coord drain of it only removes it from coord's " +
  "merge-capacity count — GitHub still routes jobs to it by label. Pausing " +
  "CI on the Maintenance page drains every registration of the host AND " +
  "removes its routing labels at GitHub, and puts both back when the window " +
  "ends.";

/**
 * One tone per maintenance badge state. Amber for a pause that did not land as
 * asked, an expiring window, a raw drain and UNKNOWN — each is something to
 * look at, never the calm sky of a clean pause.
 */
const MAINTENANCE_BADGE_TONE: Record<
  Exclude<MaintenanceBadge["state"], "in_service">,
  string
> = {
  in_maintenance: "border-sky-500/40 text-sky-300",
  attention: "border-amber-500/40 text-amber-400",
  expired: "border-amber-500/40 text-amber-400",
  drained_outside: "border-amber-500/40 text-amber-400",
  unknown: "border-amber-500/40 text-amber-400",
};

interface MachineCardProps {
  machine: MachineGroup;
  /**
   * Called after a successful rename so the parent can re-fetch the fleet
   * payload and reconcile the authoritative `machine_display_names`. Optional —
   * when absent, the optimistic local name + the 10s poll keep the card honest.
   */
  onRenamed?: () => void;
  /**
   * This row's CI-capacity join (plan
   * `2026-08-25-coord-console-intent-and-devops-sections` Phase 2), resolved by
   * `resolveCiCapacity` from the page's one read of the devenv machine roster.
   *
   * Present ONLY on a list built with that read — the Dev Ops Overview mount.
   * `undefined` means this list was built WITHOUT it (the pipeline page), so
   * the card renders no CI-capacity block at all: an absence of the READ is not
   * a fact about the machine, and a "no machine record linked" notice on a page
   * that never looked would be one.
   */
  ciCapacity?: CiCapacityJoin;
  /**
   * This row's maintenance state and the link to the page that changes it,
   * resolved by `resolveMachineMaintenance` from the page's ONE machines read
   * — plan `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place`
   * §D7.
   *
   * The card carries NO lever of its own any more (it used to carry a
   * Drain/Undrain control): two controls over one state is how an operator
   * releases on one page what they are waiting on in the other. It shows the
   * badge and links to `/admin/coord/machine-maintenance`.
   *
   * `undefined` — a list built without the machines read, or a row that
   * names no machine — renders no maintenance block at all, the same
   * absence-of-the-read posture as `ciCapacity`.
   */
  maintenance?: MachineMaintenanceView;
  /**
   * The clock (epoch ms) the credential report's staleness is judged against.
   * The Dev Ops Overview passes its ticking clock so a report that ages past
   * its bound flips to `unknown` without waiting for a read; `undefined` falls
   * back to `Date.now()` at render.
   */
  nowMs?: number;
}

function OsIcon({ os }: { os: string }) {
  const lower = os.toLowerCase();
  if (lower === "windows" || lower.startsWith("win")) {
    return <Monitor className="h-4 w-4" />;
  }
  if (lower === "macos" || lower === "darwin") {
    return <Laptop className="h-4 w-4" />;
  }
  if (lower === "linux") {
    return <Terminal className="h-4 w-4" />;
  }
  return <Cpu className="h-4 w-4" />;
}

function osBadgeVariant(os: string): "default" | "secondary" | "outline" {
  const lower = os.toLowerCase();
  if (lower === "windows" || lower.startsWith("win")) return "default";
  if (lower === "macos" || lower === "darwin") return "secondary";
  return "outline";
}

/**
 * The three states a runner's health can be in.
 *
 * `unknown` is the state this dot GREW in disk-monitoring Phase 1 (plan
 * `2026-08-07-product-disk-monitoring-and-cleanup.md` step 11). The dot was
 * binary before, which meant a runner that had never reported rendered as the
 * same red as one that reported a problem — a read that failed and a
 * population that is genuinely bad must never render the same
 * (`silent-empty-is-unknown`).
 */
export type RunnerHealthState = "healthy" | "unhealthy" | "unknown";

/**
 * Classify a runner for {@link HealthDot}.
 *
 * A runner that has NEVER heartbeated is `unknown`, not `unhealthy`: nothing
 * has been measured about it. Likewise an unrecognised/absent `derivedStatus`
 * — an unreadable status is an unknown one, and must not be downgraded into a
 * verdict the data does not support.
 */
export function runnerHealthState(runner: Runner): RunnerHealthState {
  const status = runner.derivedStatus as string | null | undefined;
  if (status === "healthy") return "healthy";
  if (!runner.lastHeartbeat) return "unknown";
  if (!status || status === "unknown") return "unknown";
  return "unhealthy";
}

function HealthDot({
  state,
  heartbeat,
}: {
  state: RunnerHealthState;
  heartbeat: string | null;
}) {
  // The unknown state is distinguished by SHAPE as well as colour — a hollow
  // ring rather than a filled dot — so it is not lost to a red/grey confusion
  // or to a monochrome/colour-blind rendering.
  const className =
    state === "healthy"
      ? "h-3 w-3 fill-current text-green-500"
      : state === "unhealthy"
        ? "h-3 w-3 fill-current text-red-500"
        : "h-3 w-3 text-muted-foreground";

  const label =
    state === "healthy"
      ? `Healthy -- last seen ${relativeTime(heartbeat)}`
      : state === "unhealthy"
        ? `Unhealthy -- last seen ${relativeTime(heartbeat)}`
        : heartbeat
          ? `Unknown -- this runner's health has not been determined ` +
            `(last seen ${relativeTime(heartbeat)}). This is NOT the same as ` +
            `unhealthy: nothing has reported a problem, and nothing has ` +
            `reported health either.`
          : `Unknown -- this runner has NEVER reported. This is NOT the same ` +
            `as unhealthy: no health telemetry has ever been received from it.`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Circle
          className={className}
          aria-label={label}
          data-operations-health-dot={state}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Per-volume free-space rows — the disk-monitoring Phase 1 surface.
 *
 * Honesty rules this renders, all of them load-bearing (plan D10 / INV-D1):
 *
 * - **No telemetry ⇒ `UNKNOWN`.** Never `0`, never green. A device that has
 *   never reported and a read that failed both render as UNKNOWN, each with
 *   the reason it is unknown, and they are worded differently because they are
 *   different facts.
 * - **Stale telemetry renders its age** from coord's `observed_at` — the value
 *   is still shown (hiding it would be indistinguishable from "no disks") with
 *   a STALE marker so it is never mistaken for current.
 * - **A number that could not be computed says so.** An unusable `total_bytes`
 *   produces "unknown", not a 0 % bar.
 * - **The bar takes the worse of the byte and inode grades**, and the line under
 *   it names which one is low: a mount with no inodes left cannot hold a new
 *   file however many bytes are free.
 *
 * In presentation mode a volume is named by its position on the machine
 * ("Volume 2"), never by its mount: a mount point or a volume label is a path
 * or a name someone typed — `/home/<user>`, `/Volumes/<label>` — and can name
 * a person or a client (plan `2026-10-23-console-presentation-spaces` D3.3).
 * The figures and their ages are unchanged.
 */
function VolumeRows({ volumes }: { volumes: VolumeReading[] }) {
  const { presenting } = usePresentationMode();
  return (
    <div className="space-y-2">
      {volumes.map((v, i) => {
        const name = presenting ? `Volume ${i + 1}` : v.volume;
        const pct = percentFree(v.free_bytes, v.total_bytes);
        const usable = pct !== null;
        const ageMs = readingAgeMs(v.observed_at);
        const stale = ageMs === null || ageMs > VOLUME_STALE_AFTER_MS;

        // A free-space figure that did not arrive as a number has NO
        // severity — `volumeSeverity` returns `null` for it rather than
        // banding it green, which is precisely the fabricated-healthy render
        // this feature exists to remove. It renders muted instead.
        const grade = gradeVolume(v);
        const barColor = severityBarClass(grade.worst);
        // The byte figures keep the byte colour, so "95% free" is not red.
        const textColor = severityTextClass(grade.bytes);

        // The volume name alone is NOT guaranteed unique: the tolerant flat
        // parse groups by device, so a payload carrying the same volume twice
        // for one device yields two rows here. A duplicate React key logs a
        // warning and can mis-reconcile, so the index disambiguates.
        return (
          <div
            key={`${i}-${v.volume}`}
            data-operations-volume={presenting ? undefined : v.volume}
            data-volume-severity={grade.worst ?? "unknown"}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-sm font-medium">
                {name}{" "}
                {isTempVolume(v) && (
                  <span className="ml-1 font-sans text-[11px] font-normal text-muted-foreground">
                    temp
                  </span>
                )}{" "}
                {v.read_only === true && (
                  <span className="ml-1 font-sans text-[11px] font-normal text-muted-foreground">
                    read-only
                  </span>
                )}
              </span>
              <span className={`text-sm font-semibold ${textColor}`}>
                {formatBytes(v.free_bytes)} free
                <span className="text-muted-foreground font-normal">
                  {" of "}
                  {formatBytes(v.total_bytes)}
                </span>
              </span>
            </div>

            {/* Used/total bar. An unusable total renders no bar at all rather
                than a misleading empty one. */}
            {usable ? (
              <div
                className="mt-1 h-2 w-full rounded-full bg-muted overflow-hidden"
                role="img"
                aria-label={`${name}: ${pct}% free`}
              >
                <div
                  // The width is bytes used, near zero on a mount that is out
                  // of inodes; a low volume always shows some of its colour.
                  className={`h-full ${barColor} ${grade.lowOn ? "min-w-2" : ""}`}
                  style={{ width: `${Math.min(100, Math.max(0, 100 - pct))}%` }}
                />
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground italic">
                Capacity unknown -- coord reported no usable total for this
                volume, so the percentage cannot be computed.
              </p>
            )}

            <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px]">
              <span className={usable ? textColor : "text-muted-foreground"}>
                {usable ? `${pct}% free` : "percent free: unknown"}
              </span>
              <span className="flex items-center gap-1 text-muted-foreground">
                {stale && (
                  <Badge
                    variant="outline"
                    className="px-1 py-0 text-[9px] uppercase tracking-wide"
                  >
                    stale
                  </Badge>
                )}
                {v.observed_at
                  ? `measured ${relativeTime(v.observed_at)}`
                  : "measurement time unknown"}
              </span>
            </div>
            <VolumeInodeLine
              volume={v}
              grade={grade}
              withReason={!presenting}
            />
          </div>
        );
      })}
    </div>
  );
}

/** The UNKNOWN presentation — deliberately not a zero and not a blank. */
function VolumesUnknown({
  headline,
  detail,
}: {
  headline: string;
  detail: string;
}) {
  return (
    <div className="rounded-md border border-dashed border-amber-500/50 bg-amber-500/5 px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <HelpCircle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-500 shrink-0" />
        <span className="text-sm font-semibold text-amber-600 dark:text-amber-500 uppercase tracking-wide">
          Unknown
        </span>
        <span className="text-xs text-muted-foreground">-- {headline}</span>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">{detail}</p>
    </div>
  );
}

/**
 * What presentation mode says for disk telemetry that could not be read. The
 * operator's reason can name the host (`no device_status for "<hostname>"`),
 * so an outsider gets the fact without the identifier (plan
 * `2026-10-23-console-presentation-spaces` D3.3).
 */
const DISK_UNREADABLE_PRESENTED =
  "Disk telemetry for this machine could not be read, so nothing here says whether its disk is fine or full.";

function DiskSection({ volumes }: { volumes: MachineVolumes }) {
  const { presenting } = usePresentationMode();
  return (
    <div data-operations-machine-disk data-disk-state={volumes.state}>
      <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2 flex items-center gap-1.5">
        <HardDrive className="h-3.5 w-3.5" />
        Free disk space
      </h4>
      {volumes.state === "reported" ? (
        <VolumeRows volumes={volumes.volumes} />
      ) : volumes.state === "never_reported" ? (
        <VolumesUnknown
          headline="this device has never reported disk telemetry"
          detail={
            "The read succeeded and returned no volume rows for this device, " +
            "so nothing has been measured yet. That is not zero free space " +
            "and not a healthy disk -- it is an absence of measurement."
          }
        />
      ) : (
        <VolumesUnknown
          headline="disk telemetry could not be read"
          detail={presenting ? DISK_UNREADABLE_PRESENTED : volumes.reason}
        />
      )}
    </div>
  );
}

/**
 * MachineCard — device-hardware-only after Phase 5 of
 * `2026-05-22-coord-native-session-coordination.md`.
 *
 * Renders hostname, OS, runners + their health, and the per-machine
 * Claude Code session list. The "currently editing" + "current
 * activity" sub-lines shipped 2026-05-21 (Phase 1.3 + Phase 4.4 of
 * `coordination-improvements`) have moved to the new `/sessions`
 * panel — same-day ship→delete is intentional per the parent plan
 * ("delete over deprecate").
 *
 * The `MachineGroup` type still carries `currentActivity` and
 * `currentlyEditing` so the join in `FleetOverview` keeps compiling;
 * this component just no longer renders them. Phase 9 cleanup deletes
 * those fields entirely.
 *
 * ## Presentation mode (plan `2026-10-23-console-presentation-spaces` Phase 7)
 *
 * The card names its machine by its session alias (`MachineName`, fed every
 * identifier the row holds — coord's device id, the hostname, the operator's
 * alias — so it reads as the same letter on every other panel), carries no
 * hostname or device id in any attribute, tooltip or link, and unmounts every
 * write control: the rename, the drain lever, the CI-capacity disclosure
 * (`OperatorOnly`). Runner names, session working directories, volume mounts
 * and the runner's free-text credential reason are not rendered; counts,
 * states and positions ("Runner 2", "Volume 1") are.
 */
export function MachineCard({
  machine,
  onRenamed,
  ciCapacity,
  maintenance,
  nowMs,
}: MachineCardProps) {
  const { hostname, displayName, runners, claudeSessions } = machine;
  const { presenting } = usePresentationMode();
  // Every identifier this row holds, so the alias links to the one other
  // panels assign: coord's device id when the row is matched, else the CI
  // mirror registration's, plus the hostname and the operator's alias.
  const identity: MachineIdentity = {
    deviceId: machine.coordHealth?.matched
      ? machine.coordHealth.device_id
      : machine.ciRunner?.deviceId,
    hostname,
    displayName,
  };

  // The shown title: an operator alias when set, otherwise the raw hostname.
  // Optimistic local override wins while a save is in flight / before the poll
  // reconciles the authoritative `machine_display_names`.
  const [optimisticName, setOptimisticName] = useState<string | null>(null);
  const shownName = optimisticName ?? displayName ?? hostname;

  // Inline-rename state (mirrors PrioritySetsSection's edit UX).
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(shownName);
  const [saving, setSaving] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Guards against the blur-after-Enter (or blur-after-Escape) double-save.
  const committedRef = useRef(false);

  // A fresh authoritative name (poll reconciled) clears any optimistic override.
  useEffect(() => {
    setOptimisticName(null);
  }, [displayName]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const startEditing = () => {
    setRenameError(null);
    setDraft(displayName ?? optimisticName ?? hostname);
    committedRef.current = false;
    setEditing(true);
  };

  const cancelEditing = () => {
    committedRef.current = true;
    setEditing(false);
    setRenameError(null);
  };

  const saveRename = async () => {
    if (committedRef.current) return;
    committedRef.current = true;

    // Trimmed empty string clears the alias (reverts to hostname) per contract.
    const next = draft.trim();
    const current = displayName ?? "";
    setEditing(false);

    // No-op when nothing changed (e.g. blur with the title untouched).
    if (next === current) return;

    // Optimistic: an empty next clears back to the hostname.
    setOptimisticName(next === "" ? hostname : next);
    setSaving(true);
    setRenameError(null);

    try {
      // Safe to re-issue (`renameMachine` is `idempotent`): `rename_machine`
      // UPSERTs the (user, hostname) row — pure assignment.
      await renameMachine(hostname, next);
      // Re-fetch the fleet so the authoritative name lands; the
      // `displayName`-keyed effect then drops the optimistic override.
      onRenamed?.();
    } catch (err) {
      // Revert the optimistic name and surface a subtle inline error.
      setOptimisticName(null);
      const status = httpStatusOf(err);
      setRenameError(
        status !== null
          ? `HTTP ${status}`
          : err instanceof Error
            ? err.message
            : "Failed to rename machine"
      );
    } finally {
      setSaving(false);
    }
  };

  // Determine overall machine health. This derives from `runnerHealthState`,
  // the SAME classifier `HealthDot` uses — not from a second read of
  // `derivedStatus`. When the two disagreed, a machine whose only runner had
  // never heartbeated rendered a muted per-runner dot AND a solid red header
  // ("No runners healthy"), and the eye lands on the header: the never-reported
  // runner was announced as a problem by the louder of the two elements.
  const healthyRunners = runners.filter(
    (r) => runnerHealthState(r) === "healthy"
  );
  const unhealthyCount = runners.filter(
    (r) => runnerHealthState(r) === "unhealthy"
  ).length;
  const allHealthy =
    runners.length > 0 && healthyRunners.length === runners.length;
  const someHealthy = healthyRunners.length > 0;
  // Nothing healthy AND nothing unhealthy: every runner is UNKNOWN. Absence of
  // evidence is not evidence of a problem, so this is muted, never red.
  const allUnknown = runners.length > 0 && !someHealthy && unhealthyCount === 0;

  // A machine that reached this list only through coord's health read has NO
  // runner inventory to classify — that is `unknown`, and deliberately not the
  // "empty" state a machine with a read but no runners lands in. Absent
  // evidence and measured absence are different facts.
  const headerHealth: RunnerHealthState | "empty" | "mixed" =
    machine.coordHealthOnly
      ? "unknown"
      : runners.length === 0
        ? "empty"
        : allHealthy
          ? "healthy"
          : someHealthy
            ? "mixed"
            : allUnknown
              ? "unknown"
              : "unhealthy";

  const headerHealthClass =
    headerHealth === "healthy"
      ? "bg-green-500"
      : headerHealth === "mixed"
        ? "bg-yellow-500"
        : headerHealth === "unhealthy"
          ? "bg-red-500"
          : "bg-muted-foreground/40";

  const headerHealthLabel = machine.coordHealthOnly
    ? `Health unknown -- this device reports to coord, but appears in no ` +
      `runner, session, device-status or CI record. Nothing has been ` +
      `measured about what runs on it.`
    : headerHealth === "empty"
      ? "No runners reporting on this machine -- health unknown"
      : headerHealth === "healthy"
        ? "All runners healthy"
        : headerHealth === "mixed"
          ? "Some runners healthy"
          : headerHealth === "unknown"
            ? `Health unknown -- no runner on this machine has ever reported ` +
              `its health. Never-reported is NOT unhealthy: nothing has ` +
              `reported a problem, and nothing has reported health either.`
            : unhealthyCount < runners.length
              ? `No runners healthy -- ${unhealthyCount} of ${runners.length} ` +
                `unhealthy, the rest have never reported`
              : "No runners healthy";

  /**
   * coord's own liveness verdict for this machine, rendered BESIDE the runner
   * health rather than folded into it. They answer different questions —
   * "does coord still reach this device?" and "are the runners on it healthy?"
   * — and one list that silently picked whichever was worse would be the
   * two-definitions-of-healthy defect the merge exists to remove.
   *
   * Absent state and an unmatched host both render `unknown`; the tooltip is
   * what tells them apart.
   */
  const coordState = machine.coordHealth
    ? machine.coordHealth.matched
      ? (machine.coordHealth.state ?? "unknown")
      : "unknown"
    : null;
  // The row's own words for that state: `ci_unrefreshed` aged from the
  // registrar's last refresh, and a `ci_offline` registration GitHub no
  // longer lists said as exactly that (`deviceRowStateLabel`).
  const coordStateText =
    machine.coordHealth?.matched === true
      ? deviceRowStateLabel(machine.coordHealth, { now: nowMs })
      : "unknown";
  // The device id is the operator's handle on the row; an outsider gets the
  // same sentence without it (D3.3).
  const coordStateLabel = !machine.coordHealth
    ? ""
    : !machine.coordHealth.matched
      ? `Coord's fleet-health read carries no device row for this host, so ` +
        `its liveness state is UNKNOWN. That is a gap in the join, not a ` +
        `verdict about the machine.`
      : machine.coordHealth.state
        ? presenting
          ? `Coord device state: ${coordStateText}.`
          : `Coord device state: ${coordStateText} ` +
            `(device ${machine.coordHealth.device_id}).`
        : presenting
          ? `Coord knows this device but reports no state for it. ` +
            `Unknown, not healthy.`
          : `Coord knows this device (${machine.coordHealth.device_id}) but ` +
            `reports no state for it. Unknown, not healthy.`;

  /**
   * WHICH sample lane went quiet — coord's per-lane `stale_lanes` (plan
   * `2026-11-04-devops-a-silent-wsl-lane-reads-healthy-because-freshness-is-graded-on-the-newest-lane`).
   * The badge above can say `stale`; only this says whether it is the host
   * sampler or a WSL distro's. Rendered only for a matched device (an
   * unmatched one already reads `unknown` above) and only when it says
   * something: `stale`, or `unknown` (a failed or absent read, never "none").
   * A measured `[]` adds no badge.
   */
  const laneFreshness =
    machine.coordHealth?.matched === true
      ? resolveLaneFreshness({
          stale_lanes: machine.coordHealth.stale_lanes,
          sample_stale_after_secs: machine.coordHealth.sample_stale_after_secs,
          state: machine.coordHealth.state,
        })
      : null;
  const shownLaneFreshness =
    laneFreshness && laneFreshness.kind !== "fresh" ? laneFreshness : null;

  /**
   * **Can this machine still reach coord?** — the second credential question
   * this card asks, and the one it could not ask at all until plan
   * `2026-09-12-runner-loads-with-an-expired-coord-credential-and-tells-nobody`
   * Phase 5.
   *
   * `coordState` above says whether COORD still reaches the machine. This says
   * whether the MACHINE still reaches coord, which is a genuinely independent
   * axis: the incident behind the plan is a box coord read as `healthy` the
   * whole time, whose runner had restored an expired device JWT at boot and
   * whose every spawned session worked without coord and did not know it.
   *
   * Resolved from two sources because neither alone is enough — coord's
   * `credential_dark` join, and the runner's own `details.coord_credential`
   * bag off the device-status row, which is where the plan's typed posture
   * will appear when the runner half ships. They answer different halves of
   * the question and are not interchangeable: coord's join can only conclude
   * `dark` (its `dark: false` is a roster stamp covering every device its scan
   * did not name, the unreporting ones included), while the bag's PRESENCE is
   * the only thing that can conclude `live`. Precedence and the UNKNOWN rule
   * both live in `resolveCoordCredential` — this card passes both sources and
   * decides nothing.
   *
   * Gated on there being a source at all: on a mount built WITHOUT the coord
   * health read, an absent verdict is an absence of the READ, and the card says
   * nothing rather than claiming this machine's credential is unknown.
   */
  // The same read the health strip's rollup performs. On a row matched to a
  // coord device, the stream row's report counts only if it is THAT device's
  // (`device_id` equal): two coord devices sharing a hostname fold onto one
  // row, and the row must not borrow a report from the one it is not showing.
  // The lookup hands back the bag WITH when coord received it (the per-key
  // `_coord_received_at` stamp, not the row's `updated_at`, which any writer
  // bumps), so a report past its staleness bound reads `unknown` here exactly
  // as on the strip.
  const reportedCredential = machine.coordHealth?.matched
    ? reportedCoordCredentialFor(
        machine.coordHealth.device_id,
        machine.currentActivity
      )
    : reportedCoordCredential(machine.currentActivity);
  const credential =
    machine.coordHealth || reportedCredential.reported !== undefined
      ? resolveCoordCredential({
          credentialDark: machine.coordHealth?.matched
            ? machine.coordHealth.credential_dark
            : undefined,
          ...reportedCredential,
          now: nowMs,
        })
      : null;
  /**
   * `since <ts>` — rendered ONLY when a reporter published one.
   *
   * No producer writes it yet (the posture is the plan's Phase 1, in
   * `qontinui-runner`), so this is normally absent. It is deliberately not
   * back-filled from the heartbeat's `updated_at`: that is when the machine
   * last SPOKE, not when its credential went bad, and a fabricated "since"
   * under a red badge is the kind of precision an operator acts on.
   */
  const credentialSince = credential?.since
    ? relativeTime(credential.since, { now: nowMs })
    : null;
  // The resolved reason prefers what the runner or coord said, which is free
  // text that can name a host or a URL; an outsider reads this module's fixed
  // reason for the same posture instead (D3.3). The posture itself is
  // unchanged.
  const shownCredential =
    credential && presenting
      ? { ...credential, reason: coordCredentialPostureReason(credential.kind) }
      : credential;

  /**
   * What only the RUNNER can see about this machine — its wedge incidents and
   * its capability verdicts (plan
   * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
   * Phase 8, over coord's Phase 5 fields). Resolved only for a row matched to
   * a coord device: the reports ride coord's device row, so a row coord's
   * read does not name has no report to be unknown ABOUT — its coord-state
   * badge already says why. `null` reports resolve to "unknown — <reason>"
   * inside `resolveRunnerReports`, never to "none".
   */
  const runnerReports = machine.coordHealth?.matched
    ? resolveRunnerReports(machine.coordHealth)
    : null;

  // Pick OS from first runner
  const os = runners[0]?.os ?? "unknown";
  const osVersion = runners[0]?.osVersion ?? null;

  return (
    <Card
      className="gap-3 py-4 transition-shadow"
      data-operations-machine-card
      // The hostname is the device-status tile's jump target in operator
      // mode; in presentation mode it is an identifier an outsider may not
      // see, and the tile does not jump (D3.3).
      data-hostname={presenting ? undefined : hostname}
      data-runner-inventory={machine.coordHealthOnly ? "absent" : "present"}
    >
      <CardHeader className="pb-0 py-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {/* A machine with NO runners -- or only runners that have NEVER
                reported -- has nothing to be unhealthy about: it renders muted
                (unknown), not red. Same rule as `HealthDot`, and now the same
                classifier: absence of evidence is not evidence of a problem. */}
            <div
              className={`h-2.5 w-2.5 rounded-full shrink-0 ${headerHealthClass}`}
              aria-label={headerHealthLabel}
              data-operations-machine-health={headerHealth}
            />
            {editing && !presenting ? (
              <Input
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={saveRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    saveRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelEditing();
                  }
                }}
                placeholder={hostname}
                aria-label={`Rename ${hostname}`}
                className="h-7 text-base"
              />
            ) : (
              <CardTitle className="text-base truncate">
                {/* The operator's name for it (alias, else hostname); its
                    session alias in presentation mode. */}
                <MachineName identity={identity} label={shownName} />
              </CardTitle>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Renaming writes the operator's alias for the machine — a write
                control, so it is not mounted in presentation mode (D3.2). */}
            <OperatorOnly>
              {!editing && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={startEditing}
                      disabled={saving}
                      aria-label={`Rename ${hostname}`}
                      className="p-1 rounded text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 disabled:pointer-events-none"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Pencil className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">Rename machine</TooltipContent>
                </Tooltip>
              )}
            </OperatorOnly>

            {coordState && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge
                    variant={deviceStateBadgeVariant(
                      machine.coordHealth?.matched
                        ? machine.coordHealth.state
                        : undefined
                    )}
                    data-coord-state={coordState}
                  >
                    {coordStateText}
                  </Badge>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs">
                  {coordStateLabel}
                </TooltipContent>
              </Tooltip>
            )}

            {shownLaneFreshness && (
              <span
                className="contents"
                data-operations-lane-freshness={shownLaneFreshness.kind}
                data-operations-stale-lanes={
                  shownLaneFreshness.lanes.length > 0
                    ? shownLaneFreshness.lanes.map(laneName).join(",")
                    : undefined
                }
              >
                <StatusBadge
                  status={shownLaneFreshness}
                  palette={LANE_FRESHNESS_PALETTE}
                />
              </span>
            )}

            {/* The credential axis. Rendered through the console's own
                `StatusBadge` + audited palette rather than a one-off style, so
                the red it borrows means what red means everywhere else in the
                console — someone must act now — and the amber `unknown` reads
                as ignorance rather than as calm (style guide R3/§4.1). The
                badge carries its own `title`, so the "why" is one hover away
                without a tooltip provider. */}
            {shownCredential && (
              <span
                className="contents"
                data-operations-coord-credential={shownCredential.kind}
                data-operations-coord-credential-measured={String(
                  shownCredential.measured
                )}
              >
                <StatusBadge
                  status={shownCredential}
                  palette={COORD_CREDENTIAL_PALETTE}
                />
                {credentialSince && (
                  <span
                    className="text-[11px] text-muted-foreground"
                    data-operations-coord-credential-since
                  >
                    since {credentialSince}
                  </span>
                )}
              </span>
            )}

            <Badge variant={osBadgeVariant(os)} className="gap-1">
              <OsIcon os={os} />
              {os}
              {osVersion ? ` ${osVersion}` : ""}
            </Badge>
          </div>
        </div>
        {renameError && (
          <p className="text-xs text-destructive mt-1">
            Rename failed: {renameError}
          </p>
        )}
      </CardHeader>

      <CardContent className="space-y-3 pb-0">
        {/* A device coord reports on that appears in NO runner, session,
            device-status or CI record. It must not render as a machine with
            zero of everything — that reads as an all-clear about a machine
            nothing has measured. The counts below are shown as unknown. */}
        {machine.coordHealthOnly && (
          <div
            className="rounded-md border border-dashed border-amber-500/50 bg-amber-500/5 px-2 py-1.5"
            role="status"
            data-operations-machine-inventory-unknown
          >
            <div className="flex items-center gap-1.5">
              <HelpCircle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-500" />
              <span className="text-xs font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-500">
                Runner inventory unknown
              </span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              This device reports to coord, but the fleet inventory names no
              runner, Claude Code session or CI runner on it. Nothing below is a
              count of zero -- nothing has been measured.
            </p>
          </div>
        )}

        {/* The runner's own reports. Above the disk section on purpose: an
            OPEN wedge incident means every session on this machine is
            stranded right now, which outranks how full its disk is. */}
        {runnerReports && (
          <RunnerReportsSection reports={runnerReports} nowMs={nowMs} />
        )}

        {/* Free disk space (disk-monitoring Phase 1). The first MEASUREMENT
            section on the card, after only the runner's own wedge report:
            Phase 0 measured 3.57 TB of reclaimable cargo targets on a single
            box that had previously hit 0 bytes free, so this is a headline
            number, not a footnote. */}
        <DiskSection volumes={machine.volumes} />

        {/* Runner instances. Suppressed entirely when the runner inventory
            is UNKNOWN: "Runners (0)" there is a fabricated zero, and the
            notice above says what is actually true instead. */}
        {!machine.coordHealthOnly && (
          <div>
            <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-2">
              Runners ({runners.length})
            </h4>
            <div className="space-y-1.5">
              {runners.map((runner, index) => {
                const health = runnerHealthState(runner);
                return (
                  <div
                    key={runner.id}
                    className="flex items-center justify-between text-sm px-2 py-1.5 rounded-md bg-muted/40"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <HealthDot
                        state={health}
                        heartbeat={runner.lastHeartbeat ?? null}
                      />
                      {runner.port ? (
                        <span className="font-mono text-xs">
                          :{runner.port}
                        </span>
                      ) : null}
                      {/* A runner's name is often its host's; an outsider
                          reads its position on the machine instead (D3.3). */}
                      <span className="text-muted-foreground text-xs truncate">
                        {presenting ? `Runner ${index + 1}` : runner.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge
                        variant="outline"
                        className="text-[10px] px-1.5 py-0"
                      >
                        {runner.derivedStatus ?? "unknown"}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground">
                        {relativeTime(runner.lastHeartbeat ?? null)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Claude Code sessions — same rule as the runner list above. */}
        {!machine.coordHealthOnly && (
          <div>
            <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">
              Claude Code Sessions ({claudeSessions.length})
            </h4>
            {claudeSessions.length === 0 ? (
              <p className="text-xs text-muted-foreground/60 italic">
                No active sessions
              </p>
            ) : presenting ? (
              // A session's process id and working directory name the
              // operator's repositories and checkouts; an outsider reads the
              // count, which the heading already carries, and nothing else
              // (density down, D3.3).
              <p
                className="text-xs text-muted-foreground"
                data-testid="machine-sessions-presented"
              >
                {claudeSessions.length === 1
                  ? "1 agent session is running here."
                  : `${claudeSessions.length} agent sessions are running here.`}
              </p>
            ) : (
              <div className="space-y-1">
                {claudeSessions.map((session) => (
                  <div
                    key={session.pid}
                    className="flex items-center justify-between text-xs px-2 py-1 rounded-md bg-muted/40"
                  >
                    <span className="font-mono">PID {session.pid}</span>
                    <span className="text-muted-foreground truncate max-w-[200px]">
                      {session.working_directory
                        ? session.working_directory
                            .split(/[/\\]/)
                            .slice(-2)
                            .join("/")
                        : "--"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* CI Runner */}
        {machine.ciRunner && (
          <div>
            <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">
              CI Runner
            </h4>
            <CiRunnerBadge ciRunner={machine.ciRunner} />
          </div>
        )}

        {/* Maintenance — whether this machine is paused for a restart, and
            the link to the one page that changes it. Deliberately ABOVE the
            CI-capacity disclosure: a paused machine is the fact that explains
            an idle-looking row. The badge wraps rather than truncates — the
            deadline is identifying text. Presenting, the badge keeps its
            fixed-wording label but drops its title (the window's reason, its
            opener, or a failed read's raw text naming a route), the link (it
            carries the device id and leads to an operator lever), and the CI
            host names, which read as a count (style guide §3.11). */}
        {maintenance && (
          <div className="space-y-1" data-testid="machine-maintenance">
            <div className="flex flex-wrap items-center gap-2">
              {maintenance.badge.state !== "in_service" && (
                <Badge
                  variant="outline"
                  className={`text-[11px] whitespace-normal break-words ${MAINTENANCE_BADGE_TONE[maintenance.badge.state]}`}
                  title={presenting ? undefined : maintenance.badge.title}
                  data-testid="machine-maintenance-badge"
                  data-maintenance-state={maintenance.badge.state}
                >
                  {maintenance.badge.label}
                </Badge>
              )}
              {!presenting && maintenance.href && (
                <Link
                  href={maintenance.href}
                  className="text-[11px] underline underline-offset-2 text-muted-foreground hover:text-foreground"
                  data-testid="machine-maintenance-link"
                >
                  {maintenance.badge.state === "in_service"
                    ? "Prepare for restart →"
                    : "Maintenance →"}
                </Link>
              )}
            </div>
            {maintenance.linkedCiHosts !== null && (
              <p
                className="text-[11px] leading-snug break-words text-muted-foreground"
                data-testid="machine-maintenance-ci-hosts"
              >
                {maintenance.linkedCiHosts.length === 0
                  ? "No CI host linked to this machine."
                  : presenting
                    ? `${maintenance.linkedCiHosts.length} CI host${maintenance.linkedCiHosts.length === 1 ? "" : "s"} linked to this machine.`
                    : maintenance.linkedCiHosts
                      .map(
                        (h) =>
                          `CI host ${h.host}: ${h.registrations} registration${h.registrations === 1 ? "" : "s"}` +
                          (h.busy > 0 ? ` (${h.busy} busy)` : "")
                      )
                      .join(" · ")}
              </p>
            )}
          </div>
        )}

        {/* A GitHub Actions runner registration is drainable, and the drain is
            real: coord's merge scheduler stops counting a drained `ci_runner`
            device as merge-slot capacity. What it does NOT do is stop GitHub
            routing jobs to the host — GitHub matches `runs-on` against the
            runner's labels and never reads coord's drain map. Keyed off coord's
            own capability read, not the CI-runner mirror, which can be loading
            or down. */}
        {/* Operator guidance for the drain lever, which presentation mode
            does not mount — so neither is the note about what it reaches. */}
        {!presenting &&
          machine.coordHealth?.matched &&
          machine.coordHealth.ciRunner && (
            <p
              className="text-[11px] leading-snug break-words text-muted-foreground"
              data-testid="ci-runner-drain-scope"
            >
              {CI_RUNNER_DRAIN_SCOPE}
            </p>
          )}

        {/* CI capacity — how much CI this machine is ALLOWED to take, next to
            the telemetry that says what to set it to. Deliberately adjacent to
            the CI-runner badge above, which says what it is taking right now:
            the knob and its evidence in one viewport is the whole reason this
            page exists. Collapsed, so opening it is a deliberate act. */}
        {/* A CI-capacity edit is a write (and its notices name machine
            records), so the whole disclosure is operator-only (D3.2). */}
        {ciCapacity && (
          <OperatorOnly>
            <CiCapacityDisclosure join={ciCapacity} />
          </OperatorOnly>
        )}

        {/* Summary footer */}
        <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-border text-xs text-muted-foreground">
          {machine.coordHealthOnly ? (
            <span data-operations-machine-counts="unknown">
              runners: unknown &middot; CC sessions: unknown
            </span>
          ) : (
            <>
              <span>
                {healthyRunners.length} of {runners.length} healthy
              </span>
              <span>
                {claudeSessions.length} CC session
                {claudeSessions.length !== 1 ? "s" : ""}
              </span>
            </>
          )}
          {/* `idle`/`busy` explicitly, never `!== "offline"`. With `unknown` a
              real status (a mirrored row whose `ci_runner_status` coord did not
              report), the negative form calls a runner nobody has heard from
              "active" — a wrong claim in the direction that hides a problem,
              and the exact form `FleetOverview`'s CI stat was fixed away from.
              A row's own badge says `status unknown`; this line must agree. */}
          {machine.ciRunner &&
            (machine.ciRunner.status === "idle" ||
              machine.ciRunner.status === "busy") && (
              <span>CI runner active</span>
            )}
          {/* The cross-links HealthSummaryCard carried per device. They only
              resolve for a matched coord device — the trees view is keyed on
              `device_id`, which the links carry in their href and a data
              attribute, so presentation mode does not render them (D3.3). */}
          {!presenting && machine.coordHealth?.matched && (
            <span className="ml-auto">
              <DeviceCrossLinks deviceId={machine.coordHealth.device_id} />
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
