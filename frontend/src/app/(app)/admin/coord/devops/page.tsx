"use client";

/**
 * /admin/coord/devops — Dev Ops Overview: how the system is functioning.
 *
 * Plan `2026-08-25-coord-console-intent-and-devops-sections` Phase 1. The
 * operator's requirement was "a dedicated Dev Ops page that a developer can
 * use to adjust the amount of CI a machine is allowed and to view how the
 * system is functioning"; this page is the second half, and Phase 2 mounts
 * the first half (`CiNodeConfigPanel`) onto its machine rows.
 *
 * The page is machine-centric and reads top-to-bottom as one question asked
 * three ways:
 *
 *  1. **Machines** — is it alive, and what is on it? ONE list, joining coord's
 *     `DeviceState` with the runner / session / CI facts. Two lists with two
 *     notions of "healthy" on one page is a correctness defect, not a layout
 *     preference, which is why `HealthSummaryCard` is not mounted here.
 *  2. **Resources** — will it take work? One row per `(device, lane,
 *     lane_instance)`, tone from coord's `headroom` verdict.
 *  3. **CI occupancy** — is it taking work right now?
 *  4. **CI capacity** — how much is it ALLOWED to take? Phase 2 mounts the
 *     shared `CiNodeConfigPanel` as a per-row disclosure on the machine list,
 *     collapsed, rather than as a fourth section: the knob and the telemetry
 *     that says what to set it to belong in one viewport. Each row also
 *     carries its maintenance badge and a link to the Machine Maintenance
 *     page (plan
 *     `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place` §D7)
 *     — the badge only: the levers live on that one page, so no machine has
 *     two controls over one state.
 *  5. **Who changed it** — the operator audit feed, last and collapsed (plan
 *     `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 5). It is
 *     history rather than liveness. It is tenant-wide here; the Machine
 *     Maintenance page mounts the same panel scoped to one machine, beside
 *     the levers whose writes it records.
 *
 * ## The page answers THREE questions, not one
 *
 * The health strip carries machine liveness AND whether the machines can
 * still reach coord; the Conditions panel under it carries whether anything is
 * degraded that no agent is handling. Those are different claims and the page
 * used to make only the first. `by_state: {healthy: 8}` is liveness; it says
 * nothing about faults, and a steward read it as an all-clear while thousands
 * of unresolved criticals stood (plan
 * `2026-08-31-devops-surface-renders-no-alert-signal`).
 *
 * That plan answered with critical/warning/info alert-severity badges linking
 * to the raw alerts page. Plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 8 replaced both: the raw alert list is agents' work, and 27,604 open
 * rows sorted by severity told the operator nothing about whether anyone was
 * on them. The Conditions panel (`FleetConditionsPanel`, derived by
 * `fleetConditions.ts`) reads coord's `conditions` block instead — unclaimed
 * conditions, the oldest one's age, the per-owner breakdown, the questions
 * waiting on the operator, and the deliberate settings in effect.
 *
 * The credential question is the same shape as the fault question, and was
 * found the same way (plan
 * `2026-09-12-runner-loads-with-an-expired-coord-credential-and-tells-nobody`
 * Phase 5). Liveness is coord reaching the machine; a runner that boots with
 * an expired coord device JWT answers every probe and reads `healthy` here
 * while every session it spawns silently has no coord access. Coord joins that
 * fact onto each device row as `credential_dark` and raises a critical alert
 * per dark device — and this page discarded the field and rendered the alert
 * only as a count with no machine attached.
 *
 * This costs NO new read: `conditions` and `credential_dark` both ride the
 * `/fleet/health` body the page already polls, which is R1's "derived from
 * data already on the page".
 *
 * ## What this page does NOT do
 *
 * It does not recalculate a verdict. Pressure and `headroom` arrive
 * server-computed from coord, and the strip colours rows from `headroom`
 * alone, so the dashboard and coord read one definition of the number AND of
 * that grade. The grade is not one verdict every guard shares (qontinui-coord
 * `HostMemory::refuses` holds work in a band this grade calls `warn`), and it is not
 * a routing decision: a red row says a guard on that machine refuses what
 * reaches it, not that work has stopped being sent, because coord's dispatchers
 * rank machines by load and only prefer (`ci_dispatch.rs`).
 *
 * Beside the device-status stream's own reads, it opens TWELVE POLLS, each of a
 * DIFFERENT route: `/fleet/health` here at
 * 10 s, `/fleet/resource-samples` inside `FleetResourcesSection` (which passes
 * the same rows to both the strip and the CI panel), `/fleet/machines` here at
 * 15 s, `/fleet/drain` here at 30 s (the raw drain beside the windows),
 * `/fleet/dispatch-roles` inside `FleetRolesSection` at 30 s (plan
 * `2026-10-02-fleet-machine-roles-workhorse-bench-ci-node` Phase 6),
 * `/fleet/ci-runners` here at coord's own registrar cadence,
 * `/fleet/worktree-slots` here at 30 s (plan
 * `2026-09-21-worktree-slots-devops-dashboard-view.md` Phase 3; lifted out of
 * `FleetWorktreeSlotsSection` by plan `2026-10-23-console-presentation-spaces`
 * Phase 7, because the headline strip's workspace figure and the section's
 * table must read ONE poll), and
 * `/alerts/fault-to-visibility` here at 60 s (plan
 * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
 * Phase 8 — a trailing-window percentile no other read on the page carries,
 * which is why the strip's one badge built from it is the single exception to
 * R1's "derived from data already on the page": the page owns that read, and
 * the strip still only renders what it was handed).
 * `/coord/dependency-advisories` at 5 min is owned by
 * `DependencyAdvisoriesSection` itself (plan
 * `2026-11-02-rust-advisories-have-no-fleet-consumer` Phase 5): the fleet Rust
 * advisory census, one row per repo, read by nothing else on the page — and
 * mounted operator-only, so presentation mode makes no such read. Two
 * polls of ONE route would be two chances to disagree about what the fleet
 * looks like right now; one poll per route is one read per fact, which is the
 * shape this page is built on — worktree-slot occupancy is a fact from a
 * DIFFERENT coord route than resource samples, so it gets its own poll
 * rather than folding into `FleetResourcesSection`'s. The last two
 * are the Capacity section's (plan
 * `2026-11-05-one-free-resource-model-places-sessions-builds-and-ci`
 * Phase 11): `/fleet/capacity` at 30 s (coord caches one answer per tenant
 * for 15 s) and the capacity-model dial `/fleet/capacity-model` at 60 s,
 * re-read at once after a write from this page. `SustainedCpuLine` owns the
 * twelfth: `/alerts` at 30 s, narrowed to the resource-headroom kind, which
 * names the machines at full CPU under the Conditions panel.
 *
 * The machines poll (plan
 * `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place` §D7) is
 * the one read here that is NOT a telemetry cadence — a maintenance window
 * changes on an operator action. It polls anyway because a window also
 * **expires by itself**: coord evaluates `until` on read, so a machine
 * re-enters the fleet with nothing writing anything anywhere. A once-only
 * read would leave "In maintenance until 14:03" on screen at 15:00, which is
 * a false claim rather than a stale one.
 *
 * The CI-runner mirror poll was added by plan
 * `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 2 and is not a
 * second view of an existing one: the GitHub fleet's rows are structurally
 * invisible to `/fleet`'s device read, so nothing else on this page can see
 * the labels GitHub routes on. It polls at 60 s because coord's registrar
 * rewrites those rows on that cadence; faster reads the same row twice.
 *
 * The fourth read is `/devenv/machines`, read ONCE (`useDevenvMachines`) and
 * not polled: it carries the CI-capacity JOIN, and the roster it indexes
 * changes on an operator's enrolment, not on a telemetry cadence. It carries
 * no CI-node configuration — each disclosure's own `CiNodeConfigPanel` reads
 * and writes that through `getCiNodeConfig` / `setCiNodeConfig`, the same two
 * functions `/environments/machines` calls, which is what makes the two mount
 * points one implementation instead of a fork.
 *
 * ## Presentation mode (plan `2026-10-23-console-presentation-spaces` Phase 7)
 *
 * The same route, the same reads, rendered for an external evaluator — a LENS,
 * never a fork (D1). In presentation mode the page opens with its caption and
 * three headline figures (`DevOpsHeadlineStrip`), each section opens with its
 * caption and the provenance of its numbers (`SectionCaption`), every machine
 * reads as its session alias ("Machine A"), every write control — the drain
 * lever, CI capacity, role changes, renames — is unmounted (`OperatorOnly`),
 * free text that can carry a foreign name renders as a descriptor
 * (`RedactedText`), and a failed read still says it failed but in fixed words
 * (`presentedFailure.ts`) — its own text can quote a URL or coord's words
 * about a machine. The operator-orientation notes below the strips say where
 * the operator acts and are not rendered for an outsider. Outside
 * presentation mode every one of those primitives renders nothing, or the
 * original, so the operator console keeps its levers and its density.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { HealthStrip } from "@/components/console";
import type { HealthBadge } from "@/components/console";
import {
  Caption,
  SectionCaption,
  usePresentationMode,
} from "@/components/presentation";
import {
  DependencyAdvisoriesSection,
  FleetConditionsPanel,
  FleetOverview,
  FleetResourcesSection,
  FleetRolesSection,
  FleetCapacitySection,
  FleetWorktreeSlotsSection,
  OperatorAuditPanel,
  SustainedCpuLine,
} from "@/components/operations";
import { DevOpsHeadlineStrip } from "@/components/operations/DevOpsHeadlineStrip";
import {
  DEVOPS_SOURCES,
  deviceStatusReadAsOf,
} from "@/components/operations/devOpsHeadline";
import { QUESTION_QUEUE_HREF } from "@/components/operations/fleetConditions";
import { useFleetWorktreeSlots } from "@/components/operations/useFleetWorktreeSlots";
import { useFleetCapacity } from "@/components/operations/useFleetCapacity";
import { presentedFailureReason } from "@/components/operations/presentedFailure";
import { summarizeCoordCredentials } from "@/components/operations/coordCredentialStatus";
import { isLiveMachine } from "@/components/admin/coord/machineHealth";
import { summarizeFleetLiveness } from "@/components/operations/fleetLiveness";
import { fleetPartitionRatioLine } from "@/components/operations/fleetPartitionRatio";
import { useCiRunnerMirror } from "@/components/operations/useCiRunnerMirror";
import { useDeviceStatusStream } from "@/components/operations/useDeviceStatusStream";
import { useDevenvMachines } from "@/components/operations/useDevenvMachines";
import { useFleetMachines } from "@/components/operations/useMaintenanceWindow";
import { useFleetDrain } from "@/components/operations/useFleetDrain";
import { useFleetHealth } from "@/components/operations/useFleetHealth";
import { useAuth } from "@/contexts/auth-context";
import { useTenant } from "@/contexts/tenant-context";
import { isActiveTenantCoordAdmin } from "@/lib/coord-admin";
import { useFaultToVisibility } from "@/components/operations/useFaultToVisibility";
import {
  buildResolvabilityBadge,
  faultToVisibilityBadge,
} from "@/components/operations/fleetReadout";
import { runnerDatabaseTallyBadge } from "@/components/operations/runnerReportStatus";
import type { FleetHealthDevice } from "@/lib/api/operations/coordFleet";

// Stable identity: `?? []` would allocate a fresh array every render, which
// defeats every downstream useMemo keyed on it.
const EMPTY_DEVICES: FleetHealthDevice[] = [];

export default function CoordDevOpsPage() {
  const fleetRead = useFleetHealth();
  // Admin IN THE ACTIVE TENANT — what `require_coord_tenant_admin` checks on
  // the computers proxies. `useAuth().isCoordAdmin` is a union across tenants
  // and would show an admin of project A a link that 403s on project B.
  const { user } = useAuth();
  const { tenants, activeTenantId } = useTenant();
  const canReadComputers = isActiveTenantCoordAdmin({
    user,
    tenants,
    activeTenantId,
  });
  const router = useRouter();
  const navigate = useCallback((href: string) => router.push(href), [router]);
  // The CI-capacity join (Phase 2). One read, owned here, passed down —
  // never a fetch per machine row. It carries no CI-node configuration of its
  // own: that is `CiNodeConfigPanel`'s, inside the disclosure.
  const ciMachines = useDevenvMachines();
  // Which machines are in maintenance. Owned here for the same reason the two
  // reads above are: one read for the whole list, so no two rows can disagree
  // about what is paused. The levers themselves live on the Machine
  // Maintenance page; each row only shows the badge and links there.
  const machines = useFleetMachines();
  // The raw drain read, beside it: a drain set outside any window is still a
  // hold, and a card must not read "in service" over it.
  const drain = useFleetDrain();
  // The live device-status stream. The hook opens a REST seed, a WebSocket and
  // a slow re-read behind it PER CALL, so it is subscribed exactly once, here, and shared: the machine
  // list and its tile read it through `FleetOverview`, and the strip's
  // credential rollup below reads the same `details` bag the rows do.
  const deviceStatus = useDeviceStatusStream();
  // Coord's mirror of the GitHub-side CI runners and the labels GitHub routes
  // on. Owned here, one poll, passed down — the machine rows resolve their own
  // row from it rather than fetching per card.
  const ciRunnerMirror = useCiRunnerMirror();
  // How long faults sat before anyone who can act on them could see them —
  // the operations ratchet's perceive-stage readout (G1). Owned here, one
  // poll, like every other read on this page.
  const faultToVisibilityRead = useFaultToVisibility();
  // Agent-workspace occupancy, one poll, owned here: the worktree-slots
  // section's table and the presentation headline's workspace figure read
  // the SAME answer, so they cannot disagree about which machines count.
  const worktreeSlotsRead = useFleetWorktreeSlots();
  // Each machine's free capacity and the capacity-model dial (plan
  // `2026-11-05-one-free-resource-model-places-sessions-builds-and-ci`
  // Phase 11): two routes, two polls, owned here like every other read.
  const fleetCapacity = useFleetCapacity();
  // The presentation lens (plan `2026-10-23-console-presentation-spaces`).
  // Rendering only — every read above runs the same in both modes.
  const { presenting } = usePresentationMode();
  // What a failed read says. The operator reads the read's own text; an
  // outsider reads that it failed, in fixed words, because that text can quote
  // a URL or coord's words about a machine (`presentedFailure.ts`, D3.3).
  // Applied ONCE, here, to each read this page owns — so every panel handed
  // one of them says the same thing about it in both modes.
  const fleet = {
    ...fleetRead,
    error: presentedFailureReason(fleetRead.error, presenting),
  };
  const faultToVisibility = {
    ...faultToVisibilityRead,
    error: presentedFailureReason(faultToVisibilityRead.error, presenting),
  };
  const worktreeSlots = {
    ...worktreeSlotsRead,
    error: presentedFailureReason(worktreeSlotsRead.error, presenting),
  };
  const deviceStatusError = presentedFailureReason(
    deviceStatus.error,
    presenting
  );
  const devices = fleet.data?.devices ?? EMPTY_DEVICES;
  const liveDevices = useMemo(() => devices.filter(isLiveMachine), [devices]);
  // The page's clock, advanced independently of every read. A runner's
  // `coord_credential` report goes stale by TIME alone
  // (`resolveCoordCredential`), and the runner that stopped reporting is
  // exactly the one that sends no frame to re-render anything — so without
  // this tick a quiet stream, or a fleet-health outage that pins `devices`,
  // would keep counting that machine `ok` on the strip and `live` on its row.
  // 15 s is well under the 900 s staleness bound, so the transition can't be
  // missed. Same tick `FleetResourceStrip` keeps for its row ages.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // R1: derived from data already on the page, never a second fetch. The
  // derivation itself is pure and unit-tested (`fleetLiveness.ts`).
  const liveness = useMemo(
    () =>
      summarizeFleetLiveness({
        devices,
        completeness: fleet.data,
        loading: fleet.loading,
        error: fleet.error,
        answered: fleet.data !== null,
      }),
    [devices, fleet.loading, fleet.error, fleet.data]
  );
  const cpuLineDevices = useMemo(
    () =>
      devices.map((d) => ({
        deviceId: d.device_id,
        machineKey: d.device_id,
        name: d.hostname ?? null,
      })),
    [devices]
  );
  // Coord's fleet-partition ratio, in words (`fleetPartitionRatio.ts`). Null
  // until a body has been read; an older coord's absent block is an explicit
  // UNKNOWN badge, never 0.
  const partitionRatio = useMemo(
    () => fleetPartitionRatioLine(fleet.data),
    [fleet.data]
  );

  /**
   * **The second question the strip answers: can the machines still reach
   * COORD?** Plan
   * `2026-09-12-runner-loads-with-an-expired-coord-credential-and-tells-nobody`
   * Phase 5.
   *
   * `by_state` is coord reaching the machine, `conditions` is anything wrong
   * anywhere; neither can see a runner that booted with an expired device JWT
   * and kept working. That machine answers every probe, so it reads `healthy`
   * here while every session it spawns has no coord access and does not know
   * it. The only thing that made it visible was a critical alert whose COUNT
   * was on this page and whose MACHINE was not.
   *
   * Derived from data already on the page (R1, never a second fetch or
   * subscription). Both badges are conditional, and the two are deliberately
   * separate counts:
   *
   * * `credential dark N` — measured, and someone must go and fix those
   *   machines. The only badge here that borrows red besides `unreachable`.
   * * `credential unknown N` — nothing measured them. **Never folded into the
   *   healthy side and never rendered as `0`**, which is the same rule the
   *   Conditions panel's unknown states follow and the rule this whole plan is
   *   about (`[policy: silent-empty-is-unknown]`).
   *
   * **The strip and the machine rows resolve each device from the same two
   * sources, so they agree for every device they both key the same way.**
   * A device reads a stream report only when the row's `device_id` is its
   * own, so two coord devices sharing a hostname never borrow each other's
   * report; the one gap left is that they are counted twice here but share
   * one machine row. Coord's fleet-health join alone can conclude
   * `dark` and nothing else: its `dark: false` is a roster stamp for "the
   * scan did not name this device", which pools the healthy with the
   * never-reported. The affirmative half comes from the runner's own
   * `coord_credential` bag on the device-status stream — the one subscription
   * above, which `FleetOverview` also receives — joined per device exactly as
   * each row joins it (`coordDeviceHostKey` + `reportedCoordCredentialFor`,
   * which is what a row matched to a coord device uses). So a
   * machine whose runner reported `ok: true` is counted measured here and
   * reads `live` on its row, and `credential unknown N` counts only the
   * machines nothing measured. Counting those as healthy is what an earlier
   * cut of `coordCredentialStatus` did, and it put a calm `credential live`
   * badge on precisely the machines the plan was written about.
   */
  const credentials = useMemo(
    () =>
      // Live machines only, the population the strip's `machines N` counts: an
      // abandoned row has no credential anyone is going to go and fix.
      summarizeCoordCredentials(
        liveDevices,
        deviceStatus.byHostname,
        fleet.data?.credential_dark_scrape_up,
        nowMs
      ),
    [
      liveDevices,
      deviceStatus.byHostname,
      fleet.data?.credential_dark_scrape_up,
      nowMs,
    ]
  );

  // The device-status stream's as-of, for the strip's provenance (style guide
  // §3.11). The credential badges above count from these reports.
  const deviceStatusAsOf = deviceStatusReadAsOf(deviceStatus);

  const credentialBadges = useMemo<HealthBadge[]>(() => {
    const badges: HealthBadge[] = [];
    if (credentials.needsAction > 0) {
      badges.push({
        key: "credential-dark",
        label: `credential dark ${credentials.needsAction}`,
        tone: "attention",
        title:
          "Machines whose coord credential needs a person: coord's dark scan named them, or their own runner reported a dark posture (dark, expired, absent, unrefreshable). Sessions spawned on them work without coord and do not know it. Opens the question queue. Coord raises a question there for each machine its scan names once it has processed the alert — if none is there yet, the machine still needs you; the question has not been raised.",
        // A dark credential is a `Responder::Operator` condition: coord turns
        // it into a question waiting on the operator (plan
        // `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
        // Phase 5), so the badge leads to the queue that question will be in.
        // The title does not PROMISE the question: a runner-reported dark
        // posture coord's scan has not named raises no alert, and the Phase 5
        // hook may not have run (or be deployed) yet.
        onClick: () => navigate(QUESTION_QUEUE_HREF),
        // The press opens the question queue and changes nothing, so it stays
        // live in presentation mode (D3.2).
        navigationOnly: true,
        "data-testid": "coord-devops-credential-dark-badge",
      });
    }
    if (credentials.unknown > 0) {
      // WHY nothing measured them, worded per cause. A failed read on either
      // side is not the machines' silence, and the tooltip must not blame the
      // runners for a read this page could not make. The count stands in every
      // case: those machines really are unmeasured on this read.
      //
      // The stream has two failure shapes and they are different claims:
      // no FULL fleet read has succeeded yet (rows may still have arrived one
      // device at a time by frame, so they may be incomplete), and a full read
      // succeeded earlier but the latest one failed (rows are being served,
      // possibly stale). A single failed re-seed behind a working socket must
      // read as "may be stale", never as "nothing was read".
      const causes: string[] = [];
      if (credentials.scrapeUp === false) {
        causes.push(
          "Coord could not read the per-device credential join on this poll. This is not 'their credentials are fine' — it is no measurement."
        );
      }
      if (!deviceStatus.everSeeded) {
        causes.push(
          `No full device-status read has succeeded yet (${deviceStatusError ?? "not loaded yet"}); runner reports that arrived since may be incomplete, so machines coord did not name dark are UNKNOWN — not healthy.`
        );
      } else if (deviceStatusError !== null) {
        causes.push(
          `The last device-status read failed (${deviceStatusError}); runner reports may be stale, so a machine counted here may have reported since.`
        );
      }
      badges.push({
        key: "credential-unknown",
        label: `credential unknown ${credentials.unknown}`,
        tone: "muted",
        title:
          causes.length > 0
            ? causes.join(" ")
            : "Neither coord's dark scan nor the machine's own runner reported a credential verdict for these machines. UNKNOWN, not healthy — go look at the machine.",
        "data-testid": "coord-devops-credential-unknown-badge",
      });
    }
    return badges;
  }, [credentials, deviceStatusError, deviceStatus.everSeeded, navigate]);

  /**
   * The operations-ratchet readouts (plan
   * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
   * Phase 8, exit criteria 2 and 4): fault-to-visibility p90 WITH the share
   * of episodes whose onset is known, and the share of machines whose running
   * build coord can name — plus the roster's runner-database verdicts. All
   * three always render — an absent figure reads
   * "unknown — <reason>", never nothing, because a strip that silently drops
   * a readout is indistinguishable from one whose readout is fine.
   */
  const readoutBadges = useMemo<HealthBadge[]>(
    () => [
      faultToVisibilityBadge(
        {
          data: faultToVisibility.data,
          loading: faultToVisibility.loading,
          error: faultToVisibility.error,
        },
        // An outsider reads each slowest kind in words, not coord's token.
        { plainKinds: presenting }
      ),
      buildResolvabilityBadge(fleet.data, fleet.error),
      // Coord's runner-database tally (plan
      // `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord`
      // Phase 6): `unknown` is its own count, and an absent tally is UNKNOWN.
      runnerDatabaseTallyBadge(fleet.data, fleet.error, {
        presenting,
      }),
    ],
    [
      faultToVisibility.data,
      faultToVisibility.loading,
      faultToVisibility.error,
      fleet.data,
      fleet.error,
      presenting,
    ]
  );

  return (
    // `overflow-x-auto`: the resource strip is wide, and it must scroll rather
    // than strand its right-hand columns off-screen. Vertical scroll comes
    // from the coord layout's <main overflow-y-auto>.
    <div
      className="p-3 sm:p-6 space-y-4 overflow-x-auto"
      data-testid="coord-devops-page"
    >
      {/* Presentation mode only (plan
          `2026-10-23-console-presentation-spaces` D1, "captions before
          data"): what this page shows and why it matters, ahead of the
          strip. Operator mode renders nothing here, so R1's "the page opens
          with its health strip" is unchanged for the operator. */}
      <Caption id="dev-ops.page" />
      {/* Presentation mode only (Phase 7): three figures an evaluator can
          read in one glance, each with its source and as-of, each UNKNOWN on
          its own when its read fails. Derived from the reads above — nothing
          new is fetched. */}
      <DevOpsHeadlineStrip
        health={fleet}
        devices={liveDevices}
        worktreeSlots={worktreeSlots}
        ciRunnerMirror={ciRunnerMirror}
      />
      {/* Every read the strip's badges count from: machine liveness and
          coord's dark scan (fleet health), the fault-to-visibility readout,
          and the runners' own credential reports (device status). */}
      <SectionCaption
        id="dev-ops.health-strip"
        sources={[
          { source: DEVOPS_SOURCES.fleetHealth, asOf: fleet.asOfMs },
          {
            source: DEVOPS_SOURCES.faultToVisibility,
            asOf: faultToVisibility.data?.computed_at ?? null,
          },
          { source: DEVOPS_SOURCES.deviceStatus, asOf: deviceStatusAsOf },
        ]}
      />
      <HealthStrip
        data-testid="coord-devops-health-strip"
        level={liveness.level}
        headline={liveness.headline}
        detail={
          !presenting && liveness.navReconcile !== null
            ? `${liveness.detail} ${liveness.navReconcile}`
            : liveness.detail
        }
        badges={[
          {
            key: "machines",
            label:
              liveness.total === null
                ? fleet.data === null
                  ? "machines unknown — not read yet"
                  : "machines unknown"
                : `machines ${liveness.total}${liveness.totalIsFloor ? "+" : ""}${liveness.rosterNote === null ? "" : ` · ${liveness.rosterNote}`}`,
            tone: "muted",
            "data-testid": "coord-devops-machines-badge",
          },
          ...(liveness.unreachable > 0
            ? [
                {
                  key: "unreachable",
                  label: `unreachable ${liveness.unreachable}`,
                  tone: "attention" as const,
                  "data-testid": "coord-devops-unreachable-badge",
                },
              ]
            : []),
          ...(liveness.degraded > 0
            ? [
                {
                  key: "degraded",
                  label: `degraded ${liveness.degraded}`,
                  tone: "default" as const,
                  "data-testid": "coord-devops-degraded-badge",
                },
              ]
            : []),
          // Coord's fifth DeviceState, and its own badge rather than a share
          // of `degraded` or `unknown`. `stale` is a machine coord still
          // reaches whose resource SAMPLER has gone quiet — the 2026-08-27
          // shape, where `/fleet/health` said `{healthy: 4}` beside a sample
          // 22 minutes old. Deliberately not `attention`: the axis it names is
          // a publisher, not an unreachable machine, and borrowing red would
          // make it indistinguishable from `partitioned` at a glance.
          ...(liveness.stale > 0
            ? [
                {
                  key: "stale",
                  label: `stale ${liveness.stale}`,
                  tone: "default" as const,
                  "data-testid": "coord-devops-stale-badge",
                },
              ]
            : []),
          ...(liveness.ciOffline > 0
            ? [
                {
                  key: "ci-offline",
                  label: `CI offline ${liveness.ciOffline}`,
                  tone: "default" as const,
                  "data-testid": "coord-devops-ci-offline-badge",
                },
              ]
            : []),
          // CI registrations coord's registrar has not refreshed recently:
          // not a degradation (coord raises none), but not healthy either.
          ...(liveness.ciUnrefreshed > 0
            ? [
                {
                  key: "ci-unrefreshed",
                  label: `not refreshed by the registrar ${liveness.ciUnrefreshed}`,
                  tone: "default" as const,
                  "data-testid": "coord-devops-ci-unrefreshed-badge",
                },
              ]
            : []),
          // Coord's own fleet-partition ratio over the rows that heartbeat,
          // with its scope. Never a percentage over nothing, and never one
          // while coord says the ratio is unknown.
          ...(partitionRatio !== null
            ? [
                {
                  key: "partition-ratio",
                  label: partitionRatio.label,
                  tone: partitionRatio.tone,
                  title: partitionRatio.title,
                  "data-testid": "coord-devops-partition-ratio-badge",
                },
              ]
            : []),
          // Rendered even though it is not red, for the same reason the
          // pipeline page's collapsed header carries it: a fleet whose
          // telemetry has gone dark would otherwise render as "machines N"
          // and nothing else, which is indistinguishable from an all-clear.
          ...(liveness.unknown > 0
            ? [
                {
                  key: "unknown",
                  label: `unknown ${liveness.unknown}`,
                  tone: "muted" as const,
                  "data-testid": "coord-devops-unknown-badge",
                },
              ]
            : []),
          // Not a share of "machines": silent past coord's timer, and on a
          // long-lived tenant most of the roster. Muted, and said apart. A
          // floor when rows were cut: the unlisted ones are not counted here.
          ...(liveness.abandoned > 0
            ? [
                {
                  key: "abandoned",
                  label: `abandoned ${liveness.abandoned}${liveness.abandonedIsFloor ? "+" : ""}`,
                  tone: "muted" as const,
                  "data-testid": "coord-devops-abandoned-badge",
                },
              ]
            : []),
          // Credentials last: "are the machines there?" is answered above,
          // and this answers "can the ones that ARE there still reach coord?"
          // — an independent axis, because the incident it exists for is a
          // machine that answered every probe with a dead coord credential.
          ...credentialBadges,
          // Last: not liveness at all, but how fast the fleet SEES its faults
          // and whether it can name what each machine runs.
          ...readoutBadges,
        ]}
      />

      {/* "Is anything wrong that no agent is handling, and is anything
          waiting on me?" — the operator's rollup of the conditions agents
          own. It replaced the alert-severity badges, both links into the
          deleted alerts page, and the pageout-sink note (plan
          `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
          Phase 8). Fed by the same fleet-health read as the strip above. */}
      <FleetConditionsPanel
        health={fleet}
        nowMs={nowMs}
        onNavigate={navigate}
      />

      {/* Which machines are at full CPU, above every machine list. */}
      <SustainedCpuLine
        devices={cpuLineDevices}
        nowMs={nowMs}
        tenantId={activeTenantId}
      />

      {/* The three notes below tell the OPERATOR where to act — the hosted-CI
          setting, enrolment, the computers console — and describe the join
          this list is keyed on. They are orientation for the tenth read of the
          page, not content for an outsider, so presentation mode does not
          render them (density down, plan
          `2026-10-23-console-presentation-spaces` D1). */}
      {/* GitHub-hosted CI moved to Dev Ops ▸ CI (plan
          `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 6): a control
          belongs with what it governs, and that page owns the pool axis the
          setting changes. This page is the machine axis, so it keeps a link. */}
      {!presenting && (
        <>
          <p
            className="text-xs text-muted-foreground"
            data-testid="coord-devops-hosted-ci-link-line"
          >
            The GitHub-hosted CI setting, per tenant with per-repo overrides,
            lives on{" "}
            <Link
              href="/admin/coord/ci"
              className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2 hover:no-underline"
              data-testid="coord-devops-hosted-ci-link"
            >
              Dev Ops → CI
              <ExternalLink className="h-3 w-3" />
            </Link>
            .
          </p>

          {/* The join this page is keyed on, stated once, before the list it
              shapes. Rows here come from coord's device registry, and the
              bridge to a machine record is `Machine.coord_device_id` — a soft,
              nullable pointer. So a machine with no such link is not on this
              page at all, and saying so is the difference between a reader
              knowing where it is and a reader concluding it does not exist. */}
          <p
            className="text-xs text-muted-foreground"
            data-testid="coord-devops-join-note"
          >
            Every row below is a machine coord has a device record for. A
            machine enrolled under Environments that carries no coord device
            link does not appear here at all — it is reachable, and its CI
            configurable, only under{" "}
            <Link
              href="/environments/machines"
              className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2 hover:no-underline"
              data-testid="coord-devops-machines-link"
            >
              Environments → Machines
              <ExternalLink className="h-3 w-3" />
            </Link>
            . This list is not a count of your machines.
          </p>

          {/* The computer as a record (plan
              `2026-09-30-the-fleet-machine-is-not-a-first-class-coord-entity-and-coord-has-no-resource-model`
              Phase 5). The rows below are coord DEVICES — one physical box can
              be several of them — while the Computers page groups them under
              the machine they run on, with its services, events and capacity.
              Shown only to an admin of the ACTIVE tenant (or staff): both
              computer reads are gated on `require_coord_tenant_admin`, which
              checks the effective tenant's roles (they carry the registrar's
              CI-runner rows and access facts), so anyone else following this
              link would get a 403 page instead of an answer. */}
          {canReadComputers && (
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-devops-computers-note"
            >
              One computer can host several of the device rows below. For each
              computer&apos;s capacity, usage per lane, watched services (CI
              runners included), and event history, open{" "}
              <Link
                href="/admin/coord/computers"
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2 hover:no-underline"
                data-testid="coord-devops-computers-link"
              >
                Computers
                <ExternalLink className="h-3 w-3" />
              </Link>
              .
            </p>
          )}
        </>
      )}

      {/* 1. Machines — coord's device liveness merged INTO the machine list,
          not beside it. `health` is what makes this the one list on the page:
          a coord device with no runner inventory gets a row whose runner-side
          facts read `unknown`, rather than vanishing or rendering as zero.
          4. CI capacity rides on each row as a collapsed disclosure, resolved
          from `ciMachines` — one read, no per-row fetch. Each row also carries
          its maintenance badge and a link to the Machine Maintenance page,
          resolved from `machines` — the one read, again, never one per card. `deviceStatus` is the page's
          one device-status subscription, shared with the strip above.
          `ciRunnerMirror` is coord's CI-runner label mirror, one poll. */}
      <FleetOverview
        health={fleet}
        ciMachines={ciMachines}
        ciRunnerMirror={ciRunnerMirror}
        machines={machines.read}
        drain={drain}
        deviceStatus={deviceStatus}
        nowMs={nowMs}
      />

      {/* Roles — each machine's standing dispatch role (Workhorse / Bench /
          CI node), plan `2026-10-02-fleet-machine-roles-workhorse-bench-ci-node`
          Phase 6. Its own poll of /fleet/dispatch-roles (one route, one poll):
          coord's role read is its own spine, because it also lists machines
          assigned by host name that have no device row yet. Directly under
          the machine list because a role is what explains a machine that
          takes no sessions while not drained. */}
      <FleetRolesSection machines={machines.read} />

      {/* 2. Resources and 3. CI occupancy, over the section's own single
          poll of /fleet/resource-samples. `devices` is the spine: a machine
          that publishes no sample still gets a row, as `unknown`. */}
      <FleetResourcesSection devices={devices} />

      {/* Worktree allocation-slot occupancy — its own list, over the page's
          one poll of /fleet/worktree-slots (plan
          `2026-09-21-worktree-slots-devops-dashboard-view.md` Phase 3), the
          same answer the presentation headline's workspace figure reads. A
          worktree-slot cap is closer to a capacity fact than a live
          occupancy fact, and per
          `2026-08-25-coord-console-intent-and-devops-sections`'s "two lists
          with two notions of healthy" rule it does not merge into either
          existing section. `devices` is the same spine `FleetResourcesSection`
          uses, so a machine with no worktree-slots entry still gets a row,
          rendered unknown rather than dropped. */}
      <FleetWorktreeSlotsSection devices={devices} slots={worktreeSlots} />

      {/* Capacity — each machine's FREE capacity as the one resource model
          serves it (plan
          `2026-11-05-one-free-resource-model-places-sessions-builds-and-ci`
          Phase 11): free CPU and RAM, the binding resource, slots per work
          class with their cost basis, every UNKNOWN with its reason, and the
          legacy-versus-model parity, plus the capacity-model dial. It is the
          page's one capacity surface; the separate Placement panel plan
          `2026-10-17-fleet-work-placement-minimizes-time-to-merged-pr` Phase 8
          described is superseded by it. Its spine is coord's capacity plan
          rather than `devices`: a machine the plan does not carry has no
          slot counts to show, and the Resources section above still lists it. */}
      <FleetCapacitySection capacity={fleetCapacity} />
      {/* The fleet Rust advisory census, one row per repo (plan
          `2026-11-02-rust-advisories-have-no-fleet-consumer` Phase 5): the
          audited sha, the advisory-DB commit, the census age and coord's
          state, so a stale or UNKNOWN census is visible — and a missing one
          reads UNKNOWN, never clean. Operator-only: open advisories name
          exploitable packages in the tenant's repos, which is not material
          for the presentation lens, and unmounting it here means
          presentation mode makes no read for it. */}
      {!presenting && <DependencyAdvisoriesSection nowMs={nowMs} />}

      {/* 5. Who changed what. Plan
          `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 5.

          Tenant-wide here: the durable record of who changed what across the
          fleet, when, and with what reach. The Machine Maintenance page mounts
          the same panel scoped to one machine, beside the levers it records.

          Last, and collapsed: it is history, not liveness, so it must not
          compete with the three sections above that answer "what is happening
          right now". Unlike a lever dialog it persists being open — it is
          read-only, so there is no consent surface to keep out from under a
          cursor. `devices` lets presentation mode recognise the rows whose
          resource or actor is a machine, and name it by its alias. */}
      <OperatorAuditPanel devices={devices} />
    </div>
  );
}
