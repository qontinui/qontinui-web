"use client";

/**
 * Roles — set each machine's dispatch role (Workhorse / Bench / CI node).
 *
 * Plan `2026-10-02-fleet-machine-roles-workhorse-bench-ci-node` Phase 6, the
 * MINIMAL cut (operator request 2026-10-08, from coord finding e4a7e7e9:
 * dell-2020 and dell-2024 need to be set to `ci_node`). Meaning lives in
 * `./fleetDispatchRoles.ts`, and for GitHub's labels in
 * `./roleRoutingLabels.ts`; transport in `./useFleetDispatchRoles.ts`.
 *
 * Composed from the console primitives (style guide §3 — `CollapsiblePanel`
 * R7, `RecordList` / `RecordRow` R2, `RecordDetail` R5), adding no new visual
 * vocabulary (§6.4). One row per machine coord serves; the role selector, the
 * suggestion chip and the per-lane role/drain readout live in the row's
 * detail. A machine coord does not know yet (no runner registered — dell-2020
 * and dell-2024 on 2026-10-03) is assigned by HOST NAME through the form under
 * the list; coord then serves it as "assigned, not yet registered" (§0a).
 *
 * The confirm step names the effect in words, and what follows by itself when
 * CI closes or opens: coord takes the GitHub routing labels off or puts them
 * back where it can (Phase 4, qontinui-coord#5314), and the web backend
 * re-sends the machine's stored CI-node settings (Phase 5). Coord only STARTS
 * the label work, and it cannot change the labels of a runner that is
 * registered for the whole organization, so each text says what is true for its
 * own machine. A role changes what coord sends NEXT; nothing already running is
 * stopped (§D9). Coord's typed refusals render as sentences; `last_open_lane`
 * offers an explicit Force, `no_agent_host` does not (it is a fact about the
 * machine, not a judgement Force could override).
 *
 * ## Presentation mode (plan `2026-10-23-console-presentation-spaces` Phase 7)
 *
 * The section opens with its caption and the roles read's as-of. Each machine
 * reads as its alias — in its row, in its detail, and in its row key, which a
 * list writes into `data-row-key` and which is coord's `device:`/`host:`
 * machine key otherwise. Who set a role or drained a lane, and why, is not
 * shown (an operator's identity and free text, D3.3); neither is the raw-id
 * line. Every write — the role buttons, the suggestion, the by-host form and
 * the confirm dialog — sits inside `OperatorOnly` (D3.2).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HelpCircle, Server } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CollapsiblePanel,
  RecordDetail,
  RecordList,
  RecordRow,
  absoluteTime,
} from "@/components/console";
import {
  CoordAdminOnly,
  ReadOnlyNotice,
} from "@/components/admin/coord/CoordAdminOnly";
import {
  OperatorOnly,
  SectionCaption,
  useMachineAliaser,
  usePresentationMode,
  useRowKey,
  type MachineIdentity,
} from "@/components/presentation";
import { DEVOPS_SOURCES } from "./devOpsHeadline";
import { FAILURE_SENTENCE_WITHHELD } from "./presentedFailure";
import {
  DISPATCH_ROLES,
  LANES,
  LANE_LABEL,
  ROLE_LABEL,
  ROLE_OPENS,
  describeEffectNotApplied,
  describeLiveSessions,
  describeRole,
  describeRoleEffect,
  presentedLaneState,
  describeRoleWriteError,
  formatGiB,
  laneNotRegistered,
  validateRoleForm,
  type DispatchRole,
  type Lane,
  type LaneRoleLayer,
  type LaneView,
  type RoleMachine,
  type RoleWriteRefusal,
} from "./fleetDispatchRoles";
import {
  DetachedRemovalAcks,
  RemoveMachineButton,
  RemoveMachineFromTenantDialog,
  useRemoveMachineFromTenant,
} from "./RemoveMachineFromTenantDialog";
import type { MachinesRead } from "./maintenanceWindow";
import {
  ciMove,
  closedThroughLinks,
  closesCi,
  describeLabelsAfter,
  describeLabelsBefore,
  describeLabelsStanding,
  describeLinksGap,
  labelsTarget,
  unlistedHost,
  type LabelsTarget,
} from "./roleRoutingLabels";
import {
  putDispatchRole,
  useFleetDispatchRoles,
} from "./useFleetDispatchRoles";

/** What the confirm dialog is about to write. */
interface PendingChange {
  name: string;
  deviceId: string | null;
  ciHostName: string | null;
  from: DispatchRole | null;
  /** The machine HAS a role, one this page does not know; `from` is `null`. */
  fromUnreadable: boolean;
  to: DispatchRole;
  hostOnly: boolean;
  /** Whose GitHub labels the change is about. */
  labels: LabelsTarget;
  /** Coord's role layer per lane, for the "before" half of the sentence. */
  servedRoleLayer?: Partial<Record<Lane, LaneRoleLayer>>;
}

/**
 * This panel's notes that stay open, by fixed names: so a later dialog or answer
 * closes them also when the page was left and opened again in between. The one
 * about the CI-node switch is per machine (`machineWriteKey`), because it is
 * true until that machine's next answer.
 */
const FOLLOW_UP_NOTE = "fleet-roles-follow-up";
const switchNote = (machine: string) => `fleet-roles-switch:${machine}`;

/** The key a role write names: the device, or the canonical host name. */
function machineWriteKey(c: {
  deviceId: string | null;
  ciHostName: string | null;
}): string {
  return c.deviceId
    ? `device:${c.deviceId.toLowerCase()}`
    : `host:${(c.ciHostName ?? "").trim().toLowerCase()}`;
}

function laneSummary(
  m: RoleMachine,
  maybeCut: boolean,
  presenting: boolean
): string {
  if (!m.registered)
    return maybeCut
      ? "no lanes shown — may be cut from a truncated read"
      : "no lanes until a runner registers";
  if (m.lanes === null) return "lane state not served";
  return LANES.map(
    (l) =>
      `${LANE_LABEL[l]}: ${
        l === "agent" && m.hostOnly
          ? "n/a"
          : presenting
            ? presentedLaneState(m.lanes![l].effective)
            : (m.lanes![l].effective ?? "unknown")
      }`
  )
    .join(" · ")
    .replaceAll("_", " ");
}

/**
 * Every identifier a role row carries, for its presentation alias. The served
 * `name` is passed as the display name only: it may be an operator's label,
 * and a label never links two machines (`machineAliases.ts`).
 */
function roleIdentity(m: RoleMachine): MachineIdentity {
  return { deviceId: m.deviceId, hostname: m.ciHostName, displayName: m.name };
}

function DrainText({ lane }: { lane: LaneView }) {
  const { presenting } = usePresentationMode();
  switch (lane.drain.state) {
    case "none":
      return <>not drained</>;
    case "drained":
      return (
        <>
          drained
          {lane.drain.until ? ` until ${absoluteTime(lane.drain.until)}` : ""}
          {/* Who drained it and why are an operator's identity and free
              text — not shown to an outsider (D3.3). */}
          {!presenting && lane.drain.drainedBy
            ? ` by ${lane.drain.drainedBy}`
            : ""}
          {!presenting && lane.drain.reason ? ` (${lane.drain.reason})` : ""}
        </>
      );
    case "partial":
      return (
        <>
          partly drained ({lane.drain.drainedDevices ?? "?"} of{" "}
          {lane.drain.totalDevices ?? "?"} registrations)
        </>
      );
    default:
      return <>unknown</>;
  }
}

/** Coord's `not_registered` lane value: no device row, so no lane state. */
function NotRegisteredBadge({
  testId = "fleet-roles-lane-not-registered",
  maybeCut = false,
}: {
  testId?: string;
  /** Coord's roster hit its cap: the row may only LOOK unregistered. */
  maybeCut?: boolean;
}) {
  return (
    <Badge
      variant="outline"
      className="text-[10px]"
      data-testid={testId}
      title={
        maybeCut
          ? "Coord's machine read reached its row cap: this machine's device rows may have been cut, so it may be registered."
          : undefined
      }
    >
      {maybeCut ? "not registered?" : "not registered"}
    </Badge>
  );
}

/**
 * Per lane: coord's role layer and drain layer, side by side (§D2). The role
 * layer is coord's FLEET-effective role, so a co-tenant's Bench shows here as
 * closed even when this tenant assigned Workhorse.
 */
function LanesTable({ m, maybeCut }: { m: RoleMachine; maybeCut: boolean }) {
  // Coord's effective state is a token (`closed_by_role`): the operator reads
  // it verbatim, an outsider in words — the same spelling the row's summary
  // line already uses (`laneSummary`).
  const { presenting } = usePresentationMode();
  return (
    <Table className="text-xs" data-testid="fleet-roles-lanes">
      <TableHeader>
        <TableRow>
          <TableHead>Lane</TableHead>
          <TableHead>Role</TableHead>
          <TableHead>Drain</TableHead>
          <TableHead>Coord says</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {LANES.map((l) => {
          const lane = m.lanes ? m.lanes[l] : null;
          const na = l === "agent" && m.hostOnly;
          const unregistered = lane !== null && laneNotRegistered(lane);
          return (
            <TableRow key={l} data-lane={l}>
              <TableCell>{LANE_LABEL[l]}</TableCell>
              <TableCell>
                {na ? (
                  "n/a (no workstation runner)"
                ) : lane === null ? (
                  "not served"
                ) : lane.role === "not_registered" ? (
                  <NotRegisteredBadge maybeCut={maybeCut} />
                ) : (
                  lane.role
                )}
              </TableCell>
              <TableCell className="break-words whitespace-normal">
                {lane === null ? (
                  "not served"
                ) : unregistered ? (
                  "—"
                ) : (
                  <DrainText lane={lane} />
                )}
              </TableCell>
              <TableCell className={presenting ? undefined : "font-mono"}>
                {na ? (
                  "n/a"
                ) : lane === null ? (
                  "not served"
                ) : lane.effective === "not_registered" ? (
                  <NotRegisteredBadge maybeCut={maybeCut} />
                ) : lane.effective === null ? (
                  "not served"
                ) : presenting ? (
                  presentedLaneState(lane.effective)
                ) : (
                  lane.effective
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function RoleButtons({
  m,
  onPick,
}: {
  m: RoleMachine;
  onPick: (to: DispatchRole) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label={`Dispatch role for ${m.name}`}
      >
        {DISPATCH_ROLES.map((r) => {
          const current = m.role === r;
          const refused = r === "workhorse" && m.hostOnly;
          return (
            <Button
              key={r}
              size="sm"
              variant={current ? "default" : "outline"}
              disabled={current || refused}
              aria-pressed={current}
              title={
                refused
                  ? "No workstation runner on this machine — it cannot host agent sessions."
                  : undefined
              }
              onClick={() => onPick(r)}
              data-testid={`fleet-roles-set-${r}`}
            >
              {ROLE_LABEL[r]}
            </Button>
          );
        })}
      </div>
      {m.hostOnly && (
        <p className="text-[11px] text-muted-foreground break-words">
          Workhorse is not offered: this machine has no workstation runner, so
          coord has nowhere to place a session on it.
        </p>
      )}
    </div>
  );
}

/** What stands in for coord's note on the roles read while presenting. */
const ROLES_NOTE_WITHHELD =
  "Coord added a note about this list, withheld in presentation mode.";

/** Stands in for the roles read until it is known. */
const NO_ROLES = { machines: [], rosterTruncated: null, unidentifiable: null };

export function FleetRolesSection({
  machines,
}: {
  /**
   * The page's one read of which CI host is linked to which machine, shared
   * with its machine list. Without it the links are not known.
   */
  machines?: MachinesRead;
}) {
  const { read, asOfMs, refresh, latestRead } = useFleetDispatchRoles();
  const roles = read.state === "known" ? read : NO_ROLES;
  const closedBy = useMemo(
    () => closedThroughLinks(roles, machines),
    [roles, machines]
  );
  // "Remove from this tenant…" (plan 2026-11-15-stale-ci-hosts-…): its state
  // lives here, not in the row, so its answer survives the row leaving.
  const readNow = useCallback(() => latestRead?.() ?? null, [latestRead]);
  const removal = useRemoveMachineFromTenant(refresh, readNow);
  const { presenting } = usePresentationMode();
  const machineName = useMachineAliaser();
  const rowKey = useRowKey();
  // An unrecognised role is shown as coord's raw token, for the operator to act
  // on; an outsider reads that it was not recognised (D3.3).
  const roleWords = (m: RoleMachine) =>
    presenting && m.unrecognisedRole !== null
      ? "Role not recognised"
      : describeRole(m);
  // The mode at the moment an answer arrives, not when it was asked for.
  const presentingNow = useRef(presenting);
  useEffect(() => {
    presentingNow.current = presenting;
  }, [presenting]);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<RoleWriteRefusal | null>(null);
  // Set after a write whose outcome is unknown (5xx / transport failure): a
  // later `changed: false` may then be the earlier attempt's own change.
  // Per machine, so closing and reopening the dialog does not forget it.
  const [ambiguousKeys, setAmbiguousKeys] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [hostName, setHostName] = useState("");
  const [hostRole, setHostRole] = useState<DispatchRole>("ci_node");

  const open = useCallback((change: PendingChange) => {
    setPending(change);
    setReason("");
    setRefusal(null);
  }, []);

  const close = useCallback(() => {
    setPending(null);
    setReason("");
    setRefusal(null);
  }, []);

  // What the last role write here said of the runner's CI-node switch, per
  // machine. Nothing that the page reads says it, so the row keeps it.
  const [switchNotes, setSwitchNotes] = useState<ReadonlyMap<string, string>>(
    () => new Map()
  );

  // A note that stays open would lie over the buttons of this panel's next
  // dialog, and beside an open dialog nothing can be closed. So it goes when
  // one opens. About the labels, the row says what is left to do while a role
  // takes no CI. The note about the switch goes only if a row has its words.
  const dialogOpen = pending !== null || removal.openKey !== null;
  useEffect(() => {
    if (!dialogOpen) return;
    toast.dismiss(FOLLOW_UP_NOTE);
    for (const machine of switchNotes.keys())
      toast.dismiss(switchNote(machine));
  }, [dialogOpen, switchNotes]);

  const shownName = (m: RoleMachine) => machineName(roleIdentity(m), m.name);

  /** In the opened row: a role takes no CI. Does GitHub still send jobs? */
  const labelsInRow = (m: RoleMachine) => {
    const ownRole = closesCi(m);
    if (!m.registered || !(ownRole || closedBy.has(m.key))) return null;
    const text = describeLabelsStanding(
      labelsTarget(m, roles, machines, shownName),
      ownRole
    );
    return (
      text && (
        <p
          className="break-words text-muted-foreground"
          data-testid={
            m.hostOnly
              ? "fleet-roles-github-runner-warning"
              : "fleet-roles-linked-hosts-labels"
          }
        >
          {text}
        </p>
      )
    );
  };

  const pickFor = (m: RoleMachine) => (to: DispatchRole) =>
    open({
      name: m.name,
      deviceId: m.deviceId,
      ciHostName: m.deviceId ? null : m.ciHostName,
      from: m.role,
      fromUnreadable: m.unrecognisedRole !== null,
      to,
      hostOnly: m.hostOnly,
      labels: labelsTarget(m, roles, machines, (x) => x.name),
      // An unreadable own row may itself be the closure being replaced, so
      // "before" is not known; an unregistered machine has no lane state.
      servedRoleLayer:
        m.unrecognisedRole !== null
          ? { agent: "unknown", ci: "unknown" }
          : m.lanes && m.registered
            ? { agent: m.lanes.agent.role, ci: m.lanes.ci.role }
            : undefined,
    });

  const submit = useCallback(
    async (force: boolean) => {
      if (pending === null) return;
      const err = validateRoleForm({ reason });
      if (err) {
        toast.error(err);
        return;
      }
      setBusy(true);
      const res = await putDispatchRole({
        deviceId: pending.deviceId,
        ciHostName: pending.ciHostName,
        role: pending.to,
        reason: reason.trim(),
        force,
      });
      setBusy(false);
      if (!res.ok) {
        const r = describeRoleWriteError(res.status, res.body);
        setRefusal(r);
        // A lost answer may have applied; re-read so the list shows coord's truth.
        if (r.kind === "other" && r.mayHaveApplied) {
          const k = machineWriteKey(pending);
          setAmbiguousKeys((prev) => new Set(prev).add(k));
          void refresh();
        }
        return;
      }
      const live =
        res.changed && res.liveSessions !== undefined
          ? // Coord never measures sessions on a CI host, so a host write is
            // unknown whatever number a coord build might send (never 0).
            describeLiveSessions(
              pending.deviceId === null ? "unknown" : res.liveSessions
            )
          : null;
      const message = res.changed
        ? `${pending.name} is now ${ROLE_LABEL[pending.to]}${
            force ? " (forced)" : ""
          }. Work already running on it is not stopped${
            live ? ` (${live})` : ""
          }.`
        : ambiguousKeys.has(machineWriteKey(pending))
          ? `${pending.name} is ${ROLE_LABEL[pending.to]} — the earlier attempt may have applied it.`
          : `${pending.name} was already ${ROLE_LABEL[pending.to]} — nothing changed.`;
      // What coord answered about GitHub's labels: started, never done.
      const labels = res.changed
        ? describeLabelsAfter(res.routingLabels, {
            name: pending.name,
            target: pending.labels,
            to: pending.to,
            move: ciMove(pending.from, pending.fromUnreadable, pending.to),
            listedAsNotApplied:
              res.notApplied?.some(
                (e) => e.effect === "github_routing_labels"
              ) ?? false,
          })
        : null;
      // What coord says it did NOT do for this change, in its own list. It names
      // the linked CI hosts for any change of a workstation. They take only CI,
      // so that says nothing where none is linked or where CI stays as it is.
      const linkedMatter =
        res.routingLabels.kind !== "none" && pending.labels.hosts?.length !== 0;
      const gaps = (res.notApplied ?? []).filter(
        (e) => linkedMatter || e.effect !== "linked_ci_host_fanout"
      );
      const notApplied =
        gaps.length > 0
          ? `Not applied by coord yet: ${gaps
              .map(describeEffectNotApplied)
              .join("; ")}.`
          : null;
      // One note for both. It stays until it is closed or the next dialog here
      // opens: only it says what coord has just started and did not do.
      const followUp = [labels, notApplied].filter((s) => s !== null).join(" ");
      const settled = machineWriteKey(pending);
      const aboutSwitch = res.ciNodeRepublishNote;
      if (!aboutSwitch) toast.dismiss(switchNote(settled));
      // Each note names the machine or quotes coord: not for an audience.
      if (!presentingNow.current) {
        toast.success(message);
        for (const [id, text] of [
          [FOLLOW_UP_NOTE, followUp],
          [
            switchNote(settled),
            aboutSwitch && `${pending.name}: ${aboutSwitch}`,
          ],
        ] as const)
          if (text)
            toast.warning(text, { id, duration: Infinity, closeButton: true });
      }
      setSwitchNotes((prev) => {
        const next = new Map(prev);
        next.delete(settled);
        if (aboutSwitch) next.set(settled, aboutSwitch);
        return next;
      });
      // A definite answer settles the earlier ambiguity for this machine.
      setAmbiguousKeys((prev) => {
        if (!prev.has(settled)) return prev;
        const next = new Set(prev);
        next.delete(settled);
        return next;
      });
      close();
      void refresh();
    },
    [ambiguousKeys, close, pending, reason, refresh]
  );

  // What follows from the picked change by itself for the CI lane.
  const labelsBefore = pending
    ? describeLabelsBefore(
        ciMove(pending.from, pending.fromUnreadable, pending.to),
        pending.to,
        pending.labels
      )
    : [];

  // Said under the list, because the rows themselves cannot say it.
  const linksGap = describeLinksGap(roles, machines);

  // A CI host coord already lists is set on its own row. Writing it again by
  // host name would update that same row (coord upserts on the machine key),
  // but the confirm sentence would then be built as if it had no role.
  const listedMatch =
    read.state === "known"
      ? (read.machines.find(
          (m) =>
            // Only a CI-host row is the same machine key: a workstation of the
            // same name is a different machine to coord (see the twin note).
            m.hostOnly &&
            [m.name, m.ciHostName].some(
              (n) =>
                n !== null && n.toLowerCase() === hostName.trim().toLowerCase()
            )
        ) ?? null)
      : null;
  const hostError =
    validateRoleForm({ reason: "x", ciHostName: hostName }) ??
    (listedMatch
      ? `${listedMatch.name} is already listed above — set its role on its row.`
      : read.state !== "known"
        ? "The machine list has not been read, so a duplicate cannot be ruled out."
        : null);

  const summary =
    read.state === "known" ? (
      <Badge variant="outline" className="text-[10px]">
        {read.machines.length} machine{read.machines.length === 1 ? "" : "s"}
      </Badge>
    ) : read.state === "unknown" ? (
      <Badge variant="outline" className="text-[10px]">
        unknown
      </Badge>
    ) : null;

  return (
    <>
      <SectionCaption
        id="dev-ops.roles"
        sources={[
          {
            source: DEVOPS_SOURCES.dispatchRoles,
            // Only a KNOWN read is dated: an unknown one is UNKNOWN as of
            // nothing, whatever the last good read was.
            asOf: read.state === "known" ? asOfMs : null,
          },
        ]}
      />
      <CollapsiblePanel
        title="Roles"
        icon={<Server className="h-4 w-4" />}
        summary={summary}
        storageKey="coord-devops-roles"
        data-testid="fleet-roles"
        data-ui-bridge-id="fleet-roles"
      >
        <p className="mb-2 text-xs text-muted-foreground break-words">
          What kind of work coord may send each machine. Workhorse takes CI and
          agent sessions; Bench takes nothing; CI node takes CI only. A role is
          standing and separate from a drain, which is a temporary hold.
        </p>

        {read.state === "unknown" ? (
          <div
            className="rounded-md border border-dashed border-amber-500/50 bg-amber-500/5 px-2 py-1.5"
            role="status"
            data-testid="fleet-roles-unknown"
          >
            <div className="flex items-center gap-1.5">
              <HelpCircle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-500" />
              <span className="text-xs font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-500">
                Roles unknown
              </span>
            </div>
            <p className="mt-1 text-[11px] break-words text-muted-foreground">
              {/* The reason quotes coord's own text, which can name a machine;
                  an outsider reads that the read failed, in fixed words. */}
              {presenting ? FAILURE_SENTENCE_WITHHELD : read.reason} No machine
              is shown as unassigned, because that would claim it behaves as a
              Workhorse.
            </p>
          </div>
        ) : (
          <RecordList
            items={read.state === "known" ? read.machines : []}
            loaded={read.state === "known"}
            // The list writes its key into `data-row-key`, and coord's machine
            // key IS `device:<id>` / `host:<name>` — so an outsider's rows are
            // keyed by an alias of it (D3.3). Never by position: this read
            // polls, and a machine leaving the list would hand the open row's
            // key to the next machine, whose detail would silently show.
            itemKey={(m) => rowKey("machines", m.key)}
            empty={
              <p className="text-xs text-muted-foreground">
                Coord lists no machines for this tenant
                {read.state === "known" && (read.omitted ?? 0) > 0
                  ? ` (${read.omitted} not seen recently are left out of its read)`
                  : ""}
                .
              </p>
            }
            renderRow={(m, { expanded, onToggle }) => (
              <RecordRow
                identity={shownName(m)}
                label={roleWords(m)}
                status={
                  <>
                    {!m.registered ? (
                      <NotRegisteredBadge
                        testId="fleet-roles-row-not-registered"
                        maybeCut={
                          read.state === "known" &&
                          read.rosterTruncated === true
                        }
                      />
                    ) : m.role === null && m.suggestion ? (
                      <Badge
                        variant="secondary"
                        className="text-[10px] shrink-0"
                        data-testid="fleet-roles-suggestion"
                      >
                        suggested: {ROLE_LABEL[m.suggestion.role]}
                      </Badge>
                    ) : null}
                    {closedBy.has(m.key) && (
                      <Badge
                        variant="outline"
                        className="text-[10px] shrink-0"
                        data-testid="fleet-roles-linked-machine-closed"
                      >
                        linked machine takes no CI
                      </Badge>
                    )}
                  </>
                }
                reason={laneSummary(
                  m,
                  read.state === "known" && read.rosterTruncated === true,
                  presenting
                )}
                attention={m.unrecognisedRole !== null ? "waiting" : undefined}
                expanded={expanded}
                onToggle={onToggle}
                data-testid="fleet-roles-row"
              >
                <RecordDetail
                  why={
                    <div className="space-y-1 text-xs">
                      <p className="break-words">
                        <span className="font-medium">{roleWords(m)}</span>
                        {m.role !== null && m.updatedAt
                          ? ` — set ${absoluteTime(m.updatedAt)}${
                              // Who set it and why: an operator's identity and
                              // free text, not shown to an outsider (D3.3).
                              !presenting && m.updatedBy
                                ? ` by ${m.updatedBy}`
                                : ""
                            }${!presenting && m.reason ? `: ${m.reason}` : ""}`
                          : ""}
                      </p>
                      {m.role === null && m.suggestion && (
                        <p className="break-words text-muted-foreground">
                          Suggested {ROLE_LABEL[m.suggestion.role]}
                          {m.suggestion.memTotalBytes !== null
                            ? ` from ${formatGiB(m.suggestion.memTotalBytes)} RAM`
                            : ""}
                          .
                        </p>
                      )}
                      {expanded && labelsInRow(m)}
                      {/* It quotes coord: not for an audience. */}
                      {!presenting && switchNotes.has(machineWriteKey(m)) && (
                        <p
                          className="break-words text-amber-600 dark:text-amber-500"
                          data-testid="fleet-roles-switch-note"
                        >
                          When its role was last saved here:{" "}
                          {switchNotes.get(machineWriteKey(m))}
                        </p>
                      )}
                      {m.sessionsBeforeChange !== null &&
                        m.sessionsBeforeChange > 0 && (
                          <p className="break-words text-amber-600 dark:text-amber-500">
                            Up to {m.sessionsBeforeChange} live session
                            {m.sessionsBeforeChange === 1 ? "" : "s"} started
                            before this role was set — not safe to rebuild yet.
                          </p>
                        )}
                      {!m.hostOnly &&
                        read.state === "known" &&
                        read.machines.some(
                          (h) =>
                            h.hostOnly &&
                            h.role !== null &&
                            h.name.toLowerCase() === m.name.toLowerCase()
                        ) && (
                          <p
                            className="break-words text-muted-foreground"
                            data-testid="fleet-roles-host-row-twin"
                          >
                            A CI-host role is also set under{" "}
                            {presenting
                              ? "this machine's name"
                              : `the name ${m.name}`}
                            ; it governs GitHub runner registrations only and
                            does not reach this runner — set this row too.
                          </p>
                        )}
                      {m.sessionsUnknown && (
                        <p className="break-words text-amber-600 dark:text-amber-500">
                          Coord could not count the live sessions on this
                          machine — do not assume it is safe to rebuild.
                        </p>
                      )}
                      {m.sessionsStartUnrecorded !== null &&
                        m.sessionsStartUnrecorded > 0 && (
                          <p className="break-words text-amber-600 dark:text-amber-500">
                            {m.sessionsStartUnrecorded} live session
                            {m.sessionsStartUnrecorded === 1 ? "" : "s"} with no
                            recorded start — not safe to rebuild yet.
                          </p>
                        )}
                    </div>
                  }
                  problems={
                    <LanesTable
                      m={m}
                      maybeCut={
                        read.state === "known" && read.rosterTruncated === true
                      }
                    />
                  }
                  actions={
                    // Setting a role is a write: never mounted in presentation
                    // mode (D3.2).
                    <OperatorOnly>
                      <CoordAdminOnly fallback={<ReadOnlyNotice />}>
                        <div className="space-y-1.5">
                          <RoleButtons m={m} onPick={pickFor(m)} />
                          {/* Removing this tenant's binding (plan
                              2026-11-15-stale-ci-hosts-…); an assigned-but-
                              unregistered machine has no rows to remove. */}
                          {m.deviceIds.length > 0 && read.state === "known" && (
                            <RemoveMachineButton
                              machine={m}
                              machines={read.machines}
                              roster={{
                                rosterTruncated: read.rosterTruncated,
                                omitted: read.omitted,
                                unidentifiable: read.unidentifiable,
                              }}
                              controller={removal}
                            />
                          )}
                          {m.role === null && m.suggestion && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => pickFor(m)(m.suggestion!.role)}
                              data-testid="fleet-roles-accept-suggestion"
                            >
                              Accept suggestion: {ROLE_LABEL[m.suggestion.role]}
                            </Button>
                          )}
                        </div>
                      </CoordAdminOnly>
                    </OperatorOnly>
                  }
                  raw={
                    // The device id or host name — the operator's handle on
                    // the row, an identifier an outsider may not see (D3.3).
                    presenting ? undefined : (
                      <span className="font-mono text-[11px] text-muted-foreground break-all">
                        {m.deviceId
                          ? `device ${m.deviceId}`
                          : `host ${m.ciHostName}`}
                        {m.version !== null ? ` · role v${m.version}` : ""}
                      </span>
                    )
                  }
                />
              </RecordRow>
            )}
          />
        )}

        {read.state === "known" && read.notice !== null && (
          <p
            className="mt-2 text-[11px] text-amber-600 dark:text-amber-500 break-words"
            data-testid="fleet-roles-notice"
          >
            {/* Coord's own words, which can name a table or a machine; an
                outsider reads that there is a note, in fixed words (D3.3). */}
            {presenting ? ROLES_NOTE_WITHHELD : read.notice}
          </p>
        )}
        {read.state === "known" && read.rosterTruncated === true && (
          <p
            className="mt-2 text-[11px] text-amber-600 dark:text-amber-500 break-words"
            role="status"
            data-testid="fleet-roles-truncated"
          >
            Coord&apos;s device read reached its row cap, so this list may be
            incomplete: the least-recently-seen device rows may have been cut. A
            machine whose rows were cut can show as not registered even if it
            is, and a CI host can show fewer registrations than it has.
          </p>
        )}
        {read.state === "known" && read.rosterTruncated === null && (
          <p
            className="mt-2 text-[11px] text-muted-foreground break-words"
            data-testid="fleet-roles-truncation-unreported"
          >
            Coord does not report whether this read was cut at its row cap.
          </p>
        )}
        {linksGap !== null && (
          <p
            className="mt-2 text-[11px] text-muted-foreground break-words"
            role="status"
            data-testid="fleet-roles-links-gap"
          >
            {linksGap}
          </p>
        )}
        {read.state === "known" &&
          ((read.omitted ?? 0) > 0 || (read.unidentifiable ?? 0) > 0) && (
            <p
              className="mt-2 text-[11px] text-muted-foreground break-words"
              data-testid="fleet-roles-omitted"
            >
              {(read.omitted ?? 0) > 0
                ? `${read.omitted} machine${read.omitted === 1 ? "" : "s"} not seen recently ${
                    read.omitted === 1 ? "is" : "are"
                  } not listed (coord leaves them out of this read). `
                : ""}
              {(read.unidentifiable ?? 0) > 0
                ? `${read.unidentifiable} CI runner registration${
                    read.unidentifiable === 1 ? "" : "s"
                  } could not be named.`
                : ""}
            </p>
          )}

        {/* Assigning a role by host name, and the confirm dialog every role
          write passes through, are writes: operator-only (D3.2). */}
        <OperatorOnly>
          <CoordAdminOnly>
            <div
              className="mt-3 space-y-1.5 border-t border-border pt-3"
              data-testid="fleet-roles-by-host"
            >
              <Label htmlFor="fleet-roles-host" className="text-xs">
                Assign a role by host name (a machine coord does not list yet)
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="fleet-roles-host"
                  className="h-8 w-48"
                  placeholder="e.g. dell-2020"
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  data-testid="fleet-roles-host-input"
                />
                <div
                  className="flex gap-1"
                  role="group"
                  aria-label="Role for host"
                >
                  {(["ci_node", "bench"] as const).map((r) => (
                    <Button
                      key={r}
                      type="button"
                      size="sm"
                      variant={hostRole === r ? "default" : "outline"}
                      aria-pressed={hostRole === r}
                      onClick={() => setHostRole(r)}
                      data-testid={`fleet-roles-host-role-${r}`}
                    >
                      {ROLE_LABEL[r]}
                    </Button>
                  ))}
                </div>
                <Button
                  size="sm"
                  disabled={hostError !== null}
                  onClick={() =>
                    open({
                      name: hostName.trim(),
                      deviceId: null,
                      ciHostName: hostName.trim(),
                      from: null,
                      fromUnreadable: false,
                      to: hostRole,
                      hostOnly: true,
                      labels: unlistedHost(hostName.trim(), roles, machines),
                    })
                  }
                  data-testid="fleet-roles-host-open"
                >
                  Assign…
                </Button>
              </div>
              {hostName.trim() !== "" && hostError !== null && (
                <p
                  className="text-[11px] text-muted-foreground break-words"
                  data-testid="fleet-roles-host-error"
                >
                  {hostError}
                </p>
              )}
              <p className="text-[11px] text-muted-foreground break-words">
                For a CI host with no workstation runner (Workhorse is not
                possible there). The role applies when a GitHub self-hosted
                runner registers under that name; until then the row reads
                &ldquo;assigned, not yet registered&rdquo;. It does NOT reach a
                qontinui runner on that machine: that registers as its own row,
                whose role must be set there.
              </p>
            </div>
            <DetachedRemovalAcks controller={removal} />
            <RemoveMachineFromTenantDialog controller={removal} />
          </CoordAdminOnly>

          <Dialog
            open={pending !== null}
            onOpenChange={(o) => {
              if (!o && !busy) close();
            }}
          >
            <DialogContent
              className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
              data-testid="fleet-roles-dialog"
            >
              <DialogHeader>
                <DialogTitle>
                  {pending
                    ? `Make ${pending.name} a ${ROLE_LABEL[pending.to]}?`
                    : ""}
                </DialogTitle>
                <DialogDescription asChild>
                  <div className="space-y-2 text-sm">
                    {pending && (
                      <p
                        className="break-words font-medium text-foreground"
                        data-testid="fleet-roles-effect"
                      >
                        {describeRoleEffect(
                          pending.name,
                          pending.from,
                          pending.to,
                          pending.hostOnly,
                          pending.servedRoleLayer
                        )}
                        {/* Beside a linked machine's role that takes no CI,
                            "CI stays open" alone would contradict the text
                            about that role below. */}
                        {pending.hostOnly &&
                          pending.labels.closedThrough !== null &&
                          ROLE_OPENS[pending.to].ci &&
                          " That is only coord's own planning."}
                      </p>
                    )}
                    <p className="break-words">
                      This changes what coord sends next. Work already running
                      on the machine is not stopped.
                    </p>
                    {labelsBefore.length > 0 && (
                      <div
                        className="space-y-2"
                        data-testid="fleet-roles-not-yet-applied"
                      >
                        {labelsBefore.map((text) => (
                          <p key={text} className="break-words">
                            {text}
                          </p>
                        ))}
                      </div>
                    )}
                    {pending &&
                      pending.deviceId !== null &&
                      !ROLE_OPENS[pending.to].ci && (
                        <p
                          className="break-words"
                          data-testid="fleet-roles-linked-hosts-note"
                        >
                          A linked CI host keeps its own role. Its row here goes
                          on showing its own CI state, and coord&apos;s own
                          planning goes by that role. A CI host that is not
                          linked to this machine is not reached at all. If this
                          machine should take no CI, give each of its CI hosts
                          this role too; their rows carry the runner name, which
                          the Machines list shows with gh-runner- in front.
                        </p>
                      )}
                  </div>
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-1.5">
                <Label htmlFor="fleet-roles-reason">Reason (required)</Label>
                <Textarea
                  id="fleet-roles-reason"
                  rows={2}
                  value={reason}
                  disabled={busy}
                  placeholder="e.g. remote box, CI only"
                  onChange={(e) => setReason(e.target.value)}
                  data-testid="fleet-roles-reason"
                />
              </div>

              {refusal && (
                <p
                  className="text-xs break-words text-red-600 dark:text-red-400"
                  role="alert"
                  data-testid="fleet-roles-refusal"
                  data-refusal={refusal.kind}
                >
                  {refusal.message}
                </p>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={close}
                  data-testid="fleet-roles-cancel"
                >
                  Cancel
                </Button>
                {refusal?.kind === "last_open_lane" ? (
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={busy || reason.trim() === ""}
                    onClick={() => void submit(true)}
                    data-testid="fleet-roles-force"
                  >
                    Force — apply anyway
                  </Button>
                ) : (
                  <Button
                    type="button"
                    disabled={
                      busy ||
                      reason.trim() === "" ||
                      refusal?.kind === "no_agent_host" ||
                      refusal?.kind === "not_admin"
                    }
                    onClick={() => void submit(false)}
                    data-testid="fleet-roles-submit"
                  >
                    Set role
                  </Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </OperatorOnly>
      </CollapsiblePanel>
    </>
  );
}
