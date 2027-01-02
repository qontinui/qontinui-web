/**
 * What happened to a plan, in one wording, the newest first: its status,
 * landed pull requests, recorded phases and started sessions.
 */

import { describePlanStatus } from "@/components/admin/coord/planStatus";
import type {
  DeliveryView,
  PlanHistoryEntry,
} from "@/lib/api/operations/coordPlans";
import type { PlanPullRequest } from "./pullRequests";
import type { SessionLine } from "./sessions";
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
  // A plan is first recorded without a status.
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
      reason: reason === "" || reason.startsWith("derived") ? null : reason,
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
    if (at === null) return [];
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

export function readChanges(sources: {
  history: readonly PlanHistoryEntry[];
  pullRequests: readonly PlanPullRequest[];
  proof: DeliveryView | null;
  sessions: readonly SessionLine[];
}): Change[] {
  return [
    ...sources.history.flatMap(ofStatus),
    ...sources.pullRequests.flatMap(ofPullRequest),
    ...ofProof(sources.proof),
    ...sources.sessions.flatMap(ofSession),
  ].sort((a, b) => b.at - a.at);
}
