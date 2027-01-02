/**
 * What a dispatch-role change does to GitHub's routing labels, in words.
 *
 * GitHub hands CI jobs to a runner by its labels. Since qontinui-coord#5314
 * coord takes those labels off a host whose role closes the CI lane, checks
 * again on every registrar tick, and puts back exactly the ones it took off
 * when the lane opens again (`dispatch_role_labels.rs`, §D7 of plan
 * `2026-10-02-fleet-machine-roles-workhorse-bench-ci-node`). A workstation's
 * role reaches the CI hosts linked to it, for their labels only. Of two roles
 * that cover one host, the one that takes no CI wins.
 *
 * Coord changes labels per repository. For a runner that is registered for the
 * whole organization it can do nothing, so GitHub goes on sending it jobs
 * whatever the role says. When coord learns to change those labels too, correct
 * `runnerReach`, which tells the two apart, and the sentences that say it:
 * `stillSent`, `neverChanged` and `limits`.
 *
 * A role change only STARTS the work: coord answers "scheduled", never "done",
 * and it leaves some labels on. So no sentence here says that a label is off.
 * The runner's own card shows its labels (`CiRunnerBadge.tsx`), and every
 * sentence about a result points there. It does not point at that card's
 * verdict, which covers only jobs that ask for `[self-hosted, qontinui]`.
 *
 * Plan `2027-01-02-fleet-roles-panel-says-routing-labels-follow-the-role`.
 */

import {
  ROLE_OPENS,
  type DispatchRole,
  type DispatchRolesRead,
  type RoleMachine,
} from "./fleetDispatchRoles";
import type { MachinesRead } from "./maintenanceWindow";

/** Coord's `github_routing_labels` on the answer to a role change, as read. */
export type RoutingLabelsAnswer =
  /** The field, or the whole body, was not there: nothing is known. */
  | { kind: "not_served" }
  /** `null`: this change neither closed nor opened the CI lane. */
  | { kind: "none" }
  /** `reconcile_scheduled`: coord has started; nothing is confirmed. */
  | { kind: "scheduled" }
  /** Anything else, in coord's own words. */
  | { kind: "unrecognised"; words: string };

/** Read the field off a role write's answer. Absent and `null` differ. */
export function parseRoutingLabels(payload: unknown): RoutingLabelsAnswer {
  if (typeof payload !== "object" || payload === null)
    return { kind: "not_served" };
  const value = (payload as Record<string, unknown>).github_routing_labels;
  if (value === undefined) return { kind: "not_served" };
  if (value === null) return { kind: "none" };
  if (typeof value === "string") return { kind: "unrecognised", words: value };
  if (typeof value === "object" && "state" in value) {
    if (value.state === "reconcile_scheduled") return { kind: "scheduled" };
    const detail = "detail" in value ? value.detail : null;
    if (typeof value.state === "string")
      return {
        kind: "unrecognised",
        words:
          typeof detail === "string"
            ? `${value.state}: ${detail}`
            : value.state,
      };
  }
  return { kind: "unrecognised", words: JSON.stringify(value) };
}

/** Which way a role change moves the CI lane. */
export type CiMove = "closes" | "opens";

/**
 * Whether a role change closes or opens the CI lane; `null` when the lane
 * stays as it is. Decided as coord decides it: from the role THIS tenant gave
 * the machine, and a machine without one counts as Workhorse. A present role
 * this page does not know may be either, so the change counts as a move.
 */
export function ciMove(
  from: DispatchRole | null,
  fromUnreadable: boolean,
  to: DispatchRole
): CiMove | null {
  const open = ROLE_OPENS[to].ci;
  const wasOpen = fromUnreadable ? !open : ROLE_OPENS[from ?? "workhorse"].ci;
  if (open === wasOpen) return null;
  return open ? "opens" : "closes";
}

// ---------------------------------------------------------------------------
// Whose labels coord can change
// ---------------------------------------------------------------------------

/** Where a CI host's GitHub runner is registered. */
export type RunnerReach =
  /** Only in repositories: coord can change its labels. */
  | "repositories"
  /** For the whole organization: coord cannot. */
  | "organization"
  /** Both kinds, or coord did not say. */
  | "uncertain"
  /** Nowhere: no runner has this name, or GitHub no longer lists it. */
  | "none";

/** One CI host that a role covers. */
export interface CoveredHost {
  /** As this page shows it; `null` for a name coord's role list does not have. */
  name: string | null;
  reach: RunnerReach;
  /** Its OWN role takes no CI, whatever the role of its workstation says. */
  closedItself: boolean;
}

/** The machine whose role is being set or read, and the CI hosts it covers. */
export interface LabelsTarget {
  kind: "host" | "workstation";
  /**
   * The host itself, or every host linked to the workstation. `null` when the
   * links are not known, which is never "none linked".
   */
  hosts: CoveredHost[] | null;
  /** A host's workstation by name, when THAT one's role takes no CI. */
  closedThrough: string | null;
}

type KnownRoles = Pick<
  Extract<DispatchRolesRead, { state: "known" }>,
  "machines" | "rosterTruncated" | "unidentifiable"
>;

/** The registrar's scope of an organization runner: `org:<owner>`. */
const ORG_SCOPE = "org:";

/** `null` is a name that coord's role list does not have. */
export function runnerReach(
  m: RoleMachine | null,
  roles: KnownRoles
): RunnerReach {
  // Not in coord's list. That means "no runner" only when the list is whole and
  // every runner in it has a name.
  if (!m?.registered)
    return roles.rosterTruncated === false && roles.unidentifiable === 0
      ? "none"
      : "uncertain";
  // Registered, but coord did not say where, or no row of it could be read.
  if (!m.deviceListings?.length) return "uncertain";
  const scopes = m.deviceListings
    .filter((l) => l.registrarListing !== "not_listed")
    .map((l) => l.scope);
  if (scopes.length === 0) return "none";
  const org = scopes.filter((s) => s?.startsWith(ORG_SCOPE)).length;
  if (org === scopes.length) return "organization";
  return org === 0 && !scopes.includes(null) ? "repositories" : "uncertain";
}

/** Names and device ids are compared as coord keys them. */
const keyOf = (name: string | null) => name?.trim().toLowerCase() ?? "";

/**
 * The links as last read; `null` when they never were. A refresh that failed
 * leaves the ones before it standing (`describeLinksGap` says so).
 */
function linksOf(machines: MachinesRead | undefined) {
  if (machines?.state !== "ok") return null;
  return machines.entries.flatMap((e) => (e.kind === "machine" ? [e] : []));
}

/** Whether the role THIS tenant gave the machine takes no CI. */
export const closesCi = (m: RoleMachine) =>
  m.role !== null && !ROLE_OPENS[m.role].ci;

/** For a linked CI host, by name: its workstation, when that takes no CI. */
function closingOwners(roles: KnownRoles, machines: MachinesRead | undefined) {
  const closed = new Map(
    roles.machines
      .filter((m) => !m.hostOnly && closesCi(m))
      .map((m) => [keyOf(m.deviceId), m] as const)
  );
  const owners = new Map<string, RoleMachine>();
  for (const e of linksOf(machines) ?? []) {
    const owner = closed.get(keyOf(e.deviceId));
    if (owner) for (const name of e.ciHosts) owners.set(keyOf(name), owner);
  }
  return owners;
}

/** A CI host that coord's role list does not have; it can be linked already. */
export const unlistedHost = (
  name: string,
  roles: KnownRoles,
  machines: MachinesRead | undefined
): LabelsTarget => ({
  kind: "host",
  hosts: [{ name, reach: runnerReach(null, roles), closedItself: false }],
  closedThrough: closingOwners(roles, machines).get(keyOf(name))?.name ?? null,
});

/** `nameOf` is how the page shows a machine: its name, or its alias. */
export function labelsTarget(
  m: RoleMachine,
  roles: KnownRoles,
  machines: MachinesRead | undefined,
  nameOf: (m: RoleMachine) => string
): LabelsTarget {
  const covered = (host: RoleMachine): CoveredHost => ({
    name: nameOf(host),
    reach: runnerReach(host, roles),
    closedItself: closesCi(host),
  });
  if (m.hostOnly) {
    const owner = closingOwners(roles, machines).get(keyOf(m.ciHostName));
    return {
      kind: "host",
      hosts: [covered(m)],
      closedThrough: owner ? nameOf(owner) : null,
    };
  }
  const linked = linksOf(machines)?.find(
    (e) => keyOf(e.deviceId) === keyOf(m.deviceId)
  )?.ciHosts;
  // Links from before a failed read can name a host, but they cannot say that
  // there is none: one may have been linked since.
  const outdated = machines?.state === "ok" && machines.refreshError !== null;
  const listed = new Map(
    roles.machines
      .filter((r) => r.hostOnly)
      .map((r) => [keyOf(r.ciHostName), r] as const)
  );
  return {
    kind: "workstation",
    hosts:
      linked === undefined || (outdated && linked.length === 0)
        ? null
        : linked.map((name) => {
            const host = listed.get(keyOf(name));
            return host
              ? covered(host)
              : { name: null, reach: "uncertain", closedItself: false };
          }),
    closedThrough: null,
  };
}

/**
 * The CI hosts, by `key`, that take no CI only because the workstation they
 * are linked to takes none.
 */
export function closedThroughLinks(
  roles: KnownRoles,
  machines: MachinesRead | undefined
): ReadonlySet<string> {
  const owners = closingOwners(roles, machines);
  return new Set(
    roles.machines
      .filter((m) => m.hostOnly && m.registered && !closesCi(m))
      .filter((m) => owners.has(keyOf(m.ciHostName)))
      .map((m) => m.key)
  );
}

// ---------------------------------------------------------------------------
// The sentences
// ---------------------------------------------------------------------------

/** Enough to find them; a machine can have dozens of CI hosts. */
const NAMES_SHOWN = 3;

/** "a", "a and b", or "a, b, c and 54 more". */
function listNames(hosts: CoveredHost[]): string {
  const names = hosts.flatMap((h) => h.name ?? []);
  const shown = names.slice(0, NAMES_SHOWN);
  const more = names.length - shown.length;
  const last = more > 0 ? `${more} more` : shown.pop();
  return shown.length > 0 ? `${shown.join(", ")} and ${last}` : `${last}`;
}

/**
 * A role that takes CI again changes nothing for a host while another role
 * still takes none there: of two roles that cover one host, that one wins. The
 * sentence names no labels, so it is true wherever the runner is registered.
 */
const stillClosed = (whose: string, many: boolean, whom: string) =>
  many
    ? `The roles of ${whose} still take no CI. Change them too if ${whom} ` +
      "should take CI again."
    : `The role of ${whose} still takes no CI. Change it too if ${whom} ` +
      "should take CI again.";

/**
 * The CI hosts in words, each of them in one group only. `self` is the machine
 * itself: "this host", or its name. `closes`: the new role takes no CI.
 */
function groupsOf(
  { kind, hosts: known, closedThrough }: LabelsTarget,
  self: string,
  closes: boolean
) {
  const host = kind === "host";
  // Links that are not known are one group that nothing is certain about.
  const hosts: CoveredHost[] = known ?? [
    { name: null, reach: "uncertain", closedItself: false },
  ];
  const all = host
    ? self
    : known === null
      ? `any CI host linked to ${self}`
      : hosts.length === 1
        ? `the CI host linked to ${self}`
        : `the ${hosts.length} CI hosts linked to ${self}`;
  const share = (some: CoveredHost[]) =>
    some.length === 0
      ? null
      : some.length === hosts.length
        ? all
        : `${some.length} of ${all}`;
  /** With their names, where a person has to go to them. */
  const which = (some: CoveredHost[]) =>
    share(some) && `${share(some)}${host ? "" : ` (${listNames(some)})`}`;
  const kept = closes
    ? []
    : hosts.filter((h) => (host ? closedThrough !== null : h.closedItself));
  const keptWho = which(kept);
  const many = kept.length > 1;
  const at = (...reaches: RunnerReach[]) =>
    hosts.filter((h) => !kept.includes(h) && reaches.includes(h.reach));
  const reached = at("repositories", "uncertain");
  return {
    /** Another role still takes no CI there. */
    kept:
      keptWho &&
      (closedThrough !== null
        ? stillClosed(
            `${closedThrough}, which ${self} is linked to,`,
            false,
            self
          )
        : stillClosed(keptWho, many, many ? "those hosts" : "that host")),
    /** Registered for the whole organization: coord cannot help. */
    stuck: which(at("organization")),
    /** Coord can change the labels, or perhaps. */
    reached: share(reached),
    /** The role at the other end takes no CI either, so coord began before. */
    begun: host ? closedThrough !== null : reached.every((h) => h.closedItself),
    /** No runner, as far as coord knows. One may still register. */
    missing: which(at("none")),
    /** Whether a runner there may turn out to be the organization's. */
    unsure: at("uncertain", "none").length > 0,
  };
}

/** GitHub keeps sending jobs, and only a person can stop it. */
const stillSent = (who: string) =>
  `GitHub can still send CI jobs to ${who}, because coord cannot change the ` +
  "GitHub labels of a runner that is registered for the whole organization. " +
  "To stop the jobs, stop and disable the GitHub runner service there while " +
  "it runs no job.";

/** The way back from `stillSent`. */
const neverChanged = (who: string) =>
  `Coord changes no GitHub labels of ${who}, because it cannot do that for a ` +
  "runner that is registered for the whole organization. If the GitHub runner " +
  "service there was stopped, enable and start it again.";

/** Coord's list is this tenant's; GitHub may have a runner it does not know. */
const noRunner = (who: string) => `Coord knows no GitHub runner for ${who}`;

const noneLinked = (self: string) =>
  `No CI host is linked to ${self}, so no GitHub labels change.`;

/** Coord never takes these off. */
const STAY_ON =
  "Labels such as self-hosted, Linux, X64 and qontinui-host-… always stay on";

/** What coord leaves as it is, even where it can change labels. */
const limits = (orgToo: boolean) =>
  `${STAY_ON}, and so does a label that no other online runner has in one of ` +
  "the host's repositories. Coord cannot change the labels of a runner that " +
  (orgToo ? "is registered for the whole organization or that " : "") +
  "registers again for every job. So GitHub can still send some jobs until " +
  "the runner service is stopped.";

/** Where the result shows. */
const seeCards = (whose: string) =>
  `${whose} in the Machines list show the labels as coord last read them from ` +
  "GitHub.";

/**
 * The confirm step: what follows from the change by itself, and what is left
 * for a person to do. One paragraph each. While the CI lane stays as it is,
 * there is only one thing to say: another role keeps CI away from this host.
 */
export function describeLabelsBefore(
  move: CiMove | null,
  to: DispatchRole,
  target: LabelsTarget
): string[] {
  const closes = !ROLE_OPENS[to].ci;
  const host = target.kind === "host";
  const self = host ? "this host" : "this machine";
  const { stuck, kept, reached, begun, missing, unsure } = groupsOf(
    target,
    self,
    closes
  );
  if (move === null) return host && kept !== null ? [kept] : [];
  const out: string[] = [];
  if (target.hosts?.length === 0) out.push(noneLinked(self));
  if (stuck !== null) out.push(closes ? stillSent(stuck) : neverChanged(stuck));
  if (kept !== null) out.push(kept);
  if (reached !== null)
    out.push(
      closes
        ? `Coord takes off the GitHub labels that bring CI jobs to ${reached}. ` +
            `${begun ? "" : "Saving only starts this. "}${limits(unsure)} When ` +
            "the role takes CI again, coord puts the same labels back, unless " +
            "it has another reason to keep them off."
        : `Coord puts back the GitHub labels it took off ${reached}, unless ` +
            "it has another reason to keep them off. Saving only starts this. " +
            "Labels that someone took off by hand stay off, and a GitHub " +
            "runner service that someone stopped stays stopped."
    );
  if (missing !== null)
    out.push(
      !closes
        ? `${noRunner(missing)}, so no GitHub labels change there.`
        : reached !== null
          ? `${noRunner(missing)}. If one registers later, coord does the ` +
            "same there."
          : `${noRunner(missing)}. If one registers later, coord takes off ` +
            `the GitHub labels that bring CI jobs to it. ${limits(unsure)}`
    );
  // The web backend re-sends stored settings; without any it sends nothing.
  if (!host)
    out.push(
      "If CI-node settings are saved for this machine, its own CI-node switch " +
        (closes
          ? "is turned off. Its repository list and limits are kept."
          : "goes back to how it was set.")
    );
  return out;
}

/**
 * The opened row of a machine that takes no CI by a role: whether GitHub can
 * still send it jobs. `ownRole` says that it is the machine's own role;
 * otherwise it is that of the workstation it is linked to.
 */
export function describeLabelsStanding(
  target: LabelsTarget,
  ownRole: boolean
): string | null {
  const host = target.kind === "host";
  const self = host ? "this host" : "this machine";
  const { stuck, reached, missing, unsure } = groupsOf(target, self, true);
  const out: string[] = [];
  if (!ownRole)
    out.push(
      `This host is linked to ${target.closedThrough}, whose role takes no CI.`
    );
  if (target.hosts?.length === 0) out.push(noneLinked(self));
  if (stuck !== null) out.push(stillSent(stuck));
  if (reached !== null)
    out.push(
      `While ${ownRole ? "this" : "that"} role stands, coord takes off the ` +
        `GitHub labels that bring CI jobs to ${reached}, and keeps checking.`,
      limits(unsure),
      seeCards(`${host ? "This" : "A CI"} host's cards`),
      "Coord does not stop the GitHub runner services; while they run, they " +
        "use memory."
    );
  // A CI host's own row stays silent here: there are no labels to speak of.
  if (!host && missing !== null)
    out.push(`${noRunner(missing)}, so no GitHub labels change there yet.`);
  return out.length > 0 ? out.join(" ") : null;
}

/**
 * What the rows leave out because of the links between machines and CI hosts:
 * they were never read, or the newest read of them failed. `null` when they are
 * known or on their way, and when no row depends on them.
 */
export function describeLinksGap(
  roles: KnownRoles,
  machines: MachinesRead | undefined
): string | null {
  if (!roles.machines.some((m) => !m.hostOnly && closesCi(m))) return null;
  if (machines?.state === "loading") return null;
  if (machines?.state !== "ok")
    return (
      "Which CI host is linked to which machine is not known here. So a CI " +
      "host that takes no CI because of its machine is not marked."
    );
  return machines.refreshError === null
    ? null
    : "The newest read of which CI host is linked to which machine failed. " +
        "The rows go by the read before it.";
}

/** The role change that coord answered, as far as the note needs it. */
export interface LabelsChange {
  name: string;
  target: LabelsTarget;
  to: DispatchRole;
  /** What `ciMove` said before the change was sent. */
  move: CiMove | null;
  /** Coord lists `github_routing_labels` among what it did not apply. */
  listedAsNotApplied: boolean;
}

/** The note after saving: what coord answered about the labels, or `null`. */
export function describeLabelsAfter(
  answer: RoutingLabelsAnswer,
  { name, target, to, move, listedAsNotApplied }: LabelsChange
): string | null {
  const host = target.kind === "host";
  const cards = seeCards(host ? `The cards of ${name}` : "A CI host's cards");
  if (answer.kind === "unrecognised")
    return (
      "Coord answered about the GitHub labels in a way this page does not know " +
      `(coord: ${answer.words}). ${cards}`
    );
  // The direction is the new role's own, so coord's answer still reads right
  // when this page's picture of the previous role was out of date.
  const closes = !ROLE_OPENS[to].ci;
  const { stuck, kept, reached, begun, missing } = groupsOf(
    target,
    name,
    closes
  );
  // `null`, or no answer where none was owed: the CI lane did not move. A coord
  // older than #5314 lists the labels as not changed, and that line says it.
  if (
    answer.kind === "none" ||
    (answer.kind === "not_served" && (listedAsNotApplied || move === null))
  )
    return host ? kept : null;
  const out: string[] = [];
  if (target.hosts?.length === 0) out.push(noneLinked(name));
  if (stuck !== null) out.push(closes ? stillSent(stuck) : neverChanged(stuck));
  if (kept !== null) out.push(kept);
  if (reached !== null)
    out.push(
      answer.kind === "not_served"
        ? `Coord did not say what happens to the GitHub labels of ${reached}.`
        : closes
          ? `Coord ${begun ? "takes" : "will now take"} off the GitHub labels ` +
            `that bring CI jobs to ${reached}` +
            `${begun ? " and checks again now" : ""}. Not confirmed yet, and ` +
            "some labels may stay on."
          : `Coord will now put back the GitHub labels it took off ${reached}, ` +
            "unless it has another reason to keep them off. Not confirmed yet.",
      cards
    );
  if (reached !== null && closes)
    out.push(`${STAY_ON}, so a job that asks only for those can still come.`);
  if (missing !== null)
    out.push(
      `${noRunner(missing)}, so no GitHub labels change there${closes ? " yet" : ""}.`
    );
  return out.join(" ");
}
