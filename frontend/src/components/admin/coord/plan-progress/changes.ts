/**
 * What happened to a plan, in one wording, the newest first: its status,
 * landed pull requests, recorded phases and started sessions.
 */

import { describePlanStatus } from "@/components/admin/coord/planStatus";
import type {
  DeliveryView,
  PlanHistoryEntry,
} from "@/lib/api/operations/coordPlans";
import { isMachineNote } from "./blockedWords";
import type { PlanPullRequest } from "./pullRequests";
import type { SessionLine, SessionReading } from "./sessions";
import { valueOf, type Part } from "./types";
import { msOf, reasonWords, repoName } from "./words";

export interface Change {
  key: string;
  at: number;
  what: string;
  /** Why, in the words of whoever did it. */
  reason: string | null;
}

function ofStatus(h: PlanHistoryEntry): Change[] {
  const at = msOf(h.transitioned_at);
  const to = h.to_status.trim();
  // Some plans are first recorded without a status.
  if (at === null || to === "" || h.from_status === h.to_status) return [];
  const label = (word: string) => `“${describePlanStatus(word).label}”`;
  const reason = reasonWords(h.reason ?? "");
  return [
    {
      key: `status-${h.transitioned_at}-${to}`,
      at,
      what: h.from_status
        ? `Its status went from ${label(h.from_status)} to ${label(to)}`
        : `Its status became ${label(to)}`,
      reason: reason === "" || isMachineNote(h.reason ?? "") ? null : reason,
    },
  ];
}

function ofPullRequest(p: PlanPullRequest): Change[] {
  const at = msOf(p.landedAt);
  if (at === null || p.state !== "landed") return [];
  const title = p.title ? `: ${p.title}` : "";
  return [
    {
      key: `pull-request-${p.repo}-${p.number}`,
      at,
      what: `#${p.number} landed in ${repoName(p.repo)}${title}`,
      reason: null,
    },
  ];
}

function ofProof(proof: DeliveryView | null): Change[] {
  return (proof?.phases_attested_detail ?? []).flatMap((d, index) => {
    const at = msOf(d.attested_at);
    // Proof can be taken back, or what it names can be gone.
    if (at === null || d.resolution !== "resolved") return [];
    return [
      {
        key: `phase-${d.phase_index}-${index}`,
        at,
        what: `Phase ${d.phase_index} was recorded as done`,
        reason: null,
      },
    ];
  });
}

function ofSession(s: SessionLine): Change[] {
  if (s.startedAt === null) return [];
  const started = s.what.startsWith("started") ? s.what : "started";
  return [
    {
      key: `session-${s.key}`,
      at: s.startedAt,
      what: s.name ? `${s.name} started` : `A session was ${started}`,
      reason: null,
    },
  ];
}

export interface ChangeReading {
  /** The newest first. */
  items: Change[];
  /** What may have changed as well and is still on its way. */
  onTheWay: string[];
  /** The same for what could not be read. */
  unread: string[];
}

interface ChangeSources {
  history: Part<readonly PlanHistoryEntry[]>;
  pullRequests: Part<readonly PlanPullRequest[]>;
  proof: Part<DeliveryView>;
  sessions: Part<SessionReading>;
}

/** How much of each source is there. */
function partsOfChanges(s: ChangeSources): [string, Part<unknown>["state"]][] {
  const sessions = valueOf(s.sessions);
  const landed = valueOf(s.pullRequests)?.filter((p) => p.state === "landed");
  return [
    ["changes of its status", s.history.state],
    ["pull requests", s.pullRequests.state],
    [
      "the days its pull requests landed",
      landed?.some((p) => p.landedAt === null) ? "not_read" : "read",
    ],
    ["proof of its phases", s.proof.state],
    [
      sessions ? "sessions that its gates did not start" : "sessions",
      sessions ? sessions.others : s.sessions.state,
    ],
  ];
}

export function readChanges(sources: ChangeSources): ChangeReading {
  const parts = partsOfChanges(sources);
  const inState = (state: string) =>
    parts.flatMap(([name, is]) => (is === state ? [name] : []));
  return {
    items: [
      ...(valueOf(sources.history) ?? []).flatMap(ofStatus),
      ...(valueOf(sources.pullRequests) ?? []).flatMap(ofPullRequest),
      ...ofProof(valueOf(sources.proof)),
      ...(valueOf(sources.sessions)?.lines ?? []).flatMap(ofSession),
    ].sort((a, b) => b.at - a.at),
    onTheWay: inState("reading"),
    unread: inState("not_read"),
  };
}
