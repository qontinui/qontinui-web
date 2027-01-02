/**
 * What happened to a plan, in one wording, the newest first: its status,
 * landed pull requests, recorded phases and started sessions.
 */

import { describePlanStatus } from "@/components/admin/coord/planStatus";
import type {
  DeliveryView,
  PlanHistoryEntry,
} from "@/lib/api/operations/coordPlans";
import { blockWords } from "@/app/(app)/admin/coord/work-units/blockReason";
import { isMachineNote } from "./blockedWords";
import { recordedProofWasRead, type DeclaredPhase } from "./phaseProof";
import type { PlanPullRequest } from "./pullRequests";
import type { SessionLine, SessionReading } from "./sessions";
import { CHECKED, statusKindOf } from "./statusWords";
import { valueOf, type Part } from "./types";
import { msOf, reasonWords, repoName, withoutMarks } from "./words";

export interface Change {
  key: string;
  at: number;
  what: string;
  /** Why, as a sentence for a person. */
  reason: string | null;
  /** The note as it was written, when it is one that agents write for each
   *  other. */
  raw?: string | null;
}

/** That the work started says the change itself already. */
const SAYS_NOTHING_MORE = /^implement(?:-plan|ation) started\.?$/i;
/** Who started it and when is for somebody who looks for the cause, and a
 *  reason can stand after it. */
const SAYS_WHO = /^implement(?:-plan|ation) started\b/i;
/** What agents write when a plan was checked, the names of their commands and
 *  fields, and the beginning of an id. */
const FOR_AGENTS =
  /^vetted\b|\b(?:vet-(?:plan|imp)|implement-plan|subagent|[a-z]+_[a-z_]+|(?=[a-f]*\d)[0-9a-f]{8})\b/i;
const MOST_OF_A_NOTE = 200;

/** What a note says: a sentence, or only the note itself behind a press. */
function ofNote(note: string): Pick<Change, "reason" | "raw"> {
  if (note.trim() === "" || isMachineNote(note) || SAYS_NOTHING_MORE.test(note))
    return { reason: null };
  const known = blockWords(note)?.says;
  // What it waited for then can be over by now.
  if (known) return { reason: `The reason then: ${known}` };
  const plain = withoutMarks(note).replace(/\s+/g, " ").trim();
  // With an id taken out a sentence can lose its end.
  return reasonWords(note) !== plain ||
    FOR_AGENTS.test(plain) ||
    SAYS_WHO.test(plain) ||
    plain.length > MOST_OF_A_NOTE
    ? { reason: null, raw: note.trim() }
    : { reason: `Coord's note: “${plain}”` };
}

function ofStatus(h: PlanHistoryEntry): Change[] {
  const at = msOf(h.transitioned_at);
  const to = h.to_status.trim();
  // Some plans are first recorded without a status.
  if (at === null || to === "" || h.from_status === h.to_status) return [];
  const label = (word: string) =>
    statusKindOf(word) === "vetted"
      ? CHECKED
      : `“${describePlanStatus(word).label}”`;
  return [
    {
      key: `status-${h.transitioned_at}-${to}`,
      at,
      what: h.from_status
        ? `Its status went from ${label(h.from_status)} to ${label(to)}`
        : `Its status became ${label(to)}`,
      ...ofNote(h.reason ?? ""),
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

function ofProof(
  proof: DeliveryView | null,
  phases: readonly DeclaredPhase[]
): Change[] {
  return (proof?.phases_attested_detail ?? []).flatMap((d, index) => {
    const at = msOf(d.attested_at);
    // Proof can be taken back, or what it names can be gone.
    if (at === null || d.resolution !== "resolved") return [];
    // The number that the list of phases shows, which can be another one.
    const phase = phases.find((p) => p.index === d.phase_index);
    return [
      {
        key: `phase-${d.phase_index}-${index}`,
        at,
        what: `Phase ${phase?.number || d.phase_index} was recorded as done`,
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
  /** Coord sends no more changes of the status than these. */
  cut: boolean;
}

/** So many changes of its status coord sends of one plan. */
const MOST_OF_STATUS = 10;

interface ChangeSources {
  history: Part<readonly PlanHistoryEntry[]>;
  pullRequests: Part<readonly PlanPullRequest[]>;
  proof: Part<DeliveryView>;
  /** The phases as the page numbers them. */
  phases: readonly DeclaredPhase[];
  sessions: Part<SessionReading>;
  /** Whether the commits are known that landed without a pull request. */
  commits: Part<unknown>["state"];
  /** Coord's answer about this plan: it names the days. */
  answer: Part<unknown>;
}

/** Coord read what was recorded, and sent the days of it. */
const proofIsWhole = (proof: DeliveryView): boolean =>
  recordedProofWasRead(proof) &&
  (!proof.phases_attested?.length || !!proof.phases_attested_detail);

/** How much of each source is there. */
function partsOfChanges(s: ChangeSources): [string, Part<unknown>["state"]][] {
  const sessions = valueOf(s.sessions);
  const landed = valueOf(s.pullRequests)?.filter((p) => p.state === "landed");
  return [
    ["changes of its status", s.history.state],
    ["pull requests", s.pullRequests.state],
    [
      "the days its pull requests landed",
      !landed?.some((p) => p.number !== null && p.landedAt === null)
        ? "read"
        : s.answer.state === "reading"
          ? "reading"
          : "not_read",
    ],
    ["commits that landed without a pull request", s.commits],
    [
      "the days its commits landed",
      landed?.some((p) => p.number === null) ? "not_read" : "read",
    ],
    [
      "proof of its phases",
      s.proof.state === "read" && !proofIsWhole(s.proof.value)
        ? "not_read"
        : s.proof.state,
    ],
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
      ...ofProof(valueOf(sources.proof), sources.phases),
      ...(valueOf(sources.sessions)?.entries ?? []).flatMap(ofSession),
    ].sort((a, b) => b.at - a.at),
    onTheWay: inState("reading"),
    unread: inState("not_read"),
    cut: (valueOf(sources.history)?.length ?? 0) >= MOST_OF_STATUS,
  };
}
